import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { FrostlockCedarEngine } from '../src/cedar-engine.js';
import { createKeyring } from '../src/crypto.js';
import { createInitialActors, createInitialFreezeWindow, createInitialServices } from '../src/domain.js';
import { ImmutableAuditLedger } from '../src/ledger.js';
import { EphemeralBreakGlassProxy } from '../src/local-proxy.js';
import { DualCustodySagaEngine } from '../src/saga-engine.js';
import { IsolatedTargetCluster } from '../src/targets.js';
import { EphemeralTcpTunnelManager } from '../src/tcp-tunnel.js';

describe('Real L4 Raw TCP Ephemeral Tunnel & TCP RST Severance', () => {
  let targets: IsolatedTargetCluster | null = null;
  let proxy: EphemeralBreakGlassProxy | null = null;
  let tcpMgr: EphemeralTcpTunnelManager | null = null;

  afterEach(async () => {
    tcpMgr?.reset();
    await proxy?.stop();
    await targets?.stop();
    tcpMgr = null;
    proxy = null;
    targets = null;
  });

  it('forwards raw TCP commands, blocks FlushCache & Tier 0 write escalation, and sends TCP RST at TTL expiry', async () => {
    const keyring = createKeyring('tcp-l4-test');
    const cedar = new FrostlockCedarEngine();
    const ledger = new ImmutableAuditLedger(keyring);
    const actors = createInitialActors();
    const services = createInitialServices();
    const freezeWindow = createInitialFreezeWindow();

    targets = new IsolatedTargetCluster();
    await targets.start(services);
    tcpMgr = new EphemeralTcpTunnelManager({ targets, ledger });
    proxy = new EphemeralBreakGlassProxy({
      keyring,
      targets,
      ledger,
      hooks: {
        onLeaseSevered: (l) => tcpMgr?.severTunnel(l.leaseId, l.severReason ?? 'TTL_EXPIRED'),
      },
    });
    await proxy.start(0);

    const saga = new DualCustodySagaEngine({ keyring, cedar, ledger, proxy });
    const req = saga.requestLease(
      {
        incidentId: 'INC-TCP-1',
        requesterId: 'alice',
        targetServiceId: 'promo-engine',
        action: 'ReadDiagnostics',
        ttlSeconds: 2,
        justification: 'L4 TCP severance proof',
      },
      actors,
      services,
      freezeWindow,
    );
    assert.ok(req.lease);
    const lease = req.lease;
    const tcpPort = await tcpMgr.openTunnel(lease);
    assert.ok(tcpPort > 0);

    let transcript = '';
    const closedAtMs = await new Promise<number>((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: tcpPort }, () => {
        sock.write('diag\n');
        setTimeout(() => sock.write('flush-cache\n'), 150);
        setTimeout(() => sock.write('shed\n'), 300);
      });
      sock.on('data', (chunk) => {
        transcript += chunk.toString('utf8');
      });
      sock.on('error', () => {
        // TCP RST triggers ECONNRESET — expected on physical severance!
      });
      sock.on('close', () => resolve(Date.now()));
      setTimeout(() => reject(new Error('L4 TCP socket failed to sever on expiry')), 5000);
    });

    assert.ok(transcript.includes('[FROSTLOCK L4 TCP] connected'), 'Missing L4 connect banner');
    assert.ok(transcript.includes('[200 OK promo-engine]'), 'Missing live target diag output');
    assert.ok(transcript.includes('POLICY_HARD_BLOCK'), 'Missing FlushCache hard-block');
    assert.ok(transcript.includes('LEASE_ACTION_ESCALATION_DENIED'), 'Missing Tier 0 shed block');
    assert.ok(closedAtMs >= lease.expiresAtMs - 50, 'TCP socket closed prematurely');

    // Connecting AFTER expiry must fail with ECONNREFUSED because listener closed
    const postErr = await new Promise<string>((resolve) => {
      const s = net.createConnection({ host: '127.0.0.1', port: tcpPort });
      s.on('error', (err) => resolve((err as NodeJS.ErrnoException).code ?? err.message));
      s.on('connect', () => {
        s.destroy();
        resolve('CONNECTED');
      });
    });
    assert.notEqual(postErr, 'CONNECTED', 'Expired L4 TCP listener must refuse post-expiry connections');
  });
});
