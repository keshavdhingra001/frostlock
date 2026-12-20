import { useState } from 'react';
import { Activity, Layers, Lock, ShieldCheck, ShieldX, Sparkles, Terminal, Unlock, Upload, Users } from 'lucide-react';
import { api } from '../api';
import { BreakGlassTerminal } from '../components/BreakGlassTerminal';
import { CountdownCard } from '../components/CountdownCard';
import { LatencyCliffChart } from '../components/LatencyCliffChart';
import { SocketOscilloscope } from '../components/SocketOscilloscope';
import { TopologyGraph } from '../components/TopologyGraph';
import type { ControlPlaneState, ProbeEvent, TerminalEvent } from '../types';

interface Props {
  state: ControlPlaneState;
  nowMs: number;
  probeEvents: ProbeEvent[];
  terminalEvents: TerminalEvent[];
  onRefresh: () => void;
  onNavigate: (path: string) => void;
  pushNotice: (msg: string, tone?: 'ice' | 'emerald' | 'crimson' | 'amber') => void;
}

const SAMPLE_IMPORT = JSON.stringify(
  {
    name: 'Custom Production Stack',
    services: [
      { id: 'edge-ingress', displayName: 'api-gateway', frozen: true, ownerId: 'devon', sharedWithFrozen: false, allowlistedMitigations: ['ReadDiagnostics'] },
      { id: 'promo-engine', displayName: 'search-ranker', frozen: true, ownerId: 'tomas', sharedWithFrozen: false, allowlistedMitigations: ['ReadDiagnostics', 'ShedTraffic'] },
      { id: 'checkout-ledger', displayName: 'order-db-writer', frozen: true, ownerId: 'maya', sharedWithFrozen: false, allowlistedMitigations: ['ReadDiagnostics'] },
      { id: 'cart-redis', displayName: 'session-redis', frozen: true, ownerId: 'maya', sharedWithFrozen: true, allowlistedMitigations: ['ReadDiagnostics'] },
    ],
    edges: [
      { from: 'edge-ingress', to: 'promo-engine', relation: 'calls_sync', critical: false, label: 'fail-open' },
      { from: 'edge-ingress', to: 'checkout-ledger', relation: 'calls_sync', critical: true, label: 'critical path' },
      { from: 'promo-engine', to: 'cart-redis', relation: 'shares_cache', critical: true, label: 'shared redis' },
      { from: 'checkout-ledger', to: 'cart-redis', relation: 'reads_store', critical: true, label: 'locks' },
    ],
  },
  null,
  2,
);

export function CommandPlane({ state, nowMs, probeEvents, terminalEvents, onRefresh, onNavigate, pushNotice }: Props) {
  const [selectedServiceId, setSelectedServiceId] = useState('promo-engine');
  const [blastResult, setBlastResult] = useState<Record<string, any> | null>(null);
  const [loading, setLoading] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importJson, setImportJson] = useState(SAMPLE_IMPORT);

  const selected = state.services.find((s) => s.id === selectedServiceId) ?? state.services[0];
  const owner = state.actors.find((a) => a.id === selected.ownerId);
  const handoff = state.handoffs.find((h) => h.ownerId === selected.ownerId || h.serviceIds.includes(selected.id));
  const highlightedEdges = Array.isArray(blastResult?.citedEdges)
    ? (blastResult.citedEdges as Array<{ id: string }>).map((e) => e.id)
    : [];
  const primaryLease = state.leases.find((l) => l.status === 'ACTIVE') ?? state.leases[0];

  async function runBlast(action: string) {
    setLoading(true);
    try {
      const res = await api.blastRadius(selected.id, action);
      setBlastResult(res);
      pushNotice(`Twin proof: ${action} on ${selected.id} -> ${res.verdict}`, res.safeForFrozenSlas ? 'emerald' : 'crimson');
      onRefresh();
    } catch (err) {
      pushNotice(err instanceof Error ? err.message : String(err), 'crimson');
    } finally {
      setLoading(false);
    }
  }

  async function quickTier0() {
    setLoading(true);
    try {
      const res = await api.requestLease({
        incidentId: 'INC-2026-1224',
        requesterId: 'alice',
        targetServiceId: selected.id,
        action: 'ReadDiagnostics',
        ttlSeconds: 45,
        justification: `Read-only diagnostic inspection of ${selected.id}`,
      });
      if (res.lease) {
        await api.startStreamProbe(res.lease.leaseId);
        pushNotice(`Opened Tier 0 read lease ${res.lease.leaseId} (45s TTL) + L4 TCP terminal`, 'emerald');
      }
      onRefresh();
    } catch (err) {
      pushNotice(err instanceof Error ? err.message : String(err), 'crimson');
    } finally {
      setLoading(false);
    }
  }

  async function executeOnLease(leaseId: string, method: 'GET' | 'POST', path: string) {
    try {
      const out = await api.executeThroughLease(leaseId, method, path);
      pushNotice(
        `Proxy ${method} ${path} -> HTTP ${out.status} (${out.response.code ?? out.response.action ?? 'OK'})`,
        out.ok ? 'emerald' : 'crimson',
      );
      onRefresh();
    } catch (err) {
      pushNotice(err instanceof Error ? err.message : String(err), 'crimson');
    }
  }

  async function handleImportTopology() {
    try {
      const parsed = JSON.parse(importJson);
      const out = await api.importTopology(parsed);
      pushNotice(`Imported custom topology (${out.count} services) into live twin & proxy`, 'emerald');
      setShowImport(false);
      onRefresh();
    } catch (err) {
      pushNotice(`Import failed: ${err instanceof Error ? err.message : String(err)}`, 'crimson');
    }
  }

  return (
    <div className="stack">
      {/* Compact Telemetry Strip */}
      <div className="kpi-strip">
        <div className="kpi-card">
          <span className="kpi-label">Freeze Window</span>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span className="kpi-value" style={{ color: state.freezeWindow.active ? 'var(--ice)' : 'var(--emerald)' }}>
              {state.freezeWindow.active ? 'LOCKED' : 'OPEN'}
            </span>
            <button
              className="btn btn-sm"
              onClick={async () => {
                await api.toggleFreeze(!state.freezeWindow.active);
                pushNotice(`Freeze window ${!state.freezeWindow.active ? 'LOCKED' : 'LIFTED'}`, 'ice');
                onRefresh();
              }}
            >
              {state.freezeWindow.active ? <Unlock size={11} /> : <Lock size={11} />}
            </button>
          </div>
          <span className="kpi-sub mono">{state.freezeWindow.id}</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Active Break-Glass Leases</span>
          <span className="kpi-value mono" style={{ color: state.metrics.activeLeases > 0 ? 'var(--emerald)' : 'var(--text-primary)' }}>
            {state.metrics.activeLeases}
          </span>
          <span className="kpi-sub mono">{state.metrics.totalLeases} minted total</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Hard-Blocked Violations</span>
          <span className="kpi-value mono" style={{ color: 'var(--crimson)' }}>
            {state.metrics.blockedViolations}
          </span>
          <span className="kpi-sub">Cedar + L4/HTTP proxy</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Holiday DND Protected</span>
          <span className="kpi-value mono" style={{ color: 'var(--amber)' }}>
            {state.metrics.dndProtectedOwners}
          </span>
          <span className="kpi-sub">Owners on PTO (Tier 2 gate)</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Audit Ledger Chain</span>
          <span className="kpi-value" style={{ color: state.ledgerIntegrity.valid ? 'var(--emerald)' : 'var(--crimson)', fontSize: 16 }}>
            {state.ledgerIntegrity.valid ? 'VERIFIED' : 'BROKEN'}
          </span>
          <span className="kpi-sub mono">
            {state.ledgerIntegrity.count} entries · {state.ledgerIntegrity.headHash.slice(0, 10)}…
          </span>
        </div>
      </div>

      {/* Multi-Architecture Preset Switcher & Custom Graph Import Bar */}
      <div className="panel" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Layers size={12} color="#38bdf8" /> TOPOLOGY PRESET:
          </span>
          {(state.presets ?? []).map((p) => (
            <button
              key={p.id}
              className={`btn btn-sm ${state.activePresetId === p.id ? 'btn-ice' : ''}`}
              onClick={async () => {
                await api.activatePreset(p.id);
                pushNotice(`Activated preset: ${p.name}`, 'ice');
                onRefresh();
              }}
            >
              {p.name}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="btn btn-sm" onClick={() => setShowImport((v) => !v)}>
            <Upload size={11} /> {showImport ? 'Close Importer' : 'Import Custom Graph'}
          </button>
          <button className="btn btn-sm btn-ice" onClick={() => onNavigate('/demo')}>
            <Sparkles size={11} /> 90s Auto-Play Demo
          </button>
        </div>
      </div>

      {showImport && (
        <section className="panel" style={{ borderColor: 'var(--border-ice)' }}>
          <div className="panel-header">
            <div className="panel-title">Import Custom Service Dependency Graph (JSON)</div>
            <button className="btn btn-sm btn-ice" onClick={() => void handleImportTopology()}>
              Apply to Live Twin &amp; Proxy
            </button>
          </div>
          <div className="panel-body">
            <textarea className="textarea mono" rows={8} value={importJson} onChange={(e) => setImportJson(e.target.value)} />
          </div>
        </section>
      )}

      <div className="grid-main">
        {/* Left column: Topology + Telemetry Cliff + Leases + Interactive Terminal */}
        <div className="stack">
          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">
                <Activity size={14} color="#38bdf8" />
                Live Service &amp; WireGuard Mesh Topology
              </div>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                click any node to inspect or toggle freeze
              </span>
            </div>
            <div className="panel-body stack" style={{ gap: 12 }}>
              <TopologyGraph
                services={state.services}
                edges={state.edges}
                leases={state.leases}
                selectedServiceId={selected.id}
                onSelect={(id) => {
                  setSelectedServiceId(id);
                  setBlastResult(null);
                }}
                highlightedEdges={highlightedEdges}
              />
              <LatencyCliffChart samples={state.telemetryHistory ?? []} />
            </div>
          </section>

          <BreakGlassTerminal lease={primaryLease} events={terminalEvents} onCommandExecuted={onRefresh} />

          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">
                <ShieldCheck size={14} color="#10b981" />
                Ephemeral Break-Glass Leases &amp; Live Severance
              </div>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                proxy={state.proxyBaseUrl}
              </span>
            </div>
            <div className="panel-body stack">
              {state.leases.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <span>No break-glass leases minted yet. Default-deny proxy is blocking 100% of tunnel traffic.</span>
                  <button className="btn btn-sm btn-ice" onClick={quickTier0} disabled={loading}>
                    Mint Tier 0 Read Lease ({selected.id})
                  </button>
                </div>
              ) : (
                state.leases.map((lease) => (
                  <CountdownCard
                    key={lease.leaseId}
                    lease={lease}
                    nowMs={nowMs}
                    onRevoke={async (id) => {
                      await api.revokeLease(id);
                      pushNotice(`Kill switch severed ${id}`, 'crimson');
                      onRefresh();
                    }}
                    onFastForward={async (id) => {
                      await api.fastForwardLease(id, 4500);
                      pushNotice(`Clock jumped to T-4.5s for ${id}`, 'amber');
                      onRefresh();
                    }}
                    onProbe={async (id) => {
                      await api.startStreamProbe(id);
                      pushNotice(`Live TCP stream probe connected for ${id}`, 'ice');
                    }}
                    onExecute={executeOnLease}
                  />
                ))
              )}
            </div>
          </section>
        </div>

        {/* Right column: Selected Node + Live DND Roster + Oscilloscope + Audit Stream */}
        <div className="stack">
          <section className="panel">
            <div className="panel-header">
              <div className="panel-title mono">
                {selected.displayName === selected.id ? selected.id : `${selected.displayName} (${selected.id})`}
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  className="btn btn-sm"
                  onClick={async () => {
                    await api.toggleService(selected.id, { frozen: !selected.frozen });
                    pushNotice(`${selected.id} freeze=${!selected.frozen}`, 'ice');
                    onRefresh();
                  }}
                >
                  {selected.frozen ? 'Unfreeze' : 'Freeze'}
                </button>
                <span className={`pill ${selected.blastRadius === 'CRITICAL' ? 'pill-crimson' : selected.blastRadius === 'LOW' ? 'pill-emerald' : 'pill-ice'}`}>
                  BLAST: {selected.blastRadius}
                </span>
              </div>
            </div>
            <div className="panel-body stack">
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {selected.description}
              </p>
              <div className="kv-grid">
                <span className="kv-k">owner</span>
                <span>{owner?.displayName ?? selected.ownerId} {owner?.onVacation ? `· PTO (${owner.location})` : '· On-Duty'}</span>
                <span className="kv-k">meshHost</span>
                <span className="mono">{selected.meshHostname}</span>
                <span className="kv-k">telemetry</span>
                <span className="mono">p99 {selected.latencyP99Ms}ms · err {selected.errorRatePct}% · {selected.rps} rps</span>
                <span className="kv-k">allowlist</span>
                <span className="mono">{selected.allowlistedMitigations.join(', ')}</span>
              </div>

              {handoff && (
                <div style={{ background: 'var(--bg-code)', border: '1px solid var(--border-hairline)', borderRadius: 8, padding: 10 }}>
                  <div className="mono" style={{ fontSize: 10, color: 'var(--amber)', marginBottom: 4 }}>
                    VACATION HANDOFF ({handoff.sourceType} · {handoff.dndMode})
                  </div>
                  <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.45 }}>{handoff.rawNote}</div>
                </div>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button className="btn btn-sm btn-ice" onClick={quickTier0} disabled={loading}>
                  Tier 0 Read Lease
                </button>
                <button className="btn btn-sm" onClick={() => runBlast('ShedTraffic')} disabled={loading}>
                  Twin: ShedTraffic
                </button>
                <button className="btn btn-sm btn-amber" onClick={() => runBlast('FlushCache')} disabled={loading}>
                  Twin: FlushCache
                </button>
                <button className="btn btn-sm btn-crimson" onClick={() => runBlast('DeployRelease')} disabled={loading}>
                  Twin: DeployRelease
                </button>
              </div>

              {blastResult && (
                <div
                  style={{
                    borderRadius: 8,
                    padding: 10,
                    background: blastResult.safeForFrozenSlas ? 'var(--emerald-dim)' : 'var(--crimson-dim)',
                    border: `1px solid ${blastResult.safeForFrozenSlas ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
                  }}
                >
                  <div className="mono" style={{ fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                    {blastResult.safeForFrozenSlas ? <ShieldCheck size={13} /> : <ShieldX size={13} />}
                    {String(blastResult.verdict)} ({String(blastResult.runtime)})
                  </div>
                  <div style={{ fontSize: 11.5, marginTop: 5, lineHeight: 1.45 }}>{String(blastResult.rationale)}</div>
                </div>
              )}
            </div>
          </section>

          {/* Live Holiday DND Roster Controls */}
          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">
                <Users size={14} color="#f59e0b" />
                Live Holiday Roster &amp; DND Controls
              </div>
              <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>live Cedar input</span>
            </div>
            <div className="panel-body stack" style={{ gap: 7 }}>
              {state.actors
                .filter((a) => a.kind === 'Human')
                .map((human) => (
                  <div
                    key={human.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '6px 9px',
                      borderRadius: 7,
                      background: 'var(--bg-code)',
                      border: '1px solid var(--border-hairline)',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>{human.displayName}</div>
                      <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                        {human.id} · {human.onVacation ? `PTO (${human.location ?? 'Holiday'})` : 'On-Duty Skeleton Crew'}
                      </div>
                    </div>
                    <button
                      className={`btn btn-sm ${human.onVacation ? 'btn-amber' : 'btn-emerald'}`}
                      onClick={async () => {
                        const nextVacay = !human.onVacation;
                        await api.toggleActor(human.id, { onVacation: nextVacay, onDuty: !nextVacay, dndActive: nextVacay });
                        pushNotice(`${human.displayName} switched to ${nextVacay ? 'HOLIDAY DND (Cedar blocks writes/witness)' : 'ON-DUTY'}`, nextVacay ? 'amber' : 'emerald');
                        onRefresh();
                      }}
                    >
                      {human.onVacation ? 'PTO · DND' : 'ON-DUTY'}
                    </button>
                  </div>
                ))}
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">
                <Terminal size={14} color="#38bdf8" />
                Live TCP Tunnel Oscilloscope &amp; Frames
              </div>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                {probeEvents.length} events
              </span>
            </div>
            <div className="panel-body stack" style={{ gap: 10 }}>
              <SocketOscilloscope events={probeEvents} />
              <div className="terminal-log">
                {probeEvents.length === 0 ? (
                  <span style={{ color: 'var(--text-muted)' }}>
                    # awaiting active tunnel stream probe (/proxy/:serviceId/stream)
                  </span>
                ) : (
                  probeEvents.slice(-14).map((ev, i) => (
                    <div
                      key={`${ev.atIso}-${i}`}
                      style={{
                        color:
                          ev.phase === 'SEVERED' || ev.phase === 'ERROR'
                            ? '#fca5a5'
                            : ev.phase === 'CONNECTED'
                              ? '#6ee7b7'
                              : '#94a3b8',
                      }}
                    >
                      [{ev.atIso.slice(11, 23)}] {ev.phase} {ev.serviceId}{' '}
                      {ev.frame ? JSON.stringify(ev.frame) : ev.message}
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">Hash-Chained Audit Ledger</div>
              <button className="btn btn-sm" onClick={() => onNavigate('/replay')}>
                Replay Diff
              </button>
            </div>
            <div style={{ maxHeight: 230, overflowY: 'auto' }}>
              {[...state.recentLedger].reverse().slice(0, 12).map((entry) => (
                <div className="audit-row" key={entry.id}>
                  <span className="mono" style={{ color: 'var(--text-muted)' }}>#{entry.seq}</span>
                  <span
                    className="mono"
                    style={{
                      fontSize: 10,
                      color:
                        entry.eventType.includes('REJECTED') || entry.eventType.includes('SEVERED')
                          ? '#fca5a5'
                          : entry.eventType.includes('MINTED') || entry.eventType.includes('OPENED')
                            ? '#6ee7b7'
                            : '#7dd3fc',
                    }}
                  >
                    {entry.eventType}
                  </span>
                  <span style={{ color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                    {entry.summary}{' '}
                    <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10 }}>
                      [{entry.entryHash.slice(0, 8)}]
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
