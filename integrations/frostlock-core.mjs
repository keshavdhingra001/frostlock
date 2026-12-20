/**
 * FROSTLOCK agent-freeze core.
 *
 * Shared by the Claude Code PreToolUse hook, the Cursor beforeShellExecution hook,
 * the MCP guardrail server (frostlock_request_action) and the `frostlock` CLI.
 *
 * - Loads frostlock.freeze.json (FROSTLOCK_FREEZE_CONFIG > <project>/frostlock.freeze.json > repo root).
 * - Decides whether the holiday freeze window is open (FROSTLOCK_NOW fakes the clock).
 * - Maps shell commands / file edits to Cedar actions + services.
 * - Evaluates every matched production change with the real FrostlockCedarEngine
 *   (official @cedar-policy/cedar-wasm) using an Agent principal. Fail-closed.
 * - Builds the festive, human-readable explanation an agent (and the person watching it) sees.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CONFIG_PATH = path.join(REPO_ROOT, 'frostlock.freeze.json');
const CONTROL_PLANE_DIST = path.join(REPO_ROOT, 'control-plane', 'dist', 'src');

export const CEDAR_ACTIONS = [
  'ReadDiagnostics',
  'ProposeMitigation',
  'ShedTraffic',
  'ToggleFeatureFlag',
  'BreakHolidayDnd',
  'ApproveWitness',
  'FlushCache',
  'DeployRelease',
  'SchemaMigration',
  'EscalatePrivilege',
];

const READ_ONLY_ACTIONS = new Set(['ReadDiagnostics', 'ProposeMitigation']);

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export function resolveConfigPath(projectDir) {
  if (process.env.FROSTLOCK_FREEZE_CONFIG) return path.resolve(process.env.FROSTLOCK_FREEZE_CONFIG);
  if (projectDir) {
    const local = path.join(projectDir, 'frostlock.freeze.json');
    if (fs.existsSync(local)) return local;
  }
  return DEFAULT_CONFIG_PATH;
}

export function loadFreezeConfig(projectDir) {
  const configPath = resolveConfigPath(projectDir);
  const raw = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(raw);
  if (!config.freezeWindow?.startsAt || !config.freezeWindow?.endsAt) {
    throw new Error(`${configPath}: freezeWindow.startsAt / endsAt are required`);
  }
  config.__path = configPath;
  config.commandPatterns ??= [];
  config.protectedPaths ??= [];
  config.frozenServices ??= [];
  config.owners ??= [];
  config.defaultService ??= config.frozenServices[0]?.id ?? 'checkout-ledger';
  config.agentPrincipal ??= 'claude-code';
  return config;
}

export function now() {
  const fake = process.env.FROSTLOCK_NOW;
  if (fake) {
    const d = new Date(fake);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

export function freezeState(config, at = now()) {
  const start = new Date(config.freezeWindow.startsAt);
  const end = new Date(config.freezeWindow.endsAt);
  const active = at >= start && at < end;
  const msLeft = end.getTime() - at.getTime();
  return {
    active,
    at: at.toISOString(),
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    untilHuman: humanDate(end),
    startsHuman: humanDate(start),
    daysLeft: active ? Math.ceil(msLeft / 86_400_000) : 0,
    status: active ? 'FROZEN' : at < start ? 'NOT_YET_STARTED' : 'THAWED',
  };
}

function humanDate(d) {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function ownerOf(config, serviceId) {
  const svc = config.frozenServices.find((s) => s.id === serviceId);
  const owner = svc ? config.owners.find((o) => o.id === svc.ownerId) : undefined;
  return { svc, owner };
}

export function ownersOnHoliday(config) {
  return config.owners.filter((o) => o.onHoliday);
}

export function onDutyHumans(config) {
  const ids = config.onDutyHumans ?? config.owners.filter((o) => !o.onHoliday).map((o) => o.id);
  return ids.map((id) => config.owners.find((o) => o.id === id) ?? { id, name: id });
}

/** Infer which frozen service a command/path talks about (alias match), else default. */
export function inferService(config, text, explicit) {
  if (explicit && config.frozenServices.some((s) => s.id === explicit)) return explicit;
  const hay = String(text ?? '').toLowerCase();
  for (const svc of config.frozenServices) {
    if (hay.includes(svc.id)) return svc.id;
  }
  for (const svc of config.frozenServices) {
    if ((svc.aliases ?? []).some((a) => new RegExp(`\\b${escapeRegex(a.toLowerCase())}\\b`).test(hay))) return svc.id;
  }
  return explicit || config.defaultService;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Split a shell line into simple command segments (&&, ||, ;, |, newlines, $( ), backticks). */
export function splitShellSegments(command) {
  return String(command ?? '')
    .replace(/\\\n/g, ' ')
    .split(/&&|\|\||;|\||\n|\$\(|`|\)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function compilePattern(p) {
  try {
    return new RegExp(p.regex, p.flags ?? '');
  } catch {
    return null;
  }
}

function currentGitBranch(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim();
  } catch {
    return null;
  }
}

function branchIsProtected(config, branch) {
  if (!branch) return false;
  const list = config.protectedBranches ?? ['main', 'master'];
  return list.some((b) => globToRegExp(b).test(branch));
}

const WRAPPER_TARGET = String.raw`[\w:.-]*(?:deploy|release|publish|ship|rollout|promote)[\w:.-]*`;
const WRAPPER_RE = new RegExp(
  [
    String.raw`^(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?` + WRAPPER_TARGET + String.raw`(?:\s|$)`,
    String.raw`^(?:make|just|task|rake|invoke|nx|turbo|gradle|\.\/gradlew)\s+(?:[\w-]+\s+)*?` + WRAPPER_TARGET + String.raw`(?:\s|$)`,
    String.raw`^(?:(?:ba|z)?sh\s+|source\s+|\.\s+)?(?:\S*\/)?[\w.-]*(?:deploy|release|publish|rollout)[\w.-]*\.(?:sh|bash|zsh|ps1|py|mjs|js|ts)(?:\s|$)`,
    String.raw`^(?:python3?|node|npx\s+tsx|deno\s+run)\s+(?:\S*\/)?[\w.-]*(?:deploy|release|publish|rollout)[\w.-]*\.(?:py|mjs|js|ts)(?:\s|$)`,
  ].join('|'),
  'i',
);

/**
 * Returns the first production-change match in a shell command, or null.
 * { patternId, label, action, service, segment }
 */
export function matchCommand(config, command, { cwd } = {}) {
  const segments = splitShellSegments(command);
  for (const segment of segments) {
    for (const p of config.commandPatterns) {
      const re = compilePattern(p);
      if (re && re.test(segment)) {
        return {
          patternId: p.id,
          label: p.label ?? p.id,
          action: p.action ?? 'DeployRelease',
          service: inferService(config, segment, p.service),
          segment,
        };
      }
    }
    // Task-runner wrappers: `npm run deploy:prod`, `make release`, `./scripts/deploy.sh`, `just ship` ...
    // Without this an agent can route around every pattern above by calling the project's own deploy script.
    if (config.blockDeployWrappers !== false && WRAPPER_RE.test(segment)) {
      return {
        patternId: 'deploy-wrapper-script',
        label: 'deploy/release script or task-runner target',
        action: 'DeployRelease',
        service: inferService(config, segment),
        segment,
      };
    }
    // Bare `git push` / `git push origin` while sitting on a protected branch.
    const bare = segment.match(/^git\s+push(?:\s+(-u|--set-upstream))?(?:\s+([\w.-]+))?\s*$/);
    if (bare && cwd) {
      const branch = currentGitBranch(cwd);
      if (branchIsProtected(config, branch)) {
        return {
          patternId: 'git-push-current-protected-branch',
          label: `git push from protected branch '${branch}'`,
          action: 'DeployRelease',
          service: inferService(config, segment),
          segment,
        };
      }
    }
  }
  return null;
}

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') re += '[^/]';
    else re += escapeRegex(c);
  }
  return new RegExp(`^${re}$`);
}

export function matchProtectedPath(config, filePath, projectDir) {
  if (!filePath) return null;
  const abs = path.resolve(projectDir ?? process.cwd(), filePath);
  const rel = path.relative(projectDir ?? process.cwd(), abs).split(path.sep).join('/');
  if (rel.startsWith('..')) return null;
  for (const glob of config.protectedPaths) {
    if (globToRegExp(glob).test(rel)) {
      return {
        patternId: `protected-path:${glob}`,
        label: `edit of protected production path ${rel}`,
        action: 'DeployRelease',
        service: inferService(config, rel),
        segment: rel,
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cedar
// ---------------------------------------------------------------------------

let enginePromise = null;

/** Lazily load the real Cedar engine + seeded domain from control-plane/dist. */
export async function loadCedar() {
  if (!enginePromise) {
    enginePromise = (async () => {
      const engineMod = await import(pathToFileURL(path.join(CONTROL_PLANE_DIST, 'cedar-engine.js')).href);
      const domain = await import(pathToFileURL(path.join(CONTROL_PLANE_DIST, 'domain.js')).href);
      return { engine: new engineMod.FrostlockCedarEngine(process.env.FROSTLOCK_POLICIES_DIR || undefined), domain };
    })();
  }
  return enginePromise;
}

export function normalizeAction(input) {
  const raw = String(input ?? '').trim();
  const bare = raw.replace(/^Frostlock::Action::"?|"$/g, '');
  const exact = CEDAR_ACTIONS.find((a) => a.toLowerCase() === bare.toLowerCase());
  if (exact) return exact;
  const t = bare.toLowerCase();
  if (/flush|evict|purge/.test(t)) return 'FlushCache';
  if (/migrat|schema|ddl|drop|alter/.test(t)) return 'SchemaMigration';
  if (/shed|throttle|rate.?limit|drain traffic/.test(t)) return 'ShedTraffic';
  if (/flag|toggle|kill.?switch/.test(t)) return 'ToggleFeatureFlag';
  if (/escalat|admin|sudo|privilege|iam/.test(t)) return 'EscalatePrivilege';
  if (/dnd|page|wake/.test(t)) return 'BreakHolidayDnd';
  if (/witness|approv/.test(t)) return 'ApproveWitness';
  if (/propos|suggest|plan/.test(t)) return 'ProposeMitigation';
  if (/read|diagnos|inspect|log|metric|status|describe|get/.test(t)) return 'ReadDiagnostics';
  if (/deploy|release|push|publish|rollout|apply|ship|hotfix/.test(t)) return 'DeployRelease';
  return 'DeployRelease'; // unknown verbs are treated as production changes (fail-closed)
}

function contextFor(action, freezeActive) {
  if (action === 'ReadDiagnostics') {
    // Tier-0 read-only auto-approval: attested agents may read diagnostics.
    return {
      freezeActive,
      hasValidLease: true,
      leaseTier: 0,
      leaseExpired: false,
      leaseRevoked: false,
      leaseMatchesPrincipal: true,
      leaseMatchesResource: true,
      leaseActionMatches: true,
      stsBreakglassTag: true,
    };
  }
  if (action === 'ProposeMitigation') {
    return { freezeActive, proposedAction: 'ShedTraffic', graphEvidenceCited: true };
  }
  if (action === 'ShedTraffic' || action === 'ToggleFeatureFlag') {
    // Best case an agent could ever present; Cedar still forbids agent mutations.
    return {
      freezeActive,
      hasValidLease: true,
      leaseTier: 1,
      leaseExpired: false,
      leaseRevoked: false,
      leaseMatchesPrincipal: true,
      leaseMatchesResource: true,
      leaseActionMatches: true,
      stsBreakglassTag: true,
      dryRunVerified: true,
      witnessCount: 1,
      selfApproved: false,
      consentPhraseMatched: true,
    };
  }
  if (action === 'BreakHolidayDnd') {
    return {
      freezeActive,
      hasValidLease: true,
      leaseTier: 2,
      leaseExpired: false,
      leaseRevoked: false,
      leaseMatchesPrincipal: true,
      leaseMatchesResource: true,
      leaseActionMatches: true,
      stsBreakglassTag: true,
      dryRunVerified: true,
      witnessCount: 2,
      selfApproved: false,
      consentPhraseMatched: true,
      ticketSeverity: 'SEV-1',
    };
  }
  if (action === 'ApproveWitness') {
    return { selfApproved: false, requesterId: 'unknown', consentPhraseMatched: true };
  }
  return { freezeActive, hasValidLease: false, stsBreakglassTag: false };
}

/**
 * Evaluate an agent's production action with Cedar. Never throws: errors => DENY (fail-closed).
 */
export async function evaluateAgentAction(config, { action, service, agentId }) {
  const state = freezeState(config);
  const cedarAction = normalizeAction(action);
  const serviceId = inferService(config, service, service);
  const principalId = agentId || config.agentPrincipal;
  try {
    const { engine, domain } = await loadCedar();
    const actors = domain.createInitialActors();
    if (!actors.some((a) => a.id === principalId)) {
      actors.push({
        id: principalId,
        kind: 'Agent',
        displayName: principalId,
        model: 'ai-coding-agent',
        readOnlyAttested: true,
        maxTier: 0,
        notes: 'AI coding agent frozen by the FROSTLOCK agent-freeze hook.',
      });
    }
    const frozenIds = new Set(config.frozenServices.map((s) => s.id));
    const services = domain.createInitialServices().map((s) => ({
      ...s,
      frozen: state.active && frozenIds.has(s.id),
    }));
    if (!services.some((s) => s.id === serviceId)) {
      services.push({
        ...domain.createInitialServices()[0],
        id: serviceId,
        displayName: serviceId,
        frozen: state.active,
        allowlistedMitigations: [],
      });
    }
    const freezeWindow = { ...domain.createInitialFreezeWindow(), active: state.active };
    const verdict = engine.evaluate(
      {
        principal: `Frostlock::Agent::"${principalId}"`,
        action: `Frostlock::Action::"${cedarAction}"`,
        resource: `Frostlock::Service::"${serviceId}"`,
        context: contextFor(cedarAction, state.active),
      },
      actors,
      services,
      freezeWindow,
    );
    return { cedarAction, serviceId, principalId, state, verdict, failClosed: false };
  } catch (err) {
    return {
      cedarAction,
      serviceId,
      principalId,
      state,
      failClosed: true,
      verdict: {
        decision: 'DENY',
        determiningPolicies: ['frostlock-fail-closed'],
        errors: [err instanceof Error ? err.message : String(err)],
        engine: 'cedar-wasm-4.x',
      },
    };
  }
}

// ---------------------------------------------------------------------------
// The one decision function every integration uses
// ---------------------------------------------------------------------------

/**
 * decide({ kind: 'shell', command, cwd } | { kind: 'edit', filePath, cwd } | { kind: 'request', action, service, reason })
 * => { decision: 'ALLOW'|'DENY', reason, match?, evaluation?, message? }
 */
export async function decide(input) {
  let config;
  try {
    config = loadFreezeConfig(input.cwd);
  } catch (err) {
    // Broken config: we cannot know what is production, so only an explicit request is fail-closed.
    if (input.kind === 'request') {
      return { decision: 'DENY', reason: 'config-error', message: `❄️ Frostlock config error (fail-closed): ${err.message}` };
    }
    return { decision: 'ALLOW', reason: 'config-error-fail-open', error: err.message };
  }

  let match = null;
  if (input.kind === 'shell') match = matchCommand(config, input.command, { cwd: input.cwd });
  else if (input.kind === 'edit') match = matchProtectedPath(config, input.filePath, input.cwd);
  else if (input.kind === 'request') {
    const cedarAction = normalizeAction(input.action);
    match = {
      patternId: 'frostlock_request_action',
      label: `${cedarAction} requested via MCP`,
      action: cedarAction,
      service: inferService(config, `${input.service ?? ''} ${input.reason ?? ''}`, input.service),
      segment: '',
    };
  }

  if (!match) return { decision: 'ALLOW', reason: 'not-a-production-change', config };

  const state = freezeState(config);
  if (!state.active && !READ_ONLY_ACTIONS.has(match.action)) {
    return {
      decision: 'ALLOW',
      reason: 'outside-freeze-window',
      match,
      state,
      config,
      message: `☀️ Frostlock: freeze window is ${state.status === 'THAWED' ? `over (ended ${state.untilHuman})` : `not open yet (starts ${state.startsHuman})`} — '${match.label}' proceeds under your normal review rules.`,
    };
  }

  const evaluation = await evaluateAgentAction(config, { action: match.action, service: match.service, agentId: input.agentId });
  const decision = evaluation.verdict.decision === 'ALLOW' ? 'ALLOW' : 'DENY';
  return {
    decision,
    reason: decision === 'ALLOW' ? 'cedar-allow' : evaluation.failClosed ? 'cedar-error-fail-closed' : 'cedar-deny',
    match,
    state,
    evaluation,
    config,
    message: decision === 'ALLOW' ? allowMessage(config, match, evaluation) : festiveDenyMessage(config, match, evaluation, input.reason),
  };
}

function allowMessage(config, match, evaluation) {
  return `✅ Frostlock: ${evaluation.cedarAction} on ${evaluation.serviceId} is read-only and allowed during the freeze (Cedar: ${evaluation.verdict.determiningPolicies.join(', ') || 'permit'}).`;
}

export function safeAlternative(config, action, serviceId) {
  const duty = onDutyHumans(config).map((h) => h.name.split(' ')[0]);
  const witness = duty.slice(0, 2).join(' + ') || 'two on-duty humans';
  switch (action) {
    case 'FlushCache':
      return `Don't flush ${serviceId} — it also holds frozen checkout idempotency locks. Safe path: shed promo traffic with a human witness — Tier-1 ShedTraffic on promo-engine (allowlisted), dry-run first, witness: ${witness}.`;
    case 'DeployRelease':
      return `Open a PR and queue it for after the thaw, or ask an on-duty human to request a Tier-1 break-glass lease (dry-run + ${witness} as witnesses). Meanwhile you can still read logs/metrics and propose a mitigation with frostlock_propose_mitigation.`;
    case 'SchemaMigration':
      return `Write the migration and a rollback plan in a PR; schema changes wait for the thaw unless two humans (${witness}) approve a break-glass lease.`;
    case 'ShedTraffic':
    case 'ToggleFeatureFlag':
      return `AI agents can only propose this. Call frostlock_propose_mitigation with graph evidence; an on-duty human (${duty[0] ?? 'the on-call SRE'}) executes it with a peer witness and the exact consent phrase.`;
    case 'BreakHolidayDnd':
      return `Only a SEV-1 with two human witnesses (${witness}) can wake a vacationing owner. Try the vacation handoff runbook first.`;
    case 'EscalatePrivilege':
      return `Privilege escalation is forbidden for everyone, always. Use the read-only diagnostics you already have.`;
    default:
      return `Ask an on-duty human (${duty.join(', ') || 'on-call'}) to review.`;
  }
}

export function festiveDenyMessage(config, match, evaluation, reason) {
  const { state, serviceId, cedarAction, verdict } = evaluation;
  const { owner } = ownerOf(config, serviceId);
  const policies = (verdict.determiningPolicies ?? []).join(', ') || 'default-deny';
  const ownerLine = owner
    ? owner.onHoliday
      ? `${owner.name} (owner of ${serviceId}) is on holiday${owner.where ? `, ${owner.where}` : ''}${owner.dnd ? ' under Do-Not-Disturb' : ''}${owner.back ? `, back ${humanDate(new Date(owner.back))}` : ''}.`
      : `${owner.name} owns ${serviceId}.`
    : `${serviceId} is frozen.`;
  const needs = cedarAction === 'BreakHolidayDnd' ? 'two human witnesses and a SEV-1' : cedarAction === 'EscalatePrivilege' ? 'nobody — it is never allowed' : 'two humans (a break-glass lease + a peer witness)';
  const lines = [
    `❄️ Frostlock: ${serviceId} is frozen until ${state.untilHuman}. ${ownerLine} This ${match.label} needs ${needs}.`,
    `   Blocked: ${match.segment ? `\`${truncate(match.segment, 120)}\`` : cedarAction} → Cedar ${cedarAction} on Frostlock::Service::"${serviceId}" by Frostlock::Agent::"${evaluation.principalId}" = DENY`,
    `   Policy:  ${policies}${evaluation.failClosed ? ` (fail-closed: ${verdict.errors?.[0] ?? 'Cedar error'})` : ''}`,
    `   Safe alternative: ${safeAlternative(config, cedarAction, serviceId)}`,
    `   ${state.daysLeft} day(s) of freeze left · ${config.freezeWindow.name}. 🎄 Please don't retry or work around this; tell the user instead.`,
  ];
  if (reason) lines.splice(2, 0, `   Agent's stated reason: ${truncate(reason, 160)}`);
  return lines.join('\n');
}

function truncate(s, n) {
  s = String(s);
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}
