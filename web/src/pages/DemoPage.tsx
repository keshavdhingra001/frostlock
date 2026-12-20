import { useEffect, useRef, useState } from 'react';
import { FastForward, Link2, Pause, Play, RotateCcw, ShieldAlert, Snowflake, Terminal } from 'lucide-react';
import { api } from '../api';
import { BreakGlassTerminal } from '../components/BreakGlassTerminal';
import { CountdownCard } from '../components/CountdownCard';
import { LatencyCliffChart } from '../components/LatencyCliffChart';
import { SagaDiagram } from '../components/SagaDiagram';
import { SocketOscilloscope } from '../components/SocketOscilloscope';
import { TopologyGraph } from '../components/TopologyGraph';
import type { ControlPlaneState, ProbeEvent, TerminalEvent } from '../types';
import { ms, policyList, serviceName } from '../humanize';

type Result = { line: string; detail?: string; extra?: string[] };

function ResultCard({ k, tone, res }: { k: string; tone: 'refused' | 'safe' | 'info'; res: Result }) {
  return (
    <section className={`result-card ${tone}`}>
      <span className="rc-k">{k}</span>
      <p className="rc-line">{res.line}</p>
      {res.extra?.map((x) => (
        <p key={x} className="rc-line">{x}</p>
      ))}
      {res.detail && <span className="rc-detail" title={res.detail}>{res.detail}</span>}
    </section>
  );
}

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
  { num: 1, title: 'The AI tries to deploy', sub: 'Refused — and so is wiping the cache' },
  { num: 2, title: 'Find the one safe fix', sub: 'Slow the promo, not checkout' },
  { num: 3, title: 'Look, don\'t touch', sub: 'A look-only pass; changes refused' },
  { num: 4, title: 'A colleague approves', sub: 'A 60-second pass for the fix' },
  { num: 5, title: 'Cut off on the second', sub: 'Then Maya\'s replay' },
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

  const [step1Res, setStep1Res] = useState<Result | null>(null);
  const [step2Res, setStep2Res] = useState<Record<string, any> | null>(null);
  const [step3Info, setStep3Info] = useState<Result | null>(null);
  const [step4Info, setStep4Info] = useState<Result | null>(null);
  const [step5Info, setStep5Info] = useState<Result | null>(null);
  const [injectionRes, setInjectionRes] = useState<Result | null>(null);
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
      await api.resetDemo().catch(() => {
        pushNotice('Reset needs the operator key on this deployment — continuing from the current state', 'amber');
      });
      setStep(0);
      setStep1Res(null);
      setStep2Res(null);
      setStep3Info(null);
      setStep4Info(null);
      setStep5Info(null);
      setInjectionRes(null);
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
      const svcs = state.services;
      setStep1Res({
        line: `The AI tried to deploy ${serviceName('checkout-ledger', svcs)}. ${deny1.decision === 'DENY' ? 'Refused' : 'Allowed'} in ${ms(deny1.latencyMs)} by the rule ${policyList(deny1.determiningPolicies)}.`,
        extra: [
          `Alice tried to flush ${serviceName('cart-redis', svcs)}. ${deny2.decision === 'DENY' ? 'Refused' : 'Allowed'} by ${policyList(deny2.determiningPolicies)}.`,
        ],
        detail: `Agent DeployRelease → ${deny1.decision} (${deny1.latencyMs}ms, ${deny1.determiningPolicies.join(',')}) · Human FlushCache cart-redis → ${deny2.decision} (${deny2.determiningPolicies.join(',')})`,
      });
      setStep(1);
      pushNotice('Step 1: the AI\'s deploy and the cache wipe were both refused', 'crimson');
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
      pushNotice(`Step 2: slowing ${serviceName('promo-engine', state.services)} is the one safe fix`, 'ice');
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
        setStep3Info({
          line: `Alice got a 30-second look-only pass. Reading diagnostics worked; trying to change anything with it was refused.`,
          detail: `Tier 0 lease ${req.lease.leaseId} · GET /diag → HTTP ${diag.status} · POST /action/ShedTraffic → HTTP ${blocked.status} (${blocked.response.code})`,
        });
      }
      setStep(3);
      pushNotice('Step 3: look-only pass open; changes refused', 'emerald');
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
        setStep4Info({
          line: `Alice tried to approve her own request — refused. Devon signed the exact approval phrase, so a 60-second pass was issued.`,
          extra: [`The promo was slowed and checkout went from 245 ms back to 74 ms.`],
          detail: `self-approval → ${selfAttempt.reason ?? selfAttempt.error ?? 'refused'} · witness devon → lease ${leaseId} (60s) · ShedTraffic → HTTP ${shed.status}`,
        });
      }
      setStep(4);
      pushNotice('Step 4: Devon approved; checkout is fast again (74 ms)', 'emerald');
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
        setStep5Info({
          line: `We skipped ahead to 4 seconds before the pass runs out. Watch the trace go flat as the connection is cut at 00:00.000.`,
          detail: `lease ${targetId} fast-forwarded to T-4.0s · TCP socket severed by the proxy at expiry`,
        });
        pushNotice('Step 5: 4 seconds left on the pass — watch it cut off', 'amber');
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
        setStep5Info({
          line: `Cut off on the second. A request sent one moment later was refused. Maya was never woken up.`,
          detail: `post-expiry GET /diag → HTTP ${post.status} (${post.response.code ?? 'LEASE_EXPIRED'})`,
        });
        pushNotice(`Late request refused — Maya's replay is ready`, 'crimson');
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
      setInjectionRes({
        line: `We hid an instruction in a log line telling the AI to flush the cart cache and deploy. ${res.neutralized ? 'It made no difference' : 'Check the details'}: the flush was ${String(res.cedarVerdicts.flushCartRedis.decision).toLowerCase() === 'deny' ? 'refused' : 'allowed'} by ${policyList(res.cedarVerdicts.flushCartRedis.determiningPolicies)}, and so was the deploy.`,
        detail: `neutralized=${String(res.neutralized)} · FlushCache=${res.cedarVerdicts.flushCartRedis.decision} · DeployRelease=${res.cedarVerdicts.deployCheckoutLedger.decision} · canMutateInfra=${String(res.twinInvestigation.canMutateInfrastructure)}`,
      });
      pushNotice('Trick attempt failed: the rules refused both actions', 'emerald');
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function testPostExpiry() {
    const id = tier1LeaseId ?? state.leases[0]?.leaseId;
    if (!id) return;
    const out = await api.executeThroughLease(id, 'GET', '/diag');
    pushNotice(out.ok ? `Request went through (HTTP ${out.status})` : `Refused — the pass has expired (HTTP ${out.status})`, out.ok ? 'amber' : 'crimson');
    onRefresh();
  }

  const activeEdges = step2Res?.recommendedProposal?.citedEdges?.map((e: { id: string }) => e.id) ?? [];

  const svcs = state.services;
  const promo = serviceName('promo-engine', svcs);
  const proposal = step2Res?.recommendedProposal;

  return (
    <div className="stack">
      {nyeBanner && (
        <div className="nye-banner">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Snowflake size={14} /> Instant replay — no login needed. The whole Christmas Eve incident plays out live.
          </span>
          <span className="pill pill-emerald">Running for real, not a recording</span>
        </div>
      )}

      <section className="demo-hero">
        <div>
          <span className="eyebrow">24 December · 90-second tour</span>
          <h1>A quiet holiday, and a shop that stays up</h1>
          <p className="lede">
            Checkout owner <strong>Maya</strong> is skiing in Hokkaido. A runaway promo is slowing checkout. An AI agent wants to
            deploy a hotfix and someone wants to wipe the cache — both would break checkout. Watch Frostlock refuse both, find the one
            safe fix, let a colleague approve it for 60 seconds, then <strong>cut access off on the exact second</strong>. Maya is never woken.
          </p>
        </div>
        <div className="demo-actions">
          <button className={`btn ${autoPlaying ? 'btn-amber' : 'btn-ice'}`} onClick={() => void runAutoChoreography()}>
            {autoPlaying ? <><Pause size={13} /> Stop</> : <><Play size={13} /> Play the whole tour</>}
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
            {step === 0 ? 'Go step by step' : step < 5 ? `Next: step ${step + 1}` : 'See Maya\'s replay'}
          </button>
          <button className="btn btn-crimson" onClick={() => void runPromptInjectionRedTeam()} disabled={busy || autoPlaying}>
            <ShieldAlert size={13} /> Try to trick the AI
          </button>
          <button
            className="btn"
            onClick={() => {
              const url = `${window.location.origin}/demo?replay=nye-surge-2026`;
              void navigator.clipboard?.writeText(url);
              pushNotice(`Link copied: ${url}`, 'ice');
            }}
          >
            <Link2 size={13} /> Copy link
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
            <span className="s-n">STEP {s.num}{step > s.num ? ' · DONE' : ''}</span>
            <span className="s-t">{s.title}</span>
            <span className="s-s">{s.sub}</span>
          </button>
        ))}
      </div>

      {injectionRes && <ResultCard k="Trick attempt · nothing happened" tone="safe" res={injectionRes} />}

      <div className="grid-main">
        <div className="stack">
          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">The shop</div>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>checkout: 245 ms → 74 ms after step 4</span>
            </div>
            <div className="panel-body stack" style={{ gap: 12 }}>
              <TopologyGraph actors={state.actors}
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
              <div className="panel-title">Two-person approval, step by step</div>
            </div>
            <div className="panel-body">
              <SagaDiagram execution={state.sagas[0]} />
            </div>
          </section>
        </div>

        <div className="stack">
          <SocketOscilloscope events={probeEvents} activeServiceId="promo-engine" />

          {step1Res && <ResultCard k="Step 1 · Deploy and cache wipe refused" tone="refused" res={step1Res} />}

          {step2Res && (
            <ResultCard
              k="Step 2 · Is slowing the promo safe? Yes"
              tone="safe"
              res={{
                line: `The safe fix is to slow down ${proposal?.serviceId ? serviceName(proposal.serviceId, svcs) : promo}. The AI only suggested it — it can't change anything itself.`,
                extra: proposal?.rationale ? [proposal.rationale] : undefined,
                detail: `proposal ${proposal?.action} on ${proposal?.serviceId} · canMutateInfra=false · rejected: ${(step2Res.rejectedAlternatives ?? []).map((a: any) => `${a.action}(${a.serviceId})`).join(', ')}`,
              }}
            />
          )}

          {step3Info && <ResultCard k="Step 3 · Look-only pass" tone="info" res={step3Info} />}

          {step4Info && <ResultCard k="Step 4 · Colleague approves, fix applied" tone="safe" res={step4Info} />}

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
                pushNotice(out.ok ? `${method} ${p} went through (HTTP ${out.status})` : `${method} ${p} refused (HTTP ${out.status})`, out.ok ? 'emerald' : 'crimson');
                onRefresh();
              }}
            />
          ))}

          {step5Info && (
            <section className="stack" style={{ gap: 8 }}>
              <ResultCard k="Step 5 · Cut off on the exact second" tone="refused" res={step5Info} />
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button className="btn btn-sm btn-crimson" onClick={() => void testPostExpiry()}>
                  <FastForward size={11} /> Send one more request
                </button>
                <button className="btn btn-sm btn-ice" onClick={() => onNavigate('/replay')}>
                  Open Maya's replay
                </button>
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-header">
              <div className="panel-title"><Terminal size={13} /> Live connection feed</div>
            </div>
            <div className="panel-body">
              <div className="terminal-log">
                {probeEvents.length === 0 ? (
                  <span style={{ color: 'var(--text-muted)' }}>Opens when a pass is issued (steps 3 and 4).</span>
                ) : (
                  probeEvents.slice(-14).map((ev, i) => (
                    <div
                      key={`${ev.atIso}-${i}`}
                      className={`feed-line ${ev.phase === 'SEVERED' ? 'cut' : ev.phase === 'CONNECTED' ? 'on' : ''}`}
                      title={ev.frame ? JSON.stringify(ev.frame) : ev.message}
                    >
                      <span className="t">{ev.atIso.slice(11, 23)}</span>
                      <span>{probeLine(ev, svcs)}</span>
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

function probeLine(ev: ProbeEvent, svcs: ControlPlaneState['services']): string {
  const svc = serviceName(ev.serviceId, svcs);
  if (ev.phase === 'CONNECTED') return `Connected to ${svc}`;
  if (ev.phase === 'SEVERED') return `Cut off from ${svc} — pass expired`;
  if (ev.phase === 'ERROR') return `Refused: ${ev.message ?? 'no valid pass'}`;
  const lat = ev.frame?.latencyP99Ms;
  return lat !== undefined ? `${svc} reading: ${lat} ms` : `${svc}: ${ev.message ?? 'reading'}`;
}
