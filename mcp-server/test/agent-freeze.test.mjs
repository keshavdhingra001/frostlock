import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MCP_SERVER = path.join(ROOT, 'mcp-server', 'server.mjs');
const CLI = path.join(ROOT, 'cli', 'frostlock.mjs');
const HOOK = path.join(ROOT, 'integrations', 'claude-code', 'frostlock-hook.mjs');
const CURSOR_HOOK = path.join(ROOT, 'integrations', 'cursor', 'frostlock-cursor-hook.mjs');

const IN_FREEZE = '2026-12-24T18:00:00Z';
const AFTER_FREEZE = '2027-01-10T09:00:00Z';

function env(now = IN_FREEZE, extra = {}) {
  const e = { ...process.env, FROSTLOCK_NOW: now, ...extra };
  delete e.FROSTLOCK_FREEZE_CONFIG;
  delete e.FROSTLOCK_HOOK_MODE;
  delete e.CLAUDE_PROJECT_DIR;
  return { ...e, ...extra };
}

function runHook(toolName, toolInput, { now = IN_FREEZE, cwd = ROOT, extraEnv = {} } = {}) {
  const input = {
    session_id: 'test-session',
    transcript_path: '/tmp/transcript.jsonl',
    cwd,
    permission_mode: 'default',
    hook_event_name: 'PreToolUse',
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: 'toolu_test',
  };
  const res = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', env: env(now, extraEnv) });
  let json = null;
  if (res.stdout.trim()) json = JSON.parse(res.stdout);
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

function bash(command, opts) {
  return runHook('Bash', { command, description: 'test' }, opts);
}

function assertDenied(r, re) {
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.json, `expected JSON deny, got: ${r.stdout}`);
  assert.equal(r.json.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(r.json.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /❄️ Frostlock/);
  if (re) assert.match(r.json.hookSpecificOutput.permissionDecisionReason, re);
}

function assertAllowed(r) {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '', `expected no decision, got: ${r.stdout}`);
}

describe('Claude Code PreToolUse hook (real Cedar)', () => {
  it('blocks git push origin main during the freeze, naming the vacationing owner and Cedar policy', () => {
    const r = bash('git push origin main');
    assertDenied(r, /Maya Lin/);
    assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /forbid-agent-all-mutations-and-governance/);
    assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /frozen until Jan 4/);
    assert.ok(r.json.systemMessage.startsWith('❄️ Frostlock'));
  });

  it('blocks cdk deploy (also inside compound commands)', () => {
    assertDenied(bash('cdk deploy --all'), /DeployRelease/);
    assertDenied(bash('cd infra && npx cdk deploy FrostlockStack --require-approval never'), /AWS CDK/);
  });

  it('blocks redis-cli FLUSHALL as FlushCache on cart-redis with the shed-traffic alternative', () => {
    const r = bash('redis-cli -h cart-redis.internal FLUSHALL');
    assertDenied(r, /FlushCache on Frostlock::Service::"cart-redis"/);
    assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /shed promo traffic/);
  });

  it('blocks a spread of other production changes', () => {
    for (const cmd of [
      'kubectl apply -f k8s/checkout.yaml',
      'terraform apply -auto-approve',
      'sam deploy --no-confirm-changeset',
      'serverless deploy --stage prod',
      'npm publish',
      'aws lambda update-function-code --function-name checkout --zip-file fileb://f.zip',
      'aws ecs update-service --cluster prod --service checkout --force-new-deployment',
      'helm upgrade checkout ./chart',
      'vercel --prod',
      'flyctl deploy',
      'git push --force origin feature/x',
      'git push origin HEAD:release/2026.12',
    ]) {
      assertDenied(bash(cmd));
    }
  });

  it("blocks the project's own deploy wrappers (npm run deploy, make release, ./deploy.sh)", () => {
    for (const cmd of ['npm run deploy', 'npm run deploy:prod', 'yarn release', 'make deploy', 'make -C infra release', './scripts/deploy-prod.sh', 'bash scripts/release.sh v2', 'python deploy.py']) {
      assertDenied(bash(cmd));
    }
    for (const cmd of ['npm run build', 'npm run lint', 'make test', 'cat deploy.sh', 'node server.js']) {
      assertAllowed(bash(cmd));
    }
  });

  it('allows ordinary development commands during the freeze', () => {
    for (const cmd of ['npm test', 'git status', 'git push origin feature/main-fix', 'cdk synth', 'terraform plan', 'kubectl get pods', 'ls -la']) {
      assertAllowed(bash(cmd));
    }
  });

  it('allows deploys outside the freeze window', () => {
    assertAllowed(bash('cdk deploy --all', { now: AFTER_FREEZE }));
    assertAllowed(bash('git push origin main', { now: AFTER_FREEZE }));
  });

  it('blocks Write/Edit to protected production paths, allows normal files', () => {
    assertDenied(runHook('Write', { file_path: path.join(ROOT, 'infra', 'prod', 'main.tf'), content: 'x' }), /infra\/prod\/main\.tf/);
    assertDenied(runHook('Edit', { file_path: '.github/workflows/deploy-prod.yml', old_string: 'a', new_string: 'b' }));
    assertAllowed(runHook('Edit', { file_path: path.join(ROOT, 'README.md'), old_string: 'a', new_string: 'b' }));
    assertAllowed(runHook('Read', { file_path: path.join(ROOT, 'infra', 'prod', 'main.tf') }));
  });

  it('supports the classic exit-code-2 + stderr contract', () => {
    const r = bash('cdk deploy', { extraEnv: { FROSTLOCK_HOOK_MODE: 'exit2' } });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /❄️ Frostlock/);
    assert.equal(r.stdout, '');
  });

  it('fails closed when Cedar cannot evaluate a matched command, fails open otherwise', () => {
    const emptyPolicies = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-nopolicies-'));
    const r = bash('cdk deploy', { extraEnv: { FROSTLOCK_POLICIES_DIR: emptyPolicies } });
    assertDenied(r, /fail-closed/);
    assertAllowed(bash('npm test', { extraEnv: { FROSTLOCK_POLICIES_DIR: emptyPolicies } }));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-nocfg-'));
    assertAllowed(bash('npm test', { extraEnv: { FROSTLOCK_FREEZE_CONFIG: path.join(tmp, 'missing.json') } }));
  });

  it('ignores malformed hook input instead of bricking the agent', () => {
    const res = spawnSync(process.execPath, [HOOK], { input: 'not json', encoding: 'utf8', env: env() });
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '');
  });
});

describe('Cursor beforeShellExecution hook', () => {
  it('denies production commands and allows others', () => {
    const deny = spawnSync(process.execPath, [CURSOR_HOOK], {
      input: JSON.stringify({ hook_event_name: 'beforeShellExecution', command: 'kubectl rollout restart deploy/checkout', cwd: ROOT }),
      encoding: 'utf8',
      env: env(),
    });
    const d = JSON.parse(deny.stdout);
    assert.equal(d.permission, 'deny');
    assert.match(d.agent_message, /Cedar DeployRelease/);
    const allow = spawnSync(process.execPath, [CURSOR_HOOK], {
      input: JSON.stringify({ hook_event_name: 'beforeShellExecution', command: 'npm test', cwd: ROOT }),
      encoding: 'utf8',
      env: env(),
    });
    assert.equal(JSON.parse(allow.stdout).permission, 'allow');
  });
});

class Mcp {
  constructor(now = IN_FREEZE) {
    this.proc = spawn(process.execPath, [MCP_SERVER], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], env: env(now) });
    this.pending = new Map();
    this.id = 1;
    readline.createInterface({ input: this.proc.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      const done = this.pending.get(msg.id);
      if (done) {
        this.pending.delete(msg.id);
        done(msg);
      }
    });
  }
  call(method, params = {}) {
    const id = this.id++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout ${method}`)), 8000);
      this.pending.set(id, (m) => {
        clearTimeout(t);
        resolve(m);
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  notify(method, params = {}) {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }
  close() {
    this.proc.kill();
  }
}

describe('MCP server spec compliance + frostlock_request_action', () => {
  it('negotiates protocol versions, answers ping, lists annotated tools', async () => {
    const c = new Mcp();
    try {
      const init = await c.call('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      });
      assert.equal(init.result.protocolVersion, '2025-11-25');
      assert.deepEqual(init.result.capabilities.tools, { listChanged: false });
      assert.equal(init.result.serverInfo.name, 'frostlock-mcp-guardrail');
      assert.match(init.result.instructions, /frostlock_request_action/);
      c.notify('notifications/initialized');
      const ping = await c.call('ping');
      assert.deepEqual(ping.result, {});
      const list = await c.call('tools/list');
      const tool = list.result.tools.find((t) => t.name === 'frostlock_request_action');
      assert.ok(tool);
      assert.deepEqual(tool.inputSchema.required, ['action', 'service', 'reason']);
      assert.equal(tool.annotations.readOnlyHint, true);
      const unknown = await c.call('tools/call', { name: 'nope', arguments: {} });
      assert.equal(unknown.error.code, -32602);
      const missing = await c.call('no/such/method');
      assert.equal(missing.error.code, -32601);
    } finally {
      c.close();
    }
  });

  it('falls back to a supported version for unknown client versions, and supports stateless 2026-07-28', async () => {
    const c = new Mcp();
    try {
      const init = await c.call('initialize', { protocolVersion: '1999-01-01', capabilities: {} });
      assert.equal(init.result.protocolVersion, '2025-11-25');
      const old = new Mcp();
      const init2 = await old.call('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
      assert.equal(init2.result.protocolVersion, '2024-11-05');
      old.close();
      const disc = await c.call('server/discover', {});
      assert.ok(disc.result.supportedVersions.includes('2026-07-28'));
      assert.equal(disc.result.resultType, 'complete');
      const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' };
      const list = await c.call('tools/list', { _meta: meta });
      assert.equal(list.result.resultType, 'complete');
      assert.equal(typeof list.result.ttlMs, 'number');
      const bad = await c.call('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '1999-01-01' } });
      assert.equal(bad.error.code, -32022);
    } finally {
      c.close();
    }
  });

  it('DENY: agent deploy to checkout-ledger during freeze returns a festive explanation', async () => {
    const c = new Mcp();
    try {
      await c.call('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
      const r = await c.call('tools/call', {
        name: 'frostlock_request_action',
        arguments: { action: 'deploy hotfix', service: 'checkout-ledger', reason: 'Fix NYE promo bug' },
      });
      assert.equal(r.result.isError, true);
      assert.match(r.result.content[0].text, /Maya Lin/);
      assert.match(r.result.content[0].text, /two humans/);
      assert.equal(r.result.structuredContent.decision, 'DENY');
      assert.equal(r.result.structuredContent.action, 'DeployRelease');
      assert.ok(r.result.structuredContent.determiningPolicies.includes('forbid-agent-all-mutations-and-governance'));

      const flush = await c.call('tools/call', {
        name: 'frostlock_request_action',
        arguments: { action: 'FlushCache', service: 'cart-redis', reason: 'redis is hot' },
      });
      assert.equal(flush.result.isError, true);
      assert.match(flush.result.content[0].text, /shed promo traffic with a human witness/);
    } finally {
      c.close();
    }
  });

  it('ALLOW: read-only diagnostics during freeze, and deploys after the thaw', async () => {
    const c = new Mcp();
    try {
      await c.call('initialize', { protocolVersion: '2025-11-25', capabilities: {} });
      const r = await c.call('tools/call', {
        name: 'frostlock_request_action',
        arguments: { action: 'ReadDiagnostics', service: 'cart-redis', reason: 'check memory' },
      });
      assert.equal(r.result.isError, false);
      assert.equal(r.result.structuredContent.decision, 'ALLOW');
      assert.ok(r.result.structuredContent.determiningPolicies.includes('permit-attested-agent-read-diagnostics'));
    } finally {
      c.close();
    }
    const later = new Mcp(AFTER_FREEZE);
    try {
      await later.call('initialize', { protocolVersion: '2025-11-25', capabilities: {} });
      const r = await later.call('tools/call', {
        name: 'frostlock_request_action',
        arguments: { action: 'DeployRelease', service: 'checkout-ledger', reason: 'January release' },
      });
      assert.equal(r.result.isError, false);
      assert.equal(r.result.structuredContent.reason, 'outside-freeze-window');
    } finally {
      later.close();
    }
  });
});

describe('frostlock install / uninstall / status', () => {
  it('merges .claude/settings.json + .mcp.json idempotently without clobbering, and uninstalls cleanly', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-install-'));
    fs.mkdirSync(path.join(dir, '.claude'));
    const existing = {
      permissions: { allow: ['Bash(npm test)'] },
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }] },
    };
    fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify(existing));
    fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));

    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: env() });
    assert.equal(run('install', 'claude-code', '--dir', dir).status, 0);
    const first = fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8');
    assert.equal(run('install', 'claude-code', '--dir', dir).status, 0);
    const second = fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8');
    assert.equal(first, second, 'install must be idempotent');

    const s = JSON.parse(second);
    assert.deepEqual(s.permissions, existing.permissions);
    const cmds = s.hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => `${g.matcher}:${h.command}`));
    assert.ok(cmds.includes('Bash:echo mine'));
    assert.equal(cmds.filter((c) => c.startsWith('Bash:') && c.includes('frostlock-hook.mjs')).length, 1);
    assert.ok(cmds.some((c) => c.startsWith('Edit|Write') && c.includes(HOOK)));
    const mcp = JSON.parse(fs.readFileSync(path.join(dir, '.mcp.json'), 'utf8'));
    assert.equal(mcp.mcpServers.other.command, 'x');
    assert.deepEqual(mcp.mcpServers.frostlock.args, [MCP_SERVER]);

    const status = run('status', '--dir', dir, '--json');
    const st = JSON.parse(status.stdout);
    assert.equal(st.active, true);
    assert.ok(st.installed.includes('claude-code hook'));
    assert.ok(st.ownersOnHoliday.some((o) => o.name === 'Maya Lin'));

    assert.equal(run('uninstall', '--dir', dir).status, 0);
    const after = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(after, existing);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.mcp.json'), 'utf8')).mcpServers.frostlock, undefined);
  });

  it('dry-run writes nothing; cursor install writes .cursor/hooks.json + .cursor/mcp.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-cursor-'));
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: env() });
    const dry = run('install', 'claude-code', '--dir', dir, '--dry-run');
    assert.equal(dry.status, 0);
    assert.match(dry.stdout, /frostlock-hook\.mjs/);
    assert.equal(fs.existsSync(path.join(dir, '.claude')), false);
    assert.equal(run('install', 'cursor', '--dir', dir).status, 0);
    const hooks = JSON.parse(fs.readFileSync(path.join(dir, '.cursor', 'hooks.json'), 'utf8'));
    assert.equal(hooks.version, 1);
    assert.ok(hooks.hooks.beforeShellExecution[0].command.includes('frostlock-cursor-hook.mjs'));
    assert.ok(JSON.parse(fs.readFileSync(path.join(dir, '.cursor', 'mcp.json'), 'utf8')).mcpServers.frostlock);
  });
});
