/**
 * `frostlock install | uninstall | status` — freeze any AI coding agent in one line.
 *
 * install claude-code  -> merges <dir>/.claude/settings.json (PreToolUse hooks) + <dir>/.mcp.json
 * install cursor       -> merges <dir>/.cursor/hooks.json (beforeShellExecution) + <dir>/.cursor/mcp.json
 * Never clobbers existing settings; idempotent; --dry-run prints the merged files instead of writing.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  REPO_ROOT,
  freezeState,
  loadFreezeConfig,
  onDutyHumans,
  ownersOnHoliday,
} from '../integrations/frostlock-core.mjs';

export const CLAUDE_HOOK = path.join(REPO_ROOT, 'integrations', 'claude-code', 'frostlock-hook.mjs');
export const CURSOR_HOOK = path.join(REPO_ROOT, 'integrations', 'cursor', 'frostlock-cursor-hook.mjs');
export const MCP_SERVER = path.join(REPO_ROOT, 'mcp-server', 'server.mjs');
const MARKER = 'frostlock';

function q(p) {
  return /[\s"']/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p;
}

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Refusing to touch ${file}: it is not valid JSON (${err.message}). Fix it first.`);
  }
}

function isOurs(cmd) {
  return typeof cmd === 'string' && /frostlock(-cursor)?-hook\.mjs/.test(cmd);
}

function mcpEntry() {
  return {
    type: 'stdio',
    command: 'node',
    args: [MCP_SERVER],
    env: {},
  };
}

// ----------------------------------------------------------------- Claude Code

function claudeHookCommand() {
  return `node ${q(CLAUDE_HOOK)}`;
}

export function mergeClaudeSettings(settings) {
  const out = structuredClone(settings ?? {});
  out.hooks ??= {};
  const groups = Array.isArray(out.hooks.PreToolUse) ? out.hooks.PreToolUse : [];
  // drop previous frostlock hooks (idempotent re-install / path change), keep everything else
  const cleaned = groups
    .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h.command)) }))
    .filter((g) => g.hooks.length > 0);
  const hook = { type: 'command', command: claudeHookCommand(), timeout: 30 };
  cleaned.push({ matcher: 'Bash', hooks: [hook] });
  cleaned.push({ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ ...hook }] });
  out.hooks.PreToolUse = cleaned;
  return out;
}

export function unmergeClaudeSettings(settings) {
  const out = structuredClone(settings ?? {});
  if (!out.hooks?.PreToolUse) return out;
  out.hooks.PreToolUse = out.hooks.PreToolUse
    .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h.command)) }))
    .filter((g) => g.hooks.length > 0);
  if (out.hooks.PreToolUse.length === 0) delete out.hooks.PreToolUse;
  if (Object.keys(out.hooks).length === 0) delete out.hooks;
  return out;
}

export function mergeMcp(mcp) {
  const out = structuredClone(mcp ?? {});
  out.mcpServers ??= {};
  out.mcpServers[MARKER] = mcpEntry();
  return out;
}

export function unmergeMcp(mcp) {
  const out = structuredClone(mcp ?? {});
  if (out.mcpServers) delete out.mcpServers[MARKER];
  return out;
}

// ----------------------------------------------------------------- Cursor

function cursorHookCommand() {
  return `node ${q(CURSOR_HOOK)}`;
}

export function mergeCursorHooks(hooks) {
  const out = structuredClone(hooks ?? {});
  out.version ??= 1;
  out.hooks ??= {};
  const list = (out.hooks.beforeShellExecution ?? []).filter((h) => !isOurs(h.command));
  list.push({ command: cursorHookCommand() });
  out.hooks.beforeShellExecution = list;
  return out;
}

export function unmergeCursorHooks(hooks) {
  const out = structuredClone(hooks ?? {});
  if (out.hooks?.beforeShellExecution) {
    out.hooks.beforeShellExecution = out.hooks.beforeShellExecution.filter((h) => !isOurs(h.command));
    if (out.hooks.beforeShellExecution.length === 0) delete out.hooks.beforeShellExecution;
  }
  return out;
}

// ----------------------------------------------------------------- plan + apply

function plan(target, dir, mode) {
  const files =
    target === 'claude-code'
      ? [
          { file: path.join(dir, '.claude', 'settings.json'), merge: mergeClaudeSettings, unmerge: unmergeClaudeSettings },
          { file: path.join(dir, '.mcp.json'), merge: mergeMcp, unmerge: unmergeMcp },
        ]
      : target === 'cursor'
        ? [
            { file: path.join(dir, '.cursor', 'hooks.json'), merge: mergeCursorHooks, unmerge: unmergeCursorHooks },
            { file: path.join(dir, '.cursor', 'mcp.json'), merge: mergeMcp, unmerge: unmergeMcp },
          ]
        : null;
  if (!files) throw new Error(`Unknown agent '${target}'. Use: claude-code | cursor`);
  return files.map(({ file, merge, unmerge }) => {
    const exists = fs.existsSync(file);
    const before = readJson(file);
    const after = mode === 'install' ? merge(before) : unmerge(before);
    const changed = JSON.stringify(before) !== JSON.stringify(after);
    return { file, exists, before, after, changed };
  });
}

export function runInstall({ target, dir, dryRun, uninstall = false, log = console.log }) {
  const absDir = path.resolve(dir ?? process.cwd());
  if (!fs.existsSync(absDir)) throw new Error(`Target directory does not exist: ${absDir}`);
  const targets = uninstall && (!target || target === 'all') ? ['claude-code', 'cursor'] : [target];
  const results = [];
  for (const t of targets) {
    for (const step of plan(t, absDir, uninstall ? 'uninstall' : 'install')) {
      if (uninstall && !step.exists) continue;
      results.push({ target: t, ...step });
      const rel = path.relative(absDir, step.file);
      if (dryRun) {
        log(`--- ${rel} (${step.changed ? 'would change' : 'unchanged'})`);
        log(JSON.stringify(step.after, null, 2));
        continue;
      }
      if (!step.changed) {
        log(`  = ${rel} already up to date`);
        continue;
      }
      fs.mkdirSync(path.dirname(step.file), { recursive: true });
      fs.writeFileSync(step.file, `${JSON.stringify(step.after, null, 2)}\n`);
      log(`  ${uninstall ? '-' : '+'} ${rel} ${uninstall ? 'cleaned' : step.exists ? 'merged' : 'created'}`);
    }
  }
  return results;
}

// ----------------------------------------------------------------- status

export function statusReport(projectDir) {
  const cfg = loadFreezeConfig(projectDir);
  const st = freezeState(cfg);
  const icon = st.active ? '❄️ ' : '☀️ ';
  const lines = [];
  lines.push(`${icon} FROSTLOCK agent freeze — ${cfg.freezeWindow.name}`);
  lines.push(`   status     ${st.status}${st.active ? ` · ${st.daysLeft} day(s) left` : ''}`);
  lines.push(`   window     ${st.startsAt}  →  ${st.endsAt}`);
  lines.push(`   clock      ${st.at}${process.env.FROSTLOCK_NOW ? '  (FROSTLOCK_NOW override)' : ''}`);
  lines.push(`   config     ${cfg.__path}`);
  lines.push(`   frozen     ${cfg.frozenServices.map((s) => s.id).join(', ')}`);
  lines.push('   on holiday');
  for (const o of ownersOnHoliday(cfg)) {
    const owns = cfg.frozenServices.filter((s) => s.ownerId === o.id).map((s) => s.id).join(', ');
    lines.push(`     🎿 ${o.name}${o.where ? ` — ${o.where}` : ''}${o.back ? `, back ${o.back}` : ''}${owns ? `  (owns ${owns})` : ''}`);
  }
  lines.push(`   on duty    ${onDutyHumans(cfg).map((h) => h.name).join(', ')}`);
  lines.push(`   guarding   ${cfg.commandPatterns.length} command patterns · ${cfg.protectedPaths.length} protected paths`);
  return { text: lines.join('\n'), state: st, config: cfg };
}

export function installedIn(dir) {
  const absDir = path.resolve(dir ?? process.cwd());
  const found = [];
  const cs = readJson(path.join(absDir, '.claude', 'settings.json'));
  if ((cs.hooks?.PreToolUse ?? []).some((g) => (g.hooks ?? []).some((h) => isOurs(h.command)))) found.push('claude-code hook');
  if (readJson(path.join(absDir, '.mcp.json')).mcpServers?.[MARKER]) found.push('claude-code mcp');
  if ((readJson(path.join(absDir, '.cursor', 'hooks.json')).hooks?.beforeShellExecution ?? []).some((h) => isOurs(h.command))) found.push('cursor hook');
  if (readJson(path.join(absDir, '.cursor', 'mcp.json')).mcpServers?.[MARKER]) found.push('cursor mcp');
  return found;
}
