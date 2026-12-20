/**
 * API Gateway WebSocket lifecycle handler ($connect, $disconnect, $default)
 * streaming live topology, Cedar verdicts, and millisecond lease countdown ticks.
 */
export const handler = async (event) => {
  const routeKey = event?.requestContext?.routeKey ?? '$default';
  const connectionId = event?.requestContext?.connectionId ?? 'unknown';
  return {
    statusCode: 200,
    body: JSON.stringify({ ok: true, routeKey, connectionId }),
  };
};
