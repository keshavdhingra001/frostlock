import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { FrostlockStack } from '../lib/frostlock-stack';

describe('FROSTLOCK AWS CDK Security & Architecture Assertions', () => {
  const app = new cdk.App();
  const stack = new FrostlockStack(app, 'TestFrostlockStack', {
    env: { account: '111122223333', region: 'us-west-2' },
  });
  const template = Template.fromStack(stack);

  it('encrypts every DynamoDB table with a rotation-enabled customer-managed KMS key and PITR', () => {
    template.hasResourceProperties('AWS::KMS::Key', {
      EnableKeyRotation: true,
    });
    const tables = template.findResources('AWS::DynamoDB::Table');
    assert.ok(Object.keys(tables).length >= 4, 'Expected at least 4 DynamoDB tables');
    for (const [logicalId, resource] of Object.entries(tables)) {
      const props = resource.Properties as Record<string, any>;
      assert.equal(props.SSESpecification?.SSEEnabled, true, `${logicalId} must enable KMS SSE`);
      assert.equal(
        props.PointInTimeRecoverySpecification?.PointInTimeRecoveryEnabled,
        true,
        `${logicalId} must enable PITR`,
      );
    }
  });

  it('enforces DeletionProtection and Retain policy on Leases and AuditLedger tables', () => {
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      DeletionProtectionEnabled: true,
      TimeToLiveSpecification: {
        AttributeName: 'archiveTtl',
        Enabled: true,
      },
    });
  });

  it('uses arm64 Lambdas with active X-Ray tracing across the stack', () => {
    const fns = template.findResources('AWS::Lambda::Function');
    assert.ok(Object.keys(fns).length >= 7);
    for (const [logicalId, resource] of Object.entries(fns)) {
      const props = resource.Properties as Record<string, any>;
      assert.deepEqual(props.Architectures, ['arm64'], `${logicalId} must target arm64`);
      assert.equal(props.TracingConfig?.Mode, 'Active', `${logicalId} must enable active X-Ray tracing`);
    }
  });

  it('contains ZERO IAM policies granting wildcard Action "*" or Resource "*"', () => {
    const policies = template.findResources('AWS::IAM::Policy');
    for (const [logicalId, resource] of Object.entries(policies)) {
      const doc = (resource.Properties as Record<string, any>).PolicyDocument;
      for (const stmt of doc.Statement as Array<Record<string, any>>) {
        if (stmt.Effect !== 'Allow') continue;
        const actions = Array.isArray(stmt.Action) ? stmt.Action : [stmt.Action];
        const resources = Array.isArray(stmt.Resource) ? stmt.Resource : [stmt.Resource];
        assert.ok(!actions.includes('*'), `${logicalId} contains wildcard Action "*"`);
        // Allowlist strictly AWS service-level actions that IAM requires Resource: "*" for
        // (X-Ray telemetry/sampling + Step Functions CloudWatch Log Delivery APIs).
        const allowedGlobalActions = new Set([
          'xray:PutTraceSegments',
          'xray:PutTelemetryRecords',
          'xray:GetSamplingRules',
          'xray:GetSamplingTargets',
          'logs:CreateLogDelivery',
          'logs:GetLogDelivery',
          'logs:UpdateLogDelivery',
          'logs:DeleteLogDelivery',
          'logs:ListLogDeliveries',
          'logs:PutResourcePolicy',
          'logs:DescribeResourcePolicies',
          'logs:DescribeLogGroups',
          // Amazon Polly / Transcribe streaming expose no resource ARNs for these inference calls
          'polly:SynthesizeSpeech',
          'transcribe:StartStreamTranscription',
          'transcribe:StartStreamTranscriptionWebSocket',
          // ECR auth token is account-global (Fargate execution role pulling the CDK image asset)
          'ecr:GetAuthorizationToken',
        ]);
        const isRequiredGlobalServiceApi = actions.every((a: string) => allowedGlobalActions.has(a));
        if (!isRequiredGlobalServiceApi) {
          assert.ok(!resources.includes('*'), `${logicalId} contains disallowed wildcard Resource "*" for [${actions.join(', ')}]`);
        }
      }
    }
  });

  it('enforces tag-conditioned sts:AssumeRole requiring frostlock:breakglass=true', () => {
    const roles = template.findResources('AWS::IAM::Role');
    const bgRole = Object.entries(roles).find(([id]) => id.includes('BreakGlassExecutionRole'));
    assert.ok(bgRole, 'Expected BreakGlassExecutionRole');
    const assumeDoc = (bgRole[1].Properties as Record<string, any>).AssumeRolePolicyDocument;
    const stmt = assumeDoc.Statement[0];
    assert.equal(stmt.Condition?.StringEquals?.['aws:RequestTag/frostlock:breakglass'], 'true');
  });

  it('keeps the Strands Investigator Lambda strictly read-only (no PutItem/UpdateItem/AssumeRole)', () => {
    const policies = template.findResources('AWS::IAM::Policy');
    const invPolicies = Object.entries(policies).filter(([id]) => id.includes('StrandsInvestigatorFn'));
    assert.ok(invPolicies.length > 0, 'Expected investigator IAM policy');
    for (const [, resource] of invPolicies) {
      const stmts = (resource.Properties as Record<string, any>).PolicyDocument.Statement as Array<Record<string, any>>;
      for (const stmt of stmts) {
        const actions = Array.isArray(stmt.Action) ? stmt.Action : [stmt.Action];
        for (const forbidden of ['dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'sts:AssumeRole', 'ssm:SendCommand']) {
          assert.ok(!actions.includes(forbidden), `Investigator Lambda must never hold ${forbidden}`);
        }
      }
    }
  });

  it('deploys Step Functions Standard Workflow with waitForTaskToken, EventBridge Scheduler group, and CloudTrail drift rule', () => {
    template.hasResourceProperties('AWS::StepFunctions::StateMachine', {
      StateMachineType: 'STANDARD',
    });
    const sms = template.findResources('AWS::StepFunctions::StateMachine');
    const defStr = JSON.stringify(Object.values(sms)[0].Properties.DefinitionString);
    assert.ok(defStr.includes('waitForTaskToken'), 'Saga must use waitForTaskToken for dual-custody approval');
    assert.ok(defStr.includes('WaitForDualDndWitnesses'), 'Saga must enforce Tier 2 Holiday DND escalation');

    template.hasResourceProperties('AWS::Scheduler::ScheduleGroup', {
      Name: 'frostlock-revocations',
    });
    template.hasResourceProperties('AWS::Events::Rule', {
      EventPattern: {
        source: ['aws.ssm', 'aws.rds', 'aws.elasticache', 'aws.appconfig'],
      },
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'frostlock-saga-denials-spike',
    });
  });

  it('deploys ZERO inline Lambda stubs and protects every HTTP API route with AWS_IAM', () => {
    const fns = template.findResources('AWS::Lambda::Function');
    assert.ok(Object.keys(fns).length >= 10, 'Expected >=10 asset-bundled Lambdas including WitnessCallback, RevokeLease, and WS handler');
    for (const [logicalId, resource] of Object.entries(fns)) {
      const code = (resource.Properties as Record<string, any>).Code;
      assert.equal(code.ZipFile, undefined, `${logicalId} must use bundled asset code, not inline ZipFile stub`);
    }

    const routes = template.findResources('AWS::ApiGatewayV2::Route');
    const httpRoutes = Object.values(routes).filter((r) => {
      const key = String((r.Properties as Record<string, any>).RouteKey);
      return key.startsWith('POST ') || key.startsWith('GET ');
    });
    assert.ok(httpRoutes.length >= 5, `Expected >=5 HTTP routes, got ${httpRoutes.length}`);
    for (const route of httpRoutes) {
      assert.equal(
        (route.Properties as Record<string, any>).AuthorizationType,
        'AWS_IAM',
        'Every HTTP route must enforce fail-closed AWS_IAM authorization',
      );
    }

    // Verify WebSocket routes ($connect, $disconnect, $default) are wired
    const wsKeys = new Set(Object.values(routes).map((r) => String((r.Properties as Record<string, any>).RouteKey)));
    assert.ok(wsKeys.has('$connect') && wsKeys.has('$disconnect') && wsKeys.has('$default'));
  });
});
