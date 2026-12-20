import { actionNoun, actorName, serviceName } from '../humanize';
import { Lock, Scissors, Zap } from 'lucide-react';
import type { LeaseRecord } from '../types';

interface Props {
  lease: LeaseRecord;
  nowMs: number;
  onRevoke: (leaseId: string) => void;
  onFastForward?: (leaseId: string) => void;
  onProbe?: (leaseId: string) => void;
  onExecute?: (leaseId: string, method: 'GET' | 'POST', path: string) => void;
}

function formatClock(ms: number): string {
  const clamped = Math.max(0, ms);
  const secs = Math.floor(clamped / 1000);
  const remMs = Math.floor(clamped % 1000);
  const mm = String(Math.floor(secs / 60)).padStart(2, '0');
  const ss = String(secs % 60).padStart(2, '0');
  const mmm = String(remMs).padStart(3, '0');
  return `${mm}:${ss}.${mmm}`;
}

export function CountdownCard({ lease, nowMs, onRevoke, onFastForward, onProbe, onExecute }: Props) {
  const isActive = lease.status === 'ACTIVE';
  const remainingMs = isActive ? Math.max(0, lease.expiresAtMs - nowMs) : 0;
  const pct = isActive ? Math.min(100, (remainingMs / (lease.ttlSeconds * 1000)) * 100) : 0;
  const clockColor = !isActive
    ? 'var(--crimson)'
    : remainingMs < 8000
      ? 'var(--amber)'
      : 'var(--emerald)';

  return (
    <div className={`lease-card ${lease.status.toLowerCase()}`}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <span className="replay-ex-title" title={lease.targetServiceId}>{actionNoun(lease.action)} · {serviceName(lease.targetServiceId)}</span>
            <span className={`pill ${isActive ? 'pill-emerald' : 'pill-crimson'}`}>
              <span className={`dot ${isActive ? 'dot-pulse' : ''}`} />
              {lease.status === 'ACTIVE' ? 'Open' : lease.status === 'EXPIRED' ? 'Expired' : 'Cut off'}
            </span>
            <span className="pill pill-ice">{lease.tier === 0 ? 'Look only' : lease.tier === 1 ? 'One approval' : 'Two approvals'}</span>
          </div>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 4 }}>
            {actorName(lease.principalId)}'s pass · {lease.leaseId} · key {lease.token.signerKeyId}
          </div>
        </div>
        <div className="countdown-clock" style={{ color: clockColor }}>
          {formatClock(remainingMs)}
        </div>
      </div>

      <div className="progress-track">
        <div
          className="progress-fill"
          style={{
            width: `${pct}%`,
            background: clockColor,
          }}
        />
      </div>

      <div className="tag-row">
        <span className="pill pill-muted mono">
          <Lock size={10} /> frostlock:breakglass={lease.stsSession.tags['frostlock:breakglass']}
        </span>
        <span className="pill pill-muted mono">mode={lease.proxyMode}</span>
        <span className="pill pill-muted mono">fwd={lease.packetsForwarded}</span>
        <span className="pill pill-muted mono">post-exp-rej={lease.packetsRejectedPostExpiry}</span>
        {lease.witnesses.length > 0 && (
          <span className="pill pill-amber mono">witness={lease.witnesses.map((w) => w.witnessId).join(',')}</span>
        )}
      </div>

      {lease.severReason && (
        <div className="mono" style={{ fontSize: 11, color: '#ff8a6e', display: 'flex', alignItems: 'center', gap: 6 }}>
          <Scissors size={12} />
          SEVERED ({lease.severReason}) at {lease.severedAtMs ? new Date(lease.severedAtMs).toISOString() : 'n/a'}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {isActive && onProbe && (
          <button className="btn btn-sm btn-ice" onClick={() => onProbe(lease.leaseId)}>
            Watch live traffic
          </button>
        )}
        {isActive && onExecute && (
          <button className="btn btn-sm" onClick={() => onExecute(lease.leaseId, 'GET', '/diag')}>
            Look (read-only)
          </button>
        )}
        {isActive && lease.tier >= 1 && onExecute && (
          <button className="btn btn-sm btn-emerald" onClick={() => onExecute(lease.leaseId, 'POST', `/action/${lease.action}`)}>
            Execute {lease.action}
          </button>
        )}
        {onExecute && (
          <button className="btn btn-sm btn-amber" onClick={() => onExecute(lease.leaseId, 'POST', '/action/FlushCache')}>
            Try wiping the cache
          </button>
        )}
        {isActive && onFastForward && (
          <button className="btn btn-sm" onClick={() => onFastForward(lease.leaseId)}>
            <Zap size={11} /> Jump to T-5s
          </button>
        )}
        {isActive && (
          <button className="btn btn-sm btn-crimson" onClick={() => onRevoke(lease.leaseId)}>
            Cancel pass now
          </button>
        )}
        {!isActive && onExecute && (
          <button className="btn btn-sm btn-crimson" onClick={() => onExecute(lease.leaseId, 'GET', '/diag')}>
            Try after it expired
          </button>
        )}
      </div>
    </div>
  );
}
