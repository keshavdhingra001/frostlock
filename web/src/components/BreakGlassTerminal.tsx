import { useState } from 'react';
import { CornerDownLeft, Lock, Terminal } from 'lucide-react';
import { api } from '../api';
import type { LeaseRecord, TerminalEvent } from '../types';

interface Props {
  lease?: LeaseRecord;
  events: TerminalEvent[];
  onCommandExecuted: () => void;
}

const QUICK_CMDS = ['whoami', 'diag', 'shed', 'flush-cache', 'deploy'];

export function BreakGlassTerminal({ lease, events, onCommandExecuted }: Props) {
  const [input, setInput] = useState('');
  const [localLines, setLocalLines] = useState<Array<{ text: string; tone: 'ok' | 'warn' | 'err' | 'sys' }>>([]);
  const [sending, setSending] = useState(false);

  const isActive = lease?.status === 'ACTIVE';
  const relevantEvents = lease ? events.filter((e) => e.leaseId === lease.leaseId) : [];

  async function sendCmd(cmdStr: string) {
    const trimmed = cmdStr.trim();
    if (!trimmed || !lease) return;
    setSending(true);
    setLocalLines((prev) => [...prev.slice(-24), { text: `${lease.principalId}@${lease.targetServiceId}:~$ ${trimmed}`, tone: 'sys' }]);
    setInput('');
    try {
      const out = await api.runTerminalCommand(lease.leaseId, trimmed);
      setLocalLines((prev) => [
        ...prev.slice(-24),
        { text: out.output, tone: out.ok ? 'ok' : out.code === 'LEASE_ACTION_ESCALATION_DENIED' ? 'warn' : 'err' },
      ]);
      onCommandExecuted();
    } catch (err) {
      setLocalLines((prev) => [
        ...prev.slice(-24),
        { text: `[ERR] ${err instanceof Error ? err.message : String(err)}`, tone: 'err' },
      ]);
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="panel" style={{ borderColor: isActive ? 'rgba(16,185,129,0.4)' : 'var(--border-hairline)' }}>
      <div className="panel-header">
        <div className="panel-title">
          <Terminal size={14} color={isActive ? '#10b981' : '#64748b'} />
          Interactive L4 Break-Glass Terminal
        </div>
        {lease ? (
          <span className={`pill ${isActive ? 'pill-emerald' : 'pill-crimson'} mono`}>
            {isActive && lease.tcpTunnelPort ? `127.0.0.1:${lease.tcpTunnelPort} · OPEN` : `${lease.status} · RST`}
          </span>
        ) : (
          <span className="pill pill-muted mono"><Lock size={10} /> NO LEASE</span>
        )}
      </div>

      <div className="panel-body stack" style={{ gap: 10 }}>
        {!lease ? (
          <div className="terminal-log" style={{ minHeight: 110 }}>
            <span style={{ color: 'var(--text-muted)' }}>
              # Default-deny isolation active. Mint a Tier 0 or Tier 1 break-glass lease to open a live L4 TCP shell.
            </span>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {QUICK_CMDS.map((cmd) => (
                <button
                  key={cmd}
                  className={`btn btn-sm mono ${cmd === 'flush-cache' || cmd === 'deploy' ? 'btn-crimson' : cmd === 'shed' ? 'btn-emerald' : ''}`}
                  disabled={sending}
                  onClick={() => void sendCmd(cmd)}
                >
                  {cmd}
                </button>
              ))}
            </div>

            <div className="terminal-log" style={{ minHeight: 120, maxHeight: 190 }}>
              <div style={{ color: '#38bdf8' }}>
                # L4 TCP tunnel bound: 127.0.0.1:{lease.tcpTunnelPort ?? 'closed'} · lease={lease.leaseId} · tier={lease.tier} · action={lease.action}
              </div>
              {localLines.map((l, i) => (
                <div
                  key={`loc-${i}`}
                  style={{
                    color:
                      l.tone === 'ok'
                        ? '#6ee7b7'
                        : l.tone === 'warn'
                          ? '#fcd34d'
                          : l.tone === 'err'
                            ? '#fca5a5'
                            : '#cbd5e1',
                  }}
                >
                  {l.text}
                </div>
              ))}
              {relevantEvents
                .filter((e) => e.line.includes('TCP RST'))
                .map((e, i) => (
                  <div key={`rst-${i}`} style={{ color: '#fca5a5', fontWeight: 700 }}>
                    {e.line}
                  </div>
                ))}
            </div>

            <form
              style={{ display: 'flex', gap: 6 }}
              onSubmit={(e) => {
                e.preventDefault();
                void sendCmd(input);
              }}
            >
              <input
                className="input mono"
                style={{ fontSize: 11.5 }}
                value={input}
                disabled={sending}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  isActive
                    ? `Type command (diag, whoami, shed, flush-cache, deploy)...`
                    : `Lease severed — try sending a command to verify 4401 rejection`
                }
              />
              <button className="btn btn-sm btn-ice" type="submit" disabled={sending}>
                <CornerDownLeft size={12} /> Run
              </button>
            </form>
          </>
        )}
      </div>
    </section>
  );
}
