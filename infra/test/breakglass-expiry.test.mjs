import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  REVOKE_POLICY_NAME,
  awsScopeForLease,
  buildLeaseSessionPolicy,
  buildRevokeOlderSessionsPolicy,
  roleNameFromArn,
  toIamDate,
} from '../lambda/breakglass-policy.mjs';
import { createHandler as createMinterHandler } from '../lambda/lease-minter.mjs';
import { createHandler as createRevokeHandler } from '../lambda/revoke-lease.mjs';

const TABLE = 'arn:aws:dynamodb:us-east-1:111122223333:table/frostlock-breakglass-target';

/** Minimal IAM evaluator for the statement shapes we emit (explicit Deny > Allow > implicit deny). */
function evaluate(policy, { action, resource, nowMs, tags = {}, tokenIssuedMs = 0 }) {
  const matchesWildcard = (pattern, value) =>
    new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(value);
  const condOk = (cond = {}) =>
    Object.entries(cond).every(([op, kv]) =>
      Object.entries(kv).every(([key, expected]) => {
        if (key === 'aws:CurrentTime' || key === 'aws:TokenIssueTime') {
          const actual = key === 'aws:CurrentTime' ? nowMs : tokenIssuedMs;
          const exp = Date.parse(expected);
          if (op === 'DateLessThan') return actual < exp;
          if (op === 'DateGreaterThan') return actual > exp;
          if (op === 'DateGreaterThanEquals') return actual >= exp;
        }
        if (op === 'StringEquals' && key.startsWith('aws:PrincipalTag/')) return tags[key.slice(17)] === expected;
        throw new Error(`unsupported ${op} ${key}`);
      }),
    );
  let allowed = false;
  for (const s of policy.Statement) {
    const actions = [].concat(s.Action);
    const resources = [].concat(s.Resource);
    if (!actions.some((a) => matchesWildcard(a, action))) continue;
    if (!resources.some((r) => matchesWildcard(r, resource))) continue;
    if (!condOk(s.Condition)) continue;
    if (s.Effect === 'Deny') return 'DENIED';
    allowed = true;
  }
  return allowed ? 'ALLOWED' : 'DENIED';
}

describe('Real expiring break-glass credentials (session policy + revoke)', () => {
  const expiresAtMs = Date.parse('2026-12-24T23:59:00Z');
  const policy = buildLeaseSessionPolicy({
    actions: ['dynamodb:DescribeTable'],
    resources: [TABLE],
    expiresAtMs,
    leaseId: 'lease-abc',
  });
  const tags = { 'frostlock:breakglass': 'true' };

  it('formats IAM dates at second precision, rounding up so a lease is never cut short', () => {
    assert.equal(toIamDate(Date.parse('2026-12-24T23:59:00.000Z')), '2026-12-24T23:59:00Z');
    assert.equal(toIamDate(Date.parse('2026-12-24T23:59:00.200Z')), '2026-12-24T23:59:01Z');
  });

  it('allows ONLY the leased action on the leased resource before expiry', () => {
    const now = expiresAtMs - 30_000;
    assert.equal(evaluate(policy, { action: 'dynamodb:DescribeTable', resource: TABLE, nowMs: now, tags }), 'ALLOWED');
    assert.equal(evaluate(policy, { action: 'dynamodb:DeleteTable', resource: TABLE, nowMs: now, tags }), 'DENIED');
    assert.equal(
      evaluate(policy, { action: 'dynamodb:DescribeTable', resource: `${TABLE}-other`, nowMs: now, tags }),
      'DENIED',
    );
    assert.equal(evaluate(policy, { action: 'dynamodb:DescribeTable', resource: TABLE, nowMs: now, tags: {} }), 'DENIED');
  });

  it('flips to DENIED for everything the second after expiry (STS token still valid for 15 min)', () => {
    assert.equal(
      evaluate(policy, { action: 'dynamodb:DescribeTable', resource: TABLE, nowMs: expiresAtMs - 1, tags }),
      'ALLOWED',
    );
    assert.equal(
      evaluate(policy, { action: 'dynamodb:DescribeTable', resource: TABLE, nowMs: expiresAtMs + 1000, tags }),
      'DENIED',
    );
    const deny = policy.Statement.find((s) => s.Effect === 'Deny');
    assert.equal(deny.Action, '*');
    assert.equal(deny.Resource, '*');
    assert.equal(deny.Condition.DateGreaterThanEquals['aws:CurrentTime'], '2026-12-24T23:59:00Z');
    assert.equal(
      evaluate(policy, { action: 'dynamodb:DescribeTable', resource: TABLE, nowMs: expiresAtMs, tags }),
      'DENIED',
      'denied from exactly 00:00.000',
    );
  });

  it('refuses wildcard or empty scopes (fail closed)', () => {
    assert.throws(() => buildLeaseSessionPolicy({ actions: ['*'], resources: [TABLE], expiresAtMs }), /WILDCARD_ACTION/);
    assert.throws(() => buildLeaseSessionPolicy({ actions: ['dynamodb:*'], resources: [TABLE], expiresAtMs }), /WILDCARD/);
    assert.throws(() => buildLeaseSessionPolicy({ actions: ['dynamodb:DescribeTable'], resources: ['*'], expiresAtMs }), /WILDCARD_RESOURCE/);
    assert.throws(() => buildLeaseSessionPolicy({ actions: ['dynamodb:DescribeTable'], resources: [], expiresAtMs }), /NO_LEASED_RESOURCES/);
    assert.deepEqual(awsScopeForLease({ action: 'ReadDiagnostics', targetTableArn: TABLE }).actions, [
      'dynamodb:DescribeTable',
      'logs:FilterLogEvents',
    ]);
  });

  it('revoke policy denies sessions issued before the kill switch, not new ones', () => {
    const revokedAt = Date.parse('2026-12-24T23:58:30Z');
    const rp = buildRevokeOlderSessionsPolicy(revokedAt);
    const base = { action: 'dynamodb:DescribeTable', resource: TABLE, nowMs: revokedAt + 5000, tags };
    assert.equal(evaluate(rp, { ...base, tokenIssuedMs: revokedAt - 10_000 }), 'DENIED');
    // The revoke policy only contains a Deny; a newer session is not denied by it (role policy still grants access).
    assert.equal(evaluate({ Statement: [...rp.Statement, ...policy.Statement] }, { ...base, tokenIssuedMs: revokedAt + 2000 }), 'ALLOWED');
    assert.equal(roleNameFromArn('arn:aws:iam::111122223333:role/path/FrostlockBreakGlass'), 'FrostlockBreakGlass');
  });

  it('lease-minter sends the session policy, 900s minimum STS duration, and second-aligned expiry', async () => {
    process.env.BREAKGLASS_ROLE_ARN = 'arn:aws:iam::111122223333:role/FrostlockBreakGlass';
    process.env.BREAKGLASS_TARGET_TABLE_ARN = TABLE;
    delete process.env.LEASES_TABLE;
    delete process.env.AUDIT_TABLE;
    const stsCalls = [];
    const fn = createMinterHandler({
      sts: { send: async (cmd) => (stsCalls.push(cmd), { Credentials: { AccessKeyId: 'ASIA' } }) },
      ddb: { send: async () => ({}) },
    });
    const out = await fn({ requesterId: 'devon', targetServiceId: 'promo-engine', action: 'ReadDiagnostics', ttlSeconds: 60 });
    const input = stsCalls[0].input;
    assert.equal(input.DurationSeconds, 900);
    const sent = JSON.parse(input.Policy);
    assert.ok(sent.Statement.some((s) => s.Effect === 'Deny' && s.Condition.DateGreaterThanEquals['aws:CurrentTime']));
    assert.ok(sent.Statement[0].Resource.includes(TABLE));
    assert.equal(Date.parse(out.expiresAtIso) % 1000, 0);
    assert.ok(input.Tags.some((t) => t.Key === 'frostlock:breakglass' && t.Value === 'true'));
  });

  it('manual kill switch writes the revoke-older-sessions inline policy onto the break-glass role', async () => {
    process.env.BREAKGLASS_ROLE_ARN = 'arn:aws:iam::111122223333:role/FrostlockBreakGlass';
    delete process.env.LEASES_TABLE;
    delete process.env.AUDIT_TABLE;
    const iamCalls = [];
    const fn = createRevokeHandler({
      ddb: { send: async () => ({}) },
      iam: { send: async (cmd) => (iamCalls.push(cmd), {}) },
    });
    const res = await fn({ leaseId: 'lease-1', reason: 'MANUAL_KILL_SWITCH' });
    assert.equal(res.status, 'REVOKED');
    assert.equal(res.activeSessionsRevoked, true);
    assert.equal(iamCalls[0].input.RoleName, 'FrostlockBreakGlass');
    assert.equal(iamCalls[0].input.PolicyName, REVOKE_POLICY_NAME);
    assert.match(iamCalls[0].input.PolicyDocument, /aws:TokenIssueTime/);

    const ttl = await fn({ leaseId: 'lease-2', reason: 'TTL_EXPIRED' });
    assert.equal(ttl.activeSessionsRevoked, false, 'natural expiry relies on the session-policy Deny, no IAM write');
    assert.equal(iamCalls.length, 1);
  });
});
