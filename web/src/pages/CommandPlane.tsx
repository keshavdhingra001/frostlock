import { useState } from 'react';
import { PageIntro } from '../components/PageIntro';
import { Activity, Layers, Lock, ShieldCheck, ShieldX, Sparkles, Terminal, Unlock, Upload, Users } from 'lucide-react';
import { api } from '../api';
import { BreakGlassTerminal } from '../components/BreakGlassTerminal';
import { CountdownCard } from '../components/CountdownCard';
import { LatencyCliffChart } from '../components/LatencyCliffChart';
import { SocketOscilloscope } from '../components/SocketOscilloscope';
import { TopologyGraph } from '../components/TopologyGraph';
import { actionNoun, humanizeText, serviceName } from '../humanize';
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
  const activePreset = (state.presets ?? []).find((p) => p.id === state.activePresetId);
  const primaryLease = state.leases.find((l) => l.status === 'ACTIVE') ?? state.leases[0];

  async function runBlast(action: string) {
    setLoading(true);
    try {
      const res = await api.blastRadius(selected.id, action);
      setBlastResult(res);
      pushNotice(`${actionNoun(action)} on ${selected.displayName}: ${res.safeForFrozenSlas ? 'safe' : 'not safe'}`, res.safeForFrozenSlas ? 'emerald' : 'crimson');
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
        pushNotice(`Look-only pass for ${selected.displayName} open for 45 seconds`, 'emerald');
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
        out.ok ? `${method} ${path} went through (HTTP ${out.status})` : `${method} ${path} refused (HTTP ${out.status})`,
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
      <PageIntro eyebrow="Control room" title="Christmas Eve, live">
        The shop, its services and who is on holiday — right now. Click any service to see who owns it and what is safe to try.
      </PageIntro>
      {/* Compact Telemetry Strip */}
      <div className="kpi-strip">
        <div className="kpi-card">
          <span className="kpi-label">Holiday freeze</span>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span className="kpi-value" style={{ color: state.freezeWindow.active ? 'var(--ice)' : 'var(--emerald)' }}>
              {state.freezeWindow.active ? 'On' : 'Off'}
            </span>
            <button
              className="btn btn-sm"
              onClick={async () => {
                await api.toggleFreeze(!state.freezeWindow.active);
                pushNotice(`Holiday freeze ${!state.freezeWindow.active ? 'switched on' : 'lifted'}`, 'ice');
                onRefresh();
              }}
            >
              {state.freezeWindow.active ? <Unlock size={11} /> : <Lock size={11} />}
            </button>
          </div>
          <span className="kpi-sub mono">{state.freezeWindow.id}</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Emergency passes open</span>
          <span className="kpi-value mono" style={{ color: state.metrics.activeLeases > 0 ? 'var(--emerald)' : 'var(--text-primary)' }}>
            {state.metrics.activeLeases}
          </span>
          <span className="kpi-sub mono">{state.metrics.totalLeases} issued so far</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Risky actions refused</span>
          <span className="kpi-value mono" style={{ color: 'var(--crimson)' }}>
            {state.metrics.blockedViolations}
          </span>
          <span className="kpi-sub">by the rules and the gatekeeper</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">People left in peace</span>
          <span className="kpi-value mono" style={{ color: 'var(--amber)' }}>
            {state.metrics.dndProtectedOwners}
          </span>
          <span className="kpi-sub">owners on holiday, not paged</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Activity log</span>
          <span className="kpi-value" style={{ color: state.ledgerIntegrity.valid ? 'var(--emerald)' : 'var(--crimson)', fontSize: 16 }}>
            {state.ledgerIntegrity.valid ? 'Untampered' : 'Tampered!'}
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
            <Layers size={12} color="#a9cbdb" /> Example company:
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
            <Upload size={11} /> {showImport ? 'Close' : 'Use your own services'}
          </button>
          <button className="btn btn-sm btn-ice" onClick={() => onNavigate('/demo')}>
            <Sparkles size={11} /> Play the 90-second tour
          </button>
        </div>
      </div>

      {showImport && (
        <section className="panel" style={{ borderColor: 'var(--border-ice)' }}>
          <div className="panel-header">
            <div className="panel-title">Describe your own services (JSON)</div>
            <button className="btn btn-sm btn-ice" onClick={() => void handleImportTopology()}>
              Apply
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
                <Activity size={14} color="#a9cbdb" />
                {activePreset?.industry ? `${activePreset.industry} · services` : 'Services under the freeze'}
              </div>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                click a service to inspect it
              </span>
            </div>
            <div className="panel-body stack" style={{ gap: 12 }}>
              <TopologyGraph actors={state.actors}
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
                <ShieldCheck size={14} color="#f2b84b" />
                Emergency passes (they expire on their own)
              </div>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }} title={state.proxyBaseUrl}>
                through the gatekeeper
              </span>
            </div>
            <div className="panel-body stack">
              {state.leases.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <span>No emergency passes yet — so nobody can touch production right now.</span>
                  <button className="btn btn-sm btn-ice" onClick={quickTier0} disabled={loading}>
                    Open a look-only pass for {selected.displayName}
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
                      pushNotice(`Pass ${id} cancelled — access cut off`, 'crimson');
                      onRefresh();
                    }}
                    onFastForward={async (id) => {
                      await api.fastForwardLease(id, 4500);
                      pushNotice(`Skipped ahead: ${id} ends in 4.5 seconds`, 'amber');
                      onRefresh();
                    }}
                    onProbe={async (id) => {
                      await api.startStreamProbe(id);
                      pushNotice(`Watching live traffic through ${id}`, 'ice');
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
              <div className="panel-title" title={selected.id}>
                {selected.displayName}
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  className="btn btn-sm"
                  onClick={async () => {
                    await api.toggleService(selected.id, { frozen: !selected.frozen });
                    pushNotice(`${selected.id} is now ${!selected.frozen ? 'frozen' : 'unfrozen'}`, 'ice');
                    onRefresh();
                  }}
                >
                  {selected.frozen ? 'Unfreeze' : 'Freeze'}
                </button>
                <span className={`pill ${selected.blastRadius === 'CRITICAL' ? 'pill-crimson' : selected.blastRadius === 'LOW' ? 'pill-emerald' : 'pill-ice'}`}>
                  Impact: {selected.blastRadius.toLowerCase()}
                </span>
              </div>
            </div>
            <div className="panel-body stack">
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {selected.description}
              </p>
              <div className="kv-grid">
                <span className="kv-k">Owner</span>
                <span>{owner?.displayName ?? selected.ownerId} {owner?.onVacation ? `· on holiday (${owner.location})` : '· on duty'}</span>
                <span className="kv-k">Speed</span>
                <span>{selected.latencyP99Ms} ms slowest requests · {selected.errorRatePct}% errors · {selected.rps} req/s</span>
                <span className="kv-k">Allowed fixes</span>
                <span>{selected.allowlistedMitigations.map((m) => actionNoun(m)).join(' · ')}</span>
                <span className="kv-k">Address</span>
                <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{selected.meshHostname}</span>
              </div>

              {handoff && (
                <blockquote className="owner-note">
                  <span className="rc-k">Owner's note before leaving</span>
                  <p>{handoff.rawNote}</p>
                </blockquote>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button className="btn btn-sm btn-ice" onClick={quickTier0} disabled={loading}>
                  Look-only pass
                </button>
                <button className="btn btn-sm" onClick={() => runBlast('ShedTraffic')} disabled={loading}>
                  Safe to slow {selected.displayName} down?
                </button>
                <button className="btn btn-sm btn-amber" onClick={() => runBlast('FlushCache')} disabled={loading}>
                  Safe to flush its cache?
                </button>
                <button className="btn btn-sm btn-crimson" onClick={() => runBlast('DeployRelease')} disabled={loading}>
                  Safe to deploy to it?
                </button>
              </div>

              {blastResult && (
                <div className={`result-card ${blastResult.safeForFrozenSlas ? 'safe' : 'refused'}`}>
                  <span className="rc-k" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {blastResult.safeForFrozenSlas ? <ShieldCheck size={12} /> : <ShieldX size={12} />}
                    {blastResult.safeForFrozenSlas ? 'Safe — frozen systems unaffected' : 'Not safe — would hit a frozen system'}
                  </span>
                  <p className="rc-line" style={{ fontSize: 15 }}>{String(blastResult.rationale)}</p>
                  <span className="rc-detail">{String(blastResult.verdict)} · {String(blastResult.runtime)}</span>
                </div>
              )}
            </div>
          </section>

          {/* Live Holiday DND Roster Controls */}
          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">
                <Users size={14} color="#dcc79a" />
                Who's on holiday
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>the rules read this live</span>
            </div>
            <div className="panel-body stack" style={{ gap: 7 }}>
              {state.actors
                .filter((a) => a.kind === 'Human')
                .map((human) => (
                  <div key={human.id} className="roster-row">
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>{human.displayName}</div>
                      <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                        {human.onVacation ? `On holiday · ${human.location ?? 'away'}` : 'On duty'}
                      </div>
                    </div>
                    <button
                      className={`btn btn-sm ${human.onVacation ? 'btn-amber' : 'btn-emerald'}`}
                      onClick={async () => {
                        const nextVacay = !human.onVacation;
                        await api.toggleActor(human.id, { onVacation: nextVacay, onDuty: !nextVacay, dndActive: nextVacay });
                        pushNotice(`${human.displayName} is now ${nextVacay ? 'on holiday — do not disturb' : 'on duty'}`, nextVacay ? 'amber' : 'emerald');
                        onRefresh();
                      }}
                    >
                      {human.onVacation ? 'On holiday' : 'On duty'}
                    </button>
                  </div>
                ))}
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">
                <Terminal size={14} color="#a9cbdb" />
                Live connection monitor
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
                    Nothing connected. Open a pass to see live traffic here.
                  </span>
                ) : (
                  probeEvents.slice(-14).map((ev, i) => (
                    <div
                      key={`${ev.atIso}-${i}`}
                      style={{
                        color:
                          ev.phase === 'SEVERED' || ev.phase === 'ERROR'
                            ? '#ff8a6e'
                            : ev.phase === 'CONNECTED'
                              ? '#f2c66e'
                              : '#8d8878',
                      }}
                    >
                      <span title={ev.frame ? JSON.stringify(ev.frame) : ev.message}>
                        [{ev.atIso.slice(11, 19)}]{' '}
                        {ev.phase === 'CONNECTED'
                          ? `Connected to ${serviceName(ev.serviceId, state.services)}`
                          : ev.phase === 'SEVERED'
                            ? `Cut off from ${serviceName(ev.serviceId, state.services)}`
                            : ev.phase === 'ERROR'
                              ? `Refused: ${ev.message ?? 'no valid pass'}`
                              : `${serviceName(ev.serviceId, state.services)} · ${String(ev.frame?.latencyP99Ms ?? '—')} ms`}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">Activity log (can't be secretly edited)</div>
              <button className="btn btn-sm" onClick={() => onNavigate('/replay')}>
                Open replay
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
                          ? '#ff8a6e'
                          : entry.eventType.includes('MINTED') || entry.eventType.includes('OPENED')
                            ? '#f2c66e'
                            : '#a9cbdb',
                    }}
                  >
                    {entry.eventType.replace(/_/g, ' ').toLowerCase()}
                  </span>
                  <span style={{ color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                    <span title={entry.summary}>{humanizeText(entry.summary, state.services)}</span>{' '}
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
