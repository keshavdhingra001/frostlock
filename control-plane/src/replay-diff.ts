import type { Actor, LeaseRecord, LedgerEntry, SagaExecution, ServiceNode, VacationHandoff } from './domain.js';
import type { LedgerVerificationResult } from './ledger.js';

export interface ReplayDiffException {
  leaseId: string;
  sagaExecutionId: string;
  serviceId: string;
  action: string;
  tier: 0 | 1 | 2;
  principalId: string;
  status: LeaseRecord['status'];
  witnesses: string[];
  issuedAtIso: string;
  expiresAtIso: string;
  severedAtIso?: string;
  severReason?: string;
  packetsForwarded: number;
  packetsRejectedPostExpiry: number;
  commands: LeaseRecord['tunnelCommands'];
  stsBreakglassTag: string;
}

export interface ReturnFromVacationReplayDiff {
  ownerId: string;
  ownerName: string;
  returnDate: string;
  coveredServices: string[];
  dndMaintained: boolean;
  dndBreakCount: number;
  blockedAttemptsCount: number;
  approvedExceptionsCount: number;
  exceptions: ReplayDiffException[];
  blockedHighlights: Array<{
    atIso: string;
    actor: string;
    serviceId?: string;
    summary: string;
  }>;
  aiInvestigations: Array<{
    atIso: string;
    summary: string;
    payload: Record<string, unknown>;
  }>;
  handoffNotes?: VacationHandoff;
  ledgerIntegrity: LedgerVerificationResult;
  generatedAtIso: string;
  executiveSummary: string;
}

export function buildReplayDiff(params: {
  ownerId: string;
  actors: Actor[];
  services: ServiceNode[];
  handoffs: VacationHandoff[];
  leases: LeaseRecord[];
  sagas: SagaExecution[];
  ledgerEntries: LedgerEntry[];
  ledgerIntegrity: LedgerVerificationResult;
}): ReturnFromVacationReplayDiff {
  const isAll = params.ownerId === 'all';
  const owner = params.actors.find((a) => a.id === params.ownerId && a.kind === 'Human');
  const coveredServices = isAll
    ? params.services.map((s) => s.id)
    : params.services.filter((s) => s.ownerId === params.ownerId).map((s) => s.id);

  // Include upstream promo-engine in Maya's diff because promo-engine shares cart-redis with checkout-ledger
  const relatedServices = new Set(coveredServices);
  if (params.ownerId === 'maya') {
    relatedServices.add('promo-engine');
  }

  const relevantLeases = params.leases.filter((l) => isAll || relatedServices.has(l.targetServiceId));
  const exceptions: ReplayDiffException[] = relevantLeases.map((l) => ({
    leaseId: l.leaseId,
    sagaExecutionId: l.sagaExecutionId,
    serviceId: l.targetServiceId,
    action: l.action,
    tier: l.tier,
    principalId: l.principalId,
    status: l.status,
    witnesses: l.witnesses.map((w) => `${w.witnessName} (${w.witnessId})`),
    issuedAtIso: new Date(l.issuedAtMs).toISOString(),
    expiresAtIso: new Date(l.expiresAtMs).toISOString(),
    severedAtIso: l.severedAtMs ? new Date(l.severedAtMs).toISOString() : undefined,
    severReason: l.severReason,
    packetsForwarded: l.packetsForwarded,
    packetsRejectedPostExpiry: l.packetsRejectedPostExpiry,
    commands: l.tunnelCommands,
    stsBreakglassTag: l.stsSession.tags['frostlock:breakglass'] ?? 'true',
  }));

  const dndBreakCount = relevantLeases.filter((l) => l.tier === 2).length;
  const blockedEntries = params.ledgerEntries.filter(
    (e) =>
      (e.eventType === 'TUNNEL_REJECTED' ||
        (e.eventType === 'CEDAR_DECISION' && String(e.payload.decision) === 'DENY' && e.payload.source !== 'lab')) &&
      (isAll || !e.serviceId || relatedServices.has(e.serviceId)),
  );
  const aiInvestigations = params.ledgerEntries
    .filter((e) => e.eventType === 'AGENT_INVESTIGATION')
    .map((e) => ({ atIso: e.timestampIso, summary: e.summary, payload: e.payload }));

  const ownerName = isAll ? 'All Vacationing Owners' : owner?.displayName ?? params.ownerId;
  const returnDate = isAll ? '2027-01-05' : (owner && owner.kind === 'Human' ? owner.returnDate ?? '2027-01-05' : '2027-01-05');
  const dndMaintained = dndBreakCount === 0;
  const handoffNotes = isAll ? undefined : params.handoffs.find((h) => h.ownerId === params.ownerId);

  const executiveSummary =
    relevantLeases.length === 0 && blockedEntries.length === 0
      ? `Zero freeze exceptions occurred for ${ownerName} during the holiday window. All protected services stayed sealed.`
      : `${dndMaintained ? 'Holiday DND remained intact.' : `Holiday DND broken ${dndBreakCount} time(s) under dual-witness SEV-1 custody.`} ${relevantLeases.length} time-boxed break-glass lease(s) minted and tracked, ${blockedEntries.length} unauthorized or post-expiry attempt(s) hard-blocked by Cedar/proxy. Chain integrity: ${params.ledgerIntegrity.valid ? 'VERIFIED' : 'BROKEN'}.`;

  return {
    ownerId: params.ownerId,
    ownerName,
    returnDate,
    coveredServices: [...relatedServices],
    dndMaintained,
    dndBreakCount,
    blockedAttemptsCount: blockedEntries.length,
    approvedExceptionsCount: relevantLeases.length,
    exceptions,
    blockedHighlights: blockedEntries.slice(-12).map((e) => ({
      atIso: e.timestampIso,
      actor: e.actor,
      serviceId: e.serviceId,
      summary: e.summary,
    })),
    aiInvestigations,
    handoffNotes,
    ledgerIntegrity: params.ledgerIntegrity,
    generatedAtIso: new Date().toISOString(),
    executiveSummary,
  };
}
