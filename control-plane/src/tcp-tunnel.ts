import net from 'node:net';
import type { LeaseRecord } from './domain.js';
import type { ImmutableAuditLedger } from './ledger.js';
import type { IsolatedTargetCluster } from './targets.js';

export interface ActiveTcpTunnel {
  leaseId: string;
  serviceId: string;
  port: number;
  server: net.Server;
  sockets: Set<net.Socket>;
  bytesTx: number;
  bytesRx: number;
  closed: boolean;
}

/**
 * Genuine L4 Raw TCP Ephemeral Break-Glass Tunnel Manager.
 * Opens a dedicated loopback TCP forwarder port bound strictly to an active lease,
 * forwards verified command frames to the isolated target, and invokes `resetAndDestroy()`
 * (real TCP RST) on every active socket the exact millisecond the lease expires or is revoked.
 */
export class EphemeralTcpTunnelManager {
  private tunnels = new Map<string, ActiveTcpTunnel>();
  private readonly targets: IsolatedTargetCluster;
  private readonly ledger: ImmutableAuditLedger;
  private readonly onTerminalEvent?: (ev: {
    leaseId: string;
    serviceId: string;
    line: string;
    tone: 'ok' | 'warn' | 'err' | 'sys';
  }) => void;

  constructor(params: {
    targets: IsolatedTargetCluster;
    ledger: ImmutableAuditLedger;
    onTerminalEvent?: (ev: {
      leaseId: string;
      serviceId: string;
      line: string;
      tone: 'ok' | 'warn' | 'err' | 'sys';
    }) => void;
  }) {
    this.targets = params.targets;
    this.ledger = params.ledger;
    this.onTerminalEvent = params.onTerminalEvent;
  }

  getTunnelPort(leaseId: string): number | undefined {
    const t = this.tunnels.get(leaseId);
    return t && !t.closed ? t.port : undefined;
  }

  getTunnelMetrics(leaseId: string): { port: number; activeSockets: number; bytesTx: number; bytesRx: number; closed: boolean } | null {
    const t = this.tunnels.get(leaseId);
    if (!t) return null;
    return {
      port: t.port,
      activeSockets: t.sockets.size,
      bytesTx: t.bytesTx,
      bytesRx: t.bytesRx,
      closed: t.closed,
    };
  }

  async openTunnel(lease: LeaseRecord): Promise<number> {
    const existing = this.tunnels.get(lease.leaseId);
    if (existing && !existing.closed) return existing.port;

    return new Promise((resolve, reject) => {
      const tunnel: ActiveTcpTunnel = {
        leaseId: lease.leaseId,
        serviceId: lease.targetServiceId,
        port: 0,
        server: null as unknown as net.Server,
        sockets: new Set(),
        bytesTx: 0,
        bytesRx: 0,
        closed: false,
      };

      const server = net.createServer((socket) => {
        if (tunnel.closed || lease.status !== 'ACTIVE' || Date.now() >= lease.expiresAtMs) {
          socket.write('[FROSTLOCK] 4401 LEASE_EXPIRED — TCP RST\n');
          socket.resetAndDestroy();
          return;
        }

        tunnel.sockets.add(socket);
        const banner = `[FROSTLOCK L4 TCP] connected lease=${lease.leaseId} target=${lease.targetServiceId} tier=${lease.tier} action=${lease.action}\n`;
        tunnel.bytesTx += Buffer.byteLength(banner);
        socket.write(banner);

        let buf = '';
        socket.on('data', async (chunk) => {
          tunnel.bytesRx += chunk.length;
          buf += chunk.toString('utf8');
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() ?? '';
          for (const rawLine of lines) {
            const cmd = rawLine.trim();
            if (!cmd) continue;
            const out = await this.executeCommand(lease, cmd);
            if (!socket.destroyed) {
              const payload = `${out.output}\n`;
              tunnel.bytesTx += Buffer.byteLength(payload);
              socket.write(payload);
            }
          }
        });

        const cleanup = () => tunnel.sockets.delete(socket);
        socket.on('close', cleanup);
        socket.on('error', cleanup);
      });

      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (!addr || typeof addr !== 'object') {
          reject(new Error('Failed to bind ephemeral L4 TCP tunnel'));
          return;
        }
        tunnel.port = addr.port;
        tunnel.server = server;
        this.tunnels.set(lease.leaseId, tunnel);
        resolve(tunnel.port);
      });
    });
  }

  /**
   * Executes a single break-glass terminal command through the active lease boundary.
   * Shared by raw TCP clients AND the live interactive browser Break-Glass Terminal.
   */
  async executeCommand(
    lease: LeaseRecord,
    rawCommand: string,
  ): Promise<{ ok: boolean; code: string; output: string }> {
    const cmd = rawCommand.trim();
    const parts = cmd.split(/\s+/);
    const verb = (parts[0] ?? '').toLowerCase();

    if (lease.status !== 'ACTIVE' || Date.now() >= lease.expiresAtMs) {
      lease.packetsRejectedPostExpiry += 1;
      const msg = `[FROSTLOCK] 4401 LEASE_EXPIRED — tunnel severed; command '${cmd}' rejected.`;
      this.onTerminalEvent?.({ leaseId: lease.leaseId, serviceId: lease.targetServiceId, line: msg, tone: 'err' });
      return { ok: false, code: 'LEASE_EXPIRED', output: msg };
    }

    if (verb === 'help') {
      return {
        ok: true,
        code: 'OK',
        output: 'Available break-glass commands: diag | metrics | flags | shed | toggle-flag | flush-cache | deploy | whoami',
      };
    }

    if (verb === 'whoami') {
      return {
        ok: true,
        code: 'OK',
        output: `principal=${lease.principalId} tier=${lease.tier} target=${lease.targetServiceId} action=${lease.action} sts_tag=frostlock:breakglass=true ttl_rem=${Math.max(0, lease.expiresAtMs - Date.now())}ms`,
      };
    }

    // Hard-blocked destructive commands even with an active Tier 1/2 lease
    if (['flush-cache', 'flush', 'deploy', 'drop', 'migrate', 'rm', 'escalate'].includes(verb)) {
      const msg = `[CEDAR + PROXY 403 POLICY_HARD_BLOCK] Destructive verb '${cmd}' is unconditionally forbidden during holiday code freeze.`;
      lease.tunnelCommands.push({
        atIso: new Date().toISOString(),
        command: `TCP> ${cmd}`,
        outcome: 'BLOCKED',
        statusCode: 403,
        detail: msg,
      });
      this.ledger.append({
        eventType: 'TUNNEL_REJECTED',
        actor: lease.principalId,
        serviceId: lease.targetServiceId,
        leaseId: lease.leaseId,
        summary: `Terminal command blocked (403 POLICY_HARD_BLOCK): ${cmd}`,
        payload: { command: cmd, transport: 'L4_TCP' },
      });
      this.onTerminalEvent?.({ leaseId: lease.leaseId, serviceId: lease.targetServiceId, line: msg, tone: 'err' });
      return { ok: false, code: 'POLICY_HARD_BLOCK', output: msg };
    }

    const targetPort = this.targets.getPort(lease.targetServiceId);
    if (!targetPort) {
      return { ok: false, code: 'TARGET_UNREACHABLE', output: `[ERR] target ${lease.targetServiceId} unreachable` };
    }

    // Read-only diagnostic verbs
    if (['diag', 'metrics', 'flags', 'status'].includes(verb)) {
      const resp = await fetch(`http://127.0.0.1:${targetPort}/diag`);
      const data = await resp.json() as Record<string, unknown>;
      lease.packetsForwarded += 1;
      const line = `[200 OK ${lease.targetServiceId}] p99=${data.latencyP99Ms}ms err=${data.errorRatePct}% rps=${data.rps} shed=${data.trafficShedPct}% flags=${JSON.stringify(data.featureFlags)}`;
      lease.tunnelCommands.push({
        atIso: new Date().toISOString(),
        command: `TCP> ${cmd}`,
        outcome: 'FORWARDED',
        statusCode: 200,
        detail: line,
      });
      this.onTerminalEvent?.({ leaseId: lease.leaseId, serviceId: lease.targetServiceId, line, tone: 'ok' });
      return { ok: true, code: 'OK', output: line };
    }

    // Tier 1 allowlisted write verbs
    if (verb === 'shed' || verb === 'shed-traffic' || verb === 'toggle-flag') {
      const targetAction = verb === 'toggle-flag' ? 'ToggleFeatureFlag' : 'ShedTraffic';
      if (lease.tier < 1 || lease.action !== targetAction) {
        const msg = `[PROXY 403 LEASE_ACTION_ESCALATION_DENIED] Lease authorizes ${lease.action} (Tier ${lease.tier}); cannot run ${targetAction}.`;
        lease.tunnelCommands.push({
          atIso: new Date().toISOString(),
          command: `TCP> ${cmd}`,
          outcome: 'BLOCKED',
          statusCode: 403,
          detail: msg,
        });
        this.ledger.append({
          eventType: 'TUNNEL_REJECTED',
          actor: lease.principalId,
          serviceId: lease.targetServiceId,
          leaseId: lease.leaseId,
          summary: `Terminal escalation blocked: ${cmd}`,
          payload: { command: cmd, leaseAction: lease.action },
        });
        this.onTerminalEvent?.({ leaseId: lease.leaseId, serviceId: lease.targetServiceId, line: msg, tone: 'warn' });
        return { ok: false, code: 'LEASE_ACTION_ESCALATION_DENIED', output: msg };
      }

      const resp = await fetch(`http://127.0.0.1:${targetPort}/action/${targetAction}`, { method: 'POST' });
      const data = await resp.json() as Record<string, unknown>;
      lease.packetsForwarded += 1;
      const line = resp.ok
        ? `[200 APPLIED ${targetAction}] ${String(data.detail ?? 'mitigation succeeded')}`
        : `[${resp.status} DENIED] ${JSON.stringify(data)}`;
      lease.tunnelCommands.push({
        atIso: new Date().toISOString(),
        command: `TCP> ${cmd}`,
        outcome: resp.ok ? 'FORWARDED' : 'BLOCKED',
        statusCode: resp.status,
        detail: line,
      });
      this.onTerminalEvent?.({
        leaseId: lease.leaseId,
        serviceId: lease.targetServiceId,
        line,
        tone: resp.ok ? 'ok' : 'err',
      });
      return { ok: resp.ok, code: resp.ok ? 'APPLIED' : 'DENIED', output: line };
    }

    return {
      ok: false,
      code: 'UNKNOWN_COMMAND',
      output: `[400 UNKNOWN_COMMAND] '${cmd}' — try: diag | metrics | flags | shed | toggle-flag | flush-cache | deploy | whoami`,
    };
  }

  /**
   * Physically severs the L4 TCP listener and sends OS TCP RST (`resetAndDestroy()`)
   * to every open client socket bound to `leaseId`.
   */
  severTunnel(leaseId: string, reason: string): number {
    const tunnel = this.tunnels.get(leaseId);
    if (!tunnel || tunnel.closed) return 0;
    tunnel.closed = true;

    let destroyed = 0;
    for (const sock of tunnel.sockets) {
      destroyed += 1;
      try {
        sock.write(`^C [FROSTLOCK] TCP RST — ${reason} · EPHEMERAL CREDENTIALS REVOKED\n`);
      } catch {
        // ignore broken pipe
      }
      sock.resetAndDestroy();
    }
    tunnel.sockets.clear();
    tunnel.server.close();
    this.onTerminalEvent?.({
      leaseId,
      serviceId: tunnel.serviceId,
      line: `^C [FROSTLOCK] TCP RST (${reason}) — ${destroyed} raw L4 socket(s) destroyed; listener port :${tunnel.port} closed.`,
      tone: 'err',
    });
    return destroyed;
  }

  reset(): void {
    for (const id of [...this.tunnels.keys()]) {
      this.severTunnel(id, 'DEMO_RESET');
    }
    this.tunnels.clear();
  }
}
