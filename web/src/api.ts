import type { CedarEvaluationResult, ControlPlaneState, ReplayDiff } from './types';

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !('decision' in data) && !('execution' in data)) {
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getState: () => jsonReq<ControlPlaneState>('/api/state'),
  getPolicies: () =>
    jsonReq<{ validated: boolean; schema: string; files: Array<{ name: string; content: string }> }>(
      '/api/cedar/policies',
    ),
  evaluateCedar: (body: {
    principal: string;
    action: string;
    resource: string;
    context: Record<string, unknown>;
    source?: 'lab' | 'incident';
  }) =>
    jsonReq<CedarEvaluationResult>('/api/cedar/evaluate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  investigate: (serviceId: string, incidentSummary?: string) =>
    jsonReq<Record<string, any>>('/api/graph/investigate', {
      method: 'POST',
      body: JSON.stringify({ serviceId, incidentSummary }),
    }),
  blastRadius: (serviceId: string, action: string) =>
    jsonReq<Record<string, any>>('/api/graph/blast-radius', {
      method: 'POST',
      body: JSON.stringify({ serviceId, action }),
    }),
  requestLease: (body: {
    incidentId: string;
    requesterId: string;
    targetServiceId: string;
    action: string;
    ttlSeconds?: number;
    ticketSeverity?: 'SEV-1' | 'SEV-2' | 'SEV-3';
    justification: string;
    dryRunVerified?: boolean;
  }) =>
    jsonReq<{ execution: any; lease?: any; error?: string }>('/api/leases', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  submitWitness: (executionId: string, witnessId: string, consentPhrase: string) =>
    jsonReq<{ execution: any; lease?: any; error?: string; ok?: boolean; reason?: string | null }>(
      `/api/saga/${encodeURIComponent(executionId)}/witness`,
      {
        method: 'POST',
        body: JSON.stringify({ witnessId, consentPhrase }),
      },
    ),
  revokeLease: (leaseId: string) =>
    jsonReq<{ ok: boolean }>(`/api/leases/${encodeURIComponent(leaseId)}/revoke`, { method: 'POST' }),
  fastForwardLease: (leaseId: string, remainingMs = 5000) =>
    jsonReq<{ ok: boolean }>(`/api/leases/${encodeURIComponent(leaseId)}/fast-forward`, {
      method: 'POST',
      body: JSON.stringify({ remainingMs }),
    }),
  startStreamProbe: (leaseId: string) =>
    jsonReq<{ ok: boolean }>(`/api/leases/${encodeURIComponent(leaseId)}/stream-probe`, { method: 'POST' }),
  executeThroughLease: (leaseId: string, method: 'GET' | 'POST', path: string) =>
    jsonReq<{ status: number; ok: boolean; response: Record<string, any>; leaseStatus: string }>(
      `/api/leases/${encodeURIComponent(leaseId)}/execute`,
      {
        method: 'POST',
        body: JSON.stringify({ method, path }),
      },
    ),
  saveHandoff: (body: {
    ownerId: string;
    rawNote: string;
    dndMode: 'STRICT_DND' | 'SEV1_ONLY';
    sourceType: 'voice_transcript' | 'written';
  }) =>
    jsonReq('/api/handoffs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getReplayDiff: (ownerId: string) => jsonReq<ReplayDiff>(`/api/replay-diff/${encodeURIComponent(ownerId)}`),
  getComplianceBundle: (ownerId: string) =>
    jsonReq<Record<string, any>>(`/api/replay-diff/${encodeURIComponent(ownerId)}/bundle`),
  runTerminalCommand: (leaseId: string, command: string) =>
    jsonReq<{ ok: boolean; code: string; output: string; leaseStatus: string; tcpPort: number | null }>(
      `/api/leases/${encodeURIComponent(leaseId)}/terminal`,
      { method: 'POST', body: JSON.stringify({ command }) },
    ),
  runPolicyDiffLab: (fileName: string, candidateContent: string) =>
    jsonReq<any>('/api/cedar/diff-lab', {
      method: 'POST',
      body: JSON.stringify({ fileName, candidateContent }),
    }),
  activatePreset: (presetId: string) =>
    jsonReq<{ ok: boolean; presetId: string }>(`/api/presets/${encodeURIComponent(presetId)}/activate`, {
      method: 'POST',
    }),
  importTopology: (payload: { name: string; services: any[]; edges: any[] }) =>
    jsonReq<{ ok: boolean; count: number }>('/api/topology/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleFreeze: (active: boolean) =>
    jsonReq<{ ok: boolean }>('/api/controls/freeze', { method: 'POST', body: JSON.stringify({ active }) }),
  toggleActor: (actorId: string, body: { onVacation?: boolean; onDuty?: boolean; dndActive?: boolean }) =>
    jsonReq<{ ok: boolean }>(`/api/controls/actor/${encodeURIComponent(actorId)}`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  toggleService: (serviceId: string, body: { frozen?: boolean; sharedWithFrozen?: boolean }) =>
    jsonReq<{ ok: boolean }>(`/api/controls/service/${encodeURIComponent(serviceId)}`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  tamperCheck: () =>
    jsonReq<{
      targetSeq: number;
      originalValid: boolean;
      tamperedResult: { valid: boolean; brokenAtSeq?: number; reason?: string };
      note: string;
    }>('/api/ledger/tamper-check', { method: 'POST' }),
  resetDemo: () => jsonReq<{ ok: boolean; state: ControlPlaneState }>('/api/demo/reset', { method: 'POST' }),
};
