import { CreateScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';

/**
 * Production EventBridge Scheduler Lambda creating a one-shot exact-timestamp revocation trigger
 * targeting `REVOKE_LEASE_FN_ARN` with `ActionAfterCompletion: DELETE`.
 */
export function createHandler(deps = {}) {
  const scheduler = deps.scheduler ?? new SchedulerClient({});

  return async (event) => {
    const lease = event?.lease ?? event ?? {};
    const targetArn = process.env.REVOKE_LEASE_FN_ARN;
    const roleArn = process.env.SCHEDULER_ROLE_ARN;
    if (!lease.leaseId || !lease.expiresAtIso || !targetArn || !roleArn) {
      throw new Error('FAIL_CLOSED_MISSING_REVOCATION_SCHEDULE_CONFIG');
    }

    const scheduleName = `revoke-${lease.leaseId}`.slice(0, 64);
    const scheduleExpression = `at(${String(lease.expiresAtIso).replace(/\.\d{3}Z$/, '')})`;

    await scheduler.send(
      new CreateScheduleCommand({
        GroupName: 'frostlock-revocations',
        Name: scheduleName,
        ScheduleExpression: scheduleExpression,
        ScheduleExpressionTimezone: 'UTC',
        FlexibleTimeWindow: { Mode: 'OFF' },
        ActionAfterCompletion: 'DELETE',
        Target: {
          Arn: targetArn,
          RoleArn: roleArn,
          Input: JSON.stringify({
            leaseId: lease.leaseId,
            targetServiceId: lease.targetServiceId,
            reason: 'TTL_EXPIRED',
          }),
        },
      }),
    );

    return {
      scheduled: true,
      scheduleGroup: 'frostlock-revocations',
      scheduleName,
      scheduleExpression,
      targetArn,
    };
  };
}

export const handler = createHandler();
