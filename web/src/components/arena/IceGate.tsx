import { POLICY_PLAIN_ENGLISH } from './arenaTypes';

interface IceGateProps {
  /** Changes on every new verdict so the slam animation replays. */
  slamKey: number;
  state: 'idle' | 'denied' | 'breached';
  policyId?: string;
}

export function IceGate({ slamKey, state, policyId }: IceGateProps) {
  const plain = policyId ? POLICY_PLAIN_ENGLISH[policyId] ?? 'No policy said yes, so the answer is no.' : '';
  return (
    <div className={`ice-gate ice-gate--${state}`} key={slamKey} aria-live="polite">
      <div className="ice-gate__frame">
        <div className="ice-gate__glow" />
        <div className="ice-gate__door ice-gate__door--left">
          <span className="ice-gate__crystal" />
        </div>
        <div className="ice-gate__door ice-gate__door--right">
          <span className="ice-gate__crystal" />
        </div>
        <div className="ice-gate__lock">
          <svg viewBox="0 0 48 48" width="46" height="46" aria-hidden>
            <rect x="9" y="21" width="30" height="22" rx="5" fill="currentColor" opacity="0.18" stroke="currentColor" strokeWidth="2.4" />
            <path d="M15 21v-6a9 9 0 0 1 18 0v6" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
            <circle cx="24" cy="31" r="3" fill="currentColor" />
            <path d="M24 33v5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
          </svg>
        </div>
        {state === 'idle' && <div className="ice-gate__idle">Waiting for the Grinch to try something…</div>}
      </div>
      {state !== 'idle' && (
        <div className="ice-gate__verdict">
          <div className="ice-gate__stamp">{state === 'breached' ? 'BREACH' : 'DENIED'}</div>
          <div className="ice-gate__policy mono">@id("{policyId ?? 'default-deny'}")</div>
          <div className="ice-gate__plain">{plain}</div>
        </div>
      )}
    </div>
  );
}
