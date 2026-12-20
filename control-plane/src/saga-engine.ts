import {
  buildStsSessionProjection,
  mintSignedLeaseToken,
  randomId,
  sha256Hex,
  signCanonical,
  type FrostlockKeyring,
} from './crypto.js';
import {
  buildTier1ConsentPhrase,
  buildTier2DndConsentPhrase,
  type Actor,
  type CedarActionName,
  type FreezeWindow,
  type LeaseRecord,
  type RuntimeMode,
  type SagaExecution,
  type ServiceNode,
  type WitnessRecord,
} from './domain.js';
import type { FrostlockCedarEngine } from './cedar-engine.js';
import type { ImmutableAuditLedger } from './ledger.js';
import type { EphemeralBreakGlassProxy } from './local-proxy.js';

export interface LeaseRequestInput {
  incidentId: string;
  requesterId: string;
  targetServiceId: string;
  action: CedarActionName;
  ttlSeconds?: number;
  ticketSeverity?: 'SEV-1' | 'SEV-2' | 'SEV-3';
  justification: string;
  dryRunVerified?: boolean;
}

export interface WitnessApprovalInput {
  executionId: string;
  witnessId: string;
  consentPhrase: string;
}

export interface SagaOutcome {
  execution: SagaExecution;
  lease?: LeaseRecord;
  error?: string;
}

export class DualCustodySagaEngine {
  private executions = new Map<string, SagaExecution>();
  private readonly keyring: FrostlockKeyring;
  private readonly cedar: FrostlockCedarEngine;
  private readonly ledger: ImmutableAuditLedger;
  private readonly proxy: EphemeralBreakGlassProxy;
  private readonly mode: RuntimeMode;

  constructor(params: {
    keyring: FrostlockKeyring;
    cedar: FrostlockCedarEngine;
    ledger: ImmutableAuditLedger;
    proxy: EphemeralBreakGlassProxy;
    mode?: RuntimeMode;
  }) {
    this.keyring = params.keyring;
    this.cedar = params.cedar;
    this.ledger = params.ledger;
    this.proxy = params.proxy;
    this.mode = params.mode ?? 'LOCAL_SIM';
  }

  list(): SagaExecution[] {
    return [...this.executions.values()].sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  get(executionId: string): SagaExecution | undefined {
    return this.executions.get(executionId);
  }

  reset(): void {
    this.executions.clear();
  }

  private transition(exec: SagaExecution, state: SagaExecution['currentState'], note: string): void {
    const now = new Date().toISOString();
    exec.currentState = state;
    exec.updatedAtIso = now;
    exec.transitions.push({ state, enteredAtIso: now, note });
    this.ledger.append({
      eventType: 'SAGA_TRANSITION',
      actor: exec.requesterId,
      serviceId: exec.targetServiceId,
      leaseId: exec.leaseId,
      summary: `Saga ${exec.executionId} -> ${state}: ${note}`,
      payload: { executionId: exec.executionId, state, tier: exec.tier, action: exec.action },
    });
  }

  private resolveTier(action: CedarActionName): 0 | 1 | 2 {
    if (action === 'ReadDiagnostics' || action === 'ProposeMitigation') return 0;
    if (action === 'BreakHolidayDnd') return 2;
    return 1;
  }

  requestLease(
    input: LeaseRequestInput,
    actors: Actor[],
    services: ServiceNode[],
    freezeWindow: FreezeWindow,
  ): SagaOutcome {
    const requester = actors.find((a) => a.id === input.requesterId);
    const service = services.find((s) => s.id === input.targetServiceId);
    if (!requester) {
      throw new Error(`Unknown requesterId: ${input.requesterId}`);
    }
    if (!service) {
      throw new Error(`Unknown targetServiceId: ${input.targetServiceId}`);
    }

    const tier = this.resolveTier(input.action);
    const ttlSeconds = Math.min(Math.max(input.ttlSeconds ?? (tier === 0 ? 60 : 60), 2), 900);
    const ticketSeverity = input.ticketSeverity ?? (tier === 2 ? 'SEV-1' : 'SEV-2');
    const dryRunVerified = input.dryRunVerified ?? (tier === 0 ? true : false);
    const dryRunDigest = dryRunVerified
      ? sha256Hex(`dryrun|${input.incidentId}|${service.id}|${input.action}|${requester.id}`)
      : '';
    const requiredWitnesses =
      tier === 0 ? 0 : tier === 1 ? freezeWindow.minWitnessesWrite : freezeWindow.minWitnessesDndBreak;
    const expectedConsentPhrase =
      tier === 1
        ? buildTier1ConsentPhrase(service.id, input.action, input.incidentId)
        : tier === 2
          ? buildTier2DndConsentPhrase(service.id, service.ownerId, input.incidentId)
          : '';

    const now = new Date().toISOString();
    const execution: SagaExecution = {
      executionId: randomId('saga'),
      incidentId: input.incidentId,
      requesterId: requester.id,
      requesterKind: requester.kind,
      targetServiceId: service.id,
      action: input.action,
      tier,
      ttlSeconds,
      ticketSeverity,
      justification: input.justification,
      dryRunVerified,
      dryRunDigest,
      requiredWitnesses,
      expectedConsentPhrase,
      taskToken: null,
      status: 'WAITING_FOR_WITNESS',
      currentState: 'EvaluateCedarPolicy',
      transitions: [{ state: 'EvaluateCedarPolicy', enteredAtIso: now, note: `Evaluating ${input.action} on ${service.id}` }],
      witnesses: [],
      createdAtIso: now,
      updatedAtIso: now,
    };
    this.executions.set(execution.executionId, execution);

    // Gate 1: Run formal Cedar check simulating pre-witness baseline for hard forbids
    const context = this.buildCedarContext({
      freezeActive: freezeWindow.active,
      action: input.action,
      tier,
      dryRunVerified: tier === 0 ? true : dryRunVerified,
      witnessCount: requiredWitnesses, // probe whether action could EVER be allowed once witnessed
      selfApproved: false,
      consentPhraseMatched: true,
      ticketSeverity,
      requesterId: requester.id,
    });

    const evalRes = this.cedar.evaluate(
      {
        principal: `Frostlock::${requester.kind}::"${requester.id}"`,
        action: `Frostlock::Action::"${input.action}"`,
        resource: `Frostlock::Service::"${service.id}"`,
        context,
      },
      actors,
      services,
      freezeWindow,
    );

    execution.cedarDecisionId = evalRes.determiningPolicies.join(',') || 'default-deny';
    execution.cedarReason = evalRes.decision;

    this.ledger.append({
      eventType: 'CEDAR_DECISION',
      actor: requester.id,
      serviceId: service.id,
      summary: `Cedar ${evalRes.decision} for ${requester.id} -> ${input.action} on ${service.id} (${evalRes.latencyMs}ms)`,
      payload: {
        decision: evalRes.decision,
        determiningPolicies: evalRes.determiningPolicies,
        errors: evalRes.errors,
        latencyMs: evalRes.latencyMs,
      },
    });

    if (evalRes.decision === 'DENY') {
      execution.status = 'DENIED';
      this.transition(
        execution,
        'DeniedFailClosed',
        `Hard-denied by Cedar: ${evalRes.determiningPolicies.join(', ') || evalRes.errors.join('; ') || 'default-deny'}`,
      );
      return {
        execution,
        error: `CEDAR_DENIED: ${evalRes.determiningPolicies.join(', ') || 'default-deny'}`,
      };
    }

    this.transition(execution, 'RouteByTier', `Routing to Tier ${tier} workflow branch`);

    if (tier === 0) {
      this.transition(execution, 'AutoApproveTier0', 'Read-only diagnostic lease auto-approved with immutable logging.');
      const lease = this.mintAndActivateLease(execution, actors, services, freezeWindow);
      return { execution, lease };
    }

    if (!dryRunVerified) {
      execution.status = 'FAILED_CLOSED';
      this.transition(execution, 'RequireDryRunProof', 'Dry-run verification proof missing; failing closed.');
      return { execution, error: 'DRY_RUN_PROOF_REQUIRED' };
    }
    this.transition(execution, 'RequireDryRunProof', `Dry-run digest verified: ${dryRunDigest.slice(0, 16)}...`);

    execution.taskToken = randomId('tasktok');
    if (tier === 1) {
      this.transition(
        execution,
        'WaitForPeerWitness',
        `Paused at waitForTaskToken — awaiting ${requiredWitnesses} distinct on-duty peer witness signature.`,
      );
    } else {
      this.transition(
        execution,
        'WaitForDualDndWitnesses',
        `Paused at waitForTaskToken — Holiday DND escalation requires ${requiredWitnesses} distinct on-duty witnesses.`,
      );
    }
    return { execution };
  }

  submitWitness(
    input: WitnessApprovalInput,
    actors: Actor[],
    services: ServiceNode[],
    freezeWindow: FreezeWindow,
  ): SagaOutcome {
    const execution = this.executions.get(input.executionId);
    if (!execution) {
      throw new Error(`Unknown executionId: ${input.executionId}`);
    }
    if (execution.status !== 'WAITING_FOR_WITNESS') {
      return { execution, error: `EXECUTION_NOT_WAITING (${execution.status})` };
    }

    const witness = actors.find((a) => a.id === input.witnessId);
    if (!witness) {
      return { execution, error: `UNKNOWN_WITNESS: ${input.witnessId}` };
    }

    const selfApproved = witness.id === execution.requesterId;
    const consentPhraseMatched = input.consentPhrase.trim() === execution.expectedConsentPhrase;

    // Formal Cedar authorization check for ApproveWitness
    const witnessEval = this.cedar.evaluate(
      {
        principal: `Frostlock::${witness.kind}::"${witness.id}"`,
        action: 'Frostlock::Action::"ApproveWitness"',
        resource: `Frostlock::Service::"${execution.targetServiceId}"`,
        context: {
          selfApproved,
          requesterId: execution.requesterId,
          consentPhraseMatched,
        },
      },
      actors,
      services,
      freezeWindow,
    );

    this.ledger.append({
      eventType: 'CEDAR_DECISION',
      actor: witness.id,
      serviceId: execution.targetServiceId,
      summary: `Cedar ${witnessEval.decision} for witness approval by ${witness.id} (selfApproved=${selfApproved}, consentMatch=${consentPhraseMatched})`,
      payload: {
        executionId: execution.executionId,
        decision: witnessEval.decision,
        determiningPolicies: witnessEval.determiningPolicies,
        selfApproved,
        consentPhraseMatched,
      },
    });

    if (witnessEval.decision === 'DENY') {
      if (selfApproved) return { execution, error: 'SELF_APPROVAL_BLOCKED' };
      if (!consentPhraseMatched) return { execution, error: 'CONSENT_PHRASE_MISMATCH' };
      return { execution, error: `WITNESS_DENIED: ${witnessEval.determiningPolicies.join(', ') || 'default-deny'}` };
    }

    if (execution.witnesses.some((w) => w.witnessId === witness.id)) {
      return { execution, error: 'DUPLICATE_WITNESS' };
    }

    const signedDigest = sha256Hex(
      `${execution.executionId}|${witness.id}|${input.consentPhrase.trim()}|${execution.dryRunDigest}`,
    );
    const signatureHex = signCanonical(this.keyring, {
      executionId: execution.executionId,
      witnessId: witness.id,
      signedDigest,
    });
    const record: WitnessRecord = {
      witnessId: witness.id,
      witnessName: witness.displayName,
      consentPhrase: input.consentPhrase.trim(),
      signedDigest,
      signatureHex,
      signedAtIso: new Date().toISOString(),
      role: execution.witnesses.length === 0 ? 'PRIMARY_PEER' : 'SECONDARY_DND_WITNESS',
    };
    execution.witnesses.push(record);
    execution.updatedAtIso = record.signedAtIso;

    this.ledger.append({
      eventType: execution.tier === 2 ? 'DND_BREAK_APPROVED' : 'WITNESS_SIGNED',
      actor: witness.id,
      serviceId: execution.targetServiceId,
      summary: `${witness.displayName} signed ${record.role} attestation (${execution.witnesses.length}/${execution.requiredWitnesses})`,
      payload: {
        executionId: execution.executionId,
        consentPhrase: record.consentPhrase,
        signedDigest,
        signatureHex: signatureHex.slice(0, 24) + '...',
      },
    });

    if (execution.witnesses.length < execution.requiredWitnesses) {
      return { execution };
    }

    // TOCTOU defense: re-verify Cedar with actual collected witnesses before minting lease
    const reverify = this.cedar.evaluate(
      {
        principal: `Frostlock::${execution.requesterKind}::"${execution.requesterId}"`,
        action: `Frostlock::Action::"${execution.action}"`,
        resource: `Frostlock::Service::"${execution.targetServiceId}"`,
        context: this.buildCedarContext({
          freezeActive: freezeWindow.active,
          action: execution.action,
          tier: execution.tier,
          dryRunVerified: execution.dryRunVerified,
          witnessCount: execution.witnesses.length,
          selfApproved: execution.witnesses.some((w) => w.witnessId === execution.requesterId),
          consentPhraseMatched: execution.witnesses.every((w) => w.consentPhrase === execution.expectedConsentPhrase),
          ticketSeverity: execution.ticketSeverity,
          requesterId: execution.requesterId,
        }),
      },
      actors,
      services,
      freezeWindow,
    );

    this.transition(
      execution,
      'ReVerifyCedarWithWitness',
      `Re-evaluated Cedar with ${execution.witnesses.length} witness attestation(s): ${reverify.decision}`,
    );

    if (reverify.decision !== 'ALLOW') {
      execution.status = 'FAILED_CLOSED';
      this.transition(execution, 'DeniedFailClosed', 'Post-witness TOCTOU Cedar re-verification failed closed.');
      return { execution, error: 'TOCTOU_CEDAR_REVERIFY_FAILED' };
    }

    execution.taskToken = null;
    const lease = this.mintAndActivateLease(execution, actors, services, freezeWindow);
    return { execution, lease };
  }

  private mintAndActivateLease(
    execution: SagaExecution,
    _actors: Actor[],
    _services: ServiceNode[],
    _freezeWindow: FreezeWindow,
  ): LeaseRecord {
    const leaseId = randomId('lease');
    const issuedAtMs = Date.now();
    const expiresAtMs = issuedAtMs + execution.ttlSeconds * 1000;
    const stsSession = buildStsSessionProjection({
      mode: this.mode,
      principalId: execution.requesterId,
      targetServiceId: execution.targetServiceId,
      action: execution.action,
      tier: execution.tier,
      leaseId,
      expiresAtMs,
    });

    const token = mintSignedLeaseToken(this.keyring, {
      leaseId,
      principalId: execution.requesterId,
      principalKind: execution.requesterKind,
      tier: execution.tier,
      targetServiceId: execution.targetServiceId,
      allowedAction: execution.action,
      sagaExecutionId: execution.executionId,
      dryRunDigest: execution.dryRunDigest || 'tier0-read-only',
      witnessIds: execution.witnesses.map((w) => w.witnessId),
      stsBreakglassTag: true,
      stsSessionName: stsSession.sessionName,
      issuedAtMs,
      expiresAtMs,
      ttlSeconds: execution.ttlSeconds,
      nonce: randomId('n'),
    });

    const lease: LeaseRecord = {
      leaseId,
      sagaExecutionId: execution.executionId,
      principalId: execution.requesterId,
      principalKind: execution.requesterKind,
      tier: execution.tier,
      targetServiceId: execution.targetServiceId,
      action: execution.action,
      status: 'ACTIVE',
      ttlSeconds: execution.ttlSeconds,
      issuedAtMs,
      expiresAtMs,
      packetsForwarded: 0,
      packetsRejectedPostExpiry: 0,
      activeConnections: 0,
      dryRunDigest: execution.dryRunDigest || 'tier0-read-only',
      witnesses: [...execution.witnesses],
      stsSession,
      token,
      proxyMode: this.mode,
      tunnelCommands: [],
    };

    execution.leaseId = leaseId;
    execution.status = 'APPROVED';

    this.ledger.append({
      eventType: 'LEASE_MINTED',
      actor: execution.requesterId,
      serviceId: execution.targetServiceId,
      leaseId,
      summary: `Minted Tier ${execution.tier} Ed25519 lease (${execution.ttlSeconds}s TTL) with tag frostlock:breakglass=true`,
      payload: {
        tier: execution.tier,
        action: execution.action,
        witnessIds: lease.witnesses.map((w) => w.witnessId),
        stsSessionName: stsSession.sessionName,
        signerKeyId: token.signerKeyId,
        expiresAtIso: new Date(expiresAtMs).toISOString(),
      },
    });

    this.transition(execution, 'MintEphemeralLease', `Lease ${leaseId} minted (Ed25519 key ${token.signerKeyId}).`);
    this.proxy.registerLease(lease);
    this.transition(
      execution,
      'ScheduleExactRevocation',
      `Armed exact-ms revocation timer for ${new Date(expiresAtMs).toISOString()}.`,
    );
    this.transition(execution, 'RecordReturnReplayDiff', 'Linked lease into owner Return-from-Vacation Replay Diff.');
    this.transition(execution, 'Completed', `Dual-custody saga completed with active lease ${leaseId}.`);
    return lease;
  }

  private buildCedarContext(params: {
    freezeActive: boolean;
    action: CedarActionName;
    tier: 0 | 1 | 2;
    dryRunVerified: boolean;
    witnessCount: number;
    selfApproved: boolean;
    consentPhraseMatched: boolean;
    ticketSeverity: string;
    requesterId: string;
  }): Record<string, unknown> {
    if (params.action === 'ProposeMitigation') {
      return { freezeActive: params.freezeActive, proposedAction: 'ShedTraffic', graphEvidenceCited: true };
    }
    if (params.action === 'ReadDiagnostics') {
      return {
        freezeActive: params.freezeActive,
        hasValidLease: true,
        leaseTier: params.tier,
        leaseExpired: false,
        leaseRevoked: false,
        leaseMatchesPrincipal: true,
        leaseMatchesResource: true,
        leaseActionMatches: true,
        stsBreakglassTag: true,
      };
    }
    if (params.action === 'ShedTraffic' || params.action === 'ToggleFeatureFlag') {
      return {
        freezeActive: params.freezeActive,
        hasValidLease: true,
        leaseTier: params.tier,
        leaseExpired: false,
        leaseRevoked: false,
        leaseMatchesPrincipal: true,
        leaseMatchesResource: true,
        leaseActionMatches: true,
        stsBreakglassTag: true,
        dryRunVerified: params.dryRunVerified,
        witnessCount: params.witnessCount,
        selfApproved: params.selfApproved,
        consentPhraseMatched: params.consentPhraseMatched,
      };
    }
    if (params.action === 'BreakHolidayDnd') {
      return {
        freezeActive: params.freezeActive,
        hasValidLease: true,
        leaseTier: params.tier,
        leaseExpired: false,
        leaseRevoked: false,
        leaseMatchesPrincipal: true,
        leaseMatchesResource: true,
        leaseActionMatches: true,
        stsBreakglassTag: true,
        dryRunVerified: params.dryRunVerified,
        witnessCount: params.witnessCount,
        selfApproved: params.selfApproved,
        consentPhraseMatched: params.consentPhraseMatched,
        ticketSeverity: params.ticketSeverity,
      };
    }
    if (params.action === 'ApproveWitness') {
      return {
        selfApproved: params.selfApproved,
        requesterId: params.requesterId,
        consentPhraseMatched: params.consentPhraseMatched,
      };
    }
    return {
      freezeActive: params.freezeActive,
      hasValidLease: true,
      stsBreakglassTag: true,
    };
  }
}
