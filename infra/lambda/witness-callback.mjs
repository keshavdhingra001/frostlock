import { DynamoDBClient, GetItemCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { SFNClient, SendTaskFailureCommand, SendTaskSuccessCommand } from '@aws-sdk/client-sfn';

/**
 * HTTP API callback Lambda that validates a peer witness attestation and resumes
 * the paused Step Functions `waitForTaskToken` execution via SendTaskSuccess / SendTaskFailure.
 */
export function createHandler(deps = {}) {
  const ddb = deps.ddb ?? new DynamoDBClient({});
  const sfn = deps.sfn ?? new SFNClient({});

  return async (event) => {
    const executionId = event?.pathParameters?.executionId ?? event?.executionId;
    const body = typeof event?.body === 'string' ? JSON.parse(event.body) : (event ?? {});
    const witnessId = String(body.witnessId ?? '');
    const consentPhrase = String(body.consentPhrase ?? '').trim();
    const reject = Boolean(body.reject);

    const respond = (statusCode, payload) => ({
      statusCode,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!executionId || !witnessId) {
      return respond(400, { error: 'MISSING_EXECUTION_OR_WITNESS' });
    }

    const rec = await ddb.send(
      new GetItemCommand({
        TableName: process.env.LEASES_TABLE,
        Key: { leaseId: { S: `pending#${executionId}` } },
      }),
    );
    if (!rec.Item) {
      return respond(404, { error: 'PENDING_SAGA_NOT_FOUND' });
    }

    const requesterId = rec.Item.requesterId?.S ?? '';
    const expectedPhrase = rec.Item.expectedConsentPhrase?.S ?? '';
    const taskToken = rec.Item.taskToken?.S ?? '';
    const requiredWitnesses = Number(rec.Item.requiredWitnesses?.N ?? '1');
    const existingWitnesses = JSON.parse(rec.Item.witnessesJson?.S ?? '[]');

    if (reject) {
      await sfn.send(
        new SendTaskFailureCommand({
          taskToken,
          error: 'WitnessRejected',
          cause: `Witness ${witnessId} explicitly rejected break-glass request`,
        }),
      );
      return respond(200, { ok: true, status: 'REJECTED' });
    }

    if (witnessId === requesterId) {
      return respond(403, { error: 'SELF_APPROVAL_BLOCKED' });
    }
    if (consentPhrase !== expectedPhrase) {
      return respond(403, { error: 'CONSENT_PHRASE_MISMATCH' });
    }
    if (existingWitnesses.includes(witnessId)) {
      return respond(403, { error: 'DUPLICATE_WITNESS' });
    }

    const updatedWitnesses = [...existingWitnesses, witnessId];
    await ddb.send(
      new UpdateItemCommand({
        TableName: process.env.LEASES_TABLE,
        Key: { leaseId: { S: `pending#${executionId}` } },
        UpdateExpression: 'SET witnessesJson = :w',
        ExpressionAttributeValues: { ':w': { S: JSON.stringify(updatedWitnesses) } },
      }),
    );

    if (updatedWitnesses.length >= requiredWitnesses) {
      await sfn.send(
        new SendTaskSuccessCommand({
          taskToken,
          output: JSON.stringify({
            approved: true,
            witnesses: updatedWitnesses,
            consentPhraseMatched: true,
            approvedAtIso: new Date().toISOString(),
          }),
        }),
      );
      return respond(200, { ok: true, resumedSaga: true, witnesses: updatedWitnesses });
    }

    return respond(200, {
      ok: true,
      resumedSaga: false,
      witnesses: updatedWitnesses,
      remaining: requiredWitnesses - updatedWitnesses.length,
    });
  };
}

export const handler = createHandler();
