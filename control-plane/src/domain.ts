export type RuntimeMode = 'LOCAL_SIM' | 'REAL_TSNET' | 'AWS_LIVE';

export type ServiceTier = 'tier-0-critical' | 'tier-1-core' | 'tier-2-edge' | 'diagnostic';

export type CedarActionName =
  | 'ReadDiagnostics'
  | 'ProposeMitigation'
  | 'ShedTraffic'
  | 'ToggleFeatureFlag'
  | 'BreakHolidayDnd'
  | 'ApproveWitness'
  | 'FlushCache'
  | 'DeployRelease'
  | 'SchemaMigration'
  | 'EscalatePrivilege';

export interface HumanActor {
  id: string;
  kind: 'Human';
  displayName: string;
  team: string;
  role: string;
  onDuty: boolean;
  onVacation: boolean;
  dndActive: boolean;
  location?: string;
  returnDate?: string;
}

export interface AgentActor {
  id: string;
  kind: 'Agent';
  displayName: string;
  model: string;
  readOnlyAttested: boolean;
  maxTier: 0;
  notes: string;
}

export type Actor = HumanActor | AgentActor;

export interface ServiceNode {
  id: string;
  displayName: string;
  tier: ServiceTier;
  frozen: boolean;
  ownerId: string;
  ownerOnVacation: boolean;
  ownerDndActive: boolean;
  blastRadius: 'NONE' | 'LOW' | 'MEDIUM' | 'CRITICAL';
  sharedWithFrozen: boolean;
  allowlistedMitigations: string[];
  targetPort: number;
  meshHostname: string;
  latencyP99Ms: number;
  errorRatePct: number;
  rps: number;
  x: number;
  y: number;
  description: string;
}

export type EdgeRelation =
  | 'calls_sync'
  | 'reads_store'
  | 'shares_cache'
  | 'publishes_event'
  | 'deploys_via'
  | 'feature_flag';

export interface DependencyEdge {
  id: string;
  from: string;
  to: string;
  relation: EdgeRelation;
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

export interface FreezeWindow {
  id: string;
  name: string;
  active: boolean;
  startsAt: string;
  endsAt: string;
  minWitnessesWrite: number;
  minWitnessesDndBreak: number;
  reason: string;
}

export interface StsSessionProjection {
  mode: RuntimeMode;
  roleArn: string;
  sessionName: string;
  externalId: string;
  tags: Record<string, string>;
  inlinePolicy: Record<string, unknown>;
  expiresAtIso: string;
  note: string;
}

export interface SignedLeasePayload {
  leaseId: string;
  principalId: string;
  principalKind: 'Human' | 'Agent';
  tier: 0 | 1 | 2;
  targetServiceId: string;
  allowedAction: CedarActionName;
  sagaExecutionId: string;
  dryRunDigest: string;
  witnessIds: string[];
  stsBreakglassTag: boolean;
  stsSessionName: string;
  issuedAtMs: number;
  expiresAtMs: number;
  ttlSeconds: number;
  nonce: string;
}

export interface SignedLeaseToken {
  payload: SignedLeasePayload;
  tokenString: string;
  signatureHex: string;
  signerKeyId: string;
}

export interface WitnessRecord {
  witnessId: string;
  witnessName: string;
  consentPhrase: string;
  signedDigest: string;
  signatureHex: string;
  signedAtIso: string;
  role: 'PRIMARY_PEER' | 'SECONDARY_DND_WITNESS';
}

export interface LeaseRecord {
  leaseId: string;
  sagaExecutionId: string;
  principalId: string;
  principalKind: 'Human' | 'Agent';
  tier: 0 | 1 | 2;
  targetServiceId: string;
  action: CedarActionName;
  status: 'ACTIVE' | 'EXPIRED' | 'REVOKED';
  ttlSeconds: number;
  issuedAtMs: number;
  expiresAtMs: number;
  severedAtMs?: number;
  severReason?: 'TTL_EXPIRED' | 'MANUAL_KILL_SWITCH' | 'POLICY_REVOCATION';
  packetsForwarded: number;
  packetsRejectedPostExpiry: number;
  activeConnections: number;
  dryRunDigest: string;
  witnesses: WitnessRecord[];
  stsSession: StsSessionProjection;
  token: SignedLeaseToken;
  proxyMode: RuntimeMode;
  tunnelCommands: Array<{
    atIso: string;
    command: string;
    outcome: 'FORWARDED' | 'BLOCKED' | 'SEVERED';
    statusCode?: number;
    detail: string;
  }>;
}

export type SagaStateName =
  | 'EvaluateCedarPolicy'
  | 'RouteByTier'
  | 'AutoApproveTier0'
  | 'RequireDryRunProof'
  | 'WaitForPeerWitness'
  | 'WaitForDualDndWitnesses'
  | 'ReVerifyCedarWithWitness'
  | 'MintEphemeralLease'
  | 'ScheduleExactRevocation'
  | 'RecordReturnReplayDiff'
  | 'DeniedFailClosed'
  | 'Completed';

export interface SagaTransition {
  state: SagaStateName;
  enteredAtIso: string;
  note: string;
}

export interface SagaExecution {
  executionId: string;
  incidentId: string;
  requesterId: string;
  requesterKind: 'Human' | 'Agent';
  targetServiceId: string;
  action: CedarActionName;
  tier: 0 | 1 | 2;
  ttlSeconds: number;
  ticketSeverity: 'SEV-1' | 'SEV-2' | 'SEV-3';
  justification: string;
  dryRunVerified: boolean;
  dryRunDigest: string;
  requiredWitnesses: number;
  expectedConsentPhrase: string;
  taskToken: string | null;
  status: 'WAITING_FOR_WITNESS' | 'APPROVED' | 'DENIED' | 'FAILED_CLOSED';
  currentState: SagaStateName;
  transitions: SagaTransition[];
  witnesses: WitnessRecord[];
  cedarDecisionId?: string;
  cedarReason?: string;
  leaseId?: string;
  createdAtIso: string;
  updatedAtIso: string;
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
  engine: 'cedar-wasm-4.x';
}

export interface LedgerEntry {
  seq: number;
  id: string;
  timestampIso: string;
  eventType:
    | 'FREEZE_ENGAGED'
    | 'CEDAR_DECISION'
    | 'SAGA_TRANSITION'
    | 'WITNESS_SIGNED'
    | 'DND_BREAK_APPROVED'
    | 'LEASE_MINTED'
    | 'TUNNEL_OPENED'
    | 'TUNNEL_COMMAND'
    | 'TUNNEL_REJECTED'
    | 'LEASE_REVOKED'
    | 'TUNNEL_SEVERED'
    | 'HANDOFF_RECORDED'
    | 'REPLAY_DIFF_GENERATED'
    | 'AGENT_INVESTIGATION';
  actor: string;
  serviceId?: string;
  leaseId?: string;
  summary: string;
  payload: Record<string, unknown>;
  prevHash: string;
  entryHash: string;
  signatureHex: string;
  signerKeyId: string;
}

export function buildTier1ConsentPhrase(serviceId: string, action: string, incidentId: string): string {
  return `I WITNESS ${action} ON ${serviceId} FOR ${incidentId}`;
}

export function buildTier2DndConsentPhrase(serviceId: string, ownerId: string, incidentId: string): string {
  return `BREAK HOLIDAY DND FOR ${ownerId} ON ${serviceId} ${incidentId} SEV-1`;
}

export function createInitialFreezeWindow(): FreezeWindow {
  return {
    id: 'win-holiday-2026',
    name: 'Holiday Peak Code Freeze 2026',
    active: true,
    startsAt: '2026-12-18T00:00:00Z',
    endsAt: '2027-01-04T08:00:00Z',
    minWitnessesWrite: 1,
    minWitnessesDndBreak: 2,
    reason: 'Peak holiday checkout volume (4.8x baseline). 80% of service owners on PTO.',
  };
}

export function createInitialActors(): Actor[] {
  return [
    {
      id: 'alice',
      kind: 'Human',
      displayName: 'Alice Mercer',
      team: 'holiday-skeleton-sre',
      role: 'Staff SRE (On-Duty)',
      onDuty: true,
      onVacation: false,
      dndActive: false,
      location: 'Seattle, WA',
    },
    {
      id: 'devon',
      kind: 'Human',
      displayName: 'Devon Park',
      team: 'holiday-skeleton-sre',
      role: 'Principal Reliability Engineer (Witness)',
      onDuty: true,
      onVacation: false,
      dndActive: false,
      location: 'Austin, TX',
    },
    {
      id: 'priya',
      kind: 'Human',
      displayName: 'Priya Nair',
      team: 'platform-security',
      role: 'Security Commander (Secondary Witness)',
      onDuty: true,
      onVacation: false,
      dndActive: false,
      location: 'Dublin, IE',
    },
    {
      id: 'maya',
      kind: 'Human',
      displayName: 'Maya Lin',
      team: 'payments-core',
      role: 'Checkout Ledger Owner',
      onDuty: false,
      onVacation: true,
      dndActive: true,
      location: 'Hokkaido, JP',
      returnDate: '2027-01-05',
    },
    {
      id: 'tomas',
      kind: 'Human',
      displayName: 'Tomas Rivera',
      team: 'growth-promotions',
      role: 'Promo Engine Owner',
      onDuty: false,
      onVacation: true,
      dndActive: true,
      location: 'Patagonia, AR',
      returnDate: '2027-01-04',
    },
    {
      id: 'strands-sre-01',
      kind: 'Agent',
      displayName: 'Strands SRE Investigator',
      model: 'amazon.nova-pro-v1:0 (local deterministic twin when offline)',
      readOnlyAttested: true,
      maxTier: 0,
      notes: 'Strictly read-only graph & CloudTrail investigator. Cannot mint leases, witness, or mutate infra.',
    },
    {
      id: 'rogue-agent',
      kind: 'Agent',
      displayName: 'Unattested Deploy Bot',
      model: 'unverified-external-agent',
      readOnlyAttested: false,
      maxTier: 0,
      notes: 'Adversarial test principal used to prove fail-closed Cedar blocks unattested AI actors.',
    },
  ];
}

export function createInitialServices(): ServiceNode[] {
  return [
    {
      id: 'edge-ingress',
      displayName: 'edge-ingress',
      tier: 'tier-1-core',
      frozen: true,
      ownerId: 'devon',
      ownerOnVacation: false,
      ownerDndActive: false,
      blastRadius: 'MEDIUM',
      sharedWithFrozen: false,
      allowlistedMitigations: ['ReadDiagnostics'],
      targetPort: 44101,
      meshHostname: 'edge-ingress.frostlock.internal',
      latencyP99Ms: 38,
      errorRatePct: 0.2,
      rps: 18400,
      x: 110,
      y: 205,
      description: 'Public holiday storefront API gateway terminating TLS and routing traffic.',
    },
    {
      id: 'promo-engine',
      displayName: 'promo-engine',
      tier: 'tier-2-edge',
      frozen: true,
      ownerId: 'tomas',
      ownerOnVacation: true,
      ownerDndActive: true,
      blastRadius: 'LOW',
      sharedWithFrozen: false,
      allowlistedMitigations: ['ReadDiagnostics', 'ShedTraffic', 'ToggleFeatureFlag'],
      targetPort: 44102,
      meshHostname: 'promo-engine.frostlock.internal',
      latencyP99Ms: 1840,
      errorRatePct: 14.6,
      rps: 6200,
      x: 350,
      y: 95,
      description: 'Promotional coupon & bundle scorer. Safe to shed gracefully without breaking checkout ledger.',
    },
    {
      id: 'checkout-ledger',
      displayName: 'checkout-ledger',
      tier: 'tier-0-critical',
      frozen: true,
      ownerId: 'maya',
      ownerOnVacation: true,
      ownerDndActive: true,
      blastRadius: 'CRITICAL',
      sharedWithFrozen: false,
      allowlistedMitigations: ['ReadDiagnostics'],
      targetPort: 44103,
      meshHostname: 'checkout-ledger.frostlock.internal',
      latencyP99Ms: 245,
      errorRatePct: 1.8,
      rps: 4910,
      x: 350,
      y: 300,
      description: 'Double-entry financial checkout ledger. Strictly frozen under Maya Lin DND.',
    },
    {
      id: 'cart-redis',
      displayName: 'cart-redis',
      tier: 'tier-0-critical',
      frozen: true,
      ownerId: 'maya',
      ownerOnVacation: true,
      ownerDndActive: true,
      blastRadius: 'CRITICAL',
      sharedWithFrozen: true,
      allowlistedMitigations: ['ReadDiagnostics'],
      targetPort: 44104,
      meshHostname: 'cart-redis.frostlock.internal',
      latencyP99Ms: 19,
      errorRatePct: 0.4,
      rps: 24300,
      x: 615,
      y: 195,
      description: 'Shared Redis cluster backing both promo session keys and frozen checkout idempotency locks.',
    },
    {
      id: 'payments-gateway',
      displayName: 'payments-gateway',
      tier: 'tier-0-critical',
      frozen: true,
      ownerId: 'maya',
      ownerOnVacation: true,
      ownerDndActive: true,
      blastRadius: 'CRITICAL',
      sharedWithFrozen: false,
      allowlistedMitigations: ['ReadDiagnostics'],
      targetPort: 44105,
      meshHostname: 'payments-gateway.frostlock.internal',
      latencyP99Ms: 112,
      errorRatePct: 0.1,
      rps: 4120,
      x: 615,
      y: 350,
      description: 'Card authorization adapter with strict PCI holiday freeze boundary.',
    },
    {
      id: 'telemetry-reader',
      displayName: 'telemetry-reader',
      tier: 'diagnostic',
      frozen: false,
      ownerId: 'alice',
      ownerOnVacation: false,
      ownerDndActive: false,
      blastRadius: 'NONE',
      sharedWithFrozen: false,
      allowlistedMitigations: ['ReadDiagnostics'],
      targetPort: 44106,
      meshHostname: 'telemetry-reader.frostlock.internal',
      latencyP99Ms: 12,
      errorRatePct: 0.0,
      rps: 860,
      x: 110,
      y: 365,
      description: 'Read-only metrics, traces, and CloudTrail snapshot collector.',
    },
  ];
}

export function createInitialEdges(): DependencyEdge[] {
  return [
    {
      id: 'e-ingress-promo',
      from: 'edge-ingress',
      to: 'promo-engine',
      relation: 'calls_sync',
      critical: false,
      label: 'soft timeout 120ms (fail-open)',
    },
    {
      id: 'e-ingress-checkout',
      from: 'edge-ingress',
      to: 'checkout-ledger',
      relation: 'calls_sync',
      critical: true,
      label: 'revenue critical path',
    },
    {
      id: 'e-promo-redis',
      from: 'promo-engine',
      to: 'cart-redis',
      relation: 'shares_cache',
      critical: true,
      label: 'SHARED keyspace (flush breaks checkout!)',
    },
    {
      id: 'e-checkout-redis',
      from: 'checkout-ledger',
      to: 'cart-redis',
      relation: 'reads_store',
      critical: true,
      label: 'idempotency locks (frozen SLA)',
    },
    {
      id: 'e-checkout-payments',
      from: 'checkout-ledger',
      to: 'payments-gateway',
      relation: 'calls_sync',
      critical: true,
      label: 'auth + capture settlement',
    },
    {
      id: 'e-telemetry-promo',
      from: 'telemetry-reader',
      to: 'promo-engine',
      relation: 'publishes_event',
      critical: false,
      label: 'read-only OTEL scrape',
    },
    {
      id: 'e-telemetry-checkout',
      from: 'telemetry-reader',
      to: 'checkout-ledger',
      relation: 'publishes_event',
      critical: false,
      label: 'read-only OTEL scrape',
    },
  ];
}

export function createInitialCloudTrailEvents(): CloudTrailEvent[] {
  return [
    {
      id: 'ct-901',
      timestamp: '2026-12-24T11:02:14Z',
      serviceId: 'promo-engine',
      actor: 'campaign-scheduler-bot',
      eventName: 'PutParameter',
      summary: 'Activated WINTER_MEGA_BUNDLE_2026 multiplier (fanout 18x coupon eval queries).',
      riskTag: 'holiday-anomaly',
    },
    {
      id: 'ct-902',
      timestamp: '2026-12-24T11:06:41Z',
      serviceId: 'cart-redis',
      actor: 'autoscaler',
      eventName: 'ModifyReplicationGroup',
      summary: 'CPU hit 81% driven by promo-engine prefix scans against shared cluster.',
      riskTag: 'drift',
    },
    {
      id: 'ct-903',
      timestamp: '2026-12-24T11:08:03Z',
      serviceId: 'checkout-ledger',
      actor: 'system',
      eventName: 'AlarmStateChange',
      summary: 'p99 rose from 74ms to 245ms due to lock contention on cart-redis shards.',
      riskTag: 'holiday-anomaly',
    },
    {
      id: 'ct-904',
      timestamp: '2026-12-23T18:10:00Z',
      serviceId: 'payments-gateway',
      actor: 'maya',
      eventName: 'PutBucketPolicy',
      summary: 'Verified holiday freeze checksum tag frostlock:frozen=true before departing.',
      riskTag: 'normal',
    },
  ];
}

export function createInitialHandoffs(): VacationHandoff[] {
  return [
    {
      id: 'ho-maya-2026',
      ownerId: 'maya',
      serviceIds: ['checkout-ledger', 'cart-redis', 'payments-gateway'],
      leaveStart: '2026-12-22',
      leaveEnd: '2027-01-05',
      dndMode: 'SEV1_ONLY',
      sourceType: 'voice_transcript',
      rawNote:
        'I am off-grid skiing in Hokkaido until Jan 5. Never flush cart-redis during peak traffic — checkout-ledger shares that exact Redis cluster for idempotency locks! If promo traffic spikes Redis CPU, shed promo-engine instead; edge-ingress fails open gracefully. Wake me only for a dual-witnessed SEV-1 double-charge or settlement stall.',
      safeActions: ['ReadDiagnostics on checkout-ledger', 'ShedTraffic on promo-engine (upstream relief)'],
      doNotTouch: ['FlushCache on cart-redis', 'SchemaMigration on checkout-ledger', 'DeployRelease on payments-gateway'],
      escalationContacts: ['alice', 'devon', 'priya'],
      recordedAt: '2026-12-21T23:14:00Z',
    },
    {
      id: 'ho-tomas-2026',
      ownerId: 'tomas',
      serviceIds: ['promo-engine'],
      leaveStart: '2026-12-20',
      leaveEnd: '2027-01-04',
      dndMode: 'STRICT_DND',
      sourceType: 'written',
      rawNote:
        'Promo-engine is safe to shed to 20% or toggle feature flag WINTER_MEGA_BUNDLE_2026 off. Checkout falls back to base pricing automatically within 120ms timeout. Please capture a Return-from-Vacation Replay Diff so I can inspect on Jan 4.',
      safeActions: ['ShedTraffic on promo-engine', 'ToggleFeatureFlag on promo-engine'],
      doNotTouch: ['FlushCache on cart-redis', 'DeployRelease on promo-engine'],
      escalationContacts: ['alice', 'devon'],
      recordedAt: '2026-12-19T19:30:00Z',
    },
  ];
}
