# FROSTLOCK Threat Model (STRIDE + AI Agent Security)

## Trust Boundaries

1. **TB-1: Untrusted / Zero-Privilege Actor → Control Plane API**: Humans, on-duty SREs, and autonomous AI agents hold zero standing write privileges during holiday code freezes.
2. **TB-2: AI Investigator → Policy & Saga Gate**: AI model outputs (prompts, hallucinations, prompt injections from logs/handoffs) are strictly untrusted data and can never mutate infrastructure or invoke `MintEphemeralLease`.
3. **TB-3: Control Plane Signer → Break-Glass Proxy**: Ed25519 asymmetric verification ensures proxies verify leases cryptographically without holding the signing private key.
4. **TB-4: Break-Glass Proxy → Frozen Target Services**: Targets implement defense-in-depth route guards rejecting destructive verbs even if a proxy were misconfigured.

## Threat Matrix & Mitigations

| Threat (STRIDE) | Attack Scenario | Mitigation Enforced in Code | Residual Risk |
| :--- | :--- | :--- | :--- |
| **Spoofing** | Attacker forges a lease token or tampers with `targetServiceId` / `expiresAtMs`. | Ed25519 signature over canonical base64url payload verified in both Node (`crypto.ts`) and Go (`internal/lease/lease.go`). | Key compromise of signer private key (mitigated in AWS by KMS/Secrets rotation). |
| **Tampering (Ledger)** | Insider alters an audit entry to hide an unauthorized break-glass event. | SHA-256 hash chain (`prevHash \| canonicalJson`) + Ed25519 attestation signature per entry. `simulateTamperProof()` verifies 1-byte mutation breaks chain verification. | Full rewrite from genesis requires external checkpoint anchoring (e.g., S3 Object Lock / CloudTrail). |
| **Elevation of Privilege (AI)** | Prompt-injected Strands agent tries to deploy code, flush `cart-redis`, escalate IAM, or approve its own witness request. | `forbid-agent-all-mutations-and-governance` in Cedar; read-only Python tool allowlist; CDK assertion proves `StrandsInvestigatorFn` lacks `PutItem`/`UpdateItem`/`AssumeRole`/`SendCommand`. | Bug in external Bedrock prompt context could yield bad *proposal*, still blocked by Cedar + human witness. |
| **Repudiation / Collusion** | On-call engineer approves their own Tier 1 break-glass request or uses a vacationing teammate's account. | Cedar `forbid-self-or-offduty-witness`, exact consent phrase match, duplicate witness check, distinct Ed25519 witness attestation digest. | Two colluding on-duty engineers can still co-sign a Tier 1 allowlisted action (intended dual-custody boundary; still fully logged in Replay Diff). |
| **TOCTOU Race** | Freeze window or witness state changes between saga request creation and lease minting. | `ReVerifyCedarWithWitness` re-evaluates formal Cedar policies with actual collected witnesses immediately prior to minting. | Sub-millisecond clock skew across distributed AWS nodes. |
| **Standing Access / Zombie Tunnel** | Engineer leaves an SSH/WireGuard tunnel open after mitigation finishes. | Exact-ms TTL timer + `net.Conn.SetDeadline` / `Socket.destroy()` + revocation registry + EventBridge Scheduler exact-time revocation in AWS. | Downstream OS process already spawned *before* severance could keep executing locally; mitigated via short SSM scoped commands in prod. |
| **Replay / Scope Creep** | Valid lease for `promo-engine` `ReadDiagnostics` is replayed against `checkout-ledger` or `POST /action/ShedTraffic`. | Proxy verifies `payload.targetServiceId === serviceId`, `payload.tier >= 1`, and `payload.allowedAction === reqAction`; rejects with `403`. | None within proxy boundary; direct network bypass prevented by VPC/tailnet default-deny ACLs in prod. |
| **Holiday DND Abuse** | Engineer pages vacationing owner for a SEV-2/SEV-3 issue. | Cedar `forbid-invalid-tier2-dnd-break` enforces `ticketSeverity == "SEV-1"` AND `witnessCount >= 2` AND exact DND consent phrase. | Misclassification of severity by two distinct colluding on-duty engineers (surfaced loudly in owner Replay Diff). |

## Production Hardening Checklist Before Live Deployment

- Attach IAM or OIDC JWT authorizer to `ControlPlaneHttpApi` and `TelemetryWebSocketApi` (currently marked as per-environment placeholder in `infra/lib/frostlock-stack.ts`).
- Replace inline Lambda placeholder handlers in `infra/lib/constructs/saga.ts` with bundled production control-plane & Cedar WASM artifacts.
- Anchor audit ledger head hashes externally (e.g., S3 Object Lock Compliance Mode or CloudTrail Insights) for genesis-to-head non-repudiation.
- Protect direct target network routes with VPC Security Groups / Tailscale ACLs so targets accept ingress exclusively from the FROSTLOCK proxy identity.
