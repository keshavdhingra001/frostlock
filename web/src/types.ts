export type RuntimeMode = 'LOCAL_SIM' | 'REAL_TSNET' | 'AWS_LIVE';

export interface Actor {
  id: string;
  kind: 'Human' | 'Agent';
  displayName: string;
  team?: string;
  role?: string;
  onDuty?: boolean;
  onVacation?: boolean;
  dndActive?: boolean;
  location?: string;
  returnDate?: string;
  model?: string;
  readOnlyAttested?: boolean;
  notes?: string;
}

export interface ServiceNode {
  id: string;
  displayName: string;
  tier: string;
  frozen: boolean;
  ownerId: string;
  ownerOnVacation: boolean;
  ownerDndActive: boolean;
  blastRadius: 'NONE' | 'LOW' | 'MEDIUM' | 'CRITICAL';
  sharedWithFrozen: boolean;
  allowlistedMitigations: string[];
  meshHostname: string;
  latencyP99Ms: number;
  errorRatePct: number;
  rps: number;
  x: number;
  y: number;
  description: string;
}

export interface DependencyEdge {
  id: string;
  from: string;
  to: string;
  relation: string;
  critical: boolean;
  label: string;
}

export interface CloudTrailEvent {
  id: string;
  timestamp: string;
  serviceId: string;
  actor: string;
  eventName: string;
  summary: string;
  riskTag: 'normal' | 'drift' | 'holiday-anomaly';
}

export interface VacationHandoff {
  id: string;
  ownerId: string;
  serviceIds: string[];
  leaveStart: string;
  leaveEnd: string;
  dndMode: 'STRICT_DND' | 'SEV1_ONLY';
  sourceType: 'voice_transcript' | 'written';
  rawNote: string;
  safeActions: string[];
  doNotTouch: string[];
  escalationContacts: string[];
  recordedAt: string;
}

export interface WitnessRecord {
  witnessId: string;
  witnessName: string;
  consentPhrase: string;
  signedDigest: string;
  signatureHex: string;
  signedAtIso: string;
  role: string;
}

export interface LeaseRecord {
  leaseId: string;
  sagaExecutionId: string;
  principalId: string;
  principalKind: 'Human' | 'Agent';
  tier: 0 | 1 | 2;
  targetServiceId: string;
  action: string;
  status: 'ACTIVE' | 'EXPIRED' | 'REVOKED';
  ttlSeconds: number;
  issuedAtMs: number;
  expiresAtMs: number;
  remainingMs: number;
  severedAtMs?: number;
  severReason?: string;
  packetsForwarded: number;
  packetsRejectedPostExpiry: number;
  activeConnections: number;
  dryRunDigest: string;
  witnesses: WitnessRecord[];
  stsSession: {
    mode: RuntimeMode;
    roleArn: string;
    sessionName: string;
    tags: Record<string, string>;
    note: string;
  };
  token: {
    signerKeyId: string;
    tokenString: string;
  };
  tcpTunnelPort?: number | null;
  tcpMetrics?: { port: number; activeSockets: number; bytesTx: number; bytesRx: number; closed: boolean } | null;
  proxyMode: RuntimeMode;
  tunnelCommands: Array<{
    atIso: string;
    command: string;
    outcome: 'FORWARDED' | 'BLOCKED' | 'SEVERED';
    statusCode?: number;
    detail: string;
  }>;
}

export interface SagaExecution {
  executionId: string;
  incidentId: string;
  requesterId: string;
  targetServiceId: string;
  action: string;
  tier: 0 | 1 | 2;
  ttlSeconds: number;
  ticketSeverity: string;
  justification: string;
  dryRunVerified: boolean;
  dryRunDigest: string;
  requiredWitnesses: number;
  expectedConsentPhrase: string;
  taskToken: string | null;
  status: 'WAITING_FOR_WITNESS' | 'APPROVED' | 'DENIED' | 'FAILED_CLOSED';
  currentState: string;
  transitions: Array<{ state: string; enteredAtIso: string; note: string }>;
  witnesses: WitnessRecord[];
  cedarDecisionId?: string;
  leaseId?: string;
  createdAtIso: string;
}

export interface LedgerEntry {
  seq: number;
  id: string;
  timestampIso: string;
  eventType: string;
  actor: string;
  serviceId?: string;
  leaseId?: string;
  summary: string;
  prevHash: string;
  entryHash: string;
  signatureHex: string;
  signerKeyId: string;
  payload: Record<string, unknown>;
}

export interface LedgerIntegrity {
  valid: boolean;
  count: number;
  headHash: string;
  brokenAtSeq?: number;
  reason?: string;
  verifiedAtIso: string;
}

export interface ControlPlaneState {
  mode: RuntimeMode;
  activePresetId?: string;
  presets?: Array<{ id: string; name: string; industry: string; description: string }>;
  proxyBaseUrl: string;
  externalProxyConnected?: boolean;
  persisted?: boolean;
  signerKeyId: string;
  cedarValidated: boolean;
  freezeWindow: {
    id: string;
    name: string;
    active: boolean;
    startsAt: string;
    endsAt: string;
    reason: string;
  };
  actors: Actor[];
  services: ServiceNode[];
  edges: DependencyEdge[];
  cloudTrailEvents: CloudTrailEvent[];
  handoffs: VacationHandoff[];
  telemetryHistory?: Array<{
    atIso: string;
    promoP99Ms: number;
    checkoutP99Ms: number;
    redisLatencyMs: number;
  }>;
  leases: LeaseRecord[];
  sagas: SagaExecution[];
  latestInvestigation: Record<string, any> | null;
  metrics: {
    activeLeases: number;
    totalLeases: number;
    blockedViolations: number;
    pendingWitnesses: number;
    dndProtectedOwners: number;
  };
  ledgerIntegrity: LedgerIntegrity;
  recentLedger: LedgerEntry[];
  serverNowMs: number;
}

export interface CedarEvaluationResult {
  decision: 'ALLOW' | 'DENY';
  determiningPolicies: string[];
  errors: string[];
  latencyMs: number;
  principal: string;
  action: string;
  resource: string;
  evaluatedAtIso: string;
  engine: string;
}

export interface TerminalEvent {
  leaseId: string;
  serviceId: string;
  line: string;
  tone: 'ok' | 'warn' | 'err' | 'sys';
  atIso?: string;
}

export interface PolicyDiffReport {
  fileName: string;
  schemaValid: boolean;
  validationErrors: string[];
  totalVectors: number;
  passedVectors: number;
  criticalRegressions: number;
  unexpectedBlocks: number;
  flips: Array<{
    vectorId: string;
    expected: 'ALLOW' | 'DENY';
    baselineDecision: 'ALLOW' | 'DENY';
    candidateDecision: 'ALLOW' | 'DENY';
    severity: string;
    principal: string;
    action: string;
    resource: string;
    candidatePolicies: string[];
  }>;
  safeToDeploy: boolean;
  latencyMs: number;
  summary: string;
}

export interface ProbeEvent {
  leaseId: string;
  serviceId: string;
  phase: 'CONNECTED' | 'FRAME' | 'SEVERED' | 'ERROR';
  message?: string;
  statusCode?: number;
  frame?: Record<string, unknown>;
  atIso: string;
}

export interface ReplayDiff {
  ownerId: string;
  ownerName: string;
  returnDate: string;
  coveredServices: string[];
  dndMaintained: boolean;
  dndBreakCount: number;
  blockedAttemptsCount: number;
  approvedExceptionsCount: number;
  exceptions: Array<{
    leaseId: string;
    serviceId: string;
    action: string;
    tier: number;
    principalId: string;
    status: string;
    witnesses: string[];
    issuedAtIso: string;
    expiresAtIso: string;
    severedAtIso?: string;
    severReason?: string;
    packetsForwarded: number;
    packetsRejectedPostExpiry: number;
    stsBreakglassTag: string;
    commands: LeaseRecord['tunnelCommands'];
  }>;
  blockedHighlights: Array<{ atIso: string; actor: string; serviceId?: string; summary: string }>;
  aiInvestigations: Array<{ atIso: string; summary: string; payload: Record<string, unknown> }>;
  handoffNotes?: VacationHandoff;
  ledgerIntegrity: LedgerIntegrity;
  generatedAtIso: string;
  executiveSummary: string;
}
