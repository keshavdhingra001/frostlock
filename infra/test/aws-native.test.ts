import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { FrostlockStack } from '../lib/frostlock-stack';
import { compileAvpPolicySet, resolvePoliciesDir, stripAnnotations } from '../lib/constructs/avp';

type Stmt = Record<string, any>;
const asArray = (v: unknown) => (Array.isArray(v) ? v : [v]);
// IAM verbs that change state. Any Allow on these must be scoped to concrete resources.
// Stateless inference/streaming APIs that create no AWS resource and expose no resource ARN.
const STATELESS_GLOBAL = new Set(['transcribe:StartStreamTranscription', 'transcribe:StartStreamTranscriptionWebSocket', 'polly:SynthesizeSpeech', 'ecr:GetAuthorizationToken']);
const MUTATING = /:(Put|Update|Delete|Create|Send|Start|Stop|Assume|Pass|Tag|Untag|Attach|Detach|Modify|Write|Invoke|Batch(Write)?|Revoke|Set)/;

describe('FROSTLOCK AWS-native hosting, Verified Permissions & expiring break-glass', () => {
  const app = new cdk.App();
  const stack = new FrostlockStack(app, 'AwsNativeTestStack', {
    env: { account: '111122223333', region: 'us-east-1' },
    retainData: false,
  });
  const template = Template.fromStack(stack);
  const json = template.toJSON();
  const resources = Object.entries(json.Resources as Record<string, any>);
  const byType = (t: string) => resources.filter(([, r]) => r.Type === t);

  it('creates a STRICT Verified Permissions policy store whose schema is the converted Frostlock schema', () => {
    const stores = byType('AWS::VerifiedPermissions::PolicyStore');
    assert.equal(stores.length, 1);
    const props = stores[0][1].Properties;
    assert.equal(props.ValidationSettings.Mode, 'STRICT');
    const schema = JSON.parse(props.Schema.CedarJson) as Record<string, any>;
    assert.deepEqual(schema, compileAvpPolicySet().schemaJson as Record<string, any>, 'deployed schema must equal the synth-time conversion');
    const ns = schema.Frostlock;
    for (const e of ['Human', 'Agent', 'Service', 'FreezeWindow', 'Role', 'ServiceGroup']) {
      assert.ok(ns.entityTypes[e], `schema missing entity ${e}`);
    }
    for (const a of ['ReadDiagnostics', 'ShedTraffic', 'BreakHolidayDnd', 'DeployRelease', 'ApproveWitness']) {
      assert.ok(ns.actions[a], `schema missing action ${a}`);
    }
  });

  it('deploys exactly one AVP static policy per Cedar statement in policies/*.cedar, annotations stripped', () => {
    const dir = resolvePoliciesDir();
    const sourceStatements = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.cedar'))
      .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
      .join('\n')
      .split('\n')
      .filter((l) => /^\s*(permit|forbid)\s*\(/.test(l)).length;
    const policies = byType('AWS::VerifiedPermissions::Policy');
    assert.equal(policies.length, sourceStatements);
    assert.ok(policies.length >= 19);
    const descriptions = new Set<string>();
    for (const [id, r] of policies) {
      const st = r.Properties.Definition.Static;
      assert.ok(/^(permit|forbid)\s*\(/.test(st.Statement), `${id} must start with the effect`);
      assert.ok(!/^\s*@/m.test(st.Statement), `${id} still contains an annotation`);
      assert.match(st.Description, /^frostlock:/);
      descriptions.add(st.Description);
      assert.deepEqual(r.Properties.PolicyStoreId, { 'Fn::GetAtt': [stores()[0], 'PolicyStoreId'] });
    }
    assert.equal(descriptions.size, policies.length, 'every policy keeps its unique @id as description');
    function stores() {
      return byType('AWS::VerifiedPermissions::PolicyStore').map(([lid]) => lid);
    }
  });

  it('strips @id annotations and leading comments without touching the policy body', () => {
    const src = '// c\n@id("x")\n@advice("y")\npermit (principal, action, resource)\nwhen { context.a == "@id" };';
    assert.equal(stripAnnotations(src), 'permit (principal, action, resource)\nwhen { context.a == "@id" };');
  });

  it('hosts the control plane on arm64 ECS Fargate (1 task, 0.5 vCPU) behind an ALB + CloudFront with WebSocket-friendly timeouts', () => {
    template.hasResourceProperties('AWS::ECS::TaskDefinition', {
      Cpu: '512',
      Memory: '1024',
      RequiresCompatibilities: ['FARGATE'],
      RuntimePlatform: { CpuArchitecture: 'ARM64', OperatingSystemFamily: 'LINUX' },
    });
    template.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 1, LaunchType: 'FARGATE' });
    template.resourceCountIs('AWS::EC2::NatGateway', 0);
    const lbs = byType('AWS::ElasticLoadBalancingV2::LoadBalancer');
    assert.equal(lbs.length, 1);
    const attrs = lbs[0][1].Properties.LoadBalancerAttributes as Array<{ Key: string; Value: string }>;
    assert.equal(attrs.find((a) => a.Key === 'idle_timeout.timeout_seconds')?.Value, '900');
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      HealthCheckPath: '/api/health',
      Port: 80,
    });
    template.resourceCountIs('AWS::CloudFront::Distribution', 1);
    const env = byType('AWS::ECS::TaskDefinition')[0][1].Properties.ContainerDefinitions[0].Environment as Array<{
      Name: string;
    }>;
    const names = env.map((e) => e.Name);
    for (const n of [
      'FROSTLOCK_AWS_LIVE',
      'FROSTLOCK_BEDROCK',
      'BEDROCK_ENABLED',
      'FROSTLOCK_BEDROCK_MODEL_ID',
      'FROSTLOCK_AVP_POLICY_STORE_ID',
      'FROSTLOCK_AVP_POLICY_MAP',
      'AWS_REGION',
    ]) {
      assert.ok(names.includes(n), `container env missing ${n}`);
    }
    assert.ok(json.Outputs.AppUrl, 'AppUrl output');
  });

  it('gives the task role least-privilege access: Nova-only Bedrock, Polly, Transcribe, AVP IsAuthorized on THIS store', () => {
    const taskPolicy = byType('AWS::IAM::Policy').find(([id]) => id.includes('HostingTaskRole'));
    assert.ok(taskPolicy, 'task role policy');
    const stmts = taskPolicy[1].Properties.PolicyDocument.Statement as Stmt[];
    const find = (action: string) => stmts.find((s) => asArray(s.Action).includes(action));
    const bedrock = find('bedrock:InvokeModel');
    assert.ok(bedrock);
    for (const r of asArray(bedrock.Resource)) {
      assert.match(JSON.stringify(r), /amazon\.nova-/, 'Bedrock access must be limited to Amazon Nova');
    }
    const avp = find('verifiedpermissions:IsAuthorized');
    assert.ok(avp);
    assert.match(JSON.stringify(avp.Resource), /PolicyStore/);
    assert.ok(find('polly:SynthesizeSpeech'));
    assert.ok(find('transcribe:StartStreamTranscription'));
    assert.ok(stmts.some((s) => asArray(s.Action).includes('dynamodb:PutItem')), 'ledger write access');
  });

  it('never Allows a wildcard or service-wide action, and never Allows a mutating action on Resource "*"', () => {
    for (const [id, r] of byType('AWS::IAM::Policy')) {
      for (const s of r.Properties.PolicyDocument.Statement as Stmt[]) {
        if (s.Effect !== 'Allow') continue;
        const actions = asArray(s.Action) as string[];
        for (const a of actions) {
          assert.ok(a !== '*' && !a.endsWith(':*'), `${id} allows wildcard action ${a}`);
        }
        if (asArray(s.Resource).includes('*')) {
          const mutating = actions.filter((a) => MUTATING.test(a) && !a.startsWith('xray:') && !a.startsWith('logs:') && !STATELESS_GLOBAL.has(a));
          assert.deepEqual(mutating, [], `${id} allows mutating ${mutating.join(',')} on "*"`);
        }
      }
    }
  });

  it('BreakGlassRole: tag-gated trust incl. sts:TagSession, and only the demo table is reachable', () => {
    const [, role] = byType('AWS::IAM::Role').find(([id]) => id.includes('BreakGlassExecutionRole'))!;
    const trust = role.Properties.AssumeRolePolicyDocument.Statement[0];
    assert.deepEqual(new Set(asArray(trust.Action)), new Set(['sts:AssumeRole', 'sts:TagSession']));
    assert.equal(trust.Condition.StringEquals['aws:RequestTag/frostlock:breakglass'], 'true');
    assert.equal(role.Properties.MaxSessionDuration, 3600);

    const policy = byType('AWS::IAM::Policy').find(([id]) => id.includes('BreakGlassExecutionRole'))!;
    const tableStmt = (policy[1].Properties.PolicyDocument.Statement as Stmt[]).find((s) =>
      asArray(s.Action).includes('dynamodb:DescribeTable'),
    )!;
    assert.ok(tableStmt);
    assert.match(JSON.stringify(tableStmt.Resource), /BreakGlassTargetTable/);
    assert.ok(json.Outputs.BreakGlassRoleArn && json.Outputs.BreakGlassTargetTableName);
  });

  it('lease minter can only assume the BreakGlassRole; revoke Lambda can only PutRolePolicy on it', () => {
    const minter = byType('AWS::IAM::Policy').find(([id]) => id.includes('LeaseMinterFn'))!;
    const assume = (minter[1].Properties.PolicyDocument.Statement as Stmt[]).find((s) =>
      asArray(s.Action).includes('sts:AssumeRole'),
    )!;
    assert.match(JSON.stringify(assume.Resource), /BreakGlassExecutionRole/);
    const revoke = byType('AWS::IAM::Policy').find(([id]) => id.includes('RevokeLeaseFn'))!;
    const put = (revoke[1].Properties.PolicyDocument.Statement as Stmt[]).find((s) =>
      asArray(s.Action).includes('iam:PutRolePolicy'),
    )!;
    assert.match(JSON.stringify(put.Resource), /BreakGlassExecutionRole/);
    const minterFn = byType('AWS::Lambda::Function').find(([id]) => id.includes('LeaseMinterFn'))!;
    assert.ok(minterFn[1].Properties.Environment.Variables.BREAKGLASS_TARGET_TABLE_ARN);
  });

  it('retainData=false makes teardown a single cdk destroy (no retained tables/keys)', () => {
    for (const [id, r] of resources) {
      if (['AWS::DynamoDB::Table', 'AWS::KMS::Key', 'AWS::Logs::LogGroup'].includes(r.Type)) {
        assert.equal(r.DeletionPolicy, 'Delete', `${id} should be deleted on destroy in demo mode`);
      }
      if (r.Type === 'AWS::DynamoDB::Table') {
        assert.notEqual(r.Properties.DeletionProtectionEnabled, true, `${id} deletion protection blocks teardown`);
      }
    }
  });
});
