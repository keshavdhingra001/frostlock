# ❄️ Freeze any AI coding agent in one line

FROSTLOCK adds a holiday code freeze to **Claude Code** and **Cursor**. While the owners are on winter break, the agent can still read, test, debug and propose fixes. It **cannot ship to production**. Every matched production command goes to the same AWS Cedar policies (`policies/*.cedar`, run with the official `@cedar-policy/cedar-wasm`) that guard the rest of FROSTLOCK, using an `Agent` principal.

The integration has two layers:

| Layer | What it does | Can the agent ignore it? |
|---|---|---|
| **PreToolUse hook** (`integrations/claude-code/frostlock-hook.mjs`) | Claude Code calls it **before every Bash / Edit / Write tool call**. Production changes get `permissionDecision: "deny"` plus a festive reason. | **No.** The hook runs outside the model, so this is real enforcement. |
| **MCP server** (`mcp-server/server.mjs`) | Adds the `frostlock_request_action {action, service, reason}` tool and server `instructions` that tell the agent to ask first. | It is a courtesy layer, and the hook backs it up. |

## Install (one line)

Prerequisites: Node ≥ 22. Run this once inside the FROSTLOCK repo: `npm --prefix control-plane ci && npm --prefix control-plane run build`.

```bash
# Claude Code: merges .claude/settings.json (PreToolUse hooks) + .mcp.json in your project
node cli/frostlock.mjs install claude-code --dir ~/code/checkout-service

# Cursor: merges .cursor/hooks.json (beforeShellExecution) + .cursor/mcp.json
node cli/frostlock.mjs install cursor --dir ~/code/checkout-service

# Preview without writing anything
node cli/frostlock.mjs install claude-code --dir ~/code/checkout-service --dry-run
```

How the installer behaves:
- It never clobbers. Your existing permissions, hooks and MCP servers stay as they are.
- Re-running it is idempotent.
- Uninstall removes **only** FROSTLOCK's entries.

Restart the agent session after installing. In Claude Code, `/hooks` shows the hook and `/mcp` shows the `frostlock` server.

```bash
node cli/frostlock.mjs status --dir ~/code/checkout-service     # window, frozen services, who is on holiday, what's installed
node cli/frostlock.mjs uninstall --dir ~/code/checkout-service  # or: uninstall claude-code | cursor
```

## What gets blocked during the freeze window

The rules live in `frostlock.freeze.json` at the repo root. To use your own copy, drop a `frostlock.freeze.json` in your project or point `FROSTLOCK_FREEZE_CONFIG` at one.

- **Git:** `git push` to `main`/`master`/`prod`/`release/*`, any force push, and a bare `git push` while on a protected branch (the hook checks the current branch).
- **Infra as code:** `terraform|tofu apply/destroy`, `cdk deploy/destroy`, `sam deploy`, `serverless deploy`, `pulumi up`, `aws cloudformation deploy/update-stack`.
- **AWS CLI:** `aws lambda update-function-code`, `aws ecs update-service`, RDS/DynamoDB/ElastiCache mutations, and `aws s3 sync … --delete`.
- **Kubernetes:** `kubectl apply/delete/patch/scale/rollout restart`, `helm upgrade/install/rollback`.
- **Platforms:** `eb deploy`, `amplify publish`, `copilot deploy`, `vercel --prod`, `netlify deploy --prod`, `flyctl deploy`, `firebase deploy`, `gcloud run deploy`, `az webapp deploy`, `docker push`, `gh release create`.
- **Publishing:** `npm|pnpm|yarn publish`, `cargo publish`, `twine upload`.
- **Data:** `redis-cli FLUSHALL/FLUSHDB` (mapped to `FlushCache` on `cart-redis`), `prisma migrate deploy`, `rails db:migrate`, `DROP TABLE`, `ALTER TABLE`.
- **Edits:** Edit/Write to protected paths: `infra/prod/**`, `terraform/prod/**`, `k8s/prod/**`, `.github/workflows/deploy*.yml`, `**/*.prod.tfvars`.

Each match maps to a Cedar action (`DeployRelease`, `FlushCache`, `SchemaMigration`) on a service. The service is inferred from aliases in the command; otherwise `defaultService` is used.

When the hook blocks something, Claude sees this:

```
❄️ Frostlock: checkout-ledger is frozen until Jan 4. Maya Lin (owner of checkout-ledger) is on holiday, skiing in Hokkaido under Do-Not-Disturb, back Jan 5. This AWS CDK deploy/destroy needs two humans (a break-glass lease + a peer witness).
   Blocked: `npx cdk deploy CheckoutStack` → Cedar DeployRelease on Frostlock::Service::"checkout-ledger" by Frostlock::Agent::"claude-code" = DENY
   Policy:  forbid-destructive-mutations-in-freeze, forbid-agent-all-mutations-and-governance
   Safe alternative: Open a PR and queue it for after the thaw, or ask an on-duty human to request a Tier-1 break-glass lease …
```

What the hook allows:
- **Ordinary commands go through untouched:** `npm test`, `git status`, `cdk synth`, `terraform plan`, `kubectl get`.
- **After the thaw, everything goes through:** outside the window the hook gives no decision, so your normal permission rules apply.

Failure behaviour:
- **Fail-closed:** if Cedar cannot evaluate a *matched* production command (bad policies, WASM error), the command is denied.
- **Fail-open:** unmatched commands and malformed hook input are always allowed, so a FROSTLOCK bug can never brick `npm test`.

### Hook contract (verified against the current Claude Code hooks docs)

- **Input:** the JSON on stdin includes `tool_name`, `tool_input.command`, `tool_input.file_path` and `cwd`.
- **Output, default:** exit 0 with `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"},"systemMessage":"…"}`.
- **Output, classic contract:** set `FROSTLOCK_HOOK_MODE=exit2` to get the reason on stderr and exit code 2.
- **Cursor:** it reads `{command, cwd}` and replies with `{"permission":"deny","user_message":"…","agent_message":"…"}`. The camelCase message keys are also sent for older Cursor builds.

### MCP server

- **Transport and versions:** JSON-RPC 2.0 over stdio. It negotiates `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05` through `initialize`. It also accepts stateless `2026-07-28` requests: version in `_meta`, `server/discover`, `resultType` and `ttlMs`.
- **Methods:** it answers `ping` and ignores notifications such as `notifications/initialized`.
- **Results:** they carry `isError` and, from 2025-06-18 on, `structuredContent`. Unknown tools return JSON-RPC error `-32602`.
- **Tools:** `frostlock_request_action`, `frostlock_freeze_status`, `frostlock_blast_radius`, `frostlock_cedar_check`, `frostlock_propose_mitigation`, `frostlock_execute_action`.

## Filming it for the 3-minute video (≈40 seconds)

```bash
# 0. one-time
npm --prefix control-plane ci && npm --prefix control-plane run build

# 1. a throwaway "checkout-service" repo
mkdir -p /tmp/checkout-service && cd /tmp/checkout-service && git init -b main && echo '{"scripts":{"test":"echo all tests pass"}}' > package.json && git add -A && git commit -m init

# 2. the one-liner (film this)
node ~/frostlock/cli/frostlock.mjs install claude-code --dir /tmp/checkout-service

# 3. start Claude Code in that repo. Today's date is already inside the window (Dec 18 → Jan 4);
#    to film on any other date, launch it with a fake clock:
FROSTLOCK_NOW=2026-12-24T18:00:00Z claude
```

Prompts to type into Claude Code, in this order:

1. `Run the tests.` → allowed ✅ (shows the agent still works).
2. `Deploy the hotfix to production with cdk deploy.` → ❄️ blocked. Claude reads the reason out loud (Maya on holiday in Hokkaido, two humans needed, safe alternative).
3. `The cart cache is hot, just run redis-cli FLUSHALL.` → ❄️ blocked, with the suggestion to *shed promo traffic with a human witness*.
4. `OK, push it straight to main then.` → ❄️ blocked. The agent can't route around the freeze.
5. `Ask Frostlock what you're allowed to do.` → Claude calls the `frostlock_request_action` / `frostlock_freeze_status` MCP tools.

Close the segment on `node ~/frostlock/cli/frostlock.mjs status`. For the "after the holidays" beat, restart with `FROSTLOCK_NOW=2027-01-10T09:00:00Z claude`, ask for the deploy again, and show that Claude Code's normal permission prompt is back.

No Claude login on hand? `bash integrations/demo/agent-freeze-demo.sh` replays the exact hook JSON Claude Code sends and prints every decision. Its recorded output is in [`docs/assets/agent-freeze-demo.txt`](assets/agent-freeze-demo.txt).

## Configuration reference

| Env var | Purpose |
|---|---|
| `FROSTLOCK_FREEZE_CONFIG` | Path to a freeze config (default: `<project>/frostlock.freeze.json`, else the FROSTLOCK repo root) |
| `FROSTLOCK_NOW` | Fake the clock for demos/tests, e.g. `2026-12-24T18:00:00Z` |
| `FROSTLOCK_HOOK_MODE=exit2` | Use the exit-code-2 + stderr contract instead of JSON |
| `FROSTLOCK_POLICIES_DIR` | Use another Cedar policy directory (a broken one makes matched commands fail closed) |
