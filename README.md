# FROSTLOCK

> **Cryptographic Holiday Code-Freeze & Ephemeral Break-Glass Plane for Production Infrastructure & AI Agents**  
> Built for **WeMakeDevs × AWS Winter Hacks 2026** (*"Make winter easier for someone or bring a little festive cheer"*).

### Live Deployed Instance (Azure App Service Linux · `NODE:24-lts` + Python 3 + Cedar WASM)
- **Landing Page & Chaptered Demo Video:** https://frostlock-plane.azurewebsites.net/landing
- **Instant Zero-Login Judge Auto-Replay:** https://frostlock-plane.azurewebsites.net/?replay=nye-surge-2026
- **Live Command Plane:** https://frostlock-plane.azurewebsites.net
- **Formal Cedar What-If Regression Lab:** https://frostlock-plane.azurewebsites.net/policies
- **Return-from-Vacation Replay Diff:** https://frostlock-plane.azurewebsites.net/replay

### The 10-Second Story
It's Christmas Eve. 80% of engineers are off-grid on winter holiday—including checkout owner **Maya Lin**, skiing in Hokkaido under strict Do-Not-Disturb. A runaway promo campaign saturates a shared Redis cluster beneath frozen holiday checkout. An autonomous AI SRE agent tries to deploy a hotfix, and a panicked responder eyes flushing Redis. Either move breaks checkout or ruins Maya's holiday.

**FROSTLOCK** enforces one unbreakable rule: **Code and AWS Cedar decide actions; AI only investigates within read-only bounds; ephemeral break-glass tunnels physically sever at `00:00.000`**—leaving zero standing backdoors and handing Maya a tamper-proof **Return-from-Vacation Replay Diff** in January.

---

## Live Demo Walkthrough (3.09 MB Compressed 720p VP9 Capture)

> **Live Hosted Landing Page & Chaptered Video Player:** https://frostlock-plane.azurewebsites.net/landing · standalone static file: [docs/index.html](docs/index.html)

<video src="https://raw.githubusercontent.com/keshavdhingra001/frostlock/main/docs/assets/frostlock-demo.webm" poster="docs/assets/frostlock-poster.png" controls muted playsinline width="100%"></video>

[![FROSTLOCK Live Command Plane — Click to Watch / Download Compressed Demo Video (3.09 MB WebM)](docs/assets/frostlock-poster.png)](docs/assets/frostlock-demo.webm)

| Physical TCP RST Severance (`00:00.000` + `401`) | Live Cedar What-If Regression Lab (`23/24 BLOCKED`) | Return-from-Vacation Replay & Signed Bundle |
| :---: | :---: | :---: |
| ![Exact-ms TCP RST Severance](docs/assets/shot-severance.png) | ![Cedar What-If Policy Lab](docs/assets/shot-policylab.png) | ![Return-from-Vacation Replay Diff](docs/assets/shot-replay.png) |

---

## Try It Locally in 30 Seconds (Zero Cloud Accounts Required)

```bash
# Run the complete verification gate (66 tests + 600 Cedar fuzz scenarios + self-contained CDK Lambda bundle + UI build)
npm run prove

# Launch FROSTLOCK locally (Control Plane + isolated targets + L4 TCP/HTTP proxy + React UI)
npm run local

# Synthesize or deploy production AWS CDK v2 CloudFormation stack (requires AWS credentials for deploy)
npm run synth
npm run deploy:aws
```

- **Landing Page & Chaptered Video Player:** `http://127.0.0.1:4310/landing` (and standalone [docs/index.html](docs/index.html))
- **Instant Judge Auto-Replay (Zero Login):** `http://127.0.0.1:4310/demo?replay=nye-surge-2026`
- **Command Plane (Multi-Preset Topology + Live L4 Terminal + DND Roster):** `http://127.0.0.1:4310`
- **Formal Cedar Inspector + What-If Policy Regression Lab:** `http://127.0.0.1:4310/policies`
- **Step Functions Dual-Custody Saga & Vacation Handoffs:** `http://127.0.0.1:4310/saga`
- **Return-from-Vacation Replay Diff + Signed Compliance Bundle:** `http://127.0.0.1:4310/replay`

On Unix/macOS/CI, `make prove` and `make local` wrap the exact same cross-platform scripts.

---

## The 6 Engineering Pillars

1. **Formal AWS Cedar Policy Engine (`policies/`)** — Strict schema validation (`schema.cedarschema`) via official `@cedar-policy/cedar-wasm`, 26 deterministic vectors, a **600-scenario property-based invariant fuzzer**, and a live **What-If Policy Regression Lab** that catches unsafe `.cedar` edits across all 24 invariants in ~220ms.
2. **Embedded Go Tailscale `tsnet` Proxy (`proxy/`) + L4 Raw TCP Proxy (`control-plane/src/tcp-tunnel.ts`)** — Default-deny reverse proxy & per-lease raw `net.Socket` L4 TCP tunnel enforcing Ed25519-signed leases, `frostlock:breakglass=true` tags, Ed25519-signed `/admin/revoke` kill switch, and **deterministic OS TCP RST severance** at `00:00.000`.
3. **Python 3.12 AWS Strands Agents SDK + Blast-Radius & Vacation-Handoff Twin (`agent/`)** — Read-only dependency + CloudTrail + handoff graph twin proving exact blast radius with **prompt-injection red-team immunity**. Supports live Amazon Bedrock Nova (`BEDROCK_ENABLED=true`) with deterministic local parity.
4. **AWS Step Functions Dual-Custody Saga (`saga/breakglass-saga.asl.json`)** — Canonical ASL powering both local execution and AWS CDK: Tier 0 read-only auto-approval, Tier 1 dry-run + `waitForTaskToken` peer witness + exact consent phrase + TOCTOU Cedar re-verification, Tier 2 dual-witness `SEV-1` Holiday DND escalation.
5. **FROSTLOCK MCP Guardrail Server (`mcp-server/`) & CI/CD Freeze Gate CLI (`cli/`)** — Real JSON-RPC 2.0 stdio MCP server enforcing Cedar on AI agent tools + CI/CD deploy freeze gate (`ci-gate`) + 100% offline Ed25519 compliance bundle verifier (`verify-bundle`).
6. **Production AWS CDK v2 (`infra/`)** — 10 asset-bundled `arm64` Lambdas running real **AWS SDK v3** (`DynamoDB`, `STS`, `SFN`, `EventBridge Scheduler`) + `@cedar-policy/cedar-wasm`, rotation-enabled KMS CMK, PITR + `DeletionProtection` DynamoDB ledgers, fail-closed `AWS_IAM` HTTP routes, WebSocket API, and 12 automated security & Lambda tests.

---

## MCP Guardrail Server & CLI Freeze Gate

```bash
# Run Cedar-enforced stdio MCP server for Claude / Cursor / Strands / Antigravity
npm run mcp

# Gate CI/CD deploys during holiday freeze (exits 2 on DENY, 0 on ALLOW)
node cli/frostlock.mjs ci-gate --service checkout-ledger --action DeployRelease --actor alice
node cli/frostlock.mjs ci-gate --service promo-engine --action ShedTraffic --actor alice --lease-tier 1 --witnesses 1 --dry-run --sts-tag

# Verify an exported Return-from-Vacation Compliance Audit Bundle 100% offline
node cli/frostlock.mjs verify-bundle frostlock-audit-bundle-maya.json
```

---

## Verified Proof Gate Summary (66/66 Passing)

| Suite | Result | What It Proves |
| :--- | :--- | :--- |
| Python Strands Twin + Prompt-Injection Red-Team | **7/7 PASS** | Exact graph blast-radius proofs, handoff parsing, prompt-injection immunity |
| Control Plane + Cedar WASM + 600-Trial Fuzzer + L4 TCP RST + Policy Lab + Bundle + Persistence + Race + E2E | **44/44 PASS** | Fail-closed Cedar invariants across 600 random trials, real TCP RST severance, crash-safe ledger, offline Ed25519 bundle verify |
| MCP Guardrail Server + CI/CD Freeze Gate CLI | **2/2 PASS** | Live stdio JSON-RPC 2.0 MCP tool enforcement + CLI freeze exit codes |
| AWS CDK v2 Security Assertions + Self-Contained AWS SDK v3 / Cedar WASM Lambda Bundle | **13/13 PASS** | Zero wildcard IAM, KMS/PITR/`DeletionProtection`, `AWS_IAM` routes, read-only Investigator, cold-start `lambda-bundle` Cedar WASM test |
| Web UI TypeScript + Vite Production Build | **PASS** | Clean production SPA bundle (`316 kB`), visually audited in live browser (`0` console errors) |
| Go `tsnet` Proxy (`proxy/`) | **2/2 PASS (Linux CI `-race`)** | Native Go 1.23 `go test -race -v ./...` + `go build` verified green in GitHub Actions (`prove-go-proxy`); real `//go:build tsnet` ready with `TS_AUTHKEY` |

---

## Documentation & Launch Kit

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Layered trust boundaries & component architecture
- [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) — STRIDE + AI-agent threat model & hardening checklist
- [docs/SAFETY.md](docs/SAFETY.md) — Formal fail-closed safety invariants
- [docs/COST.md](docs/COST.md) — AWS monthly unit-cost & throttling cap model (~\$1.15/mo standby)
- [docs/AS-BUILT.md](docs/AS-BUILT.md) — Brutally honest status matrix (local vs cloud/Go parity)
- [docs/DEMO-SCRIPT.md](docs/DEMO-SCRIPT.md) — Beat-by-beat 2:50 YouTube demo recording script
- [docs/BUILDER-CENTER-POST.md](docs/BUILDER-CENTER-POST.md) — AWS Builder Center submission writeup

---

## AI Coding Tools Disclosure

Built during Dec 19–20, 2026 for WeMakeDevs × AWS Winter Hacks using **Antigravity (Google DeepMind agentic IDE, powered by Gemini models)** for architecture iteration, TypeScript/Python/Go/Cedar/CDK implementation, property-based fuzz testing, and live browser QA verification. Every security guarantee and runtime claim is mechanically verified by `node scripts/prove.mjs` and documented transparently in [docs/AS-BUILT.md](docs/AS-BUILT.md).
