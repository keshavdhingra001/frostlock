import type { SagaExecution } from '../types';

const SAGA_STATES = [
  { id: 'EvaluateCedarPolicy', label: 'Cedar Policy Gate' },
  { id: 'RouteByTier', label: 'Route Tier 0/1/2' },
  { id: 'RequireDryRunProof', label: 'Dry-Run Proof' },
  { id: 'WaitForPeerWitness', label: 'waitForTaskToken (Peer)' },
  { id: 'WaitForDualDndWitnesses', label: 'waitForTaskToken (2x DND)' },
  { id: 'ReVerifyCedarWithWitness', label: 'TOCTOU Re-Verify' },
  { id: 'MintEphemeralLease', label: 'Mint Ed25519 + STS' },
  { id: 'ScheduleExactRevocation', label: 'EventBridge Revoke' },
  { id: 'RecordReturnReplayDiff', label: 'Replay Diff Log' },
  { id: 'Completed', label: 'Completed' },
  { id: 'DeniedFailClosed', label: 'Denied (Fail-Closed)' },
];

export function SagaDiagram({ execution }: { execution?: SagaExecution }) {
  const visited = new Set(execution?.transitions.map((t) => t.state) ?? []);
  const current = execution?.currentState;

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {SAGA_STATES.map((st, idx) => {
        const isCurrent = current === st.id;
        const wasVisited = visited.has(st.id);
        const isDenied = st.id === 'DeniedFailClosed' && (isCurrent || wasVisited);
        const isWaiting = isCurrent && execution?.status === 'WAITING_FOR_WITNESS';

        const bg = isDenied
          ? 'var(--crimson-dim)'
          : isWaiting
            ? 'var(--amber-dim)'
            : isCurrent
              ? 'var(--emerald-dim)'
              : wasVisited
                ? 'var(--ice-dim)'
                : 'var(--bg-code)';
        const border = isDenied
          ? 'rgba(239,68,68,0.5)'
          : isWaiting
            ? 'rgba(245,158,11,0.55)'
            : isCurrent
              ? 'rgba(16,185,129,0.55)'
              : wasVisited
                ? 'rgba(56,189,248,0.38)'
                : 'var(--border-hairline)';

        return (
          <div
            key={st.id}
            style={{
              padding: '8px 11px',
              borderRadius: 8,
              background: bg,
              border: `1px solid ${border}`,
              minWidth: 152,
            }}
          >
            <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>
              {String(idx + 1).padStart(2, '0')} · {st.id}
            </div>
            <div style={{ fontSize: 12, fontWeight: 600, marginTop: 2 }}>{st.label}</div>
          </div>
        );
      })}
    </div>
  );
}
