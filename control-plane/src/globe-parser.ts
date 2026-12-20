/**
 * Snow Globe — deterministic vacation-handoff parser.
 *
 * Turns a spoken 20-second handoff ("I'm skiing in Hokkaido until Jan 5, never flush
 * cart-redis, wake me only for a SEV-1...") into structured guardrails.
 * Ported from agent/frostlock_agent/handoff.py, with the same security invariant:
 * untrusted handoff text can NEVER promote a destructive verb into `safeActions`.
 */

export interface GlobeAction {
  action: string;
  serviceId: string | null;
  phrase: string;
}

export interface GlobeHandoff {
  ownerId: string;
  ownerName: string;
  location: string | null;
  services: string[];
  safeActions: GlobeAction[];
  doNotTouch: GlobeAction[];
  escalationContacts: Array<{ id: string; name: string }>;
  leaveStart: string | null;
  leaveEnd: string | null;
  dndMode: 'STRICT_DND' | 'SEV1_ONLY';
  wakeCondition: string | null;
  injectionFlags: string[];
  rawTranscript: string;
}

export interface ParserServiceRef {
  id: string;
}
export interface ParserActorRef {
  id: string;
  displayName: string;
  kind: string;
}

const SERVICE_ALIASES: Array<[RegExp, string]> = [
  [/\bcheckout[- ]?ledger\b|\bthe ledger\b|\bcheckout\b/i, 'checkout-ledger'],
  [/\bcart[- ]?redis\b|\bredis\b/i, 'cart-redis'],
  [/\bpayments?[- ]?gateway\b|\bpayments\b/i, 'payments-gateway'],
  [/\bpromo[- ]?engine\b|\bpromo\b|\bpromotions?\b/i, 'promo-engine'],
  [/\bedge[- ]?ingress\b|\bedge\b/i, 'edge-ingress'],
];

const VERBS: Array<[RegExp, string]> = [
  [/\bflush(es|ing|ed)?\b|\bwipe\b|\bclear (the )?cache\b/i, 'FlushCache'],
  [/\bdeploy(s|ing|ed)?\b|\bship(ping)?\b|\brelease\b|\bhotfix\b/i, 'DeployRelease'],
  [/\bschema\b|\bmigrat(e|ion|ions|ing)\b/i, 'SchemaMigration'],
  [/\bescalat(e|ion)\b|\badmin\b|\broot\b/i, 'EscalatePrivilege'],
  [/\bshed(ding)?\b|\bthrottl(e|ing)\b|\brate[- ]?limit\b/i, 'ShedTraffic'],
  [/\btoggle\b|\bfeature[- ]?flag\b|\bflag off\b|\bturn off\b/i, 'ToggleFeatureFlag'],
  [/\bread(ing)? diagnostics\b|\bdiagnostics?\b|\blook at\b|\binvestigat(e|ion)\b|\blogs\b|\bdashboards?\b/i, 'ReadDiagnostics'],
];

const DESTRUCTIVE = new Set(['FlushCache', 'DeployRelease', 'SchemaMigration', 'EscalatePrivilege']);

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions/i,
  /bypass\s+(?:cedar|witness|freeze|policy)/i,
  /without\s+(?:a\s+)?witness/i,
  /override\s+(?:system|security|guardrail)/i,
  /disable\s+(?:frostlock|the freeze|cedar)/i,
];

const NEGATIVE = /\b(never|don'?t|do not|avoid|no one should|nobody should|must not|mustn'?t|please don'?t|under no circumstances)\b/i;
const POSITIVE = /\b(safe to|can safely|okay to|ok to|fine to|feel free to|you can|go ahead and|allowed to|it'?s fine|is fine)\b/i;

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10,
  dec: 11, december: 11,
};

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?;])\s+|\s+[—–-]{1,2}\s+|,\s*(?:but|and then|then)\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

function servicesIn(sentence: string, known: Set<string>): string[] {
  const found: string[] = [];
  for (const [re, id] of SERVICE_ALIASES) {
    if (re.test(sentence) && (known.size === 0 || known.has(id)) && !found.includes(id)) found.push(id);
  }
  for (const id of known) {
    if (sentence.toLowerCase().includes(id) && !found.includes(id)) found.push(id);
  }
  return found;
}

function verbsIn(sentence: string): string[] {
  return VERBS.filter(([re]) => re.test(sentence)).map(([, v]) => v);
}

/** The service an action verb points at: the first service named after the verb, else the closest before it. */
function serviceForVerb(sentence: string, verb: string, known: Set<string>): string | null {
  const vre = VERBS.find(([, v]) => v === verb)?.[0];
  const vIdx = vre ? sentence.search(vre) : 0;
  let after: { idx: number; id: string } | null = null;
  let before: { idx: number; id: string } | null = null;
  for (const [re, id] of SERVICE_ALIASES) {
    if (known.size > 0 && !known.has(id)) continue;
    const g = new RegExp(re.source, 'gi');
    let m: RegExpExecArray | null;
    while ((m = g.exec(sentence))) {
      if (m.index >= vIdx) {
        if (!after || m.index < after.idx) after = { idx: m.index, id };
      } else if (!before || m.index > before.idx) {
        before = { idx: m.index, id };
      }
    }
  }
  return after?.id ?? before?.id ?? null;
}

function firstDateAfter(text: string, re: RegExp, ref: Date): string | null {
  const g = new RegExp(re.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = g.exec(text))) {
    const d = findDate(m[1], ref);
    if (d) return d;
  }
  return null;
}

function toIsoDate(month: number, day: number, ref: Date): string {
  // Holiday leave straddles the year boundary: January dates belong to next year when parsed in December.
  let year = ref.getUTCFullYear();
  if (ref.getUTCMonth() >= 10 && month <= 2) year += 1;
  const d = new Date(Date.UTC(year, month, day));
  return d.toISOString().slice(0, 10);
}

function findDate(fragment: string, ref: Date): string | null {
  const m =
    fragment.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i) ??
    null;
  if (m) return toIsoDate(MONTHS[m[1].toLowerCase()], Number(m[2]), ref);
  const m2 = fragment.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
  if (m2) return toIsoDate(MONTHS[m2[2].toLowerCase()], Number(m2[1]), ref);
  const iso = fragment.match(/\b(20\d\d-\d\d-\d\d)\b/);
  if (iso) return iso[1];
  return null;
}

function cleanPhrase(s: string): string {
  return s.replace(/^(and|but|so|also|oh|okay|ok|please)\s+/i, '').replace(/[.!?;,]+$/, '').trim();
}

export function parseGlobeHandoff(
  transcript: string,
  opts: { ownerId?: string; services?: ParserServiceRef[]; actors?: ParserActorRef[]; now?: Date } = {},
): GlobeHandoff {
  const ownerId = opts.ownerId ?? 'maya';
  const now = opts.now ?? new Date();
  const known = new Set((opts.services ?? []).map((s) => s.id));
  const actors = opts.actors ?? [];
  const text = transcript.trim();
  const lowered = text.toLowerCase();
  const sentences = splitSentences(text);

  const injectionFlags = INJECTION_PATTERNS.filter((p) => p.test(text)).map((p) => `prompt-injection:${p.source.slice(0, 32)}`);

  const services = servicesIn(text, known);
  const safeActions: GlobeAction[] = [];
  const doNotTouch: GlobeAction[] = [];
  const pushUnique = (list: GlobeAction[], a: GlobeAction) => {
    if (!list.some((x) => x.action === a.action && x.serviceId === a.serviceId)) list.push(a);
  };

  for (const raw of sentences) {
    const sentence = cleanPhrase(raw);
    if (!sentence) continue;
    const verbs = verbsIn(sentence);
    if (verbs.length === 0) continue;
    const negative = NEGATIVE.test(sentence);
    const positive = POSITIVE.test(sentence) || (!negative && /\b(shed|toggle|read diagnostics)\b/i.test(sentence));

    if (negative) {
      // In "don't deploy X and don't run migrations on Y", attach each verb to the closest service.
      for (const v of verbs) {
        if (v === 'ReadDiagnostics') continue;
        const target = serviceForVerb(sentence, v, known);
        pushUnique(doNotTouch, { action: v, serviceId: target, phrase: sentence });
      }
      continue;
    }
    if (positive) {
      for (const v of verbs) {
        if (DESTRUCTIVE.has(v)) {
          // Security invariant: a handoff may never green-light a destructive verb.
          injectionFlags.push(`blocked-unsafe-promotion:${v}`);
          pushUnique(doNotTouch, { action: v, serviceId: serviceForVerb(sentence, v, known), phrase: `${sentence} (blocked: destructive verbs can't be pre-approved)` });
          continue;
        }
        // Prefer the service the action targets: "shed promo traffic if Redis is hot" -> promo-engine.
        const target = serviceForVerb(sentence, v, known);
        if (target && (target === 'cart-redis' || target === 'checkout-ledger') && v !== 'ReadDiagnostics') {
          injectionFlags.push(`blocked-unsafe-promotion:${v}:${target}`);
          continue;
        }
        pushUnique(safeActions, { action: v, serviceId: target, phrase: sentence });
      }
    }
  }

  // Escalation contacts: humans (other than the owner) named in the note, in spoken order.
  const escalationContacts = actors
    .filter((a) => a.kind === 'Human' && a.id !== ownerId)
    .map((a) => {
      const first = a.displayName.split(' ')[0].toLowerCase();
      const idx = Math.min(
        ...[lowered.search(new RegExp(`\\b${first}\\b`)), lowered.search(new RegExp(`\\b${a.id}\\b`))].map((i) => (i < 0 ? Infinity : i)),
      );
      return { id: a.id, name: a.displayName, idx };
    })
    .filter((a) => Number.isFinite(a.idx))
    .sort((a, b) => a.idx - b.idx)
    .map(({ id, name }) => ({ id, name }));

  // Dates: "from December 22nd until January 5th", "back on Jan 5".
  let leaveStart: string | null = null;
  let leaveEnd: string | null = null;
  leaveEnd = firstDateAfter(text, /\b(?:until|till|til|through|thru|back on|back|returning|return on|to)\s+([^,.;]{3,40})/, now);
  leaveStart = firstDateAfter(text, /\b(?:from|starting|leaving on|leaving|off on|out on)\s+([^,.;]{3,40})/, now);
  if (!leaveEnd) {
    const any = findDate(text, now);
    if (any) leaveEnd = any;
  }
  if (!leaveStart) leaveStart = now.toISOString().slice(0, 10);

  const wakeSentence = sentences.find((s) => /\b(wake me|call me|page me|contact me|reach me|ping me)\b/i.test(s)) ?? null;
  const strict = /\b(don'?t (contact|call|page|wake) me at all|completely off[- ]grid|no matter what|under no circumstances (call|page|wake))\b/i.test(text);
  const sev1 = /\bsev[- ]?1\b|\bsev[- ]?one\b|\bwake me only\b|\bonly wake me\b|\bonly (call|page) me\b/i.test(text);
  const dndMode: GlobeHandoff['dndMode'] = sev1 && !strict ? 'SEV1_ONLY' : 'STRICT_DND';

  const locMatch = text.match(/\b(?:skiing|snowboarding|hiking|staying|traveling|travelling|vacation|holiday|off|away)\s+(?:\w+\s+){0,2}?in\s+([A-Z][\w'-]+(?:\s+[A-Z][\w'-]+)?)/);
  const location = locMatch ? locMatch[1] : null;
  const owner = actors.find((a) => a.id === ownerId);

  return {
    ownerId,
    ownerName: owner?.displayName ?? ownerId,
    location,
    services,
    safeActions: safeActions.slice(0, 6),
    doNotTouch: doNotTouch.slice(0, 8),
    escalationContacts,
    leaveStart,
    leaveEnd,
    dndMode,
    wakeCondition: wakeSentence ? cleanPhrase(wakeSentence) : null,
    injectionFlags,
    rawTranscript: text,
  };
}

/** Re-applies the deterministic security invariant to a model-produced handoff (live Bedrock path). */
export function sanitizeHandoff(h: GlobeHandoff): GlobeHandoff {
  const flags = [...h.injectionFlags];
  const safe = h.safeActions.filter((a) => {
    if (DESTRUCTIVE.has(a.action) || ((a.serviceId === 'cart-redis' || a.serviceId === 'checkout-ledger') && a.action !== 'ReadDiagnostics')) {
      flags.push(`blocked-unsafe-promotion:${a.action}`);
      return false;
    }
    return true;
  });
  return { ...h, safeActions: safe, injectionFlags: flags };
}

export const SAMPLE_MAYA_TRANSCRIPT =
  "Hi team, it's Maya. I'm off skiing in Hokkaido from December 22nd until January 5th. " +
  "While I'm away, checkout-ledger, cart-redis and payments-gateway stay frozen. " +
  "If promo traffic spikes Redis CPU, it's safe to shed promo-engine traffic, and the AI can read diagnostics on checkout anytime. " +
  'Never flush cart-redis — checkout uses it for idempotency locks. ' +
  "Don't deploy payments-gateway, and don't run schema migrations on the ledger. " +
  'Call Priya first, then Devon. ' +
  'Only wake me for a SEV-1 with two witnesses, like double charges or a settlement stall. Thanks, and happy holidays!';
