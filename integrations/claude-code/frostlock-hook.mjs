#!/usr/bin/env node
/**
 * FROSTLOCK ❄️ Claude Code PreToolUse hook — real enforcement of the holiday code freeze.
 *
 * Claude Code pipes the hook input JSON on stdin:
 *   { session_id, cwd, hook_event_name: "PreToolUse", tool_name, tool_input, ... }
 *
 * - Bash: production-change commands (git push main, cdk deploy, kubectl apply, redis-cli FLUSHALL, ...)
 *   are mapped to a Cedar action + service and evaluated by the real FrostlockCedarEngine with an
 *   Agent principal. During the freeze window => DENY.
 * - Edit / Write / MultiEdit / NotebookEdit: files under protectedPaths (e.g. infra/prod/**) => DENY.
 * - Everything else, and everything outside the freeze window => no decision (normal permission flow).
 *
 * Output (default): exit 0 + stdout JSON
 *   { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason }, systemMessage }
 * With FROSTLOCK_HOOK_MODE=exit2: reason on stderr + exit code 2 (the classic blocking contract).
 *
 * Fail-closed on Cedar errors for matched production commands; fail-open for unmatched commands
 * and for malformed hook input (so a Frostlock bug never bricks `npm test`).
 */
import path from 'node:path';
import { decide, readStdin } from '../frostlock-core.mjs';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function allow() {
  process.exit(0);
}

function deny(reason, eventName = 'PreToolUse') {
  if (process.env.FROSTLOCK_HOOK_MODE === 'exit2') {
    process.stderr.write(`${reason}\n`);
    process.exit(2);
  }
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: eventName,
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
      systemMessage: reason.split('\n')[0],
    })}\n`,
  );
  process.exit(0);
}

async function main() {
  let input;
  try {
    input = JSON.parse((await readStdin()) || '{}');
  } catch {
    allow();
  }
  const toolName = input.tool_name ?? '';
  const toolInput = input.tool_input ?? {};
  const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const projectDir = process.env.CLAUDE_PROJECT_DIR || cwd;

  let request = null;
  if (toolName === 'Bash' || toolName === 'PowerShell') {
    request = { kind: 'shell', command: String(toolInput.command ?? ''), cwd };
  } else if (EDIT_TOOLS.has(toolName)) {
    const filePath = toolInput.file_path ?? toolInput.notebook_path ?? toolInput.path;
    if (filePath) request = { kind: 'edit', filePath: path.resolve(cwd, String(filePath)), cwd: projectDir };
  }
  if (!request) allow();

  const result = await decide({ ...request, agentId: 'claude-code' });
  if (result.decision === 'DENY') deny(result.message, input.hook_event_name || 'PreToolUse');
  allow();
}

main().catch((err) => {
  // Unexpected crash: we don't know whether this was a production command; stay out of the way
  // but say so on stderr (non-blocking error in Claude Code).
  process.stderr.write(`frostlock-hook internal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
