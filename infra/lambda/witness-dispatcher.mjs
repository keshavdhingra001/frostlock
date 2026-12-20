import crypto from 'node:crypto';
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';

/**
 * Step Functions waitForTaskToken dispatcher for Tier 1 peer witnesses & Tier 2 Holiday DND escalation.
 * Atomically persists taskToken + expected consent phrase in DynamoDB so witness-callback can resume the saga.
 */
export function createHandler(deps = {}) {
  const ddb = deps.ddb ?? new DynamoDBClient({});

  return async (event) => {
    const {
      executionId,
      taskToken,
      requiredWitnesses = 1,
      expectedConsentPhrase,
      requesterId,
      targetServiceId,
      action,
      dryRunDigest,
    } = event ?? {};

    if (!executionId || !taskToken || !expectedConsentPhrase || !requesterId) {
      throw new Error('FAIL_CLOSED_INVALID_WITNESS_DISPATCH_PAYLOAD');
    }

    const dispatchedAtIso = new Date().toISOString();
    const dispatchDigest = crypto
      .createHash('sha256')
      .update(`${executionId}|${requesterId}|${targetServiceId}|${expectedConsentPhrase}|${dryRunDigest ?? ''}`)
      .digest('hex');

    if (process.env.LEASES_TABLE) {
      await ddb.send(
        new PutItemCommand({
          TableName: process.env.LEASES_TABLE,
          ConditionExpression: 'attribute_not_exists(leaseId)',
          Item: {
            leaseId: { S: `pending#${executionId}` },
            targetServiceId: { S: String(targetServiceId ?? 'unknown') },
            statusExpiresAt: { S: `WAITING_FOR_WITNESS#${dispatchedAtIso}` },
            taskToken: { S: String(taskToken) },
            requesterId: { S: String(requesterId) },
            action: { S: String(action ?? '') },
            expectedConsentPhrase: { S: String(expectedConsentPhrase) },
            requiredWitnesses: { N: String(requiredWitnesses) },
            witnessesJson: { S: '[]' },
            dispatchDigest: { S: dispatchDigest },
            archiveTtl: { N: String(Math.floor(Date.now() / 1000) + 3600) },
          },
        }),
      );
    }

    return {
      queued: true,
      executionId,
      requiredWitnesses,
      targetServiceId,
      action,
      dispatchDigest,
      dispatchedAtIso,
    };
  };
}

export const handler = createHandler();
