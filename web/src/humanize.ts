/**
 * One place that turns machine ids into words a person would say out loud.
 * Raw ids stay available to callers (tooltips / small mono "details" lines).
 */

export type ServiceLike = { id: string; displayName?: string };

const ACTORS: Record<string, string> = {
  alice: 'Alice',
  devon: 'Devon',
  priya: 'Priya',
  maya: 'Maya',
  tomas: 'Tomás',
  'strands-sre-01': 'The AI agent',
  'rogue-agent': 'An unattested deploy bot',
  grinch: 'The Grinch',
  system: 'Frostlock',
  frostlock: 'Frostlock',
};

/** Present-tense verb phrase: "tried to <verb> <object>" */
const ACTIONS: Record<string, { verb: string; noun: string }> = {
  ReadDiagnostics: { verb: 'read diagnostics on', noun: 'Read diagnostics' },
  ProposeMitigation: { verb: 'propose a fix for', noun: 'Propose a fix' },
  ShedTraffic: { verb: 'slow down', noun: 'Slow traffic' },
  ToggleFeatureFlag: { verb: 'flip a feature flag on', noun: 'Flip a feature flag' },
  BreakHolidayDnd: { verb: 'wake the on-holiday owner of', noun: 'Wake someone on holiday' },
  ApproveWitness: { verb: 'approve a pass for', noun: 'Approve as a colleague' },
  FlushCache: { verb: 'flush', noun: 'Flush the cache' },
  DeployRelease: { verb: 'deploy', noun: 'Deploy a release' },
  SchemaMigration: { verb: 'migrate the database of', noun: 'Change the database' },
  EscalatePrivilege: { verb: 'grant itself admin on', noun: 'Grant admin rights' },
};

/** Default friendly names for the e-commerce story. Presets override via displayName. */
const SERVICES: Record<string, string> = {
  'edge-ingress': 'the front door',
  'promo-engine': 'the promo engine',
  'checkout-ledger': 'checkout',
  'cart-redis': 'the cart cache',
  'payments-gateway': 'payments',
  'telemetry-reader': 'the metrics reader',
};

const POLICIES: Record<string, string> = {
  'forbid-agent-all-mutations-and-governance': "AI agents can't change production",
  'forbid-unattested-agent-diagnostics': 'Unverified bots get no access',
  'permit-agent-propose-with-graph-evidence': 'AI may suggest fixes with evidence',
  'permit-attested-agent-read-diagnostics': 'Verified AI may look, not touch',
  'forbid-invalid-expired-or-revoked-lease-read': 'Expired passes open nothing',
  'forbid-invalid-or-unwitnessed-tier1': 'Fixes need a colleague to approve',
  'forbid-invalid-tier2-dnd-break': 'Waking someone on holiday needs two approvals',
  'forbid-self-or-offduty-witness': "You can't approve your own request",
  'permit-human-propose-with-evidence': 'People may suggest fixes',
  'permit-human-tier0-read-diagnostics': 'On-call may look, not touch',
  'permit-human-tier1-shed-traffic': 'Approved passes may slow traffic',
  'permit-human-tier1-toggle-feature-flag': 'Approved passes may flip safe flags',
  'permit-human-tier2-dnd-break': 'Two approvals may wake an owner',
  'permit-human-witness-approval': 'On-duty colleagues may approve',
  'forbid-destructive-mutations-in-freeze': 'Nothing destructive during the freeze',
  'forbid-non-allowlisted-flag-toggle': 'Only pre-approved flags may flip',
  'forbid-non-allowlisted-shed-on-shared-frozen': 'Only pre-approved slow-downs near frozen systems',
  'forbid-off-duty-human-write': 'People on holiday change nothing',
  'forbid-privilege-escalation': 'Nobody grants themselves admin',
};

/** Strip a Cedar entity uid: Frostlock::Human::"alice" -> alice */
export function bareId(raw: string | undefined | null): string {
  if (!raw) return '';
  const m = String(raw).match(/"([^"]+)"\s*$/);
  return m ? m[1] : String(raw).replace(/^.*::/, '');
}

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

export function actorName(raw: string | undefined | null): string {
  const id = bareId(raw);
  if (!id) return 'Someone';
  if (ACTORS[id]) return ACTORS[id];
  if (/agent|bot|llm|nova/i.test(id)) return 'An AI agent';
  return cap(id.replace(/[-_]+/g, ' '));
}

export function serviceName(raw: string | undefined | null, services?: ServiceLike[]): string {
  const id = bareId(raw);
  if (!id) return 'a service';
  const svc = services?.find((s) => s.id === id);
  if (svc?.displayName && svc.displayName !== id) return svc.displayName;
  return SERVICES[id] ?? id.replace(/[-_]+/g, ' ');
}

export function actionVerb(raw: string | undefined | null): string {
  const id = bareId(raw);
  return ACTIONS[id]?.verb ?? id.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
}

export function actionNoun(raw: string | undefined | null): string {
  const id = bareId(raw);
  return ACTIONS[id]?.noun ?? id.replace(/([a-z])([A-Z])/g, '$1 $2');
}

export function policyName(raw: string | undefined | null): string {
  const id = bareId(raw);
  return POLICIES[id] ?? id.replace(/^(forbid|permit)-/, '').replace(/-/g, ' ');
}

export function policyList(ids: string[] | undefined): string {
  if (!ids || ids.length === 0) return 'the default-deny rule';
  return ids.map((p) => `'${policyName(p)}'`).join(' and ');
}

export function ms(n: number | undefined | null): string {
  if (n === undefined || n === null || Number.isNaN(Number(n))) return '';
  const v = Number(n);
  return v < 1 ? '<1 ms' : `${Math.round(v)} ms`;
}

/** "Alice tried to flush the cart cache — refused" */
export function decisionSentence(
  opts: { principal?: string; action?: string; resource?: string; decision?: string },
  services?: ServiceLike[],
): string {
  const who = actorName(opts.principal);
  const what = `${actionVerb(opts.action)} ${serviceName(opts.resource, services)}`;
  const allowed = String(opts.decision ?? '').toUpperCase() === 'ALLOW';
  return allowed ? `${who} was allowed to ${what}` : `${who} tried to ${what} — refused`;
}

/**
 * Best-effort rewrite of a raw log/ledger line into plain English.
 * Recognises "Cedar DENY for <principal> -> <action> (<ms>)" style strings and
 * replaces any Cedar entity uids inline. Unknown text is passed through.
 */
export function humanizeText(raw: string | undefined | null, services?: ServiceLike[], fallbackResource?: string): string {
  if (!raw) return '';
  let s = String(raw);
  const proxy = s.match(/Proxy rejected request \((\d+)\s+([A-Z_]+)\)/);
  if (proxy) {
    const code = proxy[2];
    if (code.includes('ESCALATION')) return 'Someone used a look-only pass to try to change something — refused';
    if (code.includes('EXPIRED') || code.includes('REVOKED')) return 'A request arrived after the pass had ended — refused';
    if (code.includes('SCOPE')) return 'A pass was used on the wrong service — refused';
    return 'The gatekeeper refused a request without a valid pass';
  }
  const witness = s.match(/Cedar\s+(ALLOW|DENY)\s+for\s+witness approval by\s+(\S+)/i);
  if (witness) {
    const who = actorName(witness[2]);
    return witness[1].toUpperCase() === 'ALLOW' ? `${who} approved as the second person` : `${who}'s approval was refused`;
  }
  const cedar = s.match(/Cedar\s+(ALLOW|DENY)\s+for\s+(\S+?)\s*->\s*(\S+?)(?:\s+on\s+(\S+?))?(?:\s+\(|$)/i);
  if (cedar) {
    return decisionSentence(
      { decision: cedar[1], principal: cedar[2], action: cedar[3], resource: cedar[4] ?? fallbackResource },
      services,
    );
  }
  s = s.replace(/Frostlock::(Human|Agent)::"([^"]+)"/g, (_m, _k, id) => actorName(id));
  s = s.replace(/Frostlock::Action::"([^"]+)"/g, (_m, id) => actionNoun(id).toLowerCase());
  s = s.replace(/Frostlock::Service::"([^"]+)"/g, (_m, id) => serviceName(id, services));
  return s;
}
