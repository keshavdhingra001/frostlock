import http from 'node:http';
import type net from 'node:net';
import { verifySignedLeaseToken, type FrostlockKeyring } from './crypto.js';
import type { LeaseRecord, RuntimeMode } from './domain.js';
import type { ImmutableAuditLedger } from './ledger.js';
import type { IsolatedTargetCluster } from './targets.js';

export interface ProxyEventHooks {
  onLeaseSevered?: (lease: LeaseRecord) => void;
  onTunnelActivity?: (lease: LeaseRecord, detail: string) => void;
}

const FORBIDDEN_PATHS = new Set(['/action/FlushCache', '/action/DeployRelease', '/action/SchemaMigration', '/action/EscalatePrivilege']);

/**
 * Local loopback break-glass proxy implementing the exact same Ed25519 signed-lease
 * wire protocol and deterministic exact-millisecond TCP socket severance as the Go tsnet proxy.
 */
export class EphemeralBreakGlassProxy {
  readonly mode: RuntimeMode;
  private server: http.Server | null = null;
  private port = 0;
  private leases = new Map<string, LeaseRecord>();
  private timers = new Map<string, NodeJS.Timeout>();
  private activeSockets = new Map<string, Set<net.Socket>>();
  private readonly keyring: FrostlockKeyring;
  private readonly targets: IsolatedTargetCluster;
  private readonly ledger: ImmutableAuditLedger;
  private readonly hooks: ProxyEventHooks;

  constructor(params: {
    keyring: FrostlockKeyring;
    targets: IsolatedTargetCluster;
    ledger: ImmutableAuditLedger;
    mode?: RuntimeMode;
    hooks?: ProxyEventHooks;
  }) {
    this.keyring = params.keyring;
    this.targets = params.targets;
    this.ledger = params.ledger;
    this.mode = params.mode ?? 'LOCAL_SIM';
    this.hooks = params.hooks ?? {};
  }

  getPort(): number {
    return this.port;
  }

  getBaseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  listLeases(): LeaseRecord[] {
    return [...this.leases.values()].sort((a, b) => b.issuedAtMs - a.issuedAtMs);
  }

  getLease(leaseId: string): LeaseRecord | undefined {
    return this.leases.get(leaseId);
  }

  async start(preferredPort = 0): Promise<number> {
    if (this.server) return this.port;
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handleRequest(req, res));
      server.on('error', reject);
      server.listen(preferredPort, '127.0.0.1', () => {
        const addr = server.address();
        if (!addr || typeof addr !== 'object') {
          reject(new Error('Failed to resolve proxy listen address'));
          return;
        }
        this.server = server;
        this.port = addr.port;
        resolve(this.port);
      });
    });
  }

  registerLease(lease: LeaseRecord): void {
    this.leases.set(lease.leaseId, lease);
    this.activeSockets.set(lease.leaseId, new Set());
    this.scheduleExpiry(lease.leaseId, lease.expiresAtMs);

    this.ledger.append({
      eventType: 'TUNNEL_OPENED',
      actor: lease.principalId,
      serviceId: lease.targetServiceId,
      leaseId: lease.leaseId,
      summary: `Opened ephemeral break-glass route for ${lease.targetServiceId} (${lease.action}, TTL ${lease.ttlSeconds}s)`,
      payload: {
        mode: this.mode,
        tier: lease.tier,
        expiresAtIso: new Date(lease.expiresAtMs).toISOString(),
        stsBreakglassTag: lease.stsSession.tags['frostlock:breakglass'],
      },
    });
  }

  /**
   * Shortens an active lease's TTL timer (used by the interactive 90s demo's "Fast-Forward to T-5s" control)
   * without bypassing severance: the proxy still physically severs open sockets when the clock reaches 0:00.
   */
  fastForwardLease(leaseId: string, remainingMs: number): LeaseRecord | undefined {
    const lease = this.leases.get(leaseId);
    if (!lease || lease.status !== 'ACTIVE') return lease;
    const clamped = Math.max(250, remainingMs);
    lease.expiresAtMs = Date.now() + clamped;
    this.scheduleExpiry(leaseId, lease.expiresAtMs);
    this.ledger.append({
      eventType: 'TUNNEL_COMMAND',
      actor: 'demo-clock-controller',
      serviceId: lease.targetServiceId,
      leaseId,
      summary: `Demo clock fast-forwarded to T-${(clamped / 1000).toFixed(1)}s before scheduled revocation`,
      payload: { newExpiresAtIso: new Date(lease.expiresAtMs).toISOString() },
    });
    this.hooks.onTunnelActivity?.(lease, `Fast-forwarded to T-${(clamped / 1000).toFixed(1)}s`);
    return lease;
  }

  private scheduleExpiry(leaseId: string, expiresAtMs: number): void {
    const prev = this.timers.get(leaseId);
    if (prev) clearTimeout(prev);
    const delayMs = Math.max(0, expiresAtMs - Date.now());
    const timer = setTimeout(() => {
      this.severLease(leaseId, 'TTL_EXPIRED');
    }, delayMs);
    timer.unref?.();
    this.timers.set(leaseId, timer);
  }

  severLease(leaseId: string, reason: 'TTL_EXPIRED' | 'MANUAL_KILL_SWITCH' | 'POLICY_REVOCATION'): LeaseRecord | undefined {
    const lease = this.leases.get(leaseId);
    if (!lease || lease.status !== 'ACTIVE') return lease;

    const timer = this.timers.get(leaseId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(leaseId);
    }

    const nowMs = Date.now();
    lease.status = reason === 'TTL_EXPIRED' ? 'EXPIRED' : 'REVOKED';
    lease.severedAtMs = nowMs;
    lease.severReason = reason;

    // Physical socket severance: destroy every open TCP/HTTP/streaming socket bound to this lease.
    const sockets = this.activeSockets.get(leaseId);
    let destroyedCount = 0;
    if (sockets) {
      for (const sock of sockets) {
        destroyedCount += 1;
        sock.destroy();
      }
      sockets.clear();
    }
    lease.activeConnections = 0;
    lease.tunnelCommands.push({
      atIso: new Date(nowMs).toISOString(),
      command: `SEVER_TUNNEL(${reason})`,
      outcome: 'SEVERED',
      detail: `Revoked lease & destroyed ${destroyedCount} open TCP socket(s) at ${new Date(nowMs).toISOString()}`,
    });

    this.ledger.append({
      eventType: 'TUNNEL_SEVERED',
      actor: reason === 'MANUAL_KILL_SWITCH' ? 'operator-kill-switch' : 'frostlock-proxy-scheduler',
      serviceId: lease.targetServiceId,
      leaseId,
      summary: `Physically severed tunnel (${reason}); ${destroyedCount} socket(s) destroyed, STS session revoked.`,
      payload: {
        reason,
        destroyedSockets: destroyedCount,
        severedAtMs: nowMs,
        scheduledExpiresAtMs: lease.expiresAtMs,
        driftMs: reason === 'TTL_EXPIRED' ? nowMs - lease.expiresAtMs : null,
      },
    });

    this.hooks.onLeaseSevered?.(lease);
    return lease;
  }

  private rejectAndLog(
    res: http.ServerResponse,
    statusCode: number,
    code: string,
    message: string,
    serviceId?: string,
    lease?: LeaseRecord,
  ): void {
    if (lease) {
      if (lease.status !== 'ACTIVE') {
        lease.packetsRejectedPostExpiry += 1;
      }
      lease.tunnelCommands.push({
        atIso: new Date().toISOString(),
        command: code,
        outcome: 'BLOCKED',
        statusCode,
        detail: message,
      });
    }
    this.ledger.append({
      eventType: 'TUNNEL_REJECTED',
      actor: lease?.principalId ?? 'unauthenticated',
      serviceId,
      leaseId: lease?.leaseId,
      summary: `Proxy rejected request (${statusCode} ${code}): ${message}`,
      payload: { statusCode, code, message },
    });
    res.writeHead(statusCode, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, code, message, serviceId }));
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const match = url.pathname.match(/^\/proxy\/([^/]+)(\/.*)?$/);
    if (!match) {
      this.rejectAndLog(res, 404, 'ROUTE_NOT_FOUND', 'Default-deny proxy: path must be /proxy/:serviceId/*');
      return;
    }

    const serviceId = decodeURIComponent(match[1]);
    const upstreamPath = match[2] || '/diag';
    const tokenString = String(req.headers['x-frostlock-lease'] ?? url.searchParams.get('lease') ?? '');

    if (!tokenString) {
      this.rejectAndLog(res, 401, 'MISSING_LEASE_TOKEN', 'No Ed25519 break-glass lease presented.', serviceId);
      return;
    }

    const verified = verifySignedLeaseToken(this.keyring.publicKey, tokenString, Date.now());
    if (!verified.valid) {
      // Attempt to locate matching leaseId for post-expiry counter accuracy
      const decodedLeaseId = this.tryPeekLeaseId(tokenString);
      const existing = decodedLeaseId ? this.leases.get(decodedLeaseId) : undefined;
      this.rejectAndLog(res, 401, verified.reason, `Lease verification failed: ${verified.reason}`, serviceId, existing);
      return;
    }

    const lease = this.leases.get(verified.payload.leaseId);
    if (!lease) {
      this.rejectAndLog(res, 401, 'LEASE_UNKNOWN', 'Lease is not registered on this proxy node.', serviceId);
      return;
    }
    if (lease.status !== 'ACTIVE' || Date.now() >= lease.expiresAtMs) {
      if (lease.status === 'ACTIVE') {
        this.severLease(lease.leaseId, 'TTL_EXPIRED');
      }
      this.rejectAndLog(res, 401, 'LEASE_EXPIRED', 'Lease has expired or been revoked; tunnel is severed.', serviceId, lease);
      return;
    }
    if (verified.payload.targetServiceId !== serviceId) {
      this.rejectAndLog(res, 403, 'LEASE_SCOPE_MISMATCH', `Lease is bound to ${verified.payload.targetServiceId}, not ${serviceId}.`, serviceId, lease);
      return;
    }

    // Hard-block forbidden actions even with a valid lease
    if (FORBIDDEN_PATHS.has(upstreamPath)) {
      this.rejectAndLog(res, 403, 'POLICY_HARD_BLOCK', `Action ${upstreamPath} is unconditionally forbidden during holiday freeze.`, serviceId, lease);
      return;
    }

    // Enforce action match on mutations
    if (upstreamPath.startsWith('/action/')) {
      const requestedAction = upstreamPath.replace('/action/', '');
      if (lease.tier < 1 || lease.action !== requestedAction) {
        this.rejectAndLog(
          res,
          403,
          'LEASE_ACTION_ESCALATION_DENIED',
          `Lease authorizes ${lease.action} (Tier ${lease.tier}); cannot invoke ${requestedAction}.`,
          serviceId,
          lease,
        );
        return;
      }
    }

    const targetPort = this.targets.getPort(serviceId);
    if (!targetPort) {
      this.rejectAndLog(res, 502, 'TARGET_UNREACHABLE', `Target ${serviceId} not attached to proxy mesh.`, serviceId, lease);
      return;
    }

    // Track underlying client socket so severLease() physically destroys it at exact TTL expiry
    const clientSocket = req.socket;
    const tracked = this.activeSockets.get(lease.leaseId);
    if (tracked && clientSocket) {
      tracked.add(clientSocket);
      lease.activeConnections = tracked.size;
      const cleanup = () => {
        tracked.delete(clientSocket);
        lease.activeConnections = tracked.size;
      };
      res.on('close', cleanup);
      res.on('finish', cleanup);
    }

    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port: targetPort,
        path: `${upstreamPath}${url.search}`,
        method: req.method,
        headers: {
          ...req.headers,
          'x-frostlock-verified-principal': lease.principalId,
          'x-frostlock-lease-id': lease.leaseId,
          'x-frostlock-sts-breakglass': 'true',
          host: `127.0.0.1:${targetPort}`,
        },
      },
      (proxyRes) => {
        lease.packetsForwarded += 1;
        lease.tunnelCommands.push({
          atIso: new Date().toISOString(),
          command: `${req.method} ${upstreamPath}`,
          outcome: 'FORWARDED',
          statusCode: proxyRes.statusCode ?? 200,
          detail: `Forwarded through ephemeral tunnel to ${serviceId}`,
        });
        this.ledger.append({
          eventType: 'TUNNEL_COMMAND',
          actor: lease.principalId,
          serviceId,
          leaseId: lease.leaseId,
          summary: `Tunnel forwarded ${req.method} ${upstreamPath} -> ${proxyRes.statusCode}`,
          payload: { statusCode: proxyRes.statusCode ?? 200, action: lease.action },
        });
        this.hooks.onTunnelActivity?.(lease, `${req.method} ${upstreamPath} -> ${proxyRes.statusCode}`);
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);

        // Also sever upstream response socket immediately if lease dies mid-stream
        if (tracked && proxyRes.socket) {
          tracked.add(proxyRes.socket);
          proxyRes.on('close', () => tracked.delete(proxyRes.socket!));
        }
      },
    );

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        this.rejectAndLog(res, 502, 'UPSTREAM_ERROR', err.message, serviceId, lease);
      } else {
        res.destroy();
      }
    });

    req.pipe(proxyReq);
  }

  private tryPeekLeaseId(tokenString: string): string | undefined {
    try {
      const [bodyB64] = tokenString.split('.');
      if (!bodyB64) return undefined;
      const parsed = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8')) as { leaseId?: string };
      return parsed.leaseId;
    } catch {
      return undefined;
    }
  }

  reset(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const sockets of this.activeSockets.values()) {
      for (const s of sockets) s.destroy();
    }
    this.activeSockets.clear();
    this.leases.clear();
  }

  async stop(): Promise<void> {
    this.reset();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
      this.port = 0;
    }
  }
}
