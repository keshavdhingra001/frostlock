import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as apigatewayv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigwv2Authorizers from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import * as apigwv2Integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import { Construct } from 'constructs';
import { FrostlockVerifiedPermissionsConstruct } from './constructs/avp';
import { FrostlockHostingConstruct } from './constructs/hosting';
import { FrostlockLedgerConstruct } from './constructs/ledger';
import { FrostlockSagaConstruct } from './constructs/saga';

export interface FrostlockStackProps extends cdk.StackProps {
  /** Keep ledger tables / KMS key / logs on `cdk destroy` (production default). Demo deploys use false. */
  retainData?: boolean;
  /** Deploy the control plane container on ECS Fargate behind ALB (+ CloudFront). Default true. */
  hosting?: boolean;
  /** CloudFront HTTPS/WSS in front of the ALB. Default true. */
  cloudFront?: boolean;
  /** Fargate CPU architecture. Default arm64 (Graviton). */
  cpuArchitecture?: 'arm64' | 'x86_64';
  /** Bedrock model / cross-region inference profile id. Default us.amazon.nova-pro-v1:0 */
  bedrockModelId?: string;
}

export class FrostlockStack extends cdk.Stack {
  readonly kmsKey: kms.Key;
  readonly ledger: FrostlockLedgerConstruct;
  readonly saga: FrostlockSagaConstruct;
  readonly httpApi: apigatewayv2.HttpApi;
  readonly wsApi: apigatewayv2.WebSocketApi;
  readonly avp: FrostlockVerifiedPermissionsConstruct;
  readonly breakglassRole: iam.Role;
  readonly breakglassTargetTable: dynamodb.Table;
  readonly hosting?: FrostlockHostingConstruct;

  constructor(scope: Construct, id: string, props?: FrostlockStackProps) {
    super(scope, id, props);
    const retainData = props?.retainData !== false;
    const bedrockModelId = props?.bedrockModelId ?? 'us.amazon.nova-pro-v1:0';

    this.kmsKey = new kms.Key(this, 'FrostlockKey', {
      description: 'CMK encrypting FROSTLOCK break-glass leases, hash-chained audit ledger, and workflow logs',
      enableKeyRotation: true,
      removalPolicy: retainData ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
      pendingWindow: retainData ? undefined : cdk.Duration.days(7),
    });
    // CloudWatch Logs requires an explicit KMS key policy statement scoped to this account/region's log groups.
    this.kmsKey.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowCloudWatchLogsEncryption',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal(`logs.${cdk.Aws.REGION}.amazonaws.com`)],
        actions: ['kms:Encrypt*', 'kms:Decrypt*', 'kms:ReEncrypt*', 'kms:GenerateDataKey*', 'kms:Describe*'],
        resources: ['*'],
        conditions: {
          ArnLike: {
            'kms:EncryptionContext:aws:logs:arn': `arn:aws:logs:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:log-group:*`,
          },
        },
      }),
    );

    this.ledger = new FrostlockLedgerConstruct(this, 'Ledger', {
      kmsKey: this.kmsKey,
      retainData,
    });

    // Amazon Verified Permissions: the SAME Cedar schema + policies as the local engine, as a managed policy store
    this.avp = new FrostlockVerifiedPermissionsConstruct(this, 'VerifiedPermissions');

    // The real AWS resource a break-glass lease unlocks on camera (watch-expiry hammers DescribeTable on it)
    this.breakglassTargetTable = new dynamodb.Table(this, 'BreakGlassTargetTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.kmsKey,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Tag-scoped break-glass role that can ONLY be assumed (and session-tagged) with frostlock:breakglass=true.
    // Every lease adds an inline session policy on top (allow leased action only + hard Deny after expiry).
    const breakglassRole = new iam.Role(this, 'BreakGlassExecutionRole', {
      description: 'Ephemeral break-glass execution role requiring frostlock:breakglass=true session tag',
      maxSessionDuration: cdk.Duration.hours(1),
      assumedBy: new iam.SessionTagsPrincipal(
        new iam.AccountPrincipal(this.account).withConditions({
          StringEquals: {
            'aws:RequestTag/frostlock:breakglass': 'true',
          },
        }),
      ),
    });
    this.breakglassRole = breakglassRole;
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
    breakglassRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'LeasedBreakGlassTargetTable',
        effect: iam.Effect.ALLOW,
        actions: ['dynamodb:DescribeTable', 'dynamodb:UpdateTable'],
        resources: [this.breakglassTargetTable.tableArn],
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
      breakglassTargetTableArn: this.breakglassTargetTable.tableArn,
      bedrockModelId,
      retainData,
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

    // Control plane + React UI on ECS Fargate (arm64) behind ALB + CloudFront (HTTPS/WSS)
    if (props?.hosting !== false) {
      this.hosting = new FrostlockHostingConstruct(this, 'Hosting', {
        cpuArchitecture: props?.cpuArchitecture,
        cloudFront: props?.cloudFront,
        retainData,
        environment: {
          FROSTLOCK_AWS_LIVE: 'true',
          FROSTLOCK_BEDROCK: 'true',
          BEDROCK_ENABLED: 'true',
          // ALB (+ CloudFront) append to X-Forwarded-For; trust only that many right-most hops for the arena rate limit.
          FROSTLOCK_TRUSTED_PROXY_HOPS: props?.cloudFront === false ? '1' : '2',
          FROSTLOCK_BEDROCK_MODEL_ID: bedrockModelId,
          FROSTLOCK_AVP_POLICY_STORE_ID: this.avp.policyStore.attrPolicyStoreId,
          FROSTLOCK_AVP_POLICY_MAP: this.avp.policyIdMapJson(),
          AWS_REGION: cdk.Aws.REGION,
          FROSTLOCK_LEASES_TABLE: this.ledger.leasesTable.tableName,
          FROSTLOCK_AUDIT_TABLE: this.ledger.auditLedgerTable.tableName,
          FROSTLOCK_TOPOLOGY_TABLE: this.ledger.topologyTable.tableName,
          FROSTLOCK_HANDOFFS_TABLE: this.ledger.handoffsTable.tableName,
          FROSTLOCK_STATE_MACHINE_ARN: this.saga.stateMachine.stateMachineArn,
          FROSTLOCK_BREAKGLASS_ROLE_ARN: breakglassRole.roleArn,
          FROSTLOCK_BREAKGLASS_TARGET_TABLE: this.breakglassTargetTable.tableName,
        },
      });
      this.grantControlPlane(this.hosting.taskRole, bedrockModelId);
      new cdk.CfnOutput(this, 'AppUrl', {
        value: this.hosting.url,
        description: 'FROSTLOCK control plane (open this in the browser)',
      });
      new cdk.CfnOutput(this, 'LoadBalancerUrl', {
        value: `http://${this.hosting.service.loadBalancer.loadBalancerDnsName}`,
      });
      new cdk.CfnOutput(this, 'EcsClusterName', { value: this.hosting.service.cluster.clusterName });
      new cdk.CfnOutput(this, 'EcsServiceName', { value: this.hosting.service.service.serviceName });
    }

    new cdk.CfnOutput(this, 'AvpPolicyStoreId', { value: this.avp.policyStore.attrPolicyStoreId });
    new cdk.CfnOutput(this, 'AvpPolicyCount', { value: String(this.avp.compiled.policies.length) });
    new cdk.CfnOutput(this, 'BreakGlassRoleArn', { value: breakglassRole.roleArn });
    new cdk.CfnOutput(this, 'BreakGlassRoleName', { value: breakglassRole.roleName });
    new cdk.CfnOutput(this, 'BreakGlassTargetTableName', { value: this.breakglassTargetTable.tableName });
    new cdk.CfnOutput(this, 'BreakGlassTargetTableArn', { value: this.breakglassTargetTable.tableArn });
    new cdk.CfnOutput(this, 'LeaseMinterFunctionName', { value: this.saga.leaseMinterFn.functionName });
    new cdk.CfnOutput(this, 'RevokeLeaseFunctionName', { value: this.saga.revokeLeaseFn.functionName });
    new cdk.CfnOutput(this, 'LeasesTableName', { value: this.ledger.leasesTable.tableName });
    new cdk.CfnOutput(this, 'AuditTableName', { value: this.ledger.auditLedgerTable.tableName });
    new cdk.CfnOutput(this, 'StateMachineArn', { value: this.saga.stateMachine.stateMachineArn });
    new cdk.CfnOutput(this, 'HttpApiEndpoint', { value: this.httpApi.apiEndpoint });
    new cdk.CfnOutput(this, 'WebSocketEndpoint', { value: this.wsApi.apiEndpoint });
    new cdk.CfnOutput(this, 'RevocationScheduleGroupName', { value: schedulerGroup.ref });
  }

  /** Least-privilege grants for the control-plane container. No wildcard actions; resource "*" only where the service has no resource ARNs. */
  private grantControlPlane(role: iam.IRole, bedrockModelId: string): void {
    const novaFamily = 'amazon.nova-*';
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BedrockNovaInference',
        effect: iam.Effect.ALLOW,
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: [
          // Cross-region inference profiles (us.amazon.nova-*) fan out to foundation models in several US regions
          `arn:aws:bedrock:*::foundation-model/${novaFamily}`,
          `arn:aws:bedrock:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:inference-profile/*.${novaFamily}`,
          ...(bedrockModelId.startsWith('arn:') ? [bedrockModelId] : []),
        ],
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'PollyAndTranscribeStreaming',
        effect: iam.Effect.ALLOW,
        // Neither API supports resource-level permissions; both are read-only/inference calls.
        actions: ['polly:SynthesizeSpeech', 'transcribe:StartStreamTranscription', 'transcribe:StartStreamTranscriptionWebSocket'],
        resources: ['*'],
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'VerifiedPermissionsIsAuthorized',
        effect: iam.Effect.ALLOW,
        actions: ['verifiedpermissions:IsAuthorized', 'verifiedpermissions:GetPolicyStore'],
        resources: [this.avp.policyStoreArn],
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'StartAndObserveBreakGlassSaga',
        effect: iam.Effect.ALLOW,
        actions: ['states:StartExecution'],
        resources: [this.saga.stateMachine.stateMachineArn],
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ObserveBreakGlassSagaExecutions',
        effect: iam.Effect.ALLOW,
        actions: ['states:DescribeExecution', 'states:GetExecutionHistory'],
        resources: [
          `arn:aws:states:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:execution:${this.saga.stateMachine.stateMachineName}:*`,
        ],
      }),
    );
    this.ledger.leasesTable.grant(role, 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:Query');
    this.ledger.auditLedgerTable.grant(role, 'dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:GetItem');
    this.ledger.topologyTable.grantReadData(role);
    this.ledger.handoffsTable.grantReadData(role);
  }
}
