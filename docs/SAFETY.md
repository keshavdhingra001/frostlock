# FROSTLOCK Safety Invariants

Every invariant below is backed by executable automated tests in `scripts/prove.mjs`:

1. **Fail-Closed Default Deny**: Malformed UIDs, missing context attributes, Cedar schema errors, missing lease tokens, expired tokens, untagged STS sessions, and unknown services all resolve deterministically to `DENY` / HTTP `401` or `403`.
2. **Cedar Forbids Always Override Permits**: No permit rule or AI proposal can bypass `forbid-privilege-escalation`, `forbid-destructive-mutations-in-freeze`, `forbid-agent-all-mutations-and-governance`, or `forbid-non-allowlisted-shed-on-shared-frozen`.
3. **Code & Cedar Decide; AI Only Investigates**: The Python Strands investigator runs strictly read-only graph queries (`canMutateInfrastructure === false`).
4. **Shared Frozen Blast-Zone Protection**: Even services that are shared caches (`cart-redis`) deny destructive flushes and non-allowlisted traffic sheds when `sharedWithFrozen == true`.
5. **Physical Tunnel Severance at T=0**: Ephemeral leases never degrade gracefully into "soft warnings." Active TCP sockets are physically destroyed on TTL expiry or manual kill-switch invocation, and subsequent requests fail with `401 LEASE_EXPIRED`.
6. **Least-Privilege Infrastructure**: CDK assertions prove zero wildcard `Action: "*"` policies, zero non-X-Ray wildcard `Resource: "*"` policies, rotation-enabled KMS CMK on all DynamoDB tables, PITR, `DeletionProtection`, `arm64` Lambdas with active X-Ray tracing, and tag-conditioned `sts:AssumeRole`.
7. **Tamper-Evident Return-from-Vacation Replay**: Any 1-byte mutation to any historical audit entry breaks `verifyLedgerChain()` at the exact mutated sequence number.
