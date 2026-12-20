import http from 'node:http';
import type { ServiceNode } from './domain.js';

export interface TargetRuntimeState {
  serviceId: string;
  port: number;
  server: http.Server;
  trafficShedPct: number;
  featureFlags: Record<string, boolean>;
  latencyP99Ms: number;
  errorRatePct: number;
  rps: number;
  requestsServed: number;
  mutationsApplied: Array<{ atIso: string; action: string; detail: string }>;
}

export class IsolatedTargetCluster {
  private targets = new Map<string, TargetRuntimeState>();
  private openResponses = new Set<http.ServerResponse>();

  async start(services: ServiceNode[]): Promise<void> {
    await Promise.all(
      services.map(
        (svc) =>
          new Promise<void>((resolve, reject) => {
            const state: TargetRuntimeState = {
              serviceId: svc.id,
              port: 0,
              server: null as unknown as http.Server,
              trafficShedPct: 0,
              featureFlags:
                svc.id === 'promo-engine'
                  ? { WINTER_MEGA_BUNDLE_2026: true, COUPON_FANOUT_V2: true }
                  : { STRICT_FREEZE_GUARD: true },
              latencyP99Ms: svc.latencyP99Ms,
              errorRatePct: svc.errorRatePct,
              rps: svc.rps,
              requestsServed: 0,
              mutationsApplied: [],
            };

            const server = http.createServer((req, res) => {
              state.requestsServed += 1;
              const url = new URL(req.url ?? '/', 'http://127.0.0.1');

              if (req.method === 'GET' && url.pathname === '/health') {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ ok: true, serviceId: svc.id, frozen: svc.frozen }));
                return;
              }

              if (req.method === 'GET' && url.pathname === '/diag') {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(
                  JSON.stringify({
                    serviceId: svc.id,
                    tier: svc.tier,
                    frozen: svc.frozen,
                    latencyP99Ms: state.latencyP99Ms,
                    errorRatePct: state.errorRatePct,
                    rps: state.rps,
                    trafficShedPct: state.trafficShedPct,
                    featureFlags: state.featureFlags,
                    mutationsApplied: state.mutationsApplied.slice(-5),
                    sampledAtIso: new Date().toISOString(),
                  }),
                );
                return;
              }

              if (req.method === 'GET' && url.pathname === '/stream') {
                res.writeHead(200, {
                  'content-type': 'application/x-ndjson',
                  'cache-control': 'no-cache',
                  connection: 'keep-alive',
                });
                this.openResponses.add(res);
                let seq = 0;
                const emit = () => {
                  seq += 1;
                  const frame = {
                    seq,
                    serviceId: svc.id,
                    atIso: new Date().toISOString(),
                    latencyP99Ms: Math.max(8, Math.round(state.latencyP99Ms + (Math.random() - 0.5) * 6)),
                    errorRatePct: Number(Math.max(0, state.errorRatePct).toFixed(2)),
                    trafficShedPct: state.trafficShedPct,
                    rps: state.rps,
                    msg: `telemetry-frame-${seq}`,
                  };
                  try {
                    res.write(`${JSON.stringify(frame)}\n`);
                  } catch {
                    clearInterval(interval);
                    this.openResponses.delete(res);
                  }
                };
                emit();
                const interval = setInterval(emit, 250);
                req.on('close', () => {
                  clearInterval(interval);
                  this.openResponses.delete(res);
                });
                return;
              }

              if (req.method === 'POST' && url.pathname === '/action/ShedTraffic') {
                if (!svc.allowlistedMitigations.includes('ShedTraffic')) {
                  res.writeHead(403, { 'content-type': 'application/json' });
                  res.end(JSON.stringify({ error: 'TARGET_DENIES_SHED', serviceId: svc.id }));
                  return;
                }
                state.trafficShedPct = 80;
                state.latencyP99Ms = 64;
                state.errorRatePct = 0.3;
                state.rps = Math.round(svc.rps * 0.2);
                const detail = 'Applied 80% non-critical promo traffic shed; edge-ingress fails open within 120ms.';
                state.mutationsApplied.push({
                  atIso: new Date().toISOString(),
                  action: 'ShedTraffic',
                  detail,
                });
                // Relief cascades downstream to cart-redis and checkout-ledger in demo telemetry
                const redis = this.targets.get('cart-redis');
                const checkout = this.targets.get('checkout-ledger');
                if (svc.id === 'promo-engine' && redis && checkout) {
                  redis.latencyP99Ms = 6;
                  redis.errorRatePct = 0.0;
                  checkout.latencyP99Ms = 74;
                  checkout.errorRatePct = 0.1;
                }
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ ok: true, serviceId: svc.id, action: 'ShedTraffic', detail, state: { latencyP99Ms: state.latencyP99Ms, errorRatePct: state.errorRatePct, trafficShedPct: state.trafficShedPct } }));
                return;
              }

              if (req.method === 'POST' && url.pathname === '/action/ToggleFeatureFlag') {
                if (!svc.allowlistedMitigations.includes('ToggleFeatureFlag')) {
                  res.writeHead(403, { 'content-type': 'application/json' });
                  res.end(JSON.stringify({ error: 'TARGET_DENIES_FLAG_TOGGLE', serviceId: svc.id }));
                  return;
                }
                state.featureFlags.WINTER_MEGA_BUNDLE_2026 = false;
                state.latencyP99Ms = 58;
                state.errorRatePct = 0.2;
                const detail = 'Disabled feature flag WINTER_MEGA_BUNDLE_2026; reverted to static cached offers.';
                state.mutationsApplied.push({
                  atIso: new Date().toISOString(),
                  action: 'ToggleFeatureFlag',
                  detail,
                });
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ ok: true, serviceId: svc.id, action: 'ToggleFeatureFlag', detail }));
                return;
              }

              if (req.method === 'POST' && url.pathname === '/action/BreakHolidayDnd') {
                const detail = 'Escalated page dispatched to on-call holiday owner with dual-witness audit hash.';
                state.mutationsApplied.push({
                  atIso: new Date().toISOString(),
                  action: 'BreakHolidayDnd',
                  detail,
                });
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ ok: true, serviceId: svc.id, action: 'BreakHolidayDnd', detail }));
                return;
              }

              // Defense-in-depth hard block for unallowlisted mutating verbs
              res.writeHead(403, { 'content-type': 'application/json' });
              res.end(
                JSON.stringify({
                  error: 'TARGET_HARD_BLOCK',
                  serviceId: svc.id,
                  message: `Endpoint ${req.method} ${url.pathname} is blocked by target freeze guard.`,
                }),
              );
            });

            server.on('error', reject);
            server.listen(0, '127.0.0.1', () => {
              const addr = server.address();
              if (addr && typeof addr === 'object') {
                state.port = addr.port;
                state.server = server;
                this.targets.set(svc.id, state);
                resolve();
              } else {
                reject(new Error(`Failed to bind target ${svc.id}`));
              }
            });
          }),
      ),
    );
  }

  getPort(serviceId: string): number | undefined {
    return this.targets.get(serviceId)?.port;
  }

  getSnapshot(serviceId: string): Pick<TargetRuntimeState, 'trafficShedPct' | 'featureFlags' | 'latencyP99Ms' | 'errorRatePct' | 'rps' | 'requestsServed' | 'mutationsApplied'> | undefined {
    const t = this.targets.get(serviceId);
    if (!t) return undefined;
    return {
      trafficShedPct: t.trafficShedPct,
      featureFlags: { ...t.featureFlags },
      latencyP99Ms: t.latencyP99Ms,
      errorRatePct: t.errorRatePct,
      rps: t.rps,
      requestsServed: t.requestsServed,
      mutationsApplied: [...t.mutationsApplied],
    };
  }

  reset(services: ServiceNode[]): void {
    for (const svc of services) {
      const t = this.targets.get(svc.id);
      if (!t) continue;
      t.trafficShedPct = 0;
      t.latencyP99Ms = svc.latencyP99Ms;
      t.errorRatePct = svc.errorRatePct;
      t.rps = svc.rps;
      t.requestsServed = 0;
      t.mutationsApplied = [];
      t.featureFlags =
        svc.id === 'promo-engine'
          ? { WINTER_MEGA_BUNDLE_2026: true, COUPON_FANOUT_V2: true }
          : { STRICT_FREEZE_GUARD: true };
    }
  }

  async stop(): Promise<void> {
    for (const res of this.openResponses) {
      res.destroy();
    }
    this.openResponses.clear();
    await Promise.all(
      [...this.targets.values()].map(
        (t) =>
          new Promise<void>((resolve) => {
            t.server.close(() => resolve());
          }),
      ),
    );
    this.targets.clear();
  }
}
