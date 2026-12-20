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

/**
 * FROSTLOCK Model Context Protocol (MCP) Guardrail Server (JSON-RPC 2.0 over stdio).
 *
 * Enforces formal AWS Cedar policies on every AI agent tool call:
 * - Read-only topology, freeze status, blast-radius proofs, and Cedar checks are allowed.
 * - Mitigation proposals require verified graph evidence.
 * - Any autonomous mutation attempt is hard-denied by formal Cedar WASM evaluation.
 */

const PROTOCOL_VERSION = '2024-11-05';
const cedar = new FrostlockCedarEngine();
const actors = createInitialActors();
const services = createInitialServices();
const edges = createInitialEdges();
const cloudTrailEvents = createInitialCloudTrailEvents();
const handoffs = createInitialHandoffs();
const freezeWindow = createInitialFreezeWindow();

const TOOLS = [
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

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function toolOk(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError: false,
  };
}

function toolDenied(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError: true,
  };
}

async function handleToolCall(name, args = {}) {
  if (name === 'frostlock_freeze_status') {
    return toolOk({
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

  return toolDenied({ error: `UNKNOWN_TOOL: ${name}` });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }

  const { id, method, params } = req;
  // Notifications carry no id
  if (id === undefined || id === null) return;

  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'frostlock-mcp-guardrail', version: '1.0.0' },
        },
      });
      return;
    }

    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const result = await handleToolCall(params?.name, params?.arguments ?? {});
      send({ jsonrpc: '2.0', id, result });
      return;
    }

    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
    });
  }
});
