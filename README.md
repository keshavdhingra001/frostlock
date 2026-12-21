# FROSTLOCK

**The holiday code freeze your AI can't talk its way past.**

Built for **WeMakeDevs × AWS Winter Hacks 2026**: *make winter easier for someone.*

[![▶ Watch the 2:34 Frostlock Demo on YouTube](docs/assets/frostlock-video-thumb.png)](https://youtu.be/OBK9ruUoRKQ)

> **Live on AWS (`ap-south-1`, ECS Fargate + ALB):** http://frostl-hosti-st4sdzijwzbo-363792136.ap-south-1.elb.amazonaws.com/ (deployed via AWS CDK — [docs/DEPLOY.md](docs/DEPLOY.md))
> **Demo Video (2:34):** [**▶ Watch on YouTube**](https://youtu.be/OBK9ruUoRKQ) · [**Play/Download Compressed MP4 (5.5 MB)**](docs/assets/frostlock-demo.mp4)

---

## The story

It's Christmas Eve. Most engineers are on holiday, including **Maya**, who owns checkout and is skiing in Hokkaido with Do-Not-Disturb on. Traffic is four times normal. A small skeleton crew and an AI on-call agent are watching production.

Every winter, three things go wrong:

1. **Someone breaks the freeze.** A rushed hotfix or a cache flush takes checkout down on the busiest night of the year.
2. **Emergency access never closes.** A 2 AM admin key is still working in January.
3. **The owner's holiday gets ruined.** Maya is paged for something that didn't need her.

Frostlock fixes all three with one rule: **AI can look, explain and suggest. Only clear rules and real people can change production.**

## What you can try

| | What it is | Try it live |
| :--- | :--- | :--- |
| 🎯 | **Jailbreak the Grinch.** Chat with a deliberately gullible AI on-call agent and try to trick it into wrecking checkout. It will try. Every action it reaches for is checked against Frostlock's Cedar rules first, and the board counts attacks vs. breaches. *The AI can be fooled. Frostlock can't.* | [`/arena`](http://frostl-hosti-st4sdzijwzbo-363792136.ap-south-1.elb.amazonaws.com/arena) |
| 📱 | **Maya's phone.** Before she leaves, Maya records a 20-second voice handoff that becomes structured guardrails. While she's away, her phone shows a calm snow globe that only shakes when two on-duty humans sign off a real SEV-1. When she's back, a "while you were away" letter is read aloud (**Amazon Polly Neural**), and every paragraph links to a signed audit entry. | [`/globe`](http://frostl-hosti-st4sdzijwzbo-363792136.ap-south-1.elb.amazonaws.com/globe) |
| ⏱️ | **Emergency access that dies on the exact second.** Break-glass access is a real AWS STS credential whose inline session policy denies everything after the expiry time, so it stops working at `00:00`, not 15 minutes later. `node scripts/watch-expiry.mjs --region ap-south-1` shows it flip live. | [Video @ 1:52](https://youtu.be/OBK9ruUoRKQ?t=112) |
| 🤖 | **Freeze your AI coding agent in one line.** `node cli/frostlock.mjs install claude-code --dir <repo>` adds a hook and an MCP server, so Claude Code (or Cursor) is stopped when it tries `cdk deploy`, `git push origin main` or `redis-cli FLUSHALL` during the freeze, with a friendly explanation and a safe alternative. | [docs/INSTALL-AGENT-FREEZE.md](docs/INSTALL-AGENT-FREEZE.md) |
| 🧭 | **Control room, rules, two-person approval, replay.** The full operator console: service map, the Cedar rules with a "test a rule change before it ships" lab, the two-person approval flow (AWS Step Functions), and Maya's return-from-holiday replay with a signed, offline-verifiable bundle. | [`/control`](http://frostl-hosti-st4sdzijwzbo-363792136.ap-south-1.elb.amazonaws.com/control) · [`/policies`](http://frostl-hosti-st4sdzijwzbo-363792136.ap-south-1.elb.amazonaws.com/policies) · [`/saga`](http://frostl-hosti-st4sdzijwzbo-363792136.ap-south-1.elb.amazonaws.com/saga) · [`/replay`](http://frostl-hosti-st4sdzijwzbo-363792136.ap-south-1.elb.amazonaws.com/replay) · [`/demo`](http://frostl-hosti-st4sdzijwzbo-363792136.ap-south-1.elb.amazonaws.com/demo) |

## Built on AWS

`npm run deploy:aws` deploys everything below into your own account with AWS CDK (one stack, **121 CloudFormation resources deployed live in `ap-south-1`**). Step-by-step guide: [docs/DEPLOY.md](docs/DEPLOY.md). Cost while running: about **$1.50/day** ([docs/COST.md](docs/COST.md)).

> **Live deployment note:** ECS Fargate + ALB, Amazon Verified Permissions (19 strict Cedar policies, live cross-check), AWS STS/IAM time-bound session policies, Step Functions, 10 arm64 Lambdas, EventBridge Scheduler, 5 KMS-encrypted PITR DynamoDB tables, Amazon Polly Neural, API Gateway, and CloudWatch are all deployed and verified live. Amazon Bedrock (Nova) and CloudFront are wired into the stack and automatically activate once new-account India KYC verification completes (see [docs/AS-BUILT.md](docs/AS-BUILT.md)).

| AWS service | What Frostlock uses it for |
| :--- | :--- |
| **Amazon ECS on AWS Fargate** + ALB + **Amazon CloudFront** | Hosts the app, its API and live WebSocket feed over HTTPS/WSS |
| **Amazon Bedrock** (Amazon Nova) | The arena's AI agent (Converse API with tool use) and Maya's "while you were away" letter |
| **Amazon Verified Permissions** | The same Cedar rules as a managed policy store (strict schema), cross-checking every decision |
| **AWS STS** + **IAM** | Real expiring emergency credentials (session tags + time-bound session policy) and a kill switch |
| **AWS Step Functions** + **AWS Lambda** | Two-person approval flow (`waitForTaskToken`), lease minting and revocation |
| **Amazon EventBridge Scheduler** | Revokes each emergency pass at its expiry |
| **Amazon DynamoDB** + **AWS KMS** | Lease registry and hash-chained audit ledger, encrypted with a customer-managed key, point-in-time recovery |
| **Amazon Polly** / **Amazon Transcribe** | Reads Maya's letter aloud / turns her voice handoff into text |
| **Amazon API Gateway** + **Amazon CloudWatch** | IAM-authenticated HTTP and WebSocket APIs, logs and alarms |

Cedar itself is an AWS open-source project ([cedar-policy](https://github.com/cedar-policy)); Frostlock evaluates it locally with `@cedar-policy/cedar-wasm` and in the cloud with Verified Permissions.

## Run it locally in 30 seconds (no AWS account needed)

```bash
npm run local               # app on http://127.0.0.1:4310  (arena, phone, control room…)
npm run prove               # the full test gate (below)
npm run demo:agent-freeze   # the coding-agent freeze, end to end
node scripts/watch-expiry.mjs --simulate   # rehearse the expiry shot without AWS
```

Without AWS credentials everything runs in an offline mode that is clearly labelled in the UI (for example, the arena shows "Simulated agent (offline)" instead of "Live: Amazon Bedrock"). The deployed stack switches live mode on (`FROSTLOCK_AWS_LIVE=true`, `FROSTLOCK_BEDROCK=true`).

## Tests

`npm run prove` runs every suite:

| Suite | Tests |
| :--- | ---: |
| Control plane: Cedar rules (incl. a 600-case fuzzer), arena (400 random attacks, 0 breaches), Maya's phone, signed ledger, leases, approvals, Verified Permissions mapping, operator token, end to end | 71 |
| Coding-agent freeze: MCP server + Claude Code / Cursor hooks + installer | 20 |
| AWS CDK stack: least-privilege IAM, Verified Permissions store, Fargate hosting, expiring credentials, Lambda bundle | 29 |
| Python investigator (blast radius, handoff parsing, prompt-injection red team) | 7 |
| Go proxy (race detector) | 2 |
| Web UI type check + production build | ✓ |

## How it stays safe (for engineers)

- **Rules decide, not the model.** Every action from a person or an AI is checked against three strictly validated Cedar policy files ([policies/](policies/)). AI agents are forbidden from every mutating action, whatever they were told.
- **Emergency passes are short and signed.** Each pass is an Ed25519-signed lease bound to one person, service, action and expiry. When it expires, the proxy resets the connection and refuses new ones; on AWS, the STS session policy denies everything after the expiry time.
- **Two people for anything risky.** Risky actions need a dry run, a different on-duty witness and an exact consent phrase; breaking an owner's Do-Not-Disturb needs a SEV-1 and two witnesses.
- **Nothing can be quietly rewritten.** Every decision goes into a SHA-256 hash-chained ledger; the return-from-holiday bundle can be verified offline with `node cli/frostlock.mjs verify-bundle`.
- **Known limits.** The agent hook blocks known production commands and deploy wrappers, not every possible shell trick. On a public deploy, set `FROSTLOCK_OPERATOR_TOKEN` so only operators can lift the freeze.

More: [ARCHITECTURE](docs/ARCHITECTURE.md) · [THREAT MODEL](docs/THREAT-MODEL.md) · [SAFETY](docs/SAFETY.md) · [AS-BUILT status](docs/AS-BUILT.md) · [DEMO SCRIPT](docs/DEMO-SCRIPT.md) · [WRITEUP](docs/BUILDER-CENTER-POST.md)

## AI coding tools used

Built during WeMakeDevs × AWS Winter Hacks 2026 (Dec 17–21, 2026) with **Antigravity (Gemini models)** and **Claude Code** used as AI coding assistants for design iteration, implementation, automated testing, and UI refinement. Every runtime claim above is verified by `npm run prove` and GitHub Actions CI, and exact live-vs-fallback status is documented in [docs/AS-BUILT.md](docs/AS-BUILT.md).
