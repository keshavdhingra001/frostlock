import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import { Construct } from 'constructs';
import { FrostlockLedgerConstruct } from './ledger';

export interface SagaConstructProps {
  kmsKey: kms.IKey;
  ledger: FrostlockLedgerConstruct;
  breakglassRoleArn: string;
  schedulerTargetRoleArn: string;
  /** Real AWS resource a break-glass lease grants access to (demo: a DynamoDB table). */
  breakglassTargetTableArn: string;
  /** Amazon Bedrock model / inference profile id for the investigator (default: us.amazon.nova-pro-v1:0). */
  bedrockModelId?: string;
  retainData?: boolean;
}

export class FrostlockSagaConstruct extends Construct {
  readonly stateMachine: sfn.StateMachine;
  readonly cedarEvaluatorFn: lambda.Function;
  readonly witnessDispatcherFn: lambda.Function;
  readonly dndEscalationFn: lambda.Function;
  readonly leaseMinterFn: lambda.Function;
  readonly revocationSchedulerFn: lambda.Function;
  readonly revokeLeaseFn: lambda.Function;
  readonly witnessCallbackFn: lambda.Function;
  readonly replayDiffFn: lambda.Function;
  readonly investigatorFn: lambda.Function;

  constructor(scope: Construct, id: string, props: SagaConstructProps) {
    super(scope, id);

    const lambdaAssetCandidates = [
      path.resolve(__dirname, '..', '..', '..', 'lambda-bundle'),
      path.resolve(__dirname, '..', '..', 'lambda-bundle'),
      path.resolve(process.cwd(), 'lambda-bundle'),
    ];
    const lambdaAssetDir = lambdaAssetCandidates.find((p) => fs.existsSync(p));
    if (!lambdaAssetDir) {
      throw new Error(`Unable to locate infra/lambda-bundle asset directory from ${__dirname}. Run 'npm run bundle' in infra/.`);
    }
    const lambdaAsset = lambda.Code.fromAsset(lambdaAssetDir);

    const makeFn = (fnId: string, description: string, handler: string, env: Record<string, string>) =>
      new lambda.Function(this, fnId, {
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        handler,
        description,
        timeout: cdk.Duration.seconds(15),
        memorySize: 256,
        tracing: lambda.Tracing.ACTIVE,
        environmentEncryption: props.kmsKey,
        environment: env,
        code: lambdaAsset,
      });

    this.cedarEvaluatorFn = makeFn(
      'CedarEvaluatorFn',
      'Formal AWS Cedar policy evaluator (fail-closed)',
      'cedar-evaluator.handler',
      { FAIL_CLOSED: 'true' },
    );

    this.witnessDispatcherFn = makeFn(
      'WitnessDispatcherFn',
      'Dispatches Tier 1 waitForTaskToken peer witness request',
      'witness-dispatcher.handler',
      { REQUIRED_WITNESSES: '1', LEASES_TABLE: props.ledger.leasesTable.tableName },
    );

    this.dndEscalationFn = makeFn(
      'DndEscalationFn',
      'Dispatches Tier 2 SEV-1 Holiday DND dual-witness waitForTaskToken request',
      'witness-dispatcher.handler',
      { REQUIRED_WITNESSES: '2', LEASES_TABLE: props.ledger.leasesTable.tableName },
    );

    this.revokeLeaseFn = makeFn(
      'RevokeLeaseFn',
      'Exact-time lease revocation & manual kill-switch Lambda invoked by EventBridge Scheduler',
      'revoke-lease.handler',
      {
        LEASES_TABLE: props.ledger.leasesTable.tableName,
        AUDIT_TABLE: props.ledger.auditLedgerTable.tableName,
        BREAKGLASS_ROLE_ARN: props.breakglassRoleArn,
      },
    );

    this.witnessCallbackFn = makeFn(
      'WitnessCallbackFn',
      'Validates distinct peer witness consent phrase and calls Step Functions SendTaskSuccess/Failure',
      'witness-callback.handler',
      { LEASES_TABLE: props.ledger.leasesTable.tableName },
    );

    this.leaseMinterFn = makeFn(
      'LeaseMinterFn',
      'Mints Ed25519 ephemeral lease & tag-scoped STS session (frostlock:breakglass=true)',
      'lease-minter.handler',
      {
        LEASES_TABLE: props.ledger.leasesTable.tableName,
        AUDIT_TABLE: props.ledger.auditLedgerTable.tableName,
        BREAKGLASS_ROLE_ARN: props.breakglassRoleArn,
        BREAKGLASS_TARGET_TABLE_ARN: props.breakglassTargetTableArn,
      },
    );

    this.revocationSchedulerFn = makeFn(
      'RevocationSchedulerFn',
      'Schedules exact-timestamp EventBridge Scheduler revocation trigger',
      'revocation-scheduler.handler',
      {
        LEASES_TABLE: props.ledger.leasesTable.tableName,
        REVOKE_LEASE_FN_ARN: this.revokeLeaseFn.functionArn,
        SCHEDULER_ROLE_ARN: props.schedulerTargetRoleArn,
      },
    );

    this.replayDiffFn = makeFn(
      'ReplayDiffFn',
      'Records exception into owner Return-from-Vacation Replay Diff',
      'replay-diff.handler',
      {
        AUDIT_TABLE: props.ledger.auditLedgerTable.tableName,
        HANDOFFS_TABLE: props.ledger.handoffsTable.tableName,
      },
    );

    // Strictly READ-ONLY AI Strands Investigator Lambda (cannot write leases, assume break-glass, or alter policies!)
    this.investigatorFn = makeFn(
      'StrandsInvestigatorFn',
      'Read-only AWS Strands Agents SDK + Bedrock Nova blast-radius twin investigator',
      'investigator.handler',
      {
        TOPOLOGY_TABLE: props.ledger.topologyTable.tableName,
        HANDOFFS_TABLE: props.ledger.handoffsTable.tableName,
        BEDROCK_MODEL_ID: props.bedrockModelId ?? 'us.amazon.nova-pro-v1:0',
      },
    );

    // Strict least-privilege IAM grants per function
    props.ledger.topologyTable.grantReadData(this.investigatorFn);
    props.ledger.handoffsTable.grantReadData(this.investigatorFn);
    props.ledger.auditLedgerTable.grantReadData(this.investigatorFn);
    this.investigatorFn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'AllowBedrockNovaReadOnlyInference',
        effect: iam.Effect.ALLOW,
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:aws:bedrock:${cdk.Aws.REGION}::foundation-model/amazon.nova-pro-v1:0`,
          `arn:aws:bedrock:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:inference-profile/us.amazon.nova-pro-v1:0`,
        ],
      }),
    );

    props.ledger.leasesTable.grantReadWriteData(this.leaseMinterFn);
    props.ledger.auditLedgerTable.grant(this.leaseMinterFn, 'dynamodb:PutItem', 'dynamodb:GetItem', 'dynamodb:Query');
    this.leaseMinterFn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'AllowTagScopedBreakGlassAssumeRole',
        effect: iam.Effect.ALLOW,
        actions: ['sts:AssumeRole', 'sts:TagSession'],
        resources: [props.breakglassRoleArn],
        conditions: {
          StringEquals: {
            'aws:RequestTag/frostlock:breakglass': 'true',
          },
        },
      }),
    );

    props.ledger.leasesTable.grant(this.revocationSchedulerFn, 'dynamodb:GetItem', 'dynamodb:UpdateItem');
    this.revocationSchedulerFn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'AllowScopedRevocationSchedules',
        effect: iam.Effect.ALLOW,
        actions: ['scheduler:CreateSchedule', 'scheduler:DeleteSchedule'],
        resources: [`arn:aws:scheduler:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:schedule/frostlock-revocations/*`],
      }),
    );
    this.revocationSchedulerFn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'AllowPassSchedulerRole',
        effect: iam.Effect.ALLOW,
        actions: ['iam:PassRole'],
        resources: [props.schedulerTargetRoleArn],
      }),
    );

    props.ledger.auditLedgerTable.grant(this.replayDiffFn, 'dynamodb:PutItem', 'dynamodb:Query');
    props.ledger.handoffsTable.grantReadData(this.replayDiffFn);
    props.ledger.auditLedgerTable.grant(this.cedarEvaluatorFn, 'dynamodb:PutItem');
    props.ledger.leasesTable.grantReadData(this.cedarEvaluatorFn);
    props.ledger.leasesTable.grant(this.witnessDispatcherFn, 'dynamodb:PutItem');
    props.ledger.leasesTable.grant(this.dndEscalationFn, 'dynamodb:PutItem');
    props.ledger.leasesTable.grant(this.witnessCallbackFn, 'dynamodb:GetItem', 'dynamodb:UpdateItem');
    props.ledger.leasesTable.grant(this.revokeLeaseFn, 'dynamodb:UpdateItem');
    props.ledger.auditLedgerTable.grant(this.revokeLeaseFn, 'dynamodb:PutItem');
    // Kill switch: write the "revoke older sessions" inline policy onto the break-glass role ONLY.
    this.revokeLeaseFn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'AllowRevokeBreakGlassActiveSessions',
        effect: iam.Effect.ALLOW,
        actions: ['iam:PutRolePolicy'],
        resources: [props.breakglassRoleArn],
      }),
    );

    // Load canonical shared ASL workflow directly from saga/breakglass-saga.asl.json
    const candidatePaths = [
      path.resolve(__dirname, '..', '..', '..', '..', 'saga', 'breakglass-saga.asl.json'),
      path.resolve(__dirname, '..', '..', '..', 'saga', 'breakglass-saga.asl.json'),
      path.resolve(process.cwd(), '..', 'saga', 'breakglass-saga.asl.json'),
    ];
    const resolvedAsl = candidatePaths.find((p) => fs.existsSync(p));
    if (!resolvedAsl) {
      throw new Error(`Unable to locate saga/breakglass-saga.asl.json from ${__dirname}`);
    }
    const definitionString = fs.readFileSync(resolvedAsl, 'utf8');

    const logGroup = new logs.LogGroup(this, 'SagaLogGroup', {
      retention: logs.RetentionDays.ONE_YEAR,
      encryptionKey: props.kmsKey,
      removalPolicy: props.retainData === false ? cdk.RemovalPolicy.DESTROY : cdk.RemovalPolicy.RETAIN,
    });

    this.stateMachine = new sfn.StateMachine(this, 'BreakGlassSaga', {
      stateMachineType: sfn.StateMachineType.STANDARD,
      definitionBody: sfn.DefinitionBody.fromString(definitionString),
      definitionSubstitutions: {
        CedarEvaluatorFunctionArn: this.cedarEvaluatorFn.functionArn,
        WitnessDispatcherFunctionArn: this.witnessDispatcherFn.functionArn,
        DndEscalationFunctionArn: this.dndEscalationFn.functionArn,
        LeaseMinterFunctionArn: this.leaseMinterFn.functionArn,
        RevocationSchedulerFunctionArn: this.revocationSchedulerFn.functionArn,
        ReplayDiffFunctionArn: this.replayDiffFn.functionArn,
      },
      tracingEnabled: true,
      logs: {
        destination: logGroup,
        level: sfn.LogLevel.ALL,
        includeExecutionData: false,
      },
    });

    for (const fn of [
      this.cedarEvaluatorFn,
      this.witnessDispatcherFn,
      this.dndEscalationFn,
      this.leaseMinterFn,
      this.revocationSchedulerFn,
      this.replayDiffFn,
    ]) {
      fn.grantInvoke(this.stateMachine);
    }

    // Scoped task-token callback permission strictly for this state machine
    this.stateMachine.grantTaskResponse(this.witnessCallbackFn);
  }
}
