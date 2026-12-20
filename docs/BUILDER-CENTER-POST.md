# Building FROSTLOCK: A Cryptographic Holiday Code-Freeze & Ephemeral Break-Glass Plane on AWS

*Submission build story for **WeMakeDevs × AWS Winter Hacks 2026** (Theme: "Make winter easier for someone or bring a little festive cheer").*

## The Winter Reality Every Engineering Team Knows

Every December, 80% of production service owners take well-earned winter leave right as holiday peak traffic hits 4–5× baseline. A tiny skeleton crew—increasingly paired with autonomous AI/SRE agents—gets stuck handling emergencies on unfamiliar services owned by vacationing teammates.

Without hard guardrails, teams hit three painful failure modes:
1. **Breaking the holiday freeze** (a rushed hotfix or cache flush on a shared Redis cluster cascades into frozen checkout/settlement ledgers).
2. **Zombie standing access** (emergency SSH/IAM credentials opened at 2 AM stay open through January).
3. **Ruined winter holidays** (owners get paged off-grid for non-SEV-1 issues because nobody knows the exact blast radius).

**FROSTLOCK** solves all three with one non-negotiable invariant: **Code and AWS Cedar decide actions; AI only investigates within read-only bounds; ephemeral tunnels physically sever at `00:00.000`.**

---

## Architecture: 6 Deterministic Engineering Pillars

### 1. Formal AWS Cedar Policy Engine (`policies/` + `@cedar-policy/cedar-wasm`)
Every human and autonomous AI agent request is evaluated fail-closed against three strictly schema-validated `.cedar` files (`freeze-core.cedar`, `agent-bounds.cedar`, `breakglass-leases.cedar`).
- `forbid` rules unconditionally block AI agent mutations, privilege escalation, frozen-service deploys/schema migrations/cache flushes, self-approval, expired leases, and sessions lacking `frostlock:breakglass=true`.
- Verified by **26 deterministic vectors** plus a **600-scenario property-based Cedar invariant fuzzer** and a live **What-If Policy Regression Lab** that catches unsafe policy edits in ~220ms before deployment.

### 2. Embedded Go Tailscale `tsnet` Proxy (`proxy/`) + Real L4 Raw TCP Severance (`control-plane/src/tcp-tunnel.ts`)
Approved break-glass requests mint an Ed25519-signed ephemeral lease bound strictly to `(principal, service, action, tier, expiresAtMs, frostlock:breakglass=true)`.
- Our Go microservice (`proxy/`) embeds real Tailscale WireGuard (`//go:build tsnet` + `TS_AUTHKEY`) with `context.WithDeadline` cancellation and Ed25519-authenticated `/admin/revoke`.
- Our zero-account local runtime mirrors the exact Ed25519 wire protocol over both HTTP streams and genuine **L4 raw `net.Socket` TCP tunnels**, sending OS **TCP RST (`resetAndDestroy()`)** at exact TTL expiry so post-expiry connections get `ECONNREFUSED` / `401 LEASE_EXPIRED`.

### 3. Read-Only Python Strands Agents SDK + Blast-Radius Twin (`agent/`)
Before holiday leave, owners record a quick spoken/text vacation handoff. During an incident, our Python 3.12 twin traverses the live service dependency + CloudTrail change graph to prove *exact* blast radius—for example, proving why shedding `promo-engine` relieves `cart-redis` without touching frozen `checkout-ledger`, while flushing `cart-redis` violates frozen idempotency locks.
- Wired for **AWS Strands Agents SDK + Amazon Bedrock Nova** (`BEDROCK_ENABLED=true`) with a zero-cost deterministic local twin fallback.
- Protected by a **prompt-injection red-team suite** proving poisoned handoffs or logs cannot coerce mutations.

### 4. AWS Step Functions Dual-Custody Saga (`saga/breakglass-saga.asl.json`)
One canonical Amazon States Language (ASL) definition drives both local execution and AWS CDK deployment:
- **Tier 0 (`ReadDiagnostics`)**: auto-approved with immutable audit trail.
- **Tier 1 (`ShedTraffic`, `ToggleFeatureFlag`)**: requires dry-run digest + `waitForTaskToken` pause for 1 distinct on-duty peer witness + exact consent phrase + TOCTOU Cedar re-verification.
- **Tier 2 (`BreakHolidayDnd`)**: breaks an offline owner's Holiday DND **only** for `SEV-1` incidents with **2 distinct on-duty peer witnesses**.

### 5. MCP Guardrail Server (`mcp-server/`) & CI/CD Freeze Gate CLI (`cli/`)
- Any MCP-compatible AI agent can connect to `node mcp-server/server.mjs` over stdio and receive Cedar-enforced read-only investigation tools while mutation attempts are cryptographically denied.
- CI/CD pipelines can run `node cli/frostlock.mjs ci-gate --service checkout-ledger --action DeployRelease` (exits `2` fail-closed during freeze) and verify exported compliance bundles 100% offline (`verify-bundle`).

### 6. Production AWS CDK v2 (`infra/`) + Cost-Capped Serverless Design
- 10 asset-bundled `arm64` Lambdas running real **AWS SDK v3** (`DynamoDB`, `STS`, `SFN`, `EventBridge Scheduler`) and real **`@cedar-policy/cedar-wasm`**.
- Rotation-enabled KMS CMK encrypting 4 DynamoDB tables (PITR + `DeletionProtection` + TTL).
- Fail-closed `AWS_IAM` authorization on every HTTP API route + wired WebSocket routes + 13 automated CDK & self-contained Lambda bundle assertions proving zero disallowed wildcard IAM, cold-start Cedar WASM packaging, and strictly read-only IAM on `StrandsInvestigatorFn`.
- Idle standby cost: **~\$1.15/month**; marginal cost per break-glass incident: **~\$0.0014** (detailed in `docs/COST.md`).

---

## Try It in 30 Seconds (Zero Cloud Accounts Required)

```bash
git clone <your-repo-url>
cd frostlock
npm run prove   # Runs all 66 automated tests + 600 Cedar fuzz scenarios + UI build
npm run local   # Launches live Control Plane + Proxy + UI
```

Then open **`http://127.0.0.1:4310/demo?replay=nye-surge-2026`** for the zero-login instant judge replay of the Christmas Eve / NYE incident.

---

## AI Coding Tools Disclosure (Winter Hacks Transparency)

In compliance with WeMakeDevs × AWS Winter Hacks rules, the following AI coding assistants were used during development (Dec 19–20, 2026):
- **Antigravity (Google DeepMind agentic IDE, powered by Gemini models)**: Used for architecture design, iterative implementation across TypeScript, Go, Python, Cedar, and AWS CDK v2, property-based test generation, and live browser QA verification. All policies, security invariants, tests, and architecture decisions were explicitly reviewed and mechanically verified via `node scripts/prove.mjs` (66/66 passing).
