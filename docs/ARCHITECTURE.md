# FROSTLOCK Architecture

**FROSTLOCK** is a cryptographic holiday code-freeze and ephemeral break-glass control plane governing both **human skeleton-crew engineers** and **autonomous AI/SRE agents**.

## Layered Trust Architecture

```mermaid
flowchart TB
    subgraph Actors["Untrusted / Zero-Standing-Privilege Actors"]
        Human["On-Duty Skeleton-Crew Engineer"]
        Agent["Strands AI SRE Investigator (Read-Only)"]
        Witness["Distinct On-Duty Peer Witness"]
        Owner["Vacationing Service Owner (DND)"]
    end

    subgraph ControlPlane["FROSTLOCK Control Plane"]
        API["HTTP + WebSocket Control Plane (control-plane/)"]
        Cedar["Formal AWS Cedar Engine (@cedar-policy/cedar-wasm)"]
        Twin["Python 3.12 Dependency & CloudTrail Twin (agent/)"]
        Saga["Dual-Custody Saga (saga/breakglass-saga.asl.json)"]
        Signer["Ed25519 Lease & STS Tag Minter"]
        Ledger["SHA-256 Hash-Chained + Ed25519 Audit Ledger"]
    end

    subgraph DataPlane["Default-Deny Data Plane"]
        Proxy["Go tsnet Proxy (proxy/) / Local Loopback Proxy"]
        S1["promo-engine (Allowlisted Shed)"]
        S2["checkout-ledger (Frozen, Tier 2 DND)"]
        S3["cart-redis (Shared Frozen Store)"]
        S4["payments-gateway (Frozen PCI Boundary)"]
    end

    Human --> API
    Agent --> Twin
    Twin -->|"Cited Edges + Proposal Only"| API
    API --> Cedar
    Cedar -->|"ALLOW (Tier 0/1/2)"| Saga
    Witness -->|"Exact Consent Phrase + Sig"| Saga
    Owner -.->|"Tier 2 Dual-Witness SEV-1 Only"| Saga
    Saga --> Ledger
    Saga -->|"TOCTOU Re-Verified ALLOW"| Signer
    Signer -->|"Ed25519 Lease Token + frostlock:breakglass=true"| Proxy
    Human -->|"Ephemeral Tunnel"| Proxy
    Proxy --> S1
    Proxy --> S2
    Proxy --> S3
    Proxy --> S4
    Proxy -->|"Exact-ms Severance Event"| Ledger
```

## The 6 Engineering Pillars

1. **Formal AWS Cedar Policy Engine (`policies/`, `control-plane/src/cedar-engine.ts`)**:
   - Strict schema validation (`schema.cedarschema`) executed at startup (fail-closed if invalid).
   - Separate composable policy files: `freeze-core.cedar`, `agent-bounds.cedar`, `breakglass-leases.cedar`.
   - Every evaluation returns decision (`ALLOW`/`DENY`), determining `@id` policy names, diagnostics, and latency ms.

2. **Embedded Go Tailscale `tsnet` Proxy (`proxy/`) + Local Parity Proxy (`control-plane/src/local-proxy.ts`)**:
   - Shared Ed25519 signed-lease token wire format (`base64url(canonicalJson).ed25519Hex`).
   - Enforces `stsBreakglassTag == true`, target service scope, action scope, revocation registry, and hard blocks (`/action/FlushCache`, `/action/DeployRelease`, `/action/SchemaMigration`, `/action/EscalatePrivilege`).
   - Build tag `-tags tsnet` embeds real Tailscale WireGuard ephemeral nodes when `TS_AUTHKEY` is configured.
   - Deterministically destroys every open TCP socket bound to a lease when TTL expires or kill switch fires.

3. **Strands Agents SDK + Blast-Radius Twin (`agent/`)**:
   - Read-only BFS dependency + CloudTrail anomaly + owner vacation handoff analyzer.
   - Proves why shedding `promo-engine` hits zero critical frozen callers (edge-ingress fails open at 120ms), whereas flushing `cart-redis` breaks frozen `checkout-ledger` idempotency locks.
   - Supports Amazon Bedrock Nova via `strands-agents` when `BEDROCK_ENABLED=true`, with deterministic local parity offline.

4. **Step Functions Dual-Custody Saga (`saga/breakglass-saga.asl.json`, `control-plane/src/saga-engine.ts`)**:
   - Tier 0 (`ReadDiagnostics`): auto-approved read-only lease with immutable audit logging.
   - Tier 1 (`ShedTraffic`, `ToggleFeatureFlag`): requires dry-run proof digest + 1 distinct on-duty peer witness + exact consent phrase + TOCTOU Cedar re-verification.
   - Tier 2 (`BreakHolidayDnd`): requires `SEV-1` ticket severity + dry-run proof + **2 distinct on-duty witnesses** + exact DND consent phrase.

5. **Production AWS CDK v2 (`infra/`)**:
   - Rotation-enabled KMS CMK encrypting all DynamoDB tables (PITR + `DeletionProtection` on leases/audit ledger), Step Functions logs, and Lambda env vars.
   - Strictly least-privilege `arm64` Lambdas with active X-Ray tracing — `StrandsInvestigatorFn` has read-only permissions only.
   - Tag-conditioned `BreakGlassExecutionRole` requiring `aws:RequestTag/frostlock:breakglass = true`.
   - EventBridge Scheduler group `frostlock-revocations`, CloudTrail drift rule, HTTP + WebSocket API Gateway, CloudWatch alarm.

6. **Interactive Control Plane UI (`web/`)**:
   - Dark-mode systems instrument UI with live topology SVG, real-time WebSocket telemetry, millisecond lease countdowns, live TCP stream probe feed, Cedar inspector, Saga console, Return-from-Vacation Replay Diff, and `/demo` 90-second guided simulation.
