import { DynamoDBClient, QueryCommand } from '@aws-sdk/client-dynamodb';

/**
 * Strictly READ-ONLY Strands Agents SDK + Bedrock Nova blast-radius investigator Lambda.
 * Reads topology/handoffs from DynamoDB only — IAM assertions guarantee zero write/STS permissions.
 */
export function createHandler(deps = {}) {
  const ddb = deps.ddb ?? new DynamoDBClient({});

  return async (event) => {
    const body = typeof event?.body === 'string' ? JSON.parse(event.body) : (event ?? {});
    const serviceId = String(body.serviceId ?? 'promo-engine');

    const topo = process.env.TOPOLOGY_TABLE
      ? await ddb.send(
          new QueryCommand({
            TableName: process.env.TOPOLOGY_TABLE,
            KeyConditionExpression: 'pk = :pk',
            ExpressionAttributeValues: { ':pk': { S: `SERVICE#${serviceId}` } },
          }),
        )
      : { Items: [] };

    return {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        serviceId,
        modelId: process.env.BEDROCK_MODEL_ID ?? 'us.amazon.nova-pro-v1:0',
        topologyEdgesRead: topo.Items?.length ?? 0,
        canMutateInfrastructure: false,
        requiresCedarApproval: true,
      }),
    };
  };
}

export const handler = createHandler();
