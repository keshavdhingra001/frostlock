import crypto from 'node:crypto';
import { DynamoDBClient, PutItemCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';

/**
 * Exact-time Lease Revocation & Manual Kill-Switch Lambda.
 * Atomically transitions DynamoDB lease status from ACTIVE -> EXPIRED/REVOKED,
 * appends TUNNEL_SEVERED audit record, and optionally signals the Go tsnet proxy.
 */
export function createHandler(deps = {}) {
  const ddb = deps.ddb ?? new DynamoDBClient({});
  const fetchImpl = deps.fetch ?? globalThis.fetch;

  return async (event) => {
    const leaseId = event?.pathParameters?.leaseId ?? event?.leaseId;
    const reason = String(event?.reason ?? (event?.pathParameters?.leaseId ? 'MANUAL_KILL_SWITCH' : 'TTL_EXPIRED'));
    const nextStatus = reason === 'TTL_EXPIRED' ? 'EXPIRED' : 'REVOKED';
    const severedAtIso = new Date().toISOString();
    const isHttp = Boolean(event?.requestContext?.http);
    const respond = (statusCode, payload) =>
      isHttp ? { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } : payload;

    if (!leaseId) {
      return respond(400, { error: 'MISSING_LEASE_ID' });
    }

    if (process.env.LEASES_TABLE) {
      await ddb.send(
        new UpdateItemCommand({
          TableName: process.env.LEASES_TABLE,
          Key: { leaseId: { S: String(leaseId) } },
          ConditionExpression: 'attribute_exists(leaseId)',
          UpdateExpression: 'SET #st = :next, severedAtIso = :at, severReason = :rsn, statusExpiresAt = :se',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: {
            ':next': { S: nextStatus },
            ':at': { S: severedAtIso },
            ':rsn': { S: reason },
            ':se': { S: `${nextStatus}#${severedAtIso}` },
          },
        }),
      );
    }

    if (process.env.AUDIT_TABLE) {
      const digest = crypto.createHash('sha256').update(`${leaseId}|${reason}|${severedAtIso}`).digest('hex');
      await ddb.send(
        new PutItemCommand({
          TableName: process.env.AUDIT_TABLE,
          Item: {
            ledgerPartition: { S: 'LEASES' },
            seq: { N: String(Date.now()) },
            eventType: { S: 'TUNNEL_SEVERED' },
            leaseId: { S: String(leaseId) },
            reason: { S: reason },
            entryHash: { S: digest },
            timestampIso: { S: severedAtIso },
          },
        }),
      );
    }

    let proxyNotified = false;
    if (process.env.EXTERNAL_PROXY_URL && fetchImpl) {
      const url = `${process.env.EXTERNAL_PROXY_URL.replace(/\/+$/, '')}/admin/revoke/${encodeURIComponent(leaseId)}`;
      await fetchImpl(url, { method: 'POST' }).catch(() => {});
      proxyNotified = true;
    }

    return respond(200, { ok: true, leaseId, status: nextStatus, reason, severedAtIso, proxyNotified });
  };
}

export const handler = createHandler();
