# Deploy FROSTLOCK to AWS (first-timer friendly)

One command builds and deploys the whole thing to **your** AWS account:

| What runs on AWS | Service |
| :--- | :--- |
| Control plane + React UI + WebSocket telemetry (Docker, arm64/x86) | **Amazon ECS on AWS Fargate** behind an **Application Load Balancer**, fronted by **Amazon CloudFront** (HTTPS + WSS) |
| The same Cedar policies the app evaluates locally, as a managed policy store (19 policies, strict schema) | **Amazon Verified Permissions** |
| AI investigator (read-only) | **Amazon Bedrock**, Amazon Nova Pro (`us.amazon.nova-pro-v1:0`) |
| Voice (if the UI build uses it) | **Amazon Polly** / **Amazon Transcribe** streaming (task role allows it) |
| Dual-custody break-glass saga with `waitForTaskToken` | **AWS Step Functions** + 10 arm64 **AWS Lambda** functions |
| Real expiring emergency credentials | **AWS STS** `AssumeRole` + session tags + session policy, **IAM** kill switch |
| Exact-time revocation | **Amazon EventBridge Scheduler** |
| Lease registry, hash-chained audit ledger | **Amazon DynamoDB** (KMS CMK, PITR) |
| Logs, alarm | **Amazon CloudWatch** |
| SigV4 HTTP API + WebSocket API | **Amazon API Gateway** |

Expected cost while it is running: **about $1.50 per day** (see [COST.md](COST.md)). Tear it down after filming.

---

## 1. Create the AWS account (skip if you have one)

1. Go to <https://aws.amazon.com/free> → **Create a free account**. You need an email, a phone and a card. New accounts get free-tier credits.
2. Sign in to the console as the root user once, then turn on MFA for root (IAM → Dashboard → "Add MFA").
3. **Billing → Budgets → Create budget → "Zero spend" or a $10 monthly budget**, so you get an email if anything keeps running.

## 2. Give your laptop credentials

Pick ONE.

**A. IAM Identity Center / SSO (recommended)**
1. Console → *IAM Identity Center* → Enable → *Users* → add yourself → *Permission sets* → `AdministratorAccess` → assign it to your user for this account.
2. Install the AWS CLI v2: <https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html>
3. `aws configure sso` (session name: `frostlock`, region: `us-east-1`, output: `json`), choose the account + `AdministratorAccess`, profile name `frostlock`.
4. `export AWS_PROFILE=frostlock` (PowerShell: `$env:AWS_PROFILE="frostlock"`). Re-login later with `aws sso login`.

**B. IAM user + access key (quickest)**
1. Console → *IAM* → *Users* → *Create user* `frostlock-deployer` → *Attach policies directly* → `AdministratorAccess`.
2. User → *Security credentials* → *Create access key* → "Command Line Interface" → copy both values.
3. `aws configure` → paste key id + secret, region `us-east-1`, output `json`.
4. Delete this access key after the hackathon.

Check: `aws sts get-caller-identity` prints your account number.

## 3. Install local tools

- **Node.js 22 LTS** — <https://nodejs.org>
- **Docker Desktop** — <https://www.docker.com/products/docker-desktop/> (must be *running*; CDK builds the app image locally and pushes it to Amazon ECR). The base image comes from `public.ecr.aws`, so Docker Hub rate limits do not apply.
- Git clone of this repo.

## 4. Amazon Bedrock (Nova) access

Region **us-east-1** (N. Virginia). Open the Bedrock console → if you see **Model access**, click *Modify model access* → tick **Amazon Nova Pro, Nova Lite, Nova Micro** → *Submit* (approval is instant for Amazon models). Newer accounts have Amazon models enabled automatically on first use. The preflight makes one tiny real Nova call (costs well under $0.001) to prove it works.

## 5. Deploy

```bash
export AWS_REGION=us-east-1          # PowerShell: $env:AWS_REGION="us-east-1"
node scripts/aws-preflight.mjs       # optional: shows ✔ / ✘ with the exact fix for each ✘
npm run deploy:aws                   # preflight → bundle Lambdas → tests → cdk bootstrap (first time) → cdk deploy
```

The first deploy takes roughly **10–15 minutes** (Docker image build + CloudFront). At the end it prints:

```
App (open this)              https://dxxxxxxxxxxxx.cloudfront.net
ALB (direct, HTTP)           http://Frost-Hosti-xxxx.us-east-1.elb.amazonaws.com
Verified Permissions store   PSxxxxxxxxxxxxxxxx
Step Functions saga          arn:aws:states:us-east-1:…:stateMachine:BreakGlassSaga…
Break-glass role             arn:aws:iam::…:role/FrostlockProdStack-BreakGlassExecutionRole…
Leased demo table            FrostlockProdStack-BreakGlassTargetTable…
```

The same values are saved to `infra/cdk-outputs.json`. Useful flags: `--x86` / `--arm64` (the default matches your laptop so Docker never emulates), `--no-cloudfront`, `--retain` (production mode: keep the ledger tables and KMS key on destroy), `--no-invoke` (skip the Bedrock test call).

No credentials? `npm run deploy:aws -- --synth-only` still builds, tests and writes the CloudFormation template to `infra/cdk.out/`.

## 6. Film it (3-minute video checklist)

The rules say the video must **show AWS being used**. Record these:

1. **The app on AWS.** Browser on the `https://…cloudfront.net` URL (the address bar shows it is live on AWS). Run the holiday incident demo.
2. **The money shot: a credential dying at 00:00.** In a terminal with big font (dark theme, ~110 columns):
   ```bash
   node scripts/watch-expiry.mjs --ttl 60
   ```
   It mints a real STS session on the BreakGlassRole (tag `frostlock:breakglass=true`), calls `dynamodb:DescribeTable` with it every 500 ms (green **ALLOWED**), and at `T-00:00.0` every call flips to red **DENIED** (`explicit deny in a session policy`). It then shows `sts:GetCallerIdentity` still answering: the STS token is "valid" for another ~14 minutes, yet IAM refuses everything.
   Kill-switch variant: `node scripts/watch-expiry.mjs --ttl 90 --revoke-at 20` (IAM "revoke active sessions"; the deny lands within a few seconds because IAM is eventually consistent).
   Rehearse with no AWS at all: `node scripts/watch-expiry.mjs --simulate --ttl 15`.
3. **Console pages** (region us-east-1; 3–5 seconds each is enough):
   - **Amazon Verified Permissions → Policy stores → your store → Policies**: 19 Cedar policies, descriptions `frostlock:<policy-id>`. Open *Schema* to show the Frostlock entities and actions. Optional: the *Test bench* tab, principal `Frostlock::Agent::"strands-sre-01"`, action `DeployRelease`: DENY.
   - **ECS → Clusters → frostlock cluster → Services → frostlock-control-plane**: 1 running task on Fargate (ARM64).
   - **Step Functions → State machines → BreakGlassSaga → Definition graph** (and an execution graph if you started one).
   - **IAM → Roles → BreakGlassExecutionRole → Trust relationships**: `sts:AssumeRole` + `sts:TagSession` only when `aws:RequestTag/frostlock:breakglass = true`. After a kill-switch run, *Permissions* shows the `FrostlockRevokeActiveSessions` inline policy.
   - **CloudTrail → Event history**, filter *Event name = AssumeRole*: the lease minting with its session tags.
   - **Amazon Bedrock → Model catalog → Amazon Nova Pro** (or the *Chat playground*), and **CloudWatch → Log groups → `/frostlock/control-plane`** showing live server logs.
   - **DynamoDB → Tables**: leases, audit ledger, and the leased demo table.

## 7. Tear down (do this after filming)

```bash
npm run deploy:aws -- --destroy
```

This deletes everything in demo mode (tables, KMS key scheduled for deletion in 7 days, which is not billed). Leftovers worth a glance: the `CDKToolkit` stack (free when idle; its ECR repository holds the image, a few cents per month) and `/aws/lambda/*` log groups (pennies). Then delete the IAM access key if you used option 2B.

## Troubleshooting

| Symptom | Fix |
| :--- | :--- |
| `CredentialsProviderError` / `ExpiredToken` | `aws sso login` (SSO) or re-run `aws configure` |
| `Cannot connect to the Docker daemon` | Start Docker Desktop and wait for "Engine running" |
| `toomanyrequests` while building | Retry; the base image is on `public.ecr.aws` (or `docker login public.ecr.aws`) |
| Very slow image build on an Intel/AMD laptop | You forced `--arm64`; drop the flag (the default matches your CPU) |
| Bedrock `AccessDeniedException` | Step 4 (enable Nova) and make sure you are in `us-east-1` |
| Stack in `ROLLBACK_COMPLETE` | `npm run deploy:aws -- --destroy` then deploy again |
| CloudFront URL shows 502/504 for the first few minutes | The Fargate task is still starting; the ALB URL works first |
| `watch-expiry` says outputs missing | Redeploy the latest code; pass `--region` if you deployed elsewhere |

## How the expiring credential works (for judges)

```
Allow  dynamodb:DescribeTable  on  <leased table>   if aws:PrincipalTag/frostlock:breakglass = true  AND  aws:CurrentTime <  expiry
Deny   *                       on  *                if aws:CurrentTime >= expiry
```

STS will not issue sessions shorter than 900 seconds. FROSTLOCK mints the session with this inline **session policy**, so IAM itself refuses every call from the lease's last second on. No cron job or proxy timer is involved, and nothing the holder does can extend it. Early revocation adds `Deny * if aws:TokenIssueTime < now` to the role, which is the standard IAM "revoke active sessions" mechanism. The same builder (`infra/lambda/breakglass-policy.mjs`) is used by the lease-minter Lambda inside the Step Functions saga and by `scripts/watch-expiry.mjs`.
