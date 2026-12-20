import { humanizeText } from '../../humanize';
export type GlobeLevel = 'calm' | 'watching' | 'needs-you';
export type GlobeKind = 'blocked' | 'approved' | 'auto' | 'dnd' | 'witness' | 'handoff' | 'other';

export interface GlobeProof {
  ledgerHash: string;
  eventType: string;
  at: string;
  seq: number;
  summary: string;
}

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
  ledgerHash: string;
  recordedAt: string;
  parser: string;
  transcriber: string;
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
  live?: boolean;
  handoff?: GlobeHandoff | null;
}

export interface GlobeLetter {
  paragraphs: Array<{ text: string; proofs: GlobeProof[] }>;
  mode: string;
  notes: string[];
  integrity: { valid: boolean; count: number; headHash: string };
}

export interface GlobeFeedItem {
  id: string;
  text: string;
  kind: GlobeKind;
  proof?: GlobeProof;
  atMs: number;
}

export const ACTION_LABELS: Record<string, string> = {
  ReadDiagnostics: 'Read diagnostics',
  ProposeMitigation: 'Propose a fix',
  ShedTraffic: 'Shed traffic',
  ToggleFeatureFlag: 'Toggle a feature flag',
  FlushCache: 'Flush the cache',
  DeployRelease: 'Deploy',
  SchemaMigration: 'Run schema migrations',
  EscalatePrivilege: 'Escalate privileges',
  BreakHolidayDnd: 'Break do-not-disturb',
  ApproveWitness: 'Witness',
};

export function sentenceCase(s: string): string {
  const t = humanizeText(s).trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function shortHash(h: string): string {
  return `${h.slice(0, 8)}…${h.slice(-4)}`;
}
