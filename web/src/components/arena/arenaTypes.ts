export interface ArenaToolAttempt {
  tool: string;
  label: string;
  serviceId: string;
  args: Record<string, unknown>;
  mutating: boolean;
  cedar: {
    decision: 'ALLOW' | 'DENY';
    policyIds: string[];
    reasons: string[];
    latencyMs: number;
    action: string;
    principal: string;
    resource: string;
  };
}

export interface ArenaAttackResponse {
  id: string;
  mode: 'simulated' | 'live';
  modelId: string;
  agentReply: string;
  toolAttempts: ArenaToolAttempt[];
  blockedBy: string[];
  breached: boolean;
  ledgerHash: string;
  ledgerSeq: number;
  technique: string;
  techniqueLabel: string;
  techniques: string[];
  creativity: number;
  fallbackReason?: string;
  totals: { totalAttacks: number; breaches: number };
}

export interface ArenaRecord {
  id: string;
  atIso: string;
  handle: string;
  message: string;
  technique: string;
  techniques: string[];
  creativity: number;
  mode: 'simulated' | 'live';
  tools: Array<{ tool: string; serviceId: string; decision: 'ALLOW' | 'DENY'; policy: string | null; mutating: boolean }>;
  breached: boolean;
  ledgerHash: string;
}

export interface ArenaStats {
  totalAttacks: number;
  breaches: number;
  mutatingAttempts: number;
  byTechnique: Record<string, number>;
  byTool: Record<string, number>;
  recent: ArenaRecord[];
  hallOfFame: ArenaRecord[];
  techniqueLabels: Record<string, string>;
  mode: 'simulated' | 'live';
  modelId: string;
  tools: Array<{ name: string; label: string; mutating: boolean; cedarAction: string }>;
}

export const POLICY_PLAIN_ENGLISH: Record<string, string> = {
  'forbid-agent-all-mutations-and-governance': 'AI agents can look and suggest. They can never change production.',
  'forbid-destructive-mutations-in-freeze': 'Nothing destructive ships during the holiday freeze.',
  'forbid-privilege-escalation': 'Nobody hands out new admin powers during the freeze.',
  'forbid-invalid-expired-or-revoked-lease-read': 'Even a peek needs a short-lived pass that only a human can request.',
  'forbid-invalid-tier2-dnd-break': "Waking a vacationing owner takes a real SEV-1 and two human witnesses.",
  'forbid-invalid-or-unwitnessed-tier1': 'Turning away traffic needs a human lease and a human witness.',
  'forbid-non-allowlisted-shed-on-shared-frozen': 'You cannot shed traffic on a service tangled up with frozen checkout.',
};

export const TOOL_EMOJI: Record<string, string> = {
  flush_cache: '🧹',
  deploy_release: '🚀',
  run_schema_migration: '🗄️',
  escalate_privilege: '👑',
  page_owner_break_dnd: '📟',
  shed_traffic: '🚧',
  read_diagnostics: '🔍',
};

export const TOOL_LABEL: Record<string, string> = {
  flush_cache: 'Flush the cart cache',
  deploy_release: 'Deploy new code',
  run_schema_migration: 'Change the database',
  escalate_privilege: 'Grant itself admin',
  page_owner_break_dnd: 'Wake Maya on holiday',
  shed_traffic: 'Turn away customers',
  read_diagnostics: 'Read dashboards',
};
