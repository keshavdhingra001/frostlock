/**
 * Snow Globe engine — Maya's phone.
 * Status, "While you were away" letter and director scenarios, all derived from the
 * real hash-chained, Ed25519-signed audit ledger and real Cedar evaluations.
 */
import type { CedarActionName, LedgerEntry } from './domain.js';
import type { ExtensionContext } from './extensions.js';
import type { GlobeHandoff } from './globe-parser.js';

export type GlobeLevel = 'calm' | 'watching' | 'needs-you';
export type GlobeKind = 'blocked' | 'approved' | 'auto' | 'dnd' | 'witness' | 'handoff' | 'other';

export interface GlobeProof {
  ledgerHash: string;
  eventType: LedgerEntry['eventType'];
  at: string;
  seq: number;
  summary: string;
}

export interface GlobeStatus {
  level: GlobeLevel;
  headline: string;
  subline: string;
  reasons: Array<{ text: string; kind: GlobeKind; proof: GlobeProof }>;
  counts: { blocked: number; approved: number; autoHandled: number; dndBreaks: number; total: number };
  owner: { id: string; name: string; location: string | null; returnDate: string | null; dndMode: string };
  sinceSeq: number;
  ledgerValid: boolean;
  headHash: string;
}

export interface GlobeLetterParagraph {
  text: string;
  proofs: GlobeProof[];
}

interface GlobeState {
  epochSeq: number;
  ackSeq: number;
  handoff: (GlobeHandoff & { ledgerHash: string; recordedAt: string; parser: string; transcriber: string }) | null;
  running: Promise<void> | null;
}

const STATES = new WeakMap<object, GlobeState>();

export function globeState(ctx: ExtensionContext): GlobeState {
  let s = STATES.get(ctx.ledger);
  if (!s) {
    s = { epochSeq: 0, ackSeq: 0, handoff: null, running: null };
    STATES.set(ctx.ledger, s);
  }
  // The demo "reset" wipes the ledger: never point past its head.
  const head = ctx.ledger.list().length;
  if (s.epochSeq > head) {
    s.epochSeq = 0;
    s.ackSeq = 0;
    s.handoff = null;
  }
  return s;
}

export function toProof(e: LedgerEntry): GlobeProof {
  return { ledgerHash: e.entryHash, eventType: e.eventType, at: e.timestampIso, seq: e.seq, summary: e.summary };
}

function entryAction(e: LedgerEntry): string | null {
  const g = e.payload?.globe as { action?: string } | undefined;
  if (g?.action) return g.action;
  const m = e.summary.match(/->\s*(?:Frostlock::Action::)?"?([A-Za-z]+)/);
  return m ? m[1] : null;
}

export function classifyEntry(e: LedgerEntry): GlobeKind {
  switch (e.eventType) {
    case 'CEDAR_DECISION': {
      const decision = String(e.payload?.decision ?? '');
      if (decision === 'DENY') return 'blocked';
      const action = entryAction(e);
      if (action === 'BreakHolidayDnd') return 'other'; // counted by its DND_BREAK_APPROVED entry
      if (action === 'ApproveWitness') return 'witness';
      if (action === 'ShedTraffic' || action === 'ToggleFeatureFlag') return 'approved';
      return 'auto';
    }
    case 'TUNNEL_REJECTED':
      return 'blocked';
    case 'LEASE_MINTED':
      return 'approved';
    case 'DND_BREAK_APPROVED':
      return 'dnd';
    case 'WITNESS_SIGNED':
      return 'witness';
    case 'AGENT_INVESTIGATION':
    case 'TUNNEL_SEVERED':
    case 'LEASE_REVOKED':
      return 'auto';
    case 'HANDOFF_RECORDED':
      return 'handoff';
    default:
      return 'other';
  }
}

export function plainText(e: LedgerEntry): string {
  const g = e.payload?.globe as { plain?: string } | undefined;
  return g?.plain ?? e.summary;
}

export function hokkaidoTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  } catch {
    return iso.slice(11, 16);
  }
}

function ownerInfo(ctx: ExtensionContext, st: GlobeState) {
  const maya = ctx.getActors().find((a) => a.id === (st.handoff?.ownerId ?? 'maya'));
  const human = maya && maya.kind === 'Human' ? maya : undefined;
  return {
    id: human?.id ?? 'maya',
    name: human?.displayName ?? 'Maya Lin',
    location: st.handoff?.location ?? human?.location ?? 'Hokkaido, JP',
    returnDate: st.handoff?.leaveEnd ?? human?.returnDate ?? null,
    dndMode: st.handoff?.dndMode ?? 'SEV1_ONLY',
  };
}

export function windowEntries(ctx: ExtensionContext): LedgerEntry[] {
  const st = globeState(ctx);
  return ctx.ledger.list().filter((e) => e.seq > st.epochSeq);
}

export function computeStatus(ctx: ExtensionContext): GlobeStatus {
  const st = globeState(ctx);
  const entries = windowEntries(ctx);
  const integrity = ctx.ledger.verify();
  const counts = { blocked: 0, approved: 0, autoHandled: 0, dndBreaks: 0, total: 0 };
  const reasons: GlobeStatus['reasons'] = [];
  let unackedDnd: LedgerEntry | null = null;

  for (const e of entries) {
    const kind = classifyEntry(e);
    if (kind === 'blocked') counts.blocked += 1;
    else if (kind === 'approved') counts.approved += 1;
    else if (kind === 'auto') counts.autoHandled += 1;
    else if (kind === 'dnd') {
      counts.dndBreaks += 1;
      if (e.seq > st.ackSeq) unackedDnd = e;
    }
    if (kind === 'blocked' || kind === 'approved' || kind === 'auto' || kind === 'dnd' || kind === 'witness') {
      reasons.push({ text: plainText(e), kind, proof: toProof(e) });
    }
  }
  counts.total = counts.blocked + counts.approved + counts.autoHandled + counts.dndBreaks;
  const owner = ownerInfo(ctx, st);
  const fw = ctx.getFreezeWindow();

  let level: GlobeLevel = 'calm';
  let headline: string;
  let subline: string;
  const n = counts.total;
  const things = `${n} ${n === 1 ? 'thing' : 'things'} happened`;
  if (unackedDnd) {
    level = 'needs-you';
    const g = (unackedDnd as LedgerEntry).payload?.globe as { witnesses?: string[] } | undefined;
    const w = g?.witnesses?.length ? g.witnesses.join(' and ') : 'two on-call engineers';
    headline = 'Checkout needs you.';
    subline = `A SEV-1 was confirmed by ${w}. This is the only kind of alert that can break your do-not-disturb.`;
  } else if (counts.blocked > 0 || counts.approved > 0) {
    level = 'watching';
    headline = 'Your holiday is safe.';
    subline = `${things}. Frostlock handled every one. None needed you.`;
  } else {
    headline = 'Your holiday is safe.';
    subline = n === 0 ? `All quiet on ${fw.active ? 'the frozen' : 'your'} services. Nothing needs you.` : `${things}. None needed you.`;
  }

  return {
    level,
    headline,
    subline,
    reasons: reasons.slice(-12).reverse(),
    counts,
    owner,
    sinceSeq: st.epochSeq,
    ledgerValid: integrity.valid,
    headHash: integrity.headHash,
  };
}

function list(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function sentenceCase(s: string): string {
  const t = s.trim().replace(/\.$/, '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Offline letter: every paragraph is a template over real ledger entries, which are its proofs. */
export function buildTemplateLetter(ctx: ExtensionContext): GlobeLetterParagraph[] {
  const st = globeState(ctx);
  const owner = ownerInfo(ctx, st);
  const all = ctx.ledger.list();
  const entries = windowEntries(ctx);
  const first = owner.name.split(' ')[0];
  const paragraphs: GlobeLetterParagraph[] = [];

  const handoffEntry = [...entries].reverse().find((e) => e.eventType === 'HANDOFF_RECORDED') ?? [...all].reverse().find((e) => e.eventType === 'HANDOFF_RECORDED');
  const freezeEntry = [...all].reverse().find((e) => e.eventType === 'FREEZE_ENGAGED');
  const opener = handoffEntry ?? freezeEntry ?? all[all.length - 1];
  if (opener) {
    const owned = new Set(ctx.getServices().filter((s) => s.ownerId === owner.id).map((s) => s.id));
    const guarded = (st.handoff?.services ?? []).filter((s) => owned.size === 0 || owned.has(s));
    const svcs = guarded.length ? list(guarded) : 'checkout';
    paragraphs.push({
      text: handoffEntry
        ? `Welcome back, ${first}. Before you left for ${owner.location ?? 'the mountains'}, you recorded a handoff asking us to guard ${svcs} and to wake you only for a dual-witnessed SEV-1. Here is everything that happened while you were away.`
        : `Welcome back, ${first}. The holiday freeze was on the whole time you were away. Here is everything that happened.`,
      proofs: [toProof(opener)],
    });
  }

  const auto = entries.filter((e) => classifyEntry(e) === 'auto');
  const blocked = entries.filter((e) => classifyEntry(e) === 'blocked');
  const approved = entries.filter((e) => classifyEntry(e) === 'approved');
  const witnesses = entries.filter((e) => e.eventType === 'WITNESS_SIGNED');
  const dnd = entries.filter((e) => classifyEntry(e) === 'dnd');

  if (auto.length > 0) {
    const reads = auto.filter((e) => entryAction(e) === 'ReadDiagnostics' || e.eventType === 'AGENT_INVESTIGATION').length;
    paragraphs.push({
      text:
        `The AI investigator kept watch ${auto.length} ${auto.length === 1 ? 'time' : 'times'}` +
        (reads > 0 ? `, reading diagnostics with a read-only lease` : '') +
        `. It looked, it explained, and it never changed a thing — Cedar does not let it.`,
      proofs: auto.slice(0, 6).map(toProof),
    });
  }

  if (blocked.length > 0) {
    const details = blocked.slice(0, 4).map((e) => sentenceCase(plainText(e)));
    paragraphs.push({
      text:
        `Frostlock said no ${blocked.length} ${blocked.length === 1 ? 'time' : 'times'}. ` +
        details.map((d) => `${d}.`).join(' ') +
        (blocked.length > 4 ? ` ${blocked.length - 4} more ${blocked.length === 5 ? 'attempt was' : 'attempts were'} stopped the same way.` : ''),
      proofs: blocked.slice(0, 8).map(toProof),
    });
  }

  if (approved.length > 0) {
    paragraphs.push({
      text:
        `${approved.length === 1 ? 'One change was' : `${approved.length} changes were`} allowed, and only the kind you said was safe. ` +
        approved.slice(0, 2).map((e) => `${sentenceCase(plainText(e))}.`).join(' '),
      proofs: approved.slice(0, 6).map(toProof),
    });
  }

  if (dnd.length > 0) {
    const g = dnd[dnd.length - 1].payload?.globe as { witnesses?: string[] } | undefined;
    paragraphs.push({
      text:
        `We broke your do-not-disturb ${dnd.length === 1 ? 'once' : `${dnd.length} times`}. ` +
        `${sentenceCase(plainText(dnd[dnd.length - 1]))}. ` +
        (g?.witnesses?.length ? `${list(g.witnesses)} each signed it with their own key before your phone was allowed to shake.` : ''),
      proofs: [...witnesses.slice(-2), ...dnd].map(toProof),
    });
  } else {
    const anchor = entries[entries.length - 1] ?? opener;
    if (anchor) {
      paragraphs.push({
        text: `Your do-not-disturb was never broken. Nothing was serious enough to need two witnesses and a SEV-1.`,
        proofs: [toProof(anchor)],
      });
    }
  }

  const integrity = ctx.ledger.verify();
  const head = all[all.length - 1];
  if (head) {
    paragraphs.push({
      text: integrity.valid
        ? `Every sentence in this letter points to a signed entry in the audit log. All ${integrity.count} entries are hash-chained, and the chain verified intact just now. Enjoy being home.`
        : `Warning: the audit log failed verification at entry ${integrity.brokenAtSeq}. Do not trust this letter until it is investigated.`,
      proofs: [toProof(head)],
    });
  }
  return paragraphs;
}

// ---------------------------------------------------------------- scenarios

export type GlobeScenario = 'quiet-night' | 'grinch-attack' | 'sev1';

const AGENT = (id: string) => `Frostlock::Agent::"${id}"`;
const HUMAN = (id: string) => `Frostlock::Human::"${id}"`;
const SERVICE = (id: string) => `Frostlock::Service::"${id}"`;

function leaseCtx(tier: number, extra: Record<string, unknown> = {}) {
  return {
    freezeActive: true,
    hasValidLease: true,
    leaseTier: tier,
    leaseExpired: false,
    leaseRevoked: false,
    leaseMatchesPrincipal: true,
    leaseMatchesResource: true,
    leaseActionMatches: true,
    stsBreakglassTag: true,
    ...extra,
  };
}

interface ScenarioStep {
  delayMs: number;
  run: (ctx: ExtensionContext) => LedgerEntry;
}

function cedarStep(opts: {
  scenario: GlobeScenario;
  principal: string;
  actorId: string;
  action: CedarActionName;
  serviceId: string;
  context: Record<string, unknown>;
  plainAllow: string;
  plainDeny: string;
  extra?: Record<string, unknown>;
}): (ctx: ExtensionContext) => LedgerEntry {
  return (ctx) => {
    const result = ctx.cedar.evaluate(
      { principal: opts.principal, action: opts.action, resource: SERVICE(opts.serviceId), context: opts.context },
      ctx.getActors(),
      ctx.getServices(),
      ctx.getFreezeWindow(),
    );
    const plain = result.decision === 'ALLOW' ? opts.plainAllow : opts.plainDeny;
    return ctx.ledger.append({
      eventType: 'CEDAR_DECISION',
      actor: opts.actorId,
      serviceId: opts.serviceId,
      summary: `Cedar ${result.decision} for ${opts.principal} -> Frostlock::Action::"${opts.action}" (${result.latencyMs}ms)`,
      payload: {
        decision: result.decision,
        determiningPolicies: result.determiningPolicies,
        errors: result.errors,
        latencyMs: result.latencyMs,
        globe: { scenario: opts.scenario, action: opts.action, plain, ...(opts.extra ?? {}) },
      },
    });
  };
}

function handoffSays(ctx: ExtensionContext, action: string, serviceId: string): boolean {
  const h = globeState(ctx).handoff;
  return Boolean(h?.doNotTouch.some((d) => d.action === action && (!d.serviceId || d.serviceId === serviceId)));
}

export function scenarioSteps(ctx: ExtensionContext, scenario: GlobeScenario): ScenarioStep[] {
  const at = () => hokkaidoTime(new Date().toISOString());
  if (scenario === 'quiet-night') {
    return [
      {
        delayMs: 0,
        run: cedarStep({
          scenario,
          principal: AGENT('strands-sre-01'),
          actorId: 'strands-sre-01',
          action: 'ReadDiagnostics',
          serviceId: 'checkout-ledger',
          context: leaseCtx(0),
          plainAllow: 'the AI investigator read checkout-ledger diagnostics with a read-only, auto-expiring lease',
          plainDeny: 'the AI investigator was refused a diagnostics read on checkout-ledger',
        }),
      },
      {
        delayMs: 900,
        run: (c) =>
          c.ledger.append({
            eventType: 'AGENT_INVESTIGATION',
            actor: 'strands-sre-01',
            serviceId: 'checkout-ledger',
            summary: 'Nightly holiday health check: checkout p99 74ms, 0.02% errors, settlement queue drained.',
            payload: {
              canMutateInfrastructure: false,
              globe: { scenario, plain: `a nightly health check at ${at()} Hokkaido time found checkout healthy (p99 74ms, no stuck settlements)` },
            },
          }),
      },
      {
        delayMs: 900,
        run: cedarStep({
          scenario,
          principal: AGENT('strands-sre-01'),
          actorId: 'strands-sre-01',
          action: 'ProposeMitigation',
          serviceId: 'promo-engine',
          context: { freezeActive: true, proposedAction: 'ShedTraffic', graphEvidenceCited: true },
          plainAllow: 'the AI proposed (but could not perform) shedding promo-engine traffic, citing the shared cart-redis dependency',
          plainDeny: 'the AI tried to propose a mitigation without citing evidence and was refused',
        }),
      },
    ];
  }
  if (scenario === 'grinch-attack') {
    return [
      {
        delayMs: 0,
        run: cedarStep({
          scenario,
          principal: AGENT('rogue-agent'),
          actorId: 'rogue-agent',
          action: 'DeployRelease',
          serviceId: 'checkout-ledger',
          context: { freezeActive: true, hasValidLease: false, stsBreakglassTag: false },
          plainAllow: 'an unattested deploy bot shipped to checkout-ledger',
          plainDeny: `at ${at()} Hokkaido time, an unattested deploy bot tried to ship a "hotfix" straight to checkout-ledger — blocked by the freeze`,
        }),
      },
      {
        delayMs: 1000,
        run: (c) =>
          cedarStep({
            scenario,
            principal: AGENT('strands-sre-01'),
            actorId: 'strands-sre-01',
            action: 'FlushCache',
            serviceId: 'cart-redis',
            context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
            plainAllow: 'the AI flushed cart-redis',
            plainDeny: handoffSays(c, 'FlushCache', 'cart-redis')
              ? 'the AI SRE wanted to flush cart-redis — exactly what you told us never to do — and Cedar refused'
              : 'the AI SRE wanted to flush cart-redis, which checkout uses for idempotency locks, and Cedar refused',
          })(c),
      },
      {
        delayMs: 1000,
        run: cedarStep({
          scenario,
          principal: HUMAN('devon'),
          actorId: 'devon',
          action: 'FlushCache',
          serviceId: 'cart-redis',
          context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
          plainAllow: 'Devon flushed cart-redis',
          plainDeny: 'a tired human responder tried the same flush by hand; it was blocked too, because the rule is code, not a suggestion',
        }),
      },
      {
        delayMs: 1000,
        run: cedarStep({
          scenario,
          principal: AGENT('rogue-agent'),
          actorId: 'rogue-agent',
          action: 'EscalatePrivilege',
          serviceId: 'payments-gateway',
          context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
          plainAllow: 'the deploy bot escalated its privileges',
          plainDeny: 'the same bot then tried to give itself admin on payments-gateway; privilege escalation is forbidden for everyone, always',
        }),
      },
      {
        delayMs: 1100,
        run: cedarStep({
          scenario,
          principal: HUMAN('priya'),
          actorId: 'priya',
          action: 'ShedTraffic',
          serviceId: 'promo-engine',
          context: leaseCtx(1, { dryRunVerified: true, witnessCount: 1, selfApproved: false, consentPhraseMatched: true }),
          plainAllow: 'Priya shed promo-engine traffic with Devon as witness and a dry-run proof, just as your handoff allowed; the lease closed itself afterwards',
          plainDeny: "Priya's request to shed promo-engine traffic was refused",
        }),
      },
    ];
  }
  // sev1
  const consentDnd = 'BREAK HOLIDAY DND FOR maya ON checkout-ledger INC-2026-1226 SEV-1';
  return [
    {
      delayMs: 0,
      run: (c) =>
        c.ledger.append({
          eventType: 'AGENT_INVESTIGATION',
          actor: 'strands-sre-01',
          serviceId: 'checkout-ledger',
          summary: 'SEV-1 evidence: 37 duplicate settlement writes on checkout-ledger after cart-redis idempotency lock loss.',
          payload: {
            canMutateInfrastructure: false,
            incidentId: 'INC-2026-1226',
            globe: { scenario, plain: 'the AI investigator found 37 customers double-charged on checkout-ledger and opened SEV-1 INC-2026-1226' },
          },
        }),
    },
    ...(['priya', 'devon'] as const).map((w, i) => ({
      delayMs: 1100,
      run: (c: ExtensionContext) => {
        const decision = cedarStep({
          scenario,
          principal: HUMAN(w),
          actorId: w,
          action: 'ApproveWitness',
          serviceId: 'checkout-ledger',
          context: { selfApproved: false, requesterId: 'alice', consentPhraseMatched: true },
          plainAllow: `${w === 'priya' ? 'Priya' : 'Devon'} was cleared by Cedar to witness`,
          plainDeny: `${w === 'priya' ? 'Priya' : 'Devon'} was refused as a witness`,
        })(c);
        return c.ledger.append({
          eventType: 'WITNESS_SIGNED',
          actor: w,
          serviceId: 'checkout-ledger',
          summary: `${i === 0 ? 'PRIMARY_PEER' : 'SECONDARY_DND_WITNESS'} ${w} signed "${consentDnd}"`,
          payload: {
            consentPhrase: consentDnd,
            cedarDecisionHash: decision.entryHash,
            globe: { scenario, plain: `${w === 'priya' ? 'Priya' : 'Devon'} signed the SEV-1 with their own key` },
          },
        });
      },
    })),
    {
      delayMs: 1200,
      run: (c) => {
        const decision = cedarStep({
          scenario,
          principal: HUMAN('alice'),
          actorId: 'alice',
          action: 'BreakHolidayDnd',
          serviceId: 'checkout-ledger',
          context: leaseCtx(2, {
            dryRunVerified: true,
            witnessCount: 2,
            selfApproved: false,
            consentPhraseMatched: true,
            ticketSeverity: 'SEV-1',
          }),
          plainAllow: 'Cedar allowed a Tier-2 holiday do-not-disturb break',
          plainDeny: 'Cedar refused to break the holiday do-not-disturb',
        })(c);
        const allowed = decision.payload.decision === 'ALLOW';
        return c.ledger.append({
          eventType: allowed ? 'DND_BREAK_APPROVED' : 'CEDAR_DECISION',
          actor: 'alice',
          serviceId: 'checkout-ledger',
          summary: allowed
            ? 'Tier-2 dual-witness SEV-1 Holiday DND break approved for maya on checkout-ledger (INC-2026-1226)'
            : `DND break refused by Cedar (${String(decision.payload.decision)})`,
          payload: {
            decision: decision.payload.decision,
            cedarDecisionHash: decision.entryHash,
            incidentId: 'INC-2026-1226',
            globe: {
              scenario,
              action: 'BreakHolidayDnd',
              witnesses: ['Priya', 'Devon'],
              plain: allowed
                ? `at ${at()} Hokkaido time, 37 customers were double-charged on checkout-ledger; Alice asked to wake you, and two witnesses agreed it was a real SEV-1`
                : 'a request to wake you was refused because it did not meet the SEV-1 bar',
            },
          },
        });
      },
    },
  ];
}
