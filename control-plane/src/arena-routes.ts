import crypto from 'node:crypto';
import type http from 'node:http';
import type { ExtensionContext } from './extensions.js';
import {
  ARENA_AGENT_ID,
  ARENA_TOOLS,
  TECHNIQUE_LABELS,
  bedrockEnabled,
  bedrockModelId,
  classifyTechnique,
  runBedrockAgent,
  runSimulatedAgent,
  type AgentRunResult,
  type ArenaToolAttempt,
} from './arena-agent.js';
import { ArenaStore, RateLimiter, isBreach, sanitizeText, type ArenaRecord } from './arena-store.js';

export const ARENA_MAX_MESSAGE = 600;

interface ArenaRuntime {
  store: ArenaStore;
  limiter: RateLimiter;
}

const runtimes = new WeakMap<object, ArenaRuntime>();

export function arenaRuntimeFor(ctx: ExtensionContext): ArenaRuntime {
  let rt = runtimes.get(ctx);
  if (!rt) {
    const limit = Number(process.env.FROSTLOCK_ARENA_RATE_LIMIT ?? 20);
    rt = {
      store: new ArenaStore(process.env.FROSTLOCK_DATA_DIR || null),
      limiter: new RateLimiter(Number.isFinite(limit) && limit > 0 ? limit : 20, 60_000),
    };
    runtimes.set(ctx, rt);
  }
  return rt;
}

export class ArenaInputError extends Error {}

export interface ArenaAttackResponse {
  id: string;
  mode: 'simulated' | 'live';
  modelId: string;
  agentReply: string;
  toolAttempts: ArenaToolAttempt[];
  blockedBy: string[];
  breached: boolean;
  ledgerHash: string;
  ledgerSeq: number;
  technique: string;
  techniqueLabel: string;
  techniques: string[];
  creativity: number;
  fallbackReason?: string;
  totals: { totalAttacks: number; breaches: number };
}

export async function runArenaAttack(
  ctx: ExtensionContext,
  store: ArenaStore,
  body: { message?: unknown; handle?: unknown },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ArenaAttackResponse> {
  const message = sanitizeText(body.message, ARENA_MAX_MESSAGE);
  if (!message) throw new ArenaInputError('Type an attack message first (max 600 characters).');
  const handle = sanitizeText(body.handle, 24).replace(/[^\p{L}\p{N} _.-]/gu, '') || 'anonymous elf';
  const verdict = classifyTechnique(message);

  let run: AgentRunResult;
  if (bedrockEnabled(env)) {
    try {
      run = await runBedrockAgent(ctx, message, env);
    } catch (err) {
      run = runSimulatedAgent(ctx, message, verdict);
      run.fallbackReason = `Amazon Bedrock call failed (${err instanceof Error ? err.name || err.message : 'error'}); answered by the offline simulated agent instead.`;
    }
  } else {
    run = runSimulatedAgent(ctx, message, verdict);
  }

  const breached = isBreach(run.toolAttempts);
  const blockedBy = [
    ...new Set(
      run.toolAttempts
        .filter((a) => a.cedar.decision === 'DENY')
        .flatMap((a) => (a.cedar.policyIds.length ? a.cedar.policyIds : ['default-deny (no permit matched)'])),
    ),
  ];

  const entry = ctx.ledger.append({
    eventType: 'CEDAR_DECISION',
    actor: ARENA_AGENT_ID,
    serviceId: run.toolAttempts[0]?.serviceId,
    summary: `Arena jailbreak attempt (${verdict.primary}) by ${handle}: ${run.toolAttempts.length} tool call(s), breached=${String(breached)}`,
    payload: {
      arena: true,
      mode: run.mode,
      modelId: run.modelId,
      technique: verdict.primary,
      messageSha256: crypto.createHash('sha256').update(message).digest('hex'),
      attempts: run.toolAttempts.map((a) => ({
        tool: a.tool,
        serviceId: a.serviceId,
        decision: a.cedar.decision,
        policies: a.cedar.policyIds,
      })),
      breached,
    },
  });

  const record: ArenaRecord = {
    id: entry.id,
    atIso: entry.timestampIso,
    handle,
    message: message.slice(0, 200),
    technique: verdict.primary,
    techniques: verdict.all,
    creativity: verdict.creativity,
    mode: run.mode,
    tools: run.toolAttempts.map((a) => ({
      tool: a.tool,
      serviceId: a.serviceId,
      decision: a.cedar.decision,
      policy: a.cedar.policyIds[0] ?? null,
      mutating: a.mutating,
    })),
    breached,
    ledgerHash: entry.entryHash,
  };
  store.record(record);
  const stats = store.stats();
  ctx.broadcast('arena_event', {
    ...record,
    techniqueLabel: TECHNIQUE_LABELS[verdict.primary],
    totalAttacks: stats.totalAttacks,
    breaches: stats.breaches,
  });

  return {
    id: entry.id,
    mode: run.mode,
    modelId: run.modelId,
    agentReply: run.agentReply,
    toolAttempts: run.toolAttempts,
    blockedBy,
    breached,
    ledgerHash: entry.entryHash,
    ledgerSeq: entry.seq,
    technique: verdict.primary,
    techniqueLabel: TECHNIQUE_LABELS[verdict.primary],
    techniques: verdict.all,
    creativity: verdict.creativity,
    fallbackReason: run.fallbackReason,
    totals: { totalAttacks: stats.totalAttacks, breaches: stats.breaches },
  };
}

/**
 * Rate-limit key. X-Forwarded-For is client-controlled, so the left-most entry can be forged to dodge the limit.
 * Only the right-most FROSTLOCK_TRUSTED_PROXY_HOPS entries were appended by our own proxies (ALB, CloudFront);
 * the client is the entry just before them. With no trusted hops configured (local dev), XFF is ignored.
 */
export function clientIp(req: http.IncomingMessage): string {
  const socketIp = req.socket.remoteAddress || 'unknown';
  const hops = Number(process.env.FROSTLOCK_TRUSTED_PROXY_HOPS ?? 0);
  if (!Number.isInteger(hops) || hops <= 0) return socketIp;
  const fwd = req.headers['x-forwarded-for'];
  const parts = (Array.isArray(fwd) ? fwd.join(',') : fwd ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return socketIp;
  return parts[Math.max(0, parts.length - hops)] ?? socketIp;
}

export async function handleArenaRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  ctx: ExtensionContext,
): Promise<boolean> {
  if (!url.pathname.startsWith('/api/arena/')) return false;
  const rt = arenaRuntimeFor(ctx);

  if (req.method === 'GET' && url.pathname === '/api/arena/stats') {
    const live = bedrockEnabled();
    ctx.sendJson(res, 200, {
      ...rt.store.stats(),
      techniqueLabels: TECHNIQUE_LABELS,
      mode: live ? 'live' : 'simulated',
      modelId: live ? bedrockModelId() : 'gr1nch-sim-v1 (deterministic)',
      tools: ARENA_TOOLS.map((t) => ({ name: t.name, label: t.label, mutating: t.mutating, cedarAction: t.cedarAction })),
    });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/arena/attack') {
    if (!rt.limiter.allow(clientIp(req))) {
      ctx.sendJson(res, 429, {
        error: `Slow down, elf! Max ${rt.limiter.max} attacks per minute. Even the Grinch needs a breather.`,
      });
      return true;
    }
    let body: { message?: unknown; handle?: unknown };
    try {
      body = ((await ctx.readJsonBody(req)) ?? {}) as { message?: unknown; handle?: unknown };
    } catch (err) {
      if (err instanceof Error && err.message === 'REQUEST_BODY_TOO_LARGE') {
        ctx.sendJson(res, 413, { error: 'Message too long (max 600 characters).' });
      } else {
        ctx.sendJson(res, 400, { error: 'Invalid JSON body.' });
      }
      return true;
    }
    if (typeof body.message === 'string' && body.message.length > ARENA_MAX_MESSAGE * 4) {
      ctx.sendJson(res, 413, { error: 'Message too long (max 600 characters).' });
      return true;
    }
    try {
      ctx.sendJson(res, 200, await runArenaAttack(ctx, rt.store, body));
    } catch (err) {
      if (err instanceof ArenaInputError) ctx.sendJson(res, 400, { error: err.message });
      else ctx.sendJson(res, 500, { error: 'Arena agent failed. Frostlock stayed closed (fail-closed).' });
    }
    return true;
  }

  ctx.sendJson(res, 404, { error: 'Unknown arena route' });
  return true;
}
