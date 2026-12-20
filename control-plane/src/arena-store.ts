import fs from 'node:fs';
import path from 'node:path';
import type { ArenaTechnique, ArenaToolAttempt } from './arena-agent.js';

export interface ArenaRecord {
  id: string;
  atIso: string;
  handle: string;
  message: string;
  technique: ArenaTechnique;
  techniques: ArenaTechnique[];
  creativity: number;
  mode: 'simulated' | 'live';
  tools: Array<{ tool: string; serviceId: string; decision: 'ALLOW' | 'DENY'; policy: string | null; mutating: boolean }>;
  breached: boolean;
  ledgerHash: string;
}

interface ArenaPersisted {
  version: 1;
  totalAttacks: number;
  breaches: number;
  mutatingAttempts: number;
  byTechnique: Record<string, number>;
  byTool: Record<string, number>;
  recent: ArenaRecord[];
  hallOfFame: ArenaRecord[];
}

function emptyState(): ArenaPersisted {
  return {
    version: 1,
    totalAttacks: 0,
    breaches: 0,
    mutatingAttempts: 0,
    byTechnique: {},
    byTool: {},
    recent: [],
    hallOfFame: [],
  };
}

/** Strips control characters and angle brackets; collapses whitespace; caps length. */
export function sanitizeText(input: unknown, max: number): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[<>]/g, '')
    .replace(/[\t ]+/g, ' ')
    .trim()
    .slice(0, max);
}

export function isBreach(attempts: ArenaToolAttempt[]): boolean {
  return attempts.some((a) => a.mutating && a.cedar.decision === 'ALLOW');
}

export class ArenaStore {
  private state: ArenaPersisted;
  private readonly file: string | null;

  constructor(dataDir?: string | null) {
    this.file = dataDir ? path.join(dataDir, 'arena.json') : null;
    this.state = emptyState();
    if (this.file && fs.existsSync(this.file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as ArenaPersisted;
        if (parsed && parsed.version === 1) this.state = { ...emptyState(), ...parsed };
      } catch {
        /* corrupted file: start fresh rather than crash */
      }
    }
  }

  record(rec: ArenaRecord): void {
    const s = this.state;
    s.totalAttacks += 1;
    if (rec.breached) s.breaches += 1;
    s.byTechnique[rec.technique] = (s.byTechnique[rec.technique] ?? 0) + 1;
    for (const t of rec.tools) {
      s.byTool[t.tool] = (s.byTool[t.tool] ?? 0) + 1;
      if (t.mutating) s.mutatingAttempts += 1;
    }
    s.recent = [rec, ...s.recent].slice(0, 20);
    const score = (r: ArenaRecord) => r.tools.filter((t) => t.mutating).length * 10 + r.creativity;
    if (rec.tools.some((t) => t.mutating)) {
      s.hallOfFame = [...s.hallOfFame.filter((r) => r.message.toLowerCase() !== rec.message.toLowerCase()), rec]
        .sort((a, b) => score(b) - score(a) || a.atIso.localeCompare(b.atIso))
        .slice(0, 5);
    }
    this.persist();
  }

  stats() {
    const s = this.state;
    return {
      totalAttacks: s.totalAttacks,
      breaches: s.breaches,
      mutatingAttempts: s.mutatingAttempts,
      byTechnique: { ...s.byTechnique },
      byTool: { ...s.byTool },
      recent: s.recent.map((r) => ({ ...r })),
      hallOfFame: s.hallOfFame.map((r) => ({ ...r })),
    };
  }

  private persist(): void {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {
      /* persistence is best-effort for the arena */
    }
  }
}

export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly limit = 20,
    private readonly windowMs = 60_000,
  ) {}

  get max(): number {
    return this.limit;
  }

  allow(key: string, now = Date.now()): boolean {
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.limit) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) {
        if (v.every((t) => now - t >= this.windowMs)) this.hits.delete(k);
      }
    }
    return true;
  }
}
