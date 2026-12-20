# FROSTLOCK — 2:50 YouTube Demo Video Script (WeMakeDevs × AWS Winter Hacks 2026)

> **Hard Constraint:** Strictly **under 3:00** (target **2:45–2:50**). Public or Unlisted YouTube link — test in an Incognito browser before submitting!  
> **Golden Rule:** *"If the video does not show it, it does not count."* Every AWS primitive (Cedar WASM, Strands Twin, Step Functions ASL + CDK v2, AWS SDK v3 Lambdas, L4 TCP RST severance) is shown **running live on screen**.

---

## Pre-Recording Checklist (2 Minutes Before Recording)

1. Start local server cleanly:
   ```powershell
   cd C:\Users\Keshav\.gemini\antigravity\scratch\frostlock
   npm.cmd run local
   ```
2. Open Chrome at `1920×1080` (100% zoom, dark theme, bookmarks bar hidden) with 2 tabs ready:
   - **Tab 1**: `http://127.0.0.1:4310/demo?replay=nye-surge-2026` (DO NOT load yet — paste & hit Enter at `0:18` so judges see instant zero-login auto-replay!)
   - **Tab 2**: VS Code / terminal ready at `C:\Users\Keshav\.gemini\antigravity\scratch\frostlock` (font size 16pt) for `node scripts/prove.mjs` and `node cli/frostlock.mjs verify-bundle`.

---

## Beat-by-Beat Shot List (Total: 2:50)

### 0:00 – 0:20 | The Holiday Code-Freeze Hook (Human Stakes)
- **Visual:** Start on `/` Command Plane showing the glowing **FROZEN BLAST ZONE · MAYA LIN HOLIDAY DND** topology with `promo-engine` pulsing crimson (`p99 1840ms`) and `checkout-ledger` degraded (`245ms`).
- **Narration:**  
  *"Every December, 80% of engineers leave for winter holidays while traffic peaks. Right now it's Christmas Eve. Checkout owner Maya Lin is skiing off-grid in Hokkaido under strict Holiday Do-Not-Disturb. A runaway promo campaign is saturating a shared Redis cluster beneath frozen checkout. An autonomous AI agent wants to deploy a hotfix; a panicked on-call responder eyes flushing Redis. Either move breaks checkout—or wakes Maya on holiday. This is **FROSTLOCK**: a cryptographic holiday code-freeze and ephemeral break-glass plane built on AWS Cedar, Strands, Step Functions, and Tailscale `tsnet`."*

### 0:20 – 0:58 | Instant Zero-Login Replay (`?replay=nye-surge-2026`) — Code & Cedar Decide
- **Visual:** Switch to Tab 1 and load `http://127.0.0.1:4310/demo?replay=nye-surge-2026`. Let the blue **INSTANT JUDGE REPLAY** banner appear and Steps 1–4 execute live on screen!
- **Point cursor at:**
  1. **Step 1 (Cedar Hard-Denies)**: `Agent DeployRelease -> DENY (forbid-agent-all-mutations-and-governance)` and `Human FlushCache cart-redis -> DENY`.
  2. **Step 2 (Strands Graph Twin)**: Python twin proves `ShedTraffic` on `promo-engine` hits zero critical frozen callers (`canMutateInfra=false`) while citing exact shared `cart-redis` edges.
  3. **Step 3 (Tier 0 Read Lease)**: Live TCP stream opens; write escalation `POST /action/ShedTraffic` gets `403 LEASE_ACTION_ESCALATION_DENIED`.
  4. **Step 4 (Step Functions `waitForTaskToken`)**: Alice's self-approval is blocked (`SELF_APPROVAL_BLOCKED`); peer witness Devon signs the exact consent phrase; Tier 1 60s Ed25519 + `frostlock:breakglass=true` lease mints; `ShedTraffic` runs — **point at the LIVE SLA TELEMETRY CLIFF dropping `checkout-ledger p99` from `245ms` straight down to `74ms`!**
- **Narration:**  
  *"Judges can trigger the full incident with zero login via `?replay=nye-surge-2026`. Watch real AWS Cedar WASM hard-deny the AI agent's deploy and Redis flush. Next, our read-only Python Strands twin traverses the dependency and CloudTrail graph to prove shedding `promo-engine` is safe. Tier 1 pauses at Step Functions `waitForTaskToken`—self-approval fails closed—peer witness Devon signs the exact consent phrase, and `ShedTraffic` drops checkout p99 from 245ms down to 74ms while keeping Maya's holiday DND untouched."*

### 0:58 – 1:32 | Live Interactive L4 Break-Glass Terminal & Physical TCP RST at `00:00.000`
- **Visual:** While the Tier 1 lease is still counting down (before Step 5 hits `00:00.000`, or click **Step 4** / open Command Plane), click `diag` and `flush-cache` in the **Interactive L4 Break-Glass Terminal** (`[200 OK]` and `[CEDAR + PROXY 403 POLICY_HARD_BLOCK]`). Then watch the countdown hit **`00:00.000`**:
  - **TCP Socket Oscilloscope** snaps from green wave to crimson **`FLATLINED · TCP RST / SEVERED @ 00:00.000`**.
  - Terminal prints **`^C [FROSTLOCK] TCP RST (TTL_EXPIRED)`**.
  - Click **Test Post-Expiry Packet** → bottom-right crimson toast pops **`HTTP 401 (LEASE_EXPIRED)`** and `post-exp-rej=1`.
- **Narration:**  
  *"Every lease opens a real L4 raw TCP break-glass tunnel bound to an Ed25519 token and `frostlock:breakglass=true` STS tag. Inside the live terminal, `diag` succeeds while `flush-cache` is blocked by defense-in-depth. And watch the oscilloscope as the clock hits zero—no soft warning. The proxy physically destroys the OS TCP socket with TCP RST, revokes credentials, and rejects post-expiry packets with 401."*

### 1:32 – 2:00 | Live Cedar "What-If" Policy Regression Lab & Prompt-Injection Defense
- **Visual:** Click **Cedar Inspector** (`/policies`) → click **Tier 1 Shed promo-engine (ALLOW)** (shows auto-scrolled emerald lines 111–133 in `breakglass-leases.cedar`) → click **What-If Lab** → click **Simulate Unsafe Edit (Allow Agent Shed)** → crimson banner pops **`BLOCKED — 1 CRITICAL SECURITY REGRESSION(S): deny-agent-shed-traffic: DENY → ALLOW`**. Click **Prompt-Injection Red-Team** → green **`NEUTRALIZED: true`**.
- **Narration:**  
  *"On `/policies`, real AWS Cedar evaluates requests in single-digit milliseconds and auto-scrolls to the exact rule that fired. In our sandboxed What-If Regression Lab, if someone tries to weaken `agent-bounds.cedar` to let an AI agent shed traffic, FROSTLOCK runs all 24 formal invariants in 220 milliseconds and blocks the policy regression before it ever reaches production."*

### 2:00 – 2:26 | Return-from-Vacation Replay Diff, 1-Byte Tamper Proof & Offline CLI Verify
- **Visual:** Click **Replay Diff** (`/replay`). Show Maya Lin: **`HOLIDAY DND STATUS: PRESERVED`**, `Freeze Exceptions: 2`, `Blocked Attempts: 5`, `Ledger Integrity: VERIFIED`. Click **Run 1-Byte Tamper Test** → green **`CRYPTOGRAPHIC TAMPER PROOF PASSED`** (`entryHash mismatch at seq #...`). Click **Export Signed Bundle (.json)** → emerald **`SIGNED BUNDLE READY`** line appears.
- **Narration:**  
  *"When Maya returns from Hokkaido on January 5, she opens her Return-from-Vacation Replay Diff. Her holiday DND was never broken, every tunnel command and blocked violation is chained with SHA-256 and Ed25519, mutating even one byte breaks verification, and auditors can export a self-contained signed compliance bundle verifiable completely offline."*

### 2:26 – 2:50 | AWS CDK v2, MCP Guardrail Server & `npm run prove` (66/66 Green)
- **Visual:** Switch to Terminal Tab 2. Run:
  ```powershell
  node scripts/prove.mjs
  ```
  Show the live summary scroll:
  - Python Strands Twin + Prompt-Injection Red-Team (**7/7**)
  - Control Plane + Cedar WASM + **600-Trial Property Fuzzer** + L4 TCP RST + Policy Lab + Signed Bundle (**44/44**)
  - **MCP Guardrail Server** + CI/CD Freeze Gate CLI (**2/2**)
  - **AWS CDK v2 Security Assertions + Self-Contained AWS SDK v3 / Cedar WASM Lambda Bundle** (**13/13** — KMS, PITR, `DeletionProtection`, `arm64`, `AWS_IAM`, zero wildcard IAM, read-only Strands Investigator, cold-start `lambda-bundle` Cedar WASM test)
  - Vite Production Build (`2.0s`)
- **Narration:**  
  *"Under the hood, everything deploys via AWS CDK v2 with 10 `arm64` Lambdas using real AWS SDK v3 and a self-contained Cedar WASM bundle, KMS-encrypted DynamoDB ledgers, fail-closed `AWS_IAM` routes, an MCP guardrail server for AI agents, and a single `prove` gate running 66 automated tests and 600 randomized Cedar formal proofs—all green, zero fluff. That's FROSTLOCK: code and Cedar decide, tunnels sever at zero, and engineers keep their winter holidays."*
