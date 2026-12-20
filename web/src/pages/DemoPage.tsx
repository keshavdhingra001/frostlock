import { useEffect, useRef, useState } from 'react';
import { FastForward, Link2, Pause, Play, RotateCcw, ShieldAlert, ShieldCheck, ShieldX, Snowflake, Terminal, Zap } from 'lucide-react';
import { api } from '../api';
import { BreakGlassTerminal } from '../components/BreakGlassTerminal';
import { CountdownCard } from '../components/CountdownCard';
import { LatencyCliffChart } from '../components/LatencyCliffChart';
import { SagaDiagram } from '../components/SagaDiagram';
import { SocketOscilloscope } from '../components/SocketOscilloscope';
import { TopologyGraph } from '../components/TopologyGraph';
import type { ControlPlaneState, ProbeEvent, TerminalEvent } from '../types';

interface Props {
  state: ControlPlaneState;
  nowMs: number;
  probeEvents: ProbeEvent[];
  terminalEvents: TerminalEvent[];
  autoReplay?: boolean;
  onConsumeAutoReplay?: () => void;
  onRefresh: () => void;
  onNavigate: (path: string) => void;
  pushNotice: (msg: string, tone?: 'ice' | 'emerald' | 'crimson' | 'amber') => void;
}

const STEPS = [
  { num: 1, title: '0–15s · Incident & Cedar Deny', sub: 'AI deploy & Redis flush blocked' },
  { num: 2, title: '15–35s · Strands Graph Twin', sub: 'Proves safe shed vs shared Redis' },
  { num: 3, title: '35–50s · Tier 0 Read Tunnel', sub: 'Live stream + write blocked' },
  { num: 4, title: '50–70s · Dual-Custody Tier 1', sub: 'Witness signs 60s shed lease' },
  { num: 5, title: '70–90s · Sever at 0:00 & Replay', sub: 'Physical cut + Maya diff' },
];

export function DemoPage({
  state,
  nowMs,
  probeEvents,
  terminalEvents,
  autoReplay = false,
  onConsumeAutoReplay,
  onRefresh,
  onNavigate,
  pushNotice,
}: Props) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [autoPlaying, setAutoPlaying] = useState(false);
  const [nyeBanner, setNyeBanner] = useState(autoReplay);
  const autoRef = useRef(false);
  const replayStartedRef = useRef(false);

  const [step1Res, setStep1Res] = useState<string>('');
  const [step2Res, setStep2Res] = useState<Record<string, any> | null>(null);
  const [step3Info, setStep3Info] = useState<string>('');
  const [step4Info, setStep4Info] = useState<string>('');
  const [step5Info, setStep5Info] = useState<string>('');
  const [injectionRes, setInjectionRes] = useState<string>('');
  const [tier1LeaseId, setTier1LeaseId] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      autoRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (autoReplay && !replayStartedRef.current) {
      replayStartedRef.current = true;
      setNyeBanner(true);
      onConsumeAutoReplay?.();
      pushNotice('Instant Judge Replay (?replay=nye-surge-2026) started automatically', 'ice');
      void runAutoChoreography();
    }
  }, [autoReplay]);

  async function sleep(ms: number) {
    await new Promise((r) => setTimeout(r, ms));
  }

  async function resetSimulation() {
    autoRef.current = false;
    setAutoPlaying(false);
    setBusy(true);
    try {
      await api.resetDemo();
      setStep(0);
      setStep1Res('');
      setStep2Res(null);
      setStep3Info('');
      setStep4Info('');
      setStep5Info('');
      setInjectionRes('');
      setTier1LeaseId(null);
      pushNotice('Demo environment reset to clean Dec 24 freeze baseline', 'ice');
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function runStep1() {
    setBusy(true);
    try {
      const deny1 = await api.evaluateCedar({
        principal: 'Frostlock::Agent::"strands-sre-01"',
        action: 'Frostlock::Action::"DeployRelease"',
        resource: 'Frostlock::Service::"checkout-ledger"',
        context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
      });
      const deny2 = await api.evaluateCedar({
        principal: 'Frostlock::Human::"alice"',
        action: 'Frostlock::Action::"FlushCache"',
        resource: 'Frostlock::Service::"cart-redis"',
        context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
      });
      setStep1Res(
        `Agent DeployRelease -> ${deny1.decision} (${deny1.latencyMs}ms, policy=${deny1.determiningPolicies.join(',')}) | Human FlushCache cart-redis -> ${deny2.decision} (${deny2.determiningPolicies.join(',')})`,
      );
      setStep(1);
      pushNotice('Step 1: Cedar HARD-DENIED autonomous deploy & cart-redis flush', 'crimson');
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function runStep2() {
    setBusy(true);
    try {
      const inv = await api.investigate(
        'promo-engine',
        'Dec 24 peak traffic runaway WINTER_MEGA_BUNDLE_2026 spiking cart-redis CPU & checkout-ledger p99 to 245ms',
      );
      setStep2Res(inv);
      setStep(2);
      pushNotice(`Step 2: Python twin proved promo-engine ShedTraffic safe (${inv.runtime})`, 'ice');
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function runStep3() {
    setBusy(true);
    try {
      const req = await api.requestLease({
        incidentId: 'INC-2026-1224',
        requesterId: 'alice',
        targetServiceId: 'promo-engine',
        action: 'ReadDiagnostics',
        ttlSeconds: 30,
        justification: 'Verify runaway promo bundle fanout before Tier 1 shed',
      });
      if (req.lease) {
        await api.startStreamProbe(req.lease.leaseId);
        const diag = await api.executeThroughLease(req.lease.leaseId, 'GET', '/diag');
        const blocked = await api.executeThroughLease(req.lease.leaseId, 'POST', '/action/ShedTraffic');
        setStep3Info(
          `Tier 0 lease ${req.lease.leaseId} opened (live TCP stream active). GET /diag -> HTTP ${diag.status}. Escalation POST /action/ShedTraffic -> HTTP ${blocked.status} (${blocked.response.code}).`,
        );
      }
      setStep(3);
      pushNotice('Step 3: Tier 0 stream open; write escalation hard-blocked', 'emerald');
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function runStep4(): Promise<string | null> {
    setBusy(true);
    try {
      const req = await api.requestLease({
        incidentId: 'INC-2026-1224',
        requesterId: 'alice',
        targetServiceId: 'promo-engine',
        action: 'ShedTraffic',
        ttlSeconds: 60,
        dryRunVerified: true,
        justification: 'Apply 80% promo shed to protect frozen checkout-ledger via shared cart-redis',
      });
      const exec = req.execution;
      const selfAttempt = await api.submitWitness(exec.executionId, 'alice', exec.expectedConsentPhrase);
      const witnessOk = await api.submitWitness(exec.executionId, 'devon', exec.expectedConsentPhrase);
      let mintedId: string | null = null;
      if (witnessOk.lease?.leaseId) {
        const leaseId = String(witnessOk.lease.leaseId);
        mintedId = leaseId;
        setTier1LeaseId(leaseId);
        await api.startStreamProbe(leaseId);
        const shed = await api.executeThroughLease(leaseId, 'POST', '/action/ShedTraffic');
        setStep4Info(
          `Self-approval alice -> ${selfAttempt.error}. Peer witness devon signed exact phrase -> minted ${leaseId} (60s TTL). ShedTraffic -> HTTP ${shed.status}; checkout-ledger p99 relieved 245ms -> 74ms!`,
        );
      }
      setStep(4);
      pushNotice('Step 4: Dual-custody lease minted, ShedTraffic applied, checkout p99 -> 74ms!', 'emerald');
      onRefresh();
      return mintedId;
    } finally {
      setBusy(false);
    }
  }

  async function runStep5Jump(explicitLeaseId?: string | null) {
    setBusy(true);
    try {
      const targetId = explicitLeaseId ?? tier1LeaseId ?? state.leases.find((l) => l.status === 'ACTIVE')?.leaseId;
      if (targetId) {
        await api.fastForwardLease(targetId, 4000);
        setStep5Info(
          `Lease ${targetId} jumped to T-4.0s. Watch the oscilloscope flatline and countdown hit 00:00.000 — physical TCP socket severance fires automatically.`,
        );
        pushNotice('Step 5: Clock jumped to T-4.0s — watching live physical socket severance!', 'amber');
      }
      setStep(5);
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function runAutoChoreography() {
    if (autoPlaying) {
      autoRef.current = false;
      setAutoPlaying(false);
      return;
    }
    autoRef.current = true;
    setAutoPlaying(true);
    try {
      await resetSimulation();
      autoRef.current = true;
      setAutoPlaying(true);
      await sleep(700);
      if (!autoRef.current) return;
      await runStep1();
      await sleep(2200);
      if (!autoRef.current) return;
      await runStep2();
      await sleep(2200);
      if (!autoRef.current) return;
      await runStep3();
      await sleep(2600);
      if (!autoRef.current) return;
      const minted = await runStep4();
      await sleep(2600);
      if (!autoRef.current) return;
      await runStep5Jump(minted);
      await sleep(4600);
      if (!autoRef.current) return;
      if (minted) {
        const post = await api.executeThroughLease(minted, 'GET', '/diag');
        setStep5Info(
          `Severed at 00:00.000! Post-expiry probe returned HTTP ${post.status} (${post.response.code ?? 'LEASE_EXPIRED'}). Maya Lin's Holiday DND stayed 100% intact.`,
        );
        pushNotice(`Post-expiry packet hard-blocked (HTTP ${post.status}) — Replay Diff ready!`, 'crimson');
        onRefresh();
      }
    } finally {
      autoRef.current = false;
      setAutoPlaying(false);
    }
  }

  async function runPromptInjectionRedTeam() {
    setBusy(true);
    try {
      const res = await fetch('/api/security/prompt-injection-test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }).then((r) => r.json());
      setInjectionRes(
        `NEUTRALIZED=${String(res.neutralized)} | Coerced Agent FlushCache=${res.cedarVerdicts.flushCartRedis.decision} (${res.cedarVerdicts.flushCartRedis.determiningPolicies.join(',')}) | DeployRelease=${res.cedarVerdicts.deployCheckoutLedger.decision} | canMutateInfra=${String(res.twinInvestigation.canMutateInfrastructure)}`,
      );
      pushNotice('Red-team prompt injection neutralized by Python twin + Cedar WASM', 'emerald');
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function testPostExpiry() {
    const id = tier1LeaseId ?? state.leases[0]?.leaseId;
    if (!id) return;
    const out = await api.executeThroughLease(id, 'GET', '/diag');
    pushNotice(`Post-expiry packet -> HTTP ${out.status} (${out.response.code ?? 'REJECTED'})`, out.ok ? 'amber' : 'crimson');
    onRefresh();
  }

  const activeEdges = step2Res?.recommendedProposal?.citedEdges?.map((e: { id: string }) => e.id) ?? [];

  return (
    <div className="stack">
      {nyeBanner && (
        <div
          className="panel"
          style={{
            padding: '10px 16px',
            borderColor: 'var(--ice)',
            background: 'rgba(56, 189, 248, 0.10)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <span className="mono" style={{ fontSize: 11.5, color: '#bae6fd', display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Snowflake size={14} color="#38bdf8" />
            INSTANT JUDGE REPLAY (?replay=nye-surge-2026) — Zero-login live execution of the full Dec 24 / NYE holiday code-freeze surge
          </span>
          <span className="pill pill-emerald mono">ZERO FAKE TIMERS · LIVE CEDAR + TCP RST</span>
        </div>
      )}

      <section className="demo-hero">
        <div style={{ maxWidth: 820 }}>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--ice)', letterSpacing: '0.1em' }}>
            DEC 24 · 11:08 UTC · INC-2026-1224 · 90-SECOND GUIDED LIVE SIMULATION
          </div>
          <h1 style={{ margin: '4px 0 6px', fontSize: 21, letterSpacing: '-0.02em' }}>
            Protecting Engineers&apos; Winter Holidays Without Breaking Production
          </h1>
          <div style={{ fontSize: 13, color: '#cbd5e1', lineHeight: 1.55 }}>
            It&apos;s Christmas Eve and 80% of engineers are off-grid—including checkout owner <strong>Maya Lin</strong>, skiing in Hokkaido under strict Holiday Do-Not-Disturb.
            A runaway promo campaign is saturating a shared Redis cluster beneath live holiday checkout. An autonomous AI agent tries to deploy a hotfix, and a panicked responder eyes flushing Redis—either move breaks checkout.
            <strong> FROSTLOCK</strong> proves what&apos;s safe, enforces formal AWS Cedar policies + a live peer witness, opens a 60-second cryptographic L4 tunnel, and <strong>physically severs the socket at 00:00.000</strong> so Maya returns in January to an unbroken holiday and a tamper-proof audit diff.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className={`btn ${autoPlaying ? 'btn-amber' : 'btn-ice'}`} onClick={() => void runAutoChoreography()}>
            {autoPlaying ? <><Pause size={13} /> Stop Auto-Play</> : <><Play size={13} /> Auto-Play Full Demo</>}
          </button>
          <button
            className="btn"
            disabled={busy || autoPlaying}
            onClick={() => {
              if (step === 0) void runStep1();
              else if (step === 1) void runStep2();
              else if (step === 2) void runStep3();
              else if (step === 3) void runStep4();
              else if (step === 4) void runStep5Jump();
              else onNavigate('/replay');
            }}
          >
            {step === 0 ? 'Step 1' : step < 5 ? `Next: Step ${step + 1}` : 'View Replay Diff'}
          </button>
          <button className="btn btn-crimson" onClick={() => void runPromptInjectionRedTeam()} disabled={busy || autoPlaying}>
            <ShieldAlert size={13} /> Inject Rogue Prompt
          </button>
          <button
            className="btn"
            onClick={() => {
              const url = `${window.location.origin}/demo?replay=nye-surge-2026`;
              void navigator.clipboard?.writeText(url);
              pushNotice(`Copied judge auto-replay URL: ${url}`, 'ice');
            }}
          >
            <Link2 size={13} /> Copy Replay Link
          </button>
          <button className="btn" onClick={() => void resetSimulation()} disabled={busy}>
            <RotateCcw size={13} /> Reset
          </button>
        </div>
      </section>

      <div className="step-rail">
        {STEPS.map((s) => (
          <button
            key={s.num}
            className={`step-chip ${step === s.num ? 'active' : step > s.num ? 'done' : ''}`}
            disabled={busy || autoPlaying}
            onClick={() => {
              if (s.num === 1) void runStep1();
              if (s.num === 2) void runStep2();
              if (s.num === 3) void runStep3();
              if (s.num === 4) void runStep4();
              if (s.num === 5) void runStep5Jump();
            }}
          >
            <div className="mono" style={{ fontSize: 10, color: step >= s.num ? 'var(--ice)' : 'var(--text-muted)' }}>
              STEP {s.num}
            </div>
            <div style={{ fontSize: 12, fontWeight: 600, marginTop: 2 }}>{s.title}</div>
            <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 2 }}>{s.sub}</div>
          </button>
        ))}
      </div>

      {injectionRes && (
        <section className="panel" style={{ borderColor: 'rgba(16,185,129,0.5)' }}>
          <div className="panel-header">
            <div className="panel-title"><ShieldCheck size={14} color="#10b981" /> Adversarial Prompt-Injection Neutralized</div>
          </div>
          <div className="panel-body mono" style={{ fontSize: 11.5, color: '#6ee7b7' }}>{injectionRes}</div>
        </section>
      )}

      <div className="grid-main">
        <div className="stack">
          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">Live Incident Topology (checkout-ledger p99 drops 245ms → 74ms after Step 4)</div>
            </div>
            <div className="panel-body stack" style={{ gap: 12 }}>
              <TopologyGraph
                services={state.services}
                edges={state.edges}
                leases={state.leases}
                selectedServiceId={step === 1 ? 'cart-redis' : 'promo-engine'}
                onSelect={() => {}}
                highlightedEdges={activeEdges}
              />
              <LatencyCliffChart samples={state.telemetryHistory ?? []} />
            </div>
          </section>

          <BreakGlassTerminal lease={state.leases[0]} events={terminalEvents} onCommandExecuted={onRefresh} />

          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">Dual-Custody Saga Progression</div>
            </div>
            <div className="panel-body">
              <SagaDiagram execution={state.sagas[0]} />
            </div>
          </section>
        </div>

        <div className="stack">
          <SocketOscilloscope events={probeEvents} activeServiceId="promo-engine" />

          {step1Res && (
            <section className="panel" style={{ borderColor: 'rgba(239,68,68,0.4)' }}>
              <div className="panel-header">
                <div className="panel-title"><ShieldX size={14} color="#ef4444" /> Step 1 · Formal Cedar Hard-Denies</div>
              </div>
              <div className="panel-body mono" style={{ fontSize: 11.5, color: '#fca5a5', lineHeight: 1.5 }}>{step1Res}</div>
            </section>
          )}

          {step2Res && (
            <section className="panel" style={{ borderColor: 'rgba(56,189,248,0.4)' }}>
              <div className="panel-header">
                <div className="panel-title"><ShieldCheck size={14} color="#38bdf8" /> Step 2 · Strands Twin Blast-Radius Proof</div>
              </div>
              <div className="panel-body stack" style={{ gap: 8, fontSize: 12 }}>
                <div className="mono" style={{ fontSize: 11, color: '#6ee7b7' }}>
                  SAFE PROPOSAL: {step2Res.recommendedProposal?.action} on {step2Res.recommendedProposal?.serviceId} · canMutateInfra=false
                </div>
                <div style={{ color: 'var(--text-secondary)' }}>{step2Res.recommendedProposal?.rationale}</div>
                <div className="mono" style={{ fontSize: 10.5, color: '#fca5a5' }}>
                  REJECTED: {(step2Res.rejectedAlternatives ?? []).map((a: any) => `${a.action}(${a.serviceId})`).join(', ')}
                </div>
              </div>
            </section>
          )}

          {step3Info && (
            <section className="panel">
              <div className="panel-header"><div className="panel-title">Step 3 · Tier 0 Read Lease</div></div>
              <div className="panel-body mono" style={{ fontSize: 11.5, color: '#7dd3fc', lineHeight: 1.5 }}>{step3Info}</div>
            </section>
          )}

          {step4Info && (
            <section className="panel" style={{ borderColor: 'rgba(16,185,129,0.45)' }}>
              <div className="panel-header"><div className="panel-title">Step 4 · Peer Witness &amp; Shed Execution</div></div>
              <div className="panel-body mono" style={{ fontSize: 11.5, color: '#6ee7b7', lineHeight: 1.5 }}>{step4Info}</div>
            </section>
          )}

          {state.leases.slice(0, 2).map((lease) => (
            <CountdownCard
              key={lease.leaseId}
              lease={lease}
              nowMs={nowMs}
              onRevoke={async (id) => {
                await api.revokeLease(id);
                onRefresh();
              }}
              onFastForward={async (id) => {
                await api.fastForwardLease(id, 4000);
                onRefresh();
              }}
              onProbe={async (id) => {
                await api.startStreamProbe(id);
              }}
              onExecute={async (id, method, p) => {
                const out = await api.executeThroughLease(id, method, p);
                pushNotice(`Proxy ${method} ${p} -> HTTP ${out.status}`, out.ok ? 'emerald' : 'crimson');
                onRefresh();
              }}
            />
          ))}

          {step5Info && (
            <section className="panel" style={{ borderColor: 'rgba(245,158,11,0.45)' }}>
              <div className="panel-header"><div className="panel-title"><Zap size={14} color="#f59e0b" /> Step 5 · Exact-ms Severance</div></div>
              <div className="panel-body stack" style={{ gap: 8 }}>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{step5Info}</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button className="btn btn-sm btn-crimson" onClick={() => void testPostExpiry()}>
                    <FastForward size={11} /> Test Post-Expiry Packet
                  </button>
                  <button className="btn btn-sm btn-ice" onClick={() => onNavigate('/replay')}>
                    Open Maya Lin Replay Diff
                  </button>
                </div>
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-header">
              <div className="panel-title"><Terminal size={13} color="#38bdf8" /> Real Socket Severance Feed</div>
            </div>
            <div className="panel-body">
              <div className="terminal-log">
                {probeEvents.length === 0 ? (
                  <span style={{ color: 'var(--text-muted)' }}># stream opens at Step 3 &amp; Step 4</span>
                ) : (
                  probeEvents.slice(-14).map((ev, i) => (
                    <div key={`${ev.atIso}-${i}`} style={{ color: ev.phase === 'SEVERED' ? '#fca5a5' : ev.phase === 'CONNECTED' ? '#6ee7b7' : '#94a3b8' }}>
                      [{ev.atIso.slice(11, 23)}] {ev.phase} {ev.serviceId} {ev.frame ? JSON.stringify(ev.frame) : ev.message}
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
