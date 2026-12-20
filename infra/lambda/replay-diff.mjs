import crypto from 'node:crypto';
import { DynamoDBClient, PutItemCommand, QueryCommand } from '@aws-sdk/client-dynamodb';

/**
 * Return-from-Vacation Replay Diff Lambda (serves both Step Functions recording & GET /api/replay-diff/{ownerId}).
 */
export function createHandler(deps = {}) {
  const ddb = deps.ddb ?? new DynamoDBClient({});

  return async (event) => {
    const ownerId = event?.pathParameters?.ownerId;
    if (ownerId) {
      const handoffs = process.env.HANDOFFS_TABLE
        ? await ddb.send(
            new QueryCommand({
              TableName: process.env.HANDOFFS_TABLE,
              KeyConditionExpression: 'ownerId = :o',
              ExpressionAttributeValues: { ':o': { S: ownerId } },
            }),
          )
        : { Items: [] };
      const ledger = process.env.AUDIT_TABLE
        ? await ddb.send(
            new QueryCommand({
              TableName: process.env.AUDIT_TABLE,
              KeyConditionExpression: 'ledgerPartition = :p',
              ExpressionAttributeValues: { ':p': { S: 'LEASES' } },
              Limit: 50,
            }),
          )
        : { Items: [] };
      return {
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ownerId,
          handoffsCount: handoffs.Items?.length ?? 0,
          auditEventsCount: ledger.Items?.length ?? 0,
          generatedAtIso: new Date().toISOString(),
        }),
      };
    }

    const lease = event?.lease ?? {};
    const recordedAtIso = new Date().toISOString();
    const entryHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ leaseId: lease.leaseId, targetServiceId: lease.targetServiceId, recordedAtIso }))
      .digest('hex');

    if (process.env.AUDIT_TABLE) {
      await ddb.send(
        new PutItemCommand({
          TableName: process.env.AUDIT_TABLE,
          Item: {
            ledgerPartition: { S: 'REPLAY_DIFF' },
            seq: { N: String(Date.now()) },
            leaseId: { S: String(lease.leaseId ?? 'unknown') },
            targetServiceId: { S: String(lease.targetServiceId ?? 'unknown') },
            entryHash: { S: entryHash },
            recordedAtIso: { S: recordedAtIso },
          },
        }),
      );
    }

    return { recorded: true, entryHash, recordedAtIso };
  };
}

export const handler = createHandler();
