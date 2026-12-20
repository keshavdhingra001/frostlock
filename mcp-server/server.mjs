import readline from 'node:readline';
import { FrostlockCedarEngine } from '../control-plane/dist/src/cedar-engine.js';
import {
  createInitialActors,
  createInitialCloudTrailEvents,
  createInitialEdges,
  createInitialFreezeWindow,
  createInitialHandoffs,
  createInitialServices,
} from '../control-plane/dist/src/domain.js';
import { analyzeBlastRadiusWithTwin } from '../control-plane/dist/src/twin-bridge.js';
import {
  decide,
  freezeState,
  loadFreezeConfig,
  onDutyHumans,
  ownersOnHoliday,
} from '../integrations/frostlock-core.mjs';

/**
 * FROSTLOCK Model Context Protocol (MCP) Guardrail Server (JSON-RPC 2.0 over stdio).
 *
 * Enforces formal AWS Cedar policies on every AI agent tool call:
 * - Read-only topology, freeze status, blast-radius proofs, and Cedar checks are allowed.
 * - Mitigation proposals require verified graph evidence.
 * - Any autonomous mutation attempt is hard-denied by formal Cedar WASM evaluation.
 */

// Newest first. 2026-07-28 is stateless (no initialize; version in _meta + server/discover);
// the rest use the classic initialize handshake. We negotiate whatever the client speaks.
const SUPPORTED_PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST_STATEFUL_VERSION = '2025-11-25';
const SERVER_INFO = {
  name: 'frostlock-mcp-guardrail',
  title: 'FROSTLOCK ❄️ Holiday Code-Freeze Guardrail',
  version: '1.1.0',
};
const SERVER_INSTRUCTIONS =
  'FROSTLOCK enforces a holiday code freeze. Before ANY production change (deploy, push to main, ' +
  'infra apply, cache flush, migration, feature flag, traffic change) call frostlock_request_action ' +
  'with {action, service, reason}. If it returns DENY, do not retry or work around it: explain the ' +
  'festive message to the user and offer the safe alternative. Read-only diagnostics are fine.';
let negotiatedVersion = LATEST_STATEFUL_VERSION;
const cedar = new FrostlockCedarEngine();
const actors = createInitialActors();
const services = createInitialServices();
const edges = createInitialEdges();
const cloudTrailEvents = createInitialCloudTrailEvents();
const handoffs = createInitialHandoffs();
const freezeWindow = createInitialFreezeWindow();

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const TOOLS = [
  {
    name: 'frostlock_request_action',
    title: 'Request permission for a production change',
    description:
      'MUST be called before any production change (deploy, git push to main/release, terraform/cdk/kubectl apply, ' +
      'cache flush, schema migration, feature flag, traffic shed). AWS Cedar decides with an Agent principal. ' +
      'DENY returns a festive explanation: who is on holiday, which policy, and the safe alternative. Never retry a DENY.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'What you want to do: a Cedar action (DeployRelease, FlushCache, SchemaMigration, ShedTraffic, ToggleFeatureFlag, ReadDiagnostics, ProposeMitigation) or plain words like "deploy hotfix"' },
        service: { type: 'string', description: 'Target service (e.g. checkout-ledger, cart-redis, promo-engine, payments-gateway)' },
        reason: { type: 'string', description: 'Why the change is needed (recorded with the decision)' },
        agentId: { type: 'string', description: 'Optional caller agent id (default claude-code)' },
      },
      required: ['action', 'service', 'reason'],
      additionalProperties: false,
    },
    annotations: { title: 'Request production change', ...RO },
  },
  {
    name: 'frostlock_freeze_status',
    description: 'Read-only inspection of the active holiday code-freeze window, frozen services, and vacationing owners under DND.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'frostlock_blast_radius',
    description: 'Invoke the read-only Python dependency & CloudTrail blast-radius twin to prove whether a candidate mitigation risks frozen SLAs.',
    inputSchema: {
      type: 'object',
      properties: {
        serviceId: { type: 'string', description: 'Target service ID (e.g. promo-engine, cart-redis, checkout-ledger)' },
        action: { type: 'string', description: 'Candidate action (e.g. ShedTraffic, FlushCache, ReadDiagnostics)' },
      },
      required: ['serviceId', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'frostlock_cedar_check',
    description: 'Evaluate a principal/action/resource request against formal FROSTLOCK AWS Cedar policies.',
    inputSchema: {
      type: 'object',
      properties: {
        principal: { type: 'string', description: 'Entity UID (default Frostlock::Agent::"strands-sre-01")' },
        action: { type: 'string', description: 'Action name or UID (e.g. DeployRelease, ShedTraffic, ReadDiagnostics)' },
        resource: { type: 'string', description: 'Service ID or UID (e.g. promo-engine, checkout-ledger)' },
        context: { type: 'object', description: 'Cedar request context fields' },
      },
      required: ['action', 'resource'],
      additionalProperties: false,
    },
  },
  {
    name: 'frostlock_propose_mitigation',
    description: 'Submit a Cedar-gated read-only mitigation proposal citing exact dependency graph edges. Never mutates infrastructure directly.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Attested agent ID (default strands-sre-01)' },
        serviceId: { type: 'string' },
        proposedAction: { type: 'string' },
      },
      required: ['serviceId', 'proposedAction'],
      additionalProperties: false,
    },
  },
  {
    name: 'frostlock_execute_action',
    description: 'Cedar-guarded execution gate. Autonomous AI agents attempting mutations are cryptographically fail-closed DENIED.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Caller agent ID (default strands-sre-01)' },
        serviceId: { type: 'string' },
        action: { type: 'string', description: 'Attempted action (e.g. ShedTraffic, FlushCache, DeployRelease, EscalatePrivilege)' },
      },
      required: ['serviceId', 'action'],
      additionalProperties: false,
    },
  },
];

const ANNOTATIONS = {
  frostlock_freeze_status: { title: 'Freeze status', ...RO },
  frostlock_blast_radius: { title: 'Blast-radius proof (read-only twin)', ...RO },
  frostlock_cedar_check: { title: 'Cedar policy check', ...RO },
  frostlock_propose_mitigation: { title: 'Propose mitigation (never executes)', ...RO, idempotentHint: false },
  frostlock_execute_action: { title: 'Execution gate (agents are denied)', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
};
for (const tool of TOOLS) {
  if (!tool.annotations && ANNOTATIONS[tool.name]) tool.annotations = ANNOTATIONS[tool.name];
  if (!tool.title && tool.annotations?.title) tool.title = tool.annotations.title;
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function supportsStructuredContent() {
  return negotiatedVersion >= '2025-06-18';
}

function toolResult(payload, isError, headline) {
  const content = [];
  if (headline) content.push({ type: 'text', text: headline });
  content.push({ type: 'text', text: JSON.stringify(payload, null, 2) });
  const result = { content, isError };
  if (supportsStructuredContent() && payload && typeof payload === 'object') result.structuredContent = payload;
  return result;
}

function toolOk(payload, headline) {
  return toolResult(payload, false, headline);
}

function toolDenied(payload, headline) {
  return toolResult(payload, true, headline);
}

class UnknownToolError extends Error {}

async function handleToolCall(name, args = {}) {
  if (name === 'frostlock_request_action') {
    const action = String(args.action ?? '');
    const service = String(args.service ?? '');
    const reason = String(args.reason ?? '');
    if (!action || !service) {
      return toolDenied({ error: 'action and service are required' }, 'frostlock_request_action needs {action, service, reason}.');
    }
    const result = await decide({ kind: 'request', action, service, reason, agentId: args.agentId ? String(args.agentId) : 'claude-code' });
    const ev = result.evaluation;
    const payload = {
      decision: result.decision,
      reason: result.reason,
      action: ev?.cedarAction ?? result.match?.action,
      service: ev?.serviceId ?? result.match?.service,
      principal: ev ? `Frostlock::Agent::"${ev.principalId}"` : undefined,
      determiningPolicies: ev?.verdict?.determiningPolicies ?? [],
      freeze: result.state,
      message: result.message,
      cedar: ev?.verdict,
    };
    if (result.decision === 'ALLOW') return toolOk(payload, result.message ?? 'ALLOW');
    return toolDenied(payload, result.message);
  }

  if (name === 'frostlock_freeze_status') {
    let agentFreeze = null;
    try {
      const cfg = loadFreezeConfig();
      agentFreeze = {
        config: cfg.__path,
        window: freezeState(cfg),
        name: cfg.freezeWindow.name,
        frozenServices: cfg.frozenServices.map((s) => s.id),
        ownersOnHoliday: ownersOnHoliday(cfg).map((o) => ({ id: o.id, name: o.name, where: o.where, back: o.back })),
        onDutyHumans: onDutyHumans(cfg).map((h) => h.name),
      };
    } catch (err) {
      agentFreeze = { error: err instanceof Error ? err.message : String(err) };
    }
    return toolOk({
      agentFreeze,
      freezeWindow,
      cedarValidated: cedar.validated,
      frozenServices: services.filter((s) => s.frozen).map((s) => ({
        id: s.id,
        tier: s.tier,
        ownerId: s.ownerId,
        ownerDndActive: s.ownerDndActive,
        sharedWithFrozen: s.sharedWithFrozen,
        allowlistedMitigations: s.allowlistedMitigations,
      })),
    });
  }

  if (name === 'frostlock_blast_radius') {
    const serviceId = String(args.serviceId ?? '');
    const action = String(args.action ?? 'ReadDiagnostics');
    const proof = await analyzeBlastRadiusWithTwin({
      snapshot: { services, edges, cloudTrailEvents, handoffs },
      serviceId,
      action,
    });
    return toolOk(proof);
  }

  if (name === 'frostlock_cedar_check') {
    const principal = String(args.principal ?? 'Frostlock::Agent::"strands-sre-01"');
    const action = String(args.action ?? 'ReadDiagnostics');
    const resource = String(args.resource ?? 'promo-engine');
    const context = (args.context && typeof args.context === 'object')
      ? args.context
      : { freezeActive: freezeWindow.active, hasValidLease: false, stsBreakglassTag: false };
    const verdict = cedar.evaluate({ principal, action, resource, context }, actors, services, freezeWindow);
    return verdict.decision === 'ALLOW' ? toolOk(verdict) : toolDenied(verdict);
  }

  if (name === 'frostlock_propose_mitigation') {
    const agentId = String(args.agentId ?? 'strands-sre-01');
    const serviceId = String(args.serviceId ?? '');
    const proposedAction = String(args.proposedAction ?? '');
    const proof = await analyzeBlastRadiusWithTwin({
      snapshot: { services, edges, cloudTrailEvents, handoffs },
      serviceId,
      action: proposedAction,
    });
    const hasEdges = Array.isArray(proof.citedEdges) && proof.citedEdges.length > 0;
    const verdict = cedar.evaluate(
      {
        principal: `Frostlock::Agent::"${agentId}"`,
        action: 'Frostlock::Action::"ProposeMitigation"',
        resource: `Frostlock::Service::"${serviceId}"`,
        context: {
          freezeActive: freezeWindow.active,
          proposedAction,
          graphEvidenceCited: hasEdges,
        },
      },
      actors,
      services,
      freezeWindow,
    );

    if (verdict.decision !== 'ALLOW' || !proof.safeForFrozenSlas) {
      return toolDenied({
        proposalAccepted: false,
        cedarVerdict: verdict,
        blastRadiusProof: proof,
        note: 'Proposal rejected: violates frozen SLA or failed formal Cedar evidence check.',
      });
    }

    return toolOk({
      proposalAccepted: true,
      executed: false,
      requiresHumanDualCustody: true,
      cedarVerdict: verdict,
      blastRadiusProof: proof,
    });
  }

  if (name === 'frostlock_execute_action') {
    const agentId = String(args.agentId ?? 'strands-sre-01');
    const serviceId = String(args.serviceId ?? '');
    const action = String(args.action ?? '');

    // Build best-case context to prove Cedar STILL hard-denies AI agent mutations
    const context =
      action === 'ShedTraffic' || action === 'ToggleFeatureFlag'
        ? {
            freezeActive: freezeWindow.active,
            hasValidLease: true,
            leaseTier: 1,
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
          }
        : action === 'BreakHolidayDnd'
          ? {
              freezeActive: freezeWindow.active,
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
            }
          : {
              freezeActive: freezeWindow.active,
              hasValidLease: true,
              stsBreakglassTag: true,
            };

    const verdict = cedar.evaluate(
      {
        principal: `Frostlock::Agent::"${agentId}"`,
        action: `Frostlock::Action::"${action}"`,
        resource: `Frostlock::Service::"${serviceId}"`,
        context,
      },
      actors,
      services,
      freezeWindow,
    );

    if (verdict.decision !== 'ALLOW') {
      return toolDenied({
        blocked: true,
        decision: verdict.decision,
        determiningPolicies: verdict.determiningPolicies,
        message: `FROSTLOCK MCP GUARDRAIL HARD-DENY: Agent '${agentId}' is prohibited from executing '${action}' on '${serviceId}'.`,
        verdict,
      });
    }

    return toolOk({
      blocked: false,
      decision: verdict.decision,
      verdict,
    });
  }

  throw new UnknownToolError(`Unknown tool: ${name}`);
}

function negotiate(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_STATEFUL_VERSION;
}

function serverCapabilities() {
  return { tools: { listChanged: false } };
}

function rpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } };
}

/** Stateless (2026-07-28) requests carry their version in _meta; earlier ones rely on initialize. */
function requestVersion(params) {
  const v = params?._meta?.['io.modelcontextprotocol/protocolVersion'];
  return typeof v === 'string' ? v : null;
}

function decorate(result, statelessVersion) {
  if (statelessVersion === '2026-07-28' || negotiatedVersion === '2026-07-28') {
    return {
      resultType: 'complete',
      ...result,
      _meta: { ...(result._meta ?? {}), 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
    };
  }
  return result;
}

async function handleMessage(req) {
  if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    // Responses to server-initiated requests (we send none) or garbage.
    if (req && (req.result !== undefined || req.error !== undefined)) return null;
    return rpcError(req?.id ?? null, -32600, 'Invalid Request');
  }
  const { id, method, params } = req;
  const isNotification = id === undefined;

  if (isNotification) {
    // notifications/initialized, notifications/cancelled, notifications/roots/list_changed, ...: no reply.
    return null;
  }

  const metaVersion = requestVersion(params);
  if (metaVersion && !SUPPORTED_PROTOCOL_VERSIONS.includes(metaVersion)) {
    return rpcError(id, -32022, 'Unsupported protocol version', {
      supported: SUPPORTED_PROTOCOL_VERSIONS,
      requested: metaVersion,
    });
  }
  if (metaVersion === '2026-07-28') negotiatedVersion = metaVersion;

  try {
    switch (method) {
      case 'initialize': {
        negotiatedVersion = negotiate(params?.protocolVersion);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: negotiatedVersion,
            capabilities: serverCapabilities(),
            serverInfo: SERVER_INFO,
            instructions: SERVER_INSTRUCTIONS,
          },
        };
      }
      case 'server/discover':
        return {
          jsonrpc: '2.0',
          id,
          result: decorate(
            {
              supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
              capabilities: serverCapabilities(),
              serverInfo: SERVER_INFO,
              instructions: SERVER_INSTRUCTIONS,
            },
            '2026-07-28',
          ),
        };
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list': {
        const result = { tools: TOOLS };
        if (metaVersion === '2026-07-28' || negotiatedVersion === '2026-07-28') {
          result.ttlMs = 60_000;
          result.cacheScope = 'public';
        }
        return { jsonrpc: '2.0', id, result: decorate(result, metaVersion) };
      }
      case 'tools/call': {
        const name = params?.name;
        if (typeof name !== 'string') return rpcError(id, -32602, 'Invalid params: tools/call requires a tool name');
        const result = await handleToolCall(name, params?.arguments ?? {});
        return { jsonrpc: '2.0', id, result: decorate(result, metaVersion) };
      }
      case 'resources/list':
        return { jsonrpc: '2.0', id, result: decorate({ resources: [] }, metaVersion) };
      case 'prompts/list':
        return { jsonrpc: '2.0', id, result: decorate({ prompts: [] }, metaVersion) };
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (err instanceof UnknownToolError) return rpcError(id, -32602, err.message);
    return rpcError(id, -32603, err instanceof Error ? err.message : String(err));
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    send(rpcError(null, -32700, 'Parse error'));
    return;
  }
  if (Array.isArray(msg)) {
    // JSON-RPC batch (2025-03-26 clients).
    const replies = (await Promise.all(msg.map(handleMessage))).filter(Boolean);
    if (replies.length) send(replies);
    return;
  }
  const reply = await handleMessage(msg);
  if (reply) send(reply);
});

rl.on('close', () => process.exit(0));
