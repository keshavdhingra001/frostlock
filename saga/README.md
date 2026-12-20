# FROSTLOCK Dual-Custody Break-Glass Saga

`breakglass-saga.asl.json` is the single canonical Amazon States Language (ASL) definition shared between:

1. **AWS CDK Production Deployment** (`infra/lib/constructs/saga.ts`) — deploys as an AWS Step Functions **Standard Workflow** with real `arn:aws:states:::lambda:invoke.waitForTaskToken` callbacks, KMS-encrypted DynamoDB atomic conditional transitions, and EventBridge Scheduler exact-time revocation.
2. **Local Control Plane Execution Engine** (`control-plane/src/saga-engine.ts`) — executes the exact same state names, `waitForTaskToken` pause/resume lifecycle, exact consent phrase checks, self-approval hard-blocks, and TOCTOU Cedar re-verification locally with zero cloud credentials.

## Tiers

- **Tier 0 (`ReadDiagnostics`)**: Auto-approved, immutable audit entry, read-only scoped lease + TTL.
- **Tier 1 (`ShedTraffic`, `ToggleFeatureFlag`)**: Requires `dryRunVerified == true`, 1 distinct on-duty peer witness signature, exact consent phrase match, and TOCTOU Cedar re-verification.
- **Tier 2 (`BreakHolidayDnd`)**: Last-resort escalation breaking an offline owner's Holiday DND. Requires `SEV-1` ticket severity, `dryRunVerified == true`, **2 distinct on-duty peer witnesses**, exact DND consent phrase, and cryptographic ledger recording.
