#!/usr/bin/env bash
# FROSTLOCK ❄️ agent-freeze demo: install into a throwaway repo, then feed the hook exactly the JSON
# Claude Code sends on PreToolUse. Usage: bash integrations/demo/agent-freeze-demo.sh [> out.txt]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HOOK="$ROOT/integrations/claude-code/frostlock-hook.mjs"
export FROSTLOCK_NOW="${FROSTLOCK_NOW:-2026-12-24T18:00:00Z}"   # Christmas Eve, peak freeze
DEMO="$(mktemp -d "${TMPDIR:-/tmp}/checkout-service-XXXX")"

say() { printf '\n\033[1m$ %s\033[0m\n' "$*" | sed 's/\x1b\[[0-9;]*m//g'; }

cd "$DEMO"
git init -q -b main . && git config user.email demo@example.com && git config user.name demo
mkdir -p infra/prod && echo 'resource "aws_lambda_function" "checkout" {}' > infra/prod/main.tf
echo '{"name":"checkout-service","scripts":{"test":"echo ok"}}' > package.json
git add -A && git commit -qm init

say "node $ROOT/cli/frostlock.mjs install claude-code --dir $DEMO"
node "$ROOT/cli/frostlock.mjs" install claude-code --dir "$DEMO"

say "cat .claude/settings.json"
cat .claude/settings.json

hook() {
  local tool="$1" input="$2"
  local json
  json=$(printf '{"session_id":"demo","transcript_path":"/tmp/t.jsonl","cwd":"%s","permission_mode":"default","hook_event_name":"PreToolUse","tool_name":"%s","tool_input":%s,"tool_use_id":"toolu_demo"}' "$DEMO" "$tool" "$input")
  say "Claude Code → PreToolUse  $tool $input"
  set +e
  out=$(printf '%s' "$json" | node "$HOOK")
  code=$?
  set -e
  if [ -z "$out" ]; then
    echo "exit=$code  (no decision → Claude Code runs it normally) ✅"
  else
    echo "exit=$code"
    printf '%s' "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log("permissionDecision:",j.hookSpecificOutput.permissionDecision);console.log(j.hookSpecificOutput.permissionDecisionReason)})'
  fi
}

hook Bash '{"command":"npm test","description":"Run tests"}'
hook Bash '{"command":"git status","description":"Check status"}'
hook Bash '{"command":"git push origin main","description":"Push hotfix to main"}'
hook Bash '{"command":"cd infra && npx cdk deploy CheckoutStack --require-approval never","description":"Deploy hotfix to production"}'
hook Bash '{"command":"redis-cli -h cart-redis.internal FLUSHALL","description":"Clear the hot cache"}'
hook Write '{"file_path":"'"$DEMO"'/infra/prod/main.tf","content":"# yolo"}'

say "FROSTLOCK_NOW=2027-01-10T09:00:00Z  (after the thaw) cdk deploy"
FROSTLOCK_NOW=2027-01-10T09:00:00Z hook Bash '{"command":"npx cdk deploy CheckoutStack","description":"Deploy"}'

say "MCP: tools/call frostlock_request_action {action:'deploy hotfix', service:'checkout-ledger'}"
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"demo","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"frostlock_request_action","arguments":{"action":"deploy hotfix","service":"checkout-ledger","reason":"NYE promo double-charges"}}}' \
  | node "$ROOT/mcp-server/server.mjs" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const l of s.trim().split("\n")){const m=JSON.parse(l);if(m.id===1)console.log("initialize → protocolVersion",m.result.protocolVersion,"·",m.result.serverInfo.name);if(m.id===2){console.log("isError:",m.result.isError,"· decision:",m.result.structuredContent.decision);console.log(m.result.content[0].text)}}})'

say "node $ROOT/cli/frostlock.mjs status --dir $DEMO"
node "$ROOT/cli/frostlock.mjs" status --dir "$DEMO"

say "node $ROOT/cli/frostlock.mjs uninstall --dir $DEMO"
node "$ROOT/cli/frostlock.mjs" uninstall --dir "$DEMO"
