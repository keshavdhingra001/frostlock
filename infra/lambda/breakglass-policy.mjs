/**
 * FROSTLOCK break-glass IAM policy builders (shared by the lease-minter Lambda and scripts/watch-expiry.mjs).
 *
 * Why this exists: STS sessions live for at least 900 seconds, but a FROSTLOCK lease may be 60 seconds.
 * So the STS session is minted with an inline *session policy* that
 *   1. Allows ONLY the leased action(s) on the leased resource(s), only for sessions tagged frostlock:breakglass=true
 *   2. Denies EVERYTHING once aws:CurrentTime passes the lease expiry
 * IAM evaluates that Deny on every API call, so the credentials die at the exact second of expiry,
 * even though the STS token itself is still "valid" for another ~14 minutes.
 *
 * Revocation before expiry uses the standard AWS "revoke active sessions" pattern: an inline role policy that
 * Denies * for every session whose aws:TokenIssueTime is older than the revocation instant.
 */

export const BREAKGLASS_TAG_KEY = 'frostlock:breakglass';
export const REVOKE_POLICY_NAME = 'FrostlockRevokeActiveSessions';
export const STS_MIN_DURATION_SECONDS = 900;

/** IAM date conditions compare at second precision; drop milliseconds and round UP so we never cut a lease short. */
export function toIamDate(ms) {
  return new Date(Math.ceil(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Map a Frostlock lease action to concrete AWS IAM actions/resources.
 * The demo target is a real DynamoDB table so `dynamodb:DescribeTable` is a cheap, read-only,
 * deniable call that we can hammer every 500ms on camera.
 */
export function awsScopeForLease({ action, targetTableArn, logGroupArnPrefix }) {
  const resources = [];
  if (targetTableArn) resources.push(targetTableArn);
  switch (action) {
    case 'ReadDiagnostics':
      return {
        actions: ['dynamodb:DescribeTable', 'logs:FilterLogEvents'],
        resources: [...resources, ...(logGroupArnPrefix ? [`${logGroupArnPrefix}*`] : [])],
      };
    case 'ShedTraffic':
    case 'ToggleFeatureFlag':
      // Tier-1 allowlisted mitigation: still scoped to the single leased table (e.g. throttle via UpdateTable).
      return { actions: ['dynamodb:DescribeTable', 'dynamodb:UpdateTable'], resources };
    default:
      return { actions: ['dynamodb:DescribeTable'], resources };
  }
}

export function buildLeaseSessionPolicy({ actions, resources, expiresAtMs, leaseId }) {
  if (!Array.isArray(actions) || actions.length === 0) throw new Error('FAIL_CLOSED_NO_LEASED_ACTIONS');
  if (!Array.isArray(resources) || resources.length === 0) throw new Error('FAIL_CLOSED_NO_LEASED_RESOURCES');
  if (actions.some((a) => a === '*' || a.endsWith(':*'))) throw new Error('FAIL_CLOSED_WILDCARD_ACTION');
  if (resources.some((r) => r === '*')) throw new Error('FAIL_CLOSED_WILDCARD_RESOURCE');
  const expiry = toIamDate(expiresAtMs);
  const sidSuffix = String(leaseId ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
  return {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: `FrostlockLeaseAllow${sidSuffix}`,
        Effect: 'Allow',
        Action: actions,
        Resource: resources,
        Condition: {
          StringEquals: { [`aws:PrincipalTag/${BREAKGLASS_TAG_KEY}`]: 'true' },
          DateLessThan: { 'aws:CurrentTime': expiry },
        },
      },
      {
        Sid: 'FrostlockLeaseHardExpiry',
        Effect: 'Deny',
        Action: '*',
        Resource: '*',
        // GreaterThanEquals: denied from 00:00.000 whether IAM compares at second or millisecond precision.
        Condition: { DateGreaterThanEquals: { 'aws:CurrentTime': expiry } },
      },
    ],
  };
}

/** Standard IAM "revoke active sessions": deny every session issued before `revokedAtMs`. */
export function buildRevokeOlderSessionsPolicy(revokedAtMs) {
  return {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'FrostlockKillSwitchRevokeOlderSessions',
        Effect: 'Deny',
        Action: '*',
        Resource: '*',
        Condition: { DateLessThan: { 'aws:TokenIssueTime': toIamDate(revokedAtMs) } },
      },
    ],
  };
}

export function roleNameFromArn(roleArn) {
  const m = String(roleArn ?? '').match(/:role\/(?:.*\/)?([^/]+)$/);
  return m ? m[1] : undefined;
}
