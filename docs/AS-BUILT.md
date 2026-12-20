# Frostlock as-built status (2026-12-20)

What is real, what is verified, and what still depends on a live AWS deploy. No inflated claims.

| Part | Status | Evidence |
| :--- | :--- | :--- |
| Cedar rules engine (3 policy files, strict schema) + 600-case fuzzer + rule-change lab | Real, verified | control-plane tests via `@cedar-policy/cedar-wasm` |
| Jailbreak the Grinch arena | Real, verified offline | 400 random/adversarial attacks → 0 breaches; rate limit, stats persistence, HTTP tests. Offline mode uses a keyword-driven simulated agent and says so in the UI. Live Bedrock mode is implemented but has **not yet run against a real account**. |
| Maya's phone (handoff parser, status, letter with signed proofs, scenarios) | Real, verified offline | globe tests; letter proofs all resolve to real ledger hashes. Transcribe, Bedrock and Polly paths are type-checked but **not yet run against AWS**. |
| Signed leases, hash-chained ledger, offline-verifiable bundle | Real, verified | crypto/ledger/persistence tests, `cli/frostlock.mjs verify-bundle` |
| Break-glass proxy (HTTP + raw TCP), reset at expiry | Real, verified locally | severance and concurrency tests; Go proxy passes `go test -race` |
| Two-person approval (Step Functions ASL + local engine) | Real, verified locally | saga tests; same ASL file used by CDK |
| Coding-agent freeze (MCP server, Claude Code + Cursor hooks, installer) | Real, verified | 20 tests; demo transcript in `docs/assets/agent-freeze-demo.txt`. Not yet filmed in a signed-in Claude Code session. Cursor hook format is from third-party docs. Blocks known production commands and deploy wrappers, not every shell trick. |
| AWS CDK stack: Fargate + ALB + CloudFront, Verified Permissions (19 policies), STS break-glass role with time-bound session policy, IAM kill switch, Step Functions, 10 Lambdas, EventBridge Scheduler, DynamoDB + KMS, API Gateway, CloudWatch | **Synthesized and tested, not yet deployed** | 29 CDK/Lambda tests, `cdk synth` clean. Deploy with `npm run deploy:aws` ([DEPLOY.md](DEPLOY.md)). Docker image build not yet run end to end (steps verified natively). |
| Web UI (8 routes, desktop + 390px mobile) | Real, visually checked | strict type check + production build; screenshots of every route |
| Operator protection on a public deploy | Optional | set `FROSTLOCK_OPERATOR_TOKEN`; tested |

## Test gate (`npm run prove`)

Python 7 · Control plane 71 · Coding-agent freeze 20 · AWS CDK 29 · Go 2 · Web build ✓ → **129 tests passing**.

## Before submitting

1. Deploy to AWS and replace the placeholder URL in the README.
2. Record the video ([DEMO-SCRIPT.md](DEMO-SCRIPT.md)); the bundled `docs/assets/frostlock-demo.webm` shows an older UI.
3. Update this table once the live Bedrock, Polly, Transcribe and Verified Permissions paths have run.
