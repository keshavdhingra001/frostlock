# Frostlock as-built status (2026-12-21)

What is real, what is verified live on AWS (`ap-south-1`, stack `FrostlockProdStack`), and what still awaits account-level verification. No inflated claims.

| Part | Status | Evidence |
| :--- | :--- | :--- |
| Cedar rules engine (3 policy files, strict schema) + 600-case fuzzer + rule-change lab | **Real, verified live on AWS** | Local `@cedar-policy/cedar-wasm` + live **Amazon Verified Permissions** store `7S8QfP2ats3wbHKDDywEHp` (19 policies, STRICT schema, `agree: true`, `130ms` live cross-check) |
| Jailbreak the Grinch arena | **Real, live on AWS (simulated agent fallback until Bedrock unlocks)** | 400 random/adversarial attacks → 0 breaches; live HTTP on AWS ALB (`mode: simulated` fallback while new-account Bedrock Nova access awaits India PAN verification) |
| Maya's phone (handoff parser, status, letter with signed proofs, scenarios) | **Real, live on AWS (Polly verified live)** | Live **Amazon Polly neural voice** (`POST /api/globe/speak` → `200 audio/mpeg`, `29,996` bytes, `x-frostlock-voice: amazon-polly-neural`). Bedrock & Transcribe paths wired and fall back gracefully until Bedrock unlocks / HTTPS CloudFront activates. |
| Real AWS STS time-bound break-glass credentials (`watch-expiry.mjs`) | **Real, verified live on AWS** | Live run on `BreakGlassExecutionRole` + DynamoDB target table in `ap-south-1`: **33 allowed → 14 denied** (`AccessDeniedException: explicit deny in a session policy` at `T+00:01.0`) while `sts:GetCallerIdentity` proved the STS token still had 14m34s remaining. |
| Signed leases, hash-chained ledger, offline-verifiable bundle | Real, verified | crypto/ledger/persistence tests, `cli/frostlock.mjs verify-bundle` |
| Break-glass proxy (HTTP + raw TCP), reset at expiry | Real, verified locally | severance and concurrency tests; Go proxy passes `go test -race` |
| Two-person approval (Step Functions ASL + local engine) | **Deployed to AWS + verified locally** | Live Step Functions `BreakGlassSaga` + 10 arm64 Lambdas + EventBridge Scheduler group `frostlock-revocations` deployed in `FrostlockProdStack` |
| Coding-agent freeze (MCP server, Claude Code + Cursor hooks, installer) | Real, verified | 20 tests; demo transcript in `docs/assets/agent-freeze-demo.txt`. Cursor hook format is from third-party docs. Blocks known production commands and deploy wrappers, not every shell trick. |
| AWS CDK stack (`FrostlockProdStack`, `ap-south-1`): ECS Fargate + ALB, Verified Permissions (19 policies), STS break-glass role + DynamoDB target table, Step Functions, 10 Lambdas, EventBridge Scheduler, 4 KMS+PITR DynamoDB tables, API Gateway HTTP+WS, CloudWatch | **Deployed live (121/121 CloudFormation resources)** | Live at `http://Frostl-Hosti-sT4SdziJWzbO-363792136.ap-south-1.elb.amazonaws.com` (`mode: AWS_LIVE`). CloudFront (`-c cloudFront=true`) temporarily disabled during deploy because AWS holds CloudFront creation until India PAN verification flips from `Pending` → `Verified`. |
| Web UI (8 routes, desktop + 390px mobile) | Real, visually checked | strict type check + production build; live verified on AWS ALB |
| Operator protection on a public deploy | Optional | set `FROSTLOCK_OPERATOR_TOKEN`; tested |

## Test gate (`npm run prove`)

Python 7 · Control plane 71 · Coding-agent freeze 20 · AWS CDK 29 · Go 2 · Web build ✓ → **129 tests passing**.

## Remaining account-verification upgrades (zero code changes needed)

1. Once AWS India PAN verification flips `Pending` → `Verified`, re-run `cdk deploy` with `-c cloudFront=true` to attach HTTPS/WSS CloudFront and automatically activate live **Amazon Bedrock Nova** (`apac.amazon.nova-pro-v1:0`).
2. **Demo video (bundled):** [`docs/assets/frostlock-demo.mp4`](assets/frostlock-demo.mp4) (2:34, 5.5 MB compressed MP4 with live AWS architecture + live AWS STS expiry + Amazon Polly Neural narration).
