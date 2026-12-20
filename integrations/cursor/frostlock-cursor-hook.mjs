#!/usr/bin/env node
/**
 * FROSTLOCK ❄️ Cursor agent hook (beforeShellExecution).
 *
 * Cursor pipes { hook_event_name: "beforeShellExecution", command, cwd, workspace_roots, ... } on stdin
 * and reads { permission: "allow"|"deny"|"ask", user_message, agent_message } from stdout.
 * We emit both snake_case and the older camelCase message keys for compatibility across Cursor versions.
 *
 * Same Cedar decision core as the Claude Code hook: production changes during the freeze => deny.
 */
import { decide, readStdin } from '../frostlock-core.mjs';

function respond(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
  process.exit(0);
}

async function main() {
  let input = {};
  try {
    input = JSON.parse((await readStdin()) || '{}');
  } catch {
    respond({ permission: 'allow' });
  }
  const command = String(input.command ?? input.tool_input?.command ?? '');
  const cwd = input.cwd || input.workspace_roots?.[0] || process.cwd();
  if (!command) respond({ permission: 'allow' });

  const result = await decide({ kind: 'shell', command, cwd, agentId: 'cursor-agent' });
  if (result.decision === 'DENY') {
    respond({
      continue: true,
      permission: 'deny',
      user_message: result.message.split('\n')[0],
      agent_message: result.message,
      userMessage: result.message.split('\n')[0],
      agentMessage: result.message,
    });
  }
  respond({ permission: 'allow' });
}

main().catch((err) => {
  process.stderr.write(`frostlock-cursor-hook internal error: ${err instanceof Error ? err.message : String(err)}\n`);
  respond({ permission: 'allow' });
});
