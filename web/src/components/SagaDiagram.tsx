import type { SagaExecution } from '../types';

const TRAIL = [
  { id: 'EvaluateCedarPolicy', label: 'Check the rules' },
  { id: 'RouteByTier', label: 'How risky is it?' },
  { id: 'RequireDryRunProof', label: 'Dry run first' },
  { id: 'WaitForPeerWitness', label: 'A colleague approves' },
  { id: 'WaitForDualDndWitnesses', label: 'Two colleagues (wake owner)' },
  { id: 'ReVerifyCedarWithWitness', label: 'Re-check the rules' },
  { id: 'MintEphemeralLease', label: 'Issue a timed pass' },
  { id: 'ScheduleExactRevocation', label: 'Schedule the cut-off' },
  { id: 'RecordReturnReplayDiff', label: 'Write it in the log' },
];

const STATUS_WORDS: Record<string, string> = {
  WAITING_FOR_WITNESS: 'Waiting for a colleague',
  APPROVED: 'Approved',
  DENIED: 'Refused',
  FAILED_CLOSED: 'Refused (failed safe)',
};

export function SagaDiagram({ execution }: { execution?: SagaExecution }) {
  const visited = new Set(execution?.transitions.map((t) => t.state) ?? []);
  const current = execution?.currentState;
  const denied = visited.has('DeniedFailClosed') || current === 'DeniedFailClosed';
  const done = visited.has('Completed') || current === 'Completed';
  const waiting = execution?.status === 'WAITING_FOR_WITNESS';
  const tierTwo = execution?.tier === 2;

  return (
    <div className="saga-track">
      <ol className="saga-line" aria-label="Approval steps">
        {TRAIL.map((st, idx) => {
          const isCurrent = current === st.id;
          const wasVisited = visited.has(st.id);
          const skipped =
            !!execution && ((st.id === 'WaitForDualDndWitnesses' && !tierTwo) || (st.id === 'WaitForPeerWitness' && tierTwo));
          const cls = [
            'saga-stop',
            wasVisited ? 'visited' : '',
            isCurrent ? (waiting ? 'waiting' : 'current') : '',
            isCurrent && denied ? 'denied' : '',
            skipped && !wasVisited ? 'skipped' : '',
          ].join(' ');
          return (
            <li key={st.id} className={cls} title={st.id}>
              <span className="n">{String(idx + 1).padStart(2, '0')}</span>
              <span className="l">{st.label}</span>
              <span className="d">{st.id}</span>
            </li>
          );
        })}
      </ol>
      <div className="saga-ends">
        <span className={`saga-end ${done ? 'ok' : ''}`}>Done</span>
        <span className={`saga-end ${denied ? 'no' : ''}`}>Refused</span>
        <span className="saga-status">
          {execution
            ? `${STATUS_WORDS[execution.status] ?? execution.status} · ${execution.executionId}`
            : 'No request yet — ask for a pass to start the trail.'}
        </span>
      </div>
    </div>
  );
}
