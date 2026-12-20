import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as apigatewayv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigwv2Authorizers from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import * as apigwv2Integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import { Construct } from 'constructs';
import { FrostlockLedgerConstruct } from './constructs/ledger';
import { FrostlockSagaConstruct } from './constructs/saga';

export class FrostlockStack extends cdk.Stack {
  readonly kmsKey: kms.Key;
  readonly ledger: FrostlockLedgerConstruct;
  readonly saga: FrostlockSagaConstruct;
  readonly httpApi: apigatewayv2.HttpApi;
  readonly wsApi: apigatewayv2.WebSocketApi;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    this.kmsKey = new kms.Key(this, 'FrostlockKey', {
      description: 'CMK encrypting FROSTLOCK break-glass leases, hash-chained audit ledger, and workflow logs',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    this.ledger = new FrostlockLedgerConstruct(this, 'Ledger', {
      kmsKey: this.kmsKey,
    });

    // Tag-scoped break-glass role that can ONLY be assumed with frostlock:breakglass=true
    const breakglassRole = new iam.Role(this, 'BreakGlassExecutionRole', {
      description: 'Ephemeral break-glass execution role requiring frostlock:breakglass=true session tag',
      maxSessionDuration: cdk.Duration.hours(1),
      assumedBy: new iam.AccountPrincipal(this.account).withConditions({
        StringEquals: {
          'aws:RequestTag/frostlock:breakglass': 'true',
        },
      }),
    });
    breakglassRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ScopedEmergencyReadAndAllowlistedSsm',
        effect: iam.Effect.ALLOW,
        actions: ['cloudwatch:GetMetricData', 'logs:FilterLogEvents', 'ssm:SendCommand'],
        resources: [
          `arn:aws:cloudwatch:${this.region}:${this.account}:alarm:frostlock-*`,
          `arn:aws:logs:${this.region}:${this.account}:log-group:/frostlock/*`,
          `arn:aws:ssm:${this.region}:${this.account}:document/Frostlock-*`,
        ],
      }),
    );

    const schedulerGroup = new scheduler.CfnScheduleGroup(this, 'RevocationScheduleGroup', {
      name: 'frostlock-revocations',
    });

    const schedulerTargetRole = new iam.Role(this, 'RevocationSchedulerRole', {
      description: 'Role used by EventBridge Scheduler to execute exact-time break-glass lease revocation',
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com'),
    });

    this.saga = new FrostlockSagaConstruct(this, 'Saga', {
      kmsKey: this.kmsKey,
      ledger: this.ledger,
      breakglassRoleArn: breakglassRole.roleArn,
      schedulerTargetRoleArn: schedulerTargetRole.roleArn,
    });

    schedulerTargetRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AllowExactRevocationLambdaInvokeOnly',
        effect: iam.Effect.ALLOW,
        actions: ['lambda:InvokeFunction'],
        resources: [this.saga.revokeLeaseFn.functionArn],
      }),
    );

    // CloudTrail drift & anomaly rule feeding the dependency twin
    new events.Rule(this, 'CloudTrailFreezeDriftRule', {
      description: 'Captures sensitive CloudTrail mutations during holiday freeze for blast-radius drift detection',
      eventPattern: {
        source: ['aws.ssm', 'aws.rds', 'aws.elasticache', 'aws.appconfig'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: {
          eventName: ['PutParameter', 'ModifyReplicationGroup', 'ModifyDBInstance', 'StartDeployment'],
        },
      },
    });

    // Control Plane HTTP API — fail-closed SigV4 AWS_IAM authorization on every route
    const iamAuthorizer = new apigwv2Authorizers.HttpIamAuthorizer();
    this.httpApi = new apigatewayv2.HttpApi(this, 'ControlPlaneHttpApi', {
      apiName: 'frostlock-control-plane-http',
      defaultAuthorizer: iamAuthorizer,
      description: 'FROSTLOCK Control Plane HTTP API protected by fail-closed AWS_IAM authorization',
    });
    this.httpApi.addRoutes({
      path: '/api/cedar/evaluate',
      methods: [apigatewayv2.HttpMethod.POST],
      integration: new apigwv2Integrations.HttpLambdaIntegration('CedarEvalIntegration', this.saga.cedarEvaluatorFn),
    });
    this.httpApi.addRoutes({
      path: '/api/graph/investigate',
      methods: [apigatewayv2.HttpMethod.POST],
      integration: new apigwv2Integrations.HttpLambdaIntegration('InvestigateIntegration', this.saga.investigatorFn),
    });
    this.httpApi.addRoutes({
      path: '/api/saga/{executionId}/witness',
      methods: [apigatewayv2.HttpMethod.POST],
      integration: new apigwv2Integrations.HttpLambdaIntegration('WitnessCallbackIntegration', this.saga.witnessCallbackFn),
    });
    this.httpApi.addRoutes({
      path: '/api/leases/{leaseId}/revoke',
      methods: [apigatewayv2.HttpMethod.POST],
      integration: new apigwv2Integrations.HttpLambdaIntegration('RevokeLeaseIntegration', this.saga.revokeLeaseFn),
    });
    this.httpApi.addRoutes({
      path: '/api/replay-diff/{ownerId}',
      methods: [apigatewayv2.HttpMethod.GET],
      integration: new apigwv2Integrations.HttpLambdaIntegration('ReplayDiffIntegration', this.saga.replayDiffFn),
    });

    // Live Topology & Lease Countdown WebSocket API with real route handlers
    const lambdaAssetDir = [
      path.resolve(__dirname, '..', '..', 'lambda-bundle'),
      path.resolve(__dirname, '..', 'lambda-bundle'),
      path.resolve(process.cwd(), 'lambda-bundle'),
    ].find((p) => fs.existsSync(p));
    if (!lambdaAssetDir) {
      throw new Error(`Unable to locate infra/lambda-bundle from ${__dirname}. Run 'npm run bundle' in infra/.`);
    }
    const wsHandlerFn = new lambda.Function(this, 'TelemetryWsHandlerFn', {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'ws-handler.handler',
      description: 'WebSocket $connect/$disconnect/$default telemetry streamer',
      timeout: cdk.Duration.seconds(10),
      memorySize: 256,
      tracing: lambda.Tracing.ACTIVE,
      environmentEncryption: this.kmsKey,
      code: lambda.Code.fromAsset(lambdaAssetDir),
    });
    const wsIntegration = new apigwv2Integrations.WebSocketLambdaIntegration('TelemetryWsIntegration', wsHandlerFn);
    this.wsApi = new apigatewayv2.WebSocketApi(this, 'TelemetryWebSocketApi', {
      apiName: 'frostlock-telemetry-ws',
      description: 'Real-time topology, Cedar verdicts, and break-glass lease countdown stream',
      connectRouteOptions: { integration: wsIntegration },
      disconnectRouteOptions: { integration: wsIntegration },
      defaultRouteOptions: { integration: wsIntegration },
    });
    new apigatewayv2.WebSocketStage(this, 'TelemetryWsProd', {
      webSocketApi: this.wsApi,
      stageName: 'prod',
      autoDeploy: true,
    });

    // CloudWatch Alarm on failed-closed saga denials spike
    new cloudwatch.Alarm(this, 'SagaDenialsAlarm', {
      alarmName: 'frostlock-saga-denials-spike',
      metric: this.saga.stateMachine.metricFailed({ period: cdk.Duration.minutes(5) }),
      threshold: 5,
      evaluationPeriods: 1,
      alarmDescription: 'Triggers when 5+ break-glass requests fail closed within 5 minutes during freeze.',
    });

    new cdk.CfnOutput(this, 'StateMachineArn', { value: this.saga.stateMachine.stateMachineArn });
    new cdk.CfnOutput(this, 'HttpApiEndpoint', { value: this.httpApi.apiEndpoint });
    new cdk.CfnOutput(this, 'WebSocketEndpoint', { value: this.wsApi.apiEndpoint });
    new cdk.CfnOutput(this, 'RevocationScheduleGroupName', { value: schedulerGroup.ref });
  }
}
