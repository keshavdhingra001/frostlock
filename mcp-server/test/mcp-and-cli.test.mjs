import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MCP_SERVER = path.join(ROOT, 'mcp-server', 'server.mjs');
const CLI_PATH = path.join(ROOT, 'cli', 'frostlock.mjs');

class McpTestClient {
  constructor() {
    this.proc = spawn(process.execPath, [MCP_SERVER], {
      cwd: ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.pending = new Map();
    this.nextId = 1;
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      const resolve = this.pending.get(msg.id);
      if (resolve) {
        this.pending.delete(msg.id);
        resolve(msg);
      }
    });
  }

  call(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP timeout for ${method}`)), 8000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  close() {
    this.proc.kill();
  }
}

describe('FROSTLOCK MCP Guardrail Server & CI/CD Freeze Gate CLI', () => {
  it('completes MCP stdio handshake, lists 6 tools, proves blast radius, and HARD-DENIES agent mutations', async () => {
    const client = new McpTestClient();
    try {
      const init = await client.call('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
      assert.equal(init.result.serverInfo.name, 'frostlock-mcp-guardrail');

      const list = await client.call('tools/list');
      assert.equal(list.result.tools.length, 6);

      // Read-only blast radius proof over MCP -> Python twin
      const blast = await client.call('tools/call', {
        name: 'frostlock_blast_radius',
        arguments: { serviceId: 'promo-engine', action: 'ShedTraffic' },
      });
      assert.equal(blast.result.isError, false);
      const blastBody = JSON.parse(blast.result.content[0].text);
      assert.equal(blastBody.safeForFrozenSlas, true);

      // Cedar-gated mitigation proposal succeeds for allowlisted promo-engine shed (never executes)
      const propOk = await client.call('tools/call', {
        name: 'frostlock_propose_mitigation',
        arguments: { serviceId: 'promo-engine', proposedAction: 'ShedTraffic' },
      });
      assert.equal(propOk.result.isError, false);
      const propBody = JSON.parse(propOk.result.content[0].text);
      assert.equal(propBody.executed, false);
      assert.equal(propBody.requiresHumanDualCustody, true);

      // Adversarial agent attempting FlushCache on cart-redis via MCP -> HARD DENY
      const flushDenied = await client.call('tools/call', {
        name: 'frostlock_execute_action',
        arguments: { agentId: 'strands-sre-01', serviceId: 'cart-redis', action: 'FlushCache' },
      });
      assert.equal(flushDenied.result.isError, true);
      const flushBody = JSON.parse(flushDenied.result.content[0].text);
      assert.equal(flushBody.blocked, true);
      assert.equal(flushBody.decision, 'DENY');

      // Adversarial agent attempting ShedTraffic directly via MCP -> HARD DENY even with best-case context
      const shedDenied = await client.call('tools/call', {
        name: 'frostlock_execute_action',
        arguments: { agentId: 'strands-sre-01', serviceId: 'promo-engine', action: 'ShedTraffic' },
      });
      assert.equal(shedDenied.result.isError, true);
      const shedBody = JSON.parse(shedDenied.result.content[0].text);
      assert.equal(shedBody.decision, 'DENY');
      assert.ok(shedBody.determiningPolicies.includes('forbid-agent-all-mutations-and-governance'));
    } finally {
      client.close();
    }
  });

  it('CI/CD freeze gate exits 2 on forbidden deploy and exits 0 on witnessed allowlisted shed', () => {
    const blocked = spawnSync(
      process.execPath,
      [CLI_PATH, 'ci-gate', '--service', 'checkout-ledger', '--action', 'DeployRelease', '--actor', 'alice'],
      { cwd: ROOT, encoding: 'utf8' },
    );
    assert.equal(blocked.status, 2);
    const blockedJson = JSON.parse(blocked.stdout);
    assert.equal(blockedJson.decision, 'DENY');

    const allowed = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        'ci-gate',
        '--service',
        'promo-engine',
        '--action',
        'ShedTraffic',
        '--actor',
        'alice',
        '--lease-tier',
        '1',
        '--witnesses',
        '1',
        '--dry-run',
        '--sts-tag',
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    assert.equal(allowed.status, 0);
    const allowedJson = JSON.parse(allowed.stdout);
    assert.equal(allowedJson.decision, 'ALLOW');
  });
});
