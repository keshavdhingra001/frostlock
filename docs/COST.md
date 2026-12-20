# FROSTLOCK AWS Cost & Throttling Cap Model (`us-east-1`)

> **Design goal:** A holiday code-freeze plane must cost near-zero during normal standby months, scale predictably under peak Dec 24–Jan 2 traffic, and enforce hard ceiling caps so a runaway incident or AI prompt loop can never cause a surprise cloud bill.

## 0. What `npm run deploy:aws` Actually Costs (hosted demo stack, `us-east-1`)

The deployed stack runs the full control plane on **ECS Fargate (arm64) + ALB + CloudFront**, plus the serverless break-glass plane below. Always-on items dominate; everything per-request is effectively free at demo volume.

| Item | Unit price (us-east-1, on-demand) | Per day | Per 30 days |
| :--- | :--- | ---: | ---: |
| Fargate task, arm64, 0.5 vCPU / 1 GiB, 1 task | $0.03238 / vCPU-h + $0.00356 / GB-h | $0.48 | $14.30 |
| Application Load Balancer (1 ALB, ~0 LCU) | $0.0225 / h + LCU | $0.56 | $16.90 |
| Public IPv4 addresses (2 ALB + 1 task) | $0.005 / IP-h | $0.36 | $10.80 |
| CloudFront (HTTPS/WSS front door) | always-free tier: 1 TB + 10M requests / mo | $0.00 | $0.00 |
| KMS CMK (rotation on) | $1 / key-month | $0.03 | $1.00 |
| DynamoDB ×5 on-demand + PITR, Lambda ×10, Step Functions, EventBridge Scheduler, API Gateway | per request (free tier covers demo volume) | < $0.01 | < $0.25 |
| Amazon Verified Permissions | $5 per 1M `IsAuthorized` calls | < $0.01 | < $0.05 |
| Amazon Bedrock, Nova Pro | $0.0008 / 1K input, $0.0032 / 1K output tokens | ~$0.05 (≈50 investigations) | usage-based |
| Polly / Transcribe streaming (if used) | $4 / 1M chars; $0.024 / min | ~$0.02 | usage-based |
| CloudWatch Logs (`/frostlock/control-plane`, 7-day retention) + 1 alarm | $0.50 / GB + $0.10 / alarm | ~$0.01 | ~$0.35 |
| ECR image (CDK bootstrap repo, ~250 MB) | $0.10 / GB-month | — | $0.03 |
| **Total** | | **≈ $1.50 / day** | **≈ $44 / month** |

- **Film the demo, then tear down:** `npm run deploy:aws -- --destroy` deletes every resource in demo mode (default). A 2-day hackathon window costs about **$3**, which new-account credits cover.
- **Cheaper still:** `--no-cloudfront` changes nothing material. The real lever is the ALB + public IPv4 (~$0.92/day). For a long-lived install, move to one shared ALB or App Runner.
- **Production mode** (`--retain`): ledger tables keep `DeletionProtection` and `RETAIN`, and the KMS key is retained. `cdk destroy` then leaves about $1.05/month (KMS key + PITR on near-empty tables) until you delete them yourself.
- **Real expiring credentials:** each `watch-expiry` run is 1 `sts:AssumeRole` (free) plus ~140 `dynamodb:DescribeTable` calls (control-plane API, free).

## 1. Monthly Unit-Cost Model (Serverless-Only Control Plane)

Baseline assumption: **Idle standby** (freeze inactive or zero incidents) vs. **Active Holiday Freeze Month** (500 Cedar evaluations/day, 40 dual-custody break-glass incidents/month, 20 optional Bedrock Nova investigations/month, 100 MB ledger storage).

| AWS Service | Unit Price (`us-west-2`, Dec 2026) | Idle Standby / mo | Active Holiday Month | Cost Driver & Notes |
| :--- | :--- | ---: | ---: | :--- |
| **AWS KMS (1 CMK, rotation enabled)** | \$1.00 / key / mo + \$0.03 / 10k requests | \$1.00 | \$1.05 | Encrypts all 4 DynamoDB tables, Step Functions logs, Lambda env vars |
| **Amazon DynamoDB (4 Pay-Per-Request tables + PITR)** | \$1.25 / 1M WCU, \$0.25 / 1M RCU, \$0.25 / GB + \$0.20 / GB PITR | \$0.05 | \$0.18 | Tiny JSON audit & lease rows (~2 KB); `archiveTtl` expires stale lease rows |
| **AWS Lambda (`arm64`, 256 MB, 10 functions)** | \$0.0000133 / GB-s + \$0.20 / 1M req (Free Tier: 400k GB-s) | \$0.00 | \$0.04 | ~15k Cedar/WS/Saga invocations/mo; Graviton2 `arm64` saves ~20% vs x86 |
| **AWS Step Functions (Standard Workflow)** | \$0.025 / 1,000 state transitions (Free Tier: 4,000/mo) | \$0.00 | \$0.02 | ~12 state transitions per break-glass saga × 40 incidents = 480 transitions |
| **Amazon EventBridge Scheduler** | \$1.00 / 1M invocations (Free Tier: 14M/mo) | \$0.00 | \$0.00 | One-shot `at(...)` exact revocation schedule with `ActionAfterCompletion: DELETE` |
| **API Gateway (HTTP + WebSocket API)** | \$1.00 / 1M HTTP req; \$1.00 / 1M WS msgs + \$0.25 / 1M conn-min | \$0.00 | \$0.08 | Control plane operator console + WebSocket lease countdown ticks |
| **Amazon CloudWatch Logs + 1 Alarm** | \$0.50 / GB ingested + \$0.10 / alarm | \$0.10 | \$0.25 | Structured JSON audit summaries (`includeExecutionData: false` on SFN) |
| **Amazon Bedrock (Nova Pro — Optional)** | ~\$0.80 / 1M input tokens, \$3.20 / 1M output tokens | \$0.00 | \$0.12 | Strictly opt-in (`BEDROCK_ENABLED=true`); local deterministic twin costs **\$0.00** |
| **Go `tsnet` Proxy (Optional Fargate Spot 0.25 vCPU)** | ~\$0.0032 / hr Spot (or \$0 on existing host/EC2) | \$0.00 | \$2.30 | Only needed during active freeze window; \$0 in local/loopback mode |
| **Total Estimated Monthly Cost** | — | **~\$1.15 / mo** | **~\$1.74 / mo** *(serverless)*<br>**~\$4.04 / mo** *(with Fargate Spot proxy)* | **Per break-glass incident marginal cost: ~\$0.0014** |

---

## 2. Hard Throttling & Budget Caps (Fail-Closed Cost Protection)

To ensure neither an operational storm nor an adversarial prompt loop can escalate spend:

| Guardrail | Configured Limit | Enforcement Point |
| :--- | :--- | :--- |
| **Lambda Timeout Ceiling** | `15s` (`10s` on WS handler) | `infra/lib/constructs/saga.ts`, `infra/lib/frostlock-stack.ts` |
| **Lambda Memory Cap** | `256 MB` (`arm64`) | `infra/lib/constructs/saga.ts` |
| **Step Functions Saga Timeout** | `1800s` total; `600s` per `waitForTaskToken` witness pause | `saga/breakglass-saga.asl.json` |
| **Lease TTL Hard Bounds** | Min `15s`, Max `900s` (15 minutes) | `infra/lambda/lease-minter.mjs`, `control-plane/src/saga-engine.ts` |
| **EventBridge Auto-Cleanup** | `ActionAfterCompletion: DELETE` (zero schedule accumulation) | `infra/lambda/revocation-scheduler.mjs` |
| **DynamoDB Archive TTL** | `archiveTtl` auto-prunes closed leases after 30 days | `infra/lib/constructs/ledger.ts` |
| **Recommended Prod API Throttle** | `10 req/s` steady, `25` burst per stage + Reserved Concurrency `5` on `StrandsInvestigatorFn` | Configure at `cdk deploy` via stage throttle settings |
| **Recommended AWS Budget Alert** | \$10 / month hard email/SNS alert at 50% (\$5) and 90% (\$9) | AWS Budgets (account-level) |

## 3. Local Zero-Cost Verification Mode

Running `npm run prove` and `npm run local` executes **100% locally at \$0.00 AWS spend** using real `@cedar-policy/cedar-wasm`, real Ed25519 cryptography, real L4 raw TCP socket severance, real Python 3.12 blast-radius graph traversal, real MCP stdio guardrails, and AWS CDK synthesis + SDK v3 mocked handler verification.
