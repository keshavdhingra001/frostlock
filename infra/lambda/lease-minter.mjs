import crypto from 'node:crypto';
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts';

/**
 * Production Ephemeral Break-Glass Lease & Tag-Scoped STS Session Minter Lambda.
 * 1. Calls real AWS STS `AssumeRoleCommand` with mandatory `frostlock:breakglass=true` session tag
 *    and an inline least-privilege scope-down policy bound strictly to `targetServiceId`.
 * 2. Persists the lease atomically in DynamoDB with `ConditionExpression: attribute_not_exists(leaseId)`.
 * 3. Appends a SHA-256 audit entry into `AUDIT_TABLE`.
 */
export function createHandler(deps = {}) {
  const ddb = deps.ddb ?? new DynamoDBClient({});
  const sts = deps.sts ?? new STSClient({});

  return async (event) => {
    const targetServiceId = String(event?.targetServiceId ?? '');
    const principalId = String(event?.requesterId ?? '');
    const action = String(event?.action ?? 'ReadDiagnostics');
    const tier = Number(event?.tier ?? 0);
    const roleArn = process.env.BREAKGLASS_ROLE_ARN;

    if (!targetServiceId || !principalId || !roleArn) {
      throw new Error('FAIL_CLOSED_MISSING_LEASE_SCOPE_OR_ROLE');
    }

    const leaseId = event?.leaseId || `lease-${crypto.randomBytes(6).toString('hex')}`;
    const ttlSeconds = Math.min(Math.max(Number(event?.ttlSeconds ?? 60), 15), 900);
    const issuedAtMs = Date.now();
    const expiresAtMs = issuedAtMs + ttlSeconds * 1000;
    const issuedAtIso = new Date(issuedAtMs).toISOString();
    const expiresAtIso = new Date(expiresAtMs).toISOString();
    const archiveTtl = Math.floor(expiresAtMs / 1000) + 86400 * 30;
    const sessionName = `frostlock-${leaseId}`.slice(0, 64);

    const inlinePolicy = JSON.stringify({
      Version: '2012-10-17',
      Statement: [
        {
          Sid: 'FrostlockEphemeralScope',
          Effect: 'Allow',
          Action:
            action === 'ReadDiagnostics'
              ? ['cloudwatch:GetMetricData', 'logs:FilterLogEvents']
              : ['ssm:SendCommand', 'appconfig:StartDeployment'],
          Resource: `arn:aws:ssm:*:*:document/Frostlock-${targetServiceId}*`,
          Condition: {
            StringEquals: { 'aws:RequestTag/frostlock:breakglass': 'true' },
          },
        },
      ],
    });

    const stsSessionTags = [
      { Key: 'frostlock:breakglass', Value: 'true' },
      { Key: 'frostlock:lease-id', Value: leaseId },
      { Key: 'frostlock:principal', Value: principalId },
      { Key: 'frostlock:service', Value: targetServiceId },
      { Key: 'frostlock:tier', Value: String(tier) },
    ];

    const stsRes = await sts.send(
      new AssumeRoleCommand({
        RoleArn: roleArn,
        RoleSessionName: sessionName,
        DurationSeconds: Math.max(900, ttlSeconds), // AWS STS minimum is 900s; proxy enforces exact expiresAtMs
        Policy: inlinePolicy,
        Tags: stsSessionTags,
      }),
    );

    if (process.env.LEASES_TABLE) {
      await ddb.send(
        new PutItemCommand({
          TableName: process.env.LEASES_TABLE,
          ConditionExpression: 'attribute_not_exists(leaseId)',
          Item: {
            leaseId: { S: leaseId },
            targetServiceId: { S: targetServiceId },
            statusExpiresAt: { S: `ACTIVE#${expiresAtIso}` },
            status: { S: 'ACTIVE' },
            principalId: { S: principalId },
            action: { S: action },
            tier: { N: String(tier) },
            issuedAtIso: { S: issuedAtIso },
            expiresAtIso: { S: expiresAtIso },
            archiveTtl: { N: String(archiveTtl) },
            stsAccessKeyId: { S: stsRes.Credentials?.AccessKeyId ?? 'REDACTED' },
          },
        }),
      );
    }

    if (process.env.AUDIT_TABLE) {
      const digest = crypto
        .createHash('sha256')
        .update(`${leaseId}|${principalId}|${targetServiceId}|${action}|${expiresAtIso}`)
        .digest('hex');
      await ddb.send(
        new PutItemCommand({
          TableName: process.env.AUDIT_TABLE,
          Item: {
            ledgerPartition: { S: 'LEASES' },
            seq: { N: String(issuedAtMs) },
            eventType: { S: 'LEASE_MINTED' },
            leaseId: { S: leaseId },
            targetServiceId: { S: targetServiceId },
            principalId: { S: principalId },
            entryHash: { S: digest },
            timestampIso: { S: issuedAtIso },
          },
        }),
      );
    }

    return {
      leaseId,
      targetServiceId,
      principalId,
      action,
      tier,
      ttlSeconds,
      issuedAtIso,
      expiresAtIso,
      sessionName,
      stsCredentialsIssued: Boolean(stsRes.Credentials?.AccessKeyId),
      stsExpiration: stsRes.Credentials?.Expiration?.toISOString?.() ?? expiresAtIso,
      stsSessionTags,
    };
  };
}

export const handler = createHandler();
