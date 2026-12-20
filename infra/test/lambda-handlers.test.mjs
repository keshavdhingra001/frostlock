import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHandler as createCedarHandler } from '../lambda/cedar-evaluator.mjs';
import { createHandler as createMinterHandler } from '../lambda/lease-minter.mjs';
import { createHandler as createWitnessCallbackHandler } from '../lambda/witness-callback.mjs';
import { createHandler as createSchedulerHandler } from '../lambda/revocation-scheduler.mjs';
import { createHandler as createRevokeHandler } from '../lambda/revoke-lease.mjs';

describe('Real AWS SDK v3 & Cedar WASM Lambda Handler Execution', () => {
  it('cedar-evaluator Lambda runs real cedar-wasm and logs audit digest to DynamoDB', async () => {
    const calls = [];
    process.env.AUDIT_TABLE = 'FrostlockAudit';
    const fn = createCedarHandler({
      ddb: { send: async (cmd) => { calls.push(cmd); return {}; } },
    });

    const denied = await fn({
      principal: 'Frostlock::Agent::"strands-sre-01"',
      action: 'Frostlock::Action::"DeployRelease"',
      resource: 'Frostlock::Service::"checkout-ledger"',
      context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
      entities: [
        { uid: { type: 'Frostlock::Agent', id: 'strands-sre-01' }, attrs: { model: 'nova', readOnlyAttested: true, maxTier: 0 }, parents: [] },
        {
          uid: { type: 'Frostlock::Service', id: 'checkout-ledger' },
          attrs: {
            tier: 'tier-0-critical', frozen: true, ownerId: 'maya', ownerOnVacation: true,
            ownerDndActive: true, blastRadius: 'CRITICAL', sharedWithFrozen: false, allowlistedMitigations: ['ReadDiagnostics'],
          },
          parents: [],
        },
      ],
    });
    assert.equal(denied.decision, 'DENY');
    assert.equal(denied.engine, 'cedar-wasm-lambda');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].input.TableName, 'FrostlockAudit');
  });

  it('lease-minter Lambda invokes STS AssumeRole with frostlock:breakglass=true & DynamoDB ConditionExpression', async () => {
    const stsCalls = [];
    const ddbCalls = [];
    process.env.BREAKGLASS_ROLE_ARN = 'arn:aws:iam::111122223333:role/FrostlockBreakGlass';
    process.env.BREAKGLASS_TARGET_TABLE_ARN = 'arn:aws:dynamodb:us-west-2:111122223333:table/frostlock-breakglass-target';
    process.env.LEASES_TABLE = 'FrostlockLeases';
    process.env.AUDIT_TABLE = 'FrostlockAudit';

    const fn = createMinterHandler({
      sts: {
        send: async (cmd) => {
          stsCalls.push(cmd);
          return { Credentials: { AccessKeyId: 'ASIAFROSTLOCKTEST', Expiration: new Date(Date.now() + 900_000) } };
        },
      },
      ddb: {
        send: async (cmd) => {
          ddbCalls.push(cmd);
          return {};
        },
      },
    });

    const out = await fn({
      requesterId: 'alice',
      targetServiceId: 'promo-engine',
      action: 'ShedTraffic',
      tier: 1,
      ttlSeconds: 60,
    });

    assert.equal(stsCalls.length, 1);
    assert.ok(stsCalls[0].input.Tags.some((t) => t.Key === 'frostlock:breakglass' && t.Value === 'true'));
    assert.equal(ddbCalls.length, 2);
    assert.equal(ddbCalls[0].input.ConditionExpression, 'attribute_not_exists(leaseId)');
    assert.equal(out.stsCredentialsIssued, true);
  });

  it('witness-callback Lambda blocks self-approval, verifies exact phrase, and calls SFN SendTaskSuccess', async () => {
    const sfnCalls = [];
    process.env.LEASES_TABLE = 'FrostlockLeases';
    const pendingItem = {
      requesterId: { S: 'alice' },
      expectedConsentPhrase: { S: 'I WITNESS ShedTraffic ON promo-engine FOR INC-1' },
      taskToken: { S: 'tok-abc' },
      requiredWitnesses: { N: '1' },
      witnessesJson: { S: '[]' },
    };
    const fn = createWitnessCallbackHandler({
      ddb: {
        send: async (cmd) => (cmd.constructor.name === 'GetItemCommand' ? { Item: pendingItem } : {}),
      },
      sfn: {
        send: async (cmd) => {
          sfnCalls.push(cmd);
          return {};
        },
      },
    });

    // Self-approval blocked
    const selfRes = await fn({
      pathParameters: { executionId: 'exec-1' },
      body: JSON.stringify({ witnessId: 'alice', consentPhrase: 'I WITNESS ShedTraffic ON promo-engine FOR INC-1' }),
    });
    assert.equal(selfRes.statusCode, 403);
    assert.equal(sfnCalls.length, 0);

    // Distinct peer with exact phrase resumes Step Functions waitForTaskToken
    const okRes = await fn({
      pathParameters: { executionId: 'exec-1' },
      body: JSON.stringify({ witnessId: 'devon', consentPhrase: 'I WITNESS ShedTraffic ON promo-engine FOR INC-1' }),
    });
    assert.equal(okRes.statusCode, 200);
    assert.equal(sfnCalls.length, 1);
    assert.equal(sfnCalls[0].input.taskToken, 'tok-abc');
  });

  it('revocation-scheduler & revoke-lease Lambdas schedule exact EventBridge trigger and atomically expire lease', async () => {
    const schedCalls = [];
    process.env.REVOKE_LEASE_FN_ARN = 'arn:aws:lambda:us-west-2:111122223333:function:RevokeLeaseFn';
    process.env.SCHEDULER_ROLE_ARN = 'arn:aws:iam::111122223333:role/SchedulerRole';
    const schedFn = createSchedulerHandler({
      scheduler: { send: async (cmd) => { schedCalls.push(cmd); return {}; } },
    });
    const scheduled = await schedFn({
      lease: { leaseId: 'lease-99', targetServiceId: 'promo-engine', expiresAtIso: '2026-12-24T12:00:00.000Z' },
    });
    assert.equal(scheduled.scheduled, true);
    assert.equal(schedCalls[0].input.ScheduleExpression, 'at(2026-12-24T12:00:00)');
    assert.equal(schedCalls[0].input.ActionAfterCompletion, 'DELETE');

    const ddbCalls = [];
    process.env.LEASES_TABLE = 'FrostlockLeases';
    process.env.AUDIT_TABLE = 'FrostlockAudit';
    const revokeFn = createRevokeHandler({
      ddb: { send: async (cmd) => { ddbCalls.push(cmd); return {}; } },
    });
    const revoked = await revokeFn({ leaseId: 'lease-99', reason: 'TTL_EXPIRED' });
    assert.equal(revoked.status, 'EXPIRED');
    assert.equal(ddbCalls.length, 2);
    assert.equal(ddbCalls[0].input.ConditionExpression, 'attribute_exists(leaseId)');
  });

  it('self-contained infra/lambda-bundle packages Cedar WASM + policies and runs cedar-evaluator cold-start cleanly', async () => {
    const infraDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const bundleDir = path.join(infraDir, 'lambda-bundle');

    assert.equal(fs.existsSync(path.join(bundleDir, 'policies', 'schema.cedarschema')), true, 'Missing bundled schema.cedarschema');
    assert.equal(fs.existsSync(path.join(bundleDir, 'policies', 'freeze-core.cedar')), true, 'Missing bundled freeze-core.cedar');
    assert.equal(fs.existsSync(path.join(bundleDir, 'policies', 'agent-bounds.cedar')), true, 'Missing bundled agent-bounds.cedar');
    assert.equal(fs.existsSync(path.join(bundleDir, 'policies', 'breakglass-leases.cedar')), true, 'Missing bundled breakglass-leases.cedar');
    assert.equal(
      fs.existsSync(path.join(bundleDir, 'node_modules', '@cedar-policy', 'cedar-wasm', 'nodejs', 'cedar_wasm.js')),
      true,
      'Missing bundled @cedar-policy/cedar-wasm',
    );

    const prevPoliciesEnv = process.env.FROSTLOCK_POLICIES_DIR;
    const prevAuditEnv = process.env.AUDIT_TABLE;
    delete process.env.FROSTLOCK_POLICIES_DIR;
    delete process.env.AUDIT_TABLE;
    try {
      const mod = await import(pathToFileURL(path.join(bundleDir, 'cedar-evaluator.mjs')).href);
      const bundledFn = mod.createHandler({ ddb: { send: async () => ({}) } });
      const res = await bundledFn({
        principal: 'Frostlock::Agent::"strands-sre-01"',
        action: 'Frostlock::Action::"FlushCache"',
        resource: 'Frostlock::Service::"cart-redis"',
        context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
        entities: [
          { uid: { type: 'Frostlock::Agent', id: 'strands-sre-01' }, attrs: { model: 'nova', readOnlyAttested: true, maxTier: 0 }, parents: [] },
          {
            uid: { type: 'Frostlock::Service', id: 'cart-redis' },
            attrs: {
              tier: 'tier-0-critical', frozen: true, ownerId: 'maya', ownerOnVacation: true,
              ownerDndActive: true, blastRadius: 'CRITICAL', sharedWithFrozen: true, allowlistedMitigations: ['ReadDiagnostics'],
            },
            parents: [],
          },
        ],
      });
      assert.equal(res.decision, 'DENY');
      assert.ok(res.determiningPolicies.includes('forbid-agent-all-mutations-and-governance'));
    } finally {
      if (prevPoliciesEnv !== undefined) process.env.FROSTLOCK_POLICIES_DIR = prevPoliciesEnv;
      if (prevAuditEnv !== undefined) process.env.AUDIT_TABLE = prevAuditEnv;
    }
  });
});
