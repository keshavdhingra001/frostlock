import { useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Download, Film, PlayCircle, Shield, Terminal } from 'lucide-react';

interface Chapter {
  id: string;
  label: string;
  seconds: number;
}

const DEFAULT_CHAPTERS: Chapter[] = [
  { id: 'c1', label: 'Holiday Freeze Topology', seconds: 0 },
  { id: 'c2', label: 'Cedar Deny + Strands Twin', seconds: 6 },
  { id: 'c3', label: 'Dual-Custody p99 Cliff', seconds: 13 },
  { id: 'c4', label: 'L4 TCP Terminal + RST @ 0:00', seconds: 17 },
  { id: 'c5', label: 'Cedar What-If Regression Lab', seconds: 27 },
  { id: 'c6', label: 'Replay Diff + 1-Byte Tamper', seconds: 35 },
];

export function LandingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>(DEFAULT_CHAPTERS);
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    fetch('/assets/chapters.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data) && data.length > 0) setChapters(data as Chapter[]);
      })
      .catch(() => {});
  }, []);

  function jump(sec: number, idx: number) {
    setActiveIdx(idx);
    if (videoRef.current) {
      videoRef.current.currentTime = sec;
      void videoRef.current.play().catch(() => {});
    }
  }

  return (
    <div className="stack" style={{ gap: 18 }}>
      <section
        className="demo-hero"
        style={{
          padding: '28px 26px',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 14,
          marginBottom: 0,
        }}
      >
        <span className="pill pill-ice mono">
          AWS CEDAR WASM · TAILSCALE TSNET · STEP FUNCTIONS · STRANDS TWIN · 68/68 TESTS
        </span>
        <h1 style={{ margin: 0, fontSize: 30, lineHeight: 1.12, letterSpacing: '-0.03em', maxWidth: 880 }}>
          Cryptographic Holiday Code-Freeze &amp; <span style={{ color: 'var(--ice)' }}>Ephemeral Break-Glass</span> Plane
        </h1>
        <p style={{ margin: 0, fontSize: 14, color: '#cbd5e1', maxWidth: 840, lineHeight: 1.6 }}>
          Code and formal AWS Cedar policies decide actions. Autonomous AI agents investigate read-only.
          Peer-witnessed WireGuard &amp; L4 TCP tunnels physically sever with OS <span className="mono" style={{ color: '#fca5a5' }}>TCP RST</span> at{' '}
          <span className="mono" style={{ color: '#fca5a5' }}>00:00.000</span> — protecting engineers&apos; winter holidays while generating a tamper-proof Return-from-Vacation Replay Diff.
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-ice" onClick={() => onNavigate('/demo')}>
            <PlayCircle size={14} /> Launch Live Interactive Demo
          </button>
          <button className="btn btn-emerald" onClick={() => onNavigate('/')}>
            <Shield size={14} /> Open Command Plane
          </button>
          <button className="btn" onClick={() => onNavigate('/policies')}>
            Cedar What-If Lab <ArrowRight size={13} />
          </button>
        </div>
      </section>

      {/* Compressed Live Demo Video Cinema */}
      <section className="panel" style={{ borderColor: 'var(--border-ice)' }}>
        <div className="panel-header">
          <div className="panel-title">
            <Film size={14} color="#38bdf8" />
            Compressed Live Demo Walkthrough (1280×720 VP9 WebM · 3.09 MB · Unedited Real Execution)
          </div>
          <a className="btn btn-sm" href="/assets/frostlock-demo.webm" download>
            <Download size={12} /> Download Video (.webm)
          </a>
        </div>
        <div style={{ background: '#040608' }}>
          <video
            ref={videoRef}
            controls
            playsInline
            preload="metadata"
            poster="/assets/frostlock-poster.png"
            style={{ width: '100%', display: 'block', maxHeight: 580 }}
          >
            <source src="/assets/frostlock-demo.webm" type="video/webm" />
          </video>
        </div>
        <div className="panel-body" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {chapters.map((c, idx) => (
            <button
              key={c.id}
              className={`btn btn-sm mono ${activeIdx === idx ? 'btn-ice' : ''}`}
              onClick={() => jump(c.seconds, idx)}
            >
              0{idx + 1} · {c.label} ({c.seconds}s)
            </button>
          ))}
        </div>
      </section>

      {/* Proof Metrics */}
      <div className="kpi-strip" style={{ marginBottom: 0 }}>
        <div className="kpi-card">
          <span className="kpi-label">Verified Tests</span>
          <span className="kpi-value mono" style={{ color: 'var(--emerald)' }}>68 / 68</span>
          <span className="kpi-sub">Local + Linux Go -race CI</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Cedar Fuzz Proofs</span>
          <span className="kpi-value mono" style={{ color: 'var(--ice)' }}>600</span>
          <span className="kpi-sub">Randomized formal scenarios</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Socket Severance</span>
          <span className="kpi-value mono" style={{ color: 'var(--crimson)' }}>00:00.000</span>
          <span className="kpi-sub">Physical OS TCP RST</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Wildcard IAM</span>
          <span className="kpi-value mono" style={{ color: 'var(--amber)' }}>0</span>
          <span className="kpi-sub">13 CDK &amp; Lambda assertions</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">AWS Standby Cost</span>
          <span className="kpi-value mono">~$1.15/mo</span>
          <span className="kpi-sub">~$0.0014 / incident</span>
        </div>
      </div>

      {/* 6 Pillars */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))', gap: 12 }}>
        {[
          {
            tag: '01 · AWS CEDAR WASM',
            title: 'Fail-Closed Policy & What-If Diff Lab',
            body: 'Strict schema validation, 26 policy vectors, 600-trial property fuzzer, and live regression sandbox catching unsafe policy edits in ~220ms.',
          },
          {
            tag: '02 · GO TSNET + L4 TCP PROXY',
            title: 'Exact-ms Physical Socket Severance',
            body: 'Embedded Go Tailscale tsnet proxy (Linux CI -race verified) + live L4 raw TCP tunnels destroying sockets with TCP RST at 00:00.000.',
          },
          {
            tag: '03 · STRANDS AGENTS + TWIN',
            title: 'Read-Only Blast-Radius & Prompt Immunity',
            body: 'Python 3.12 dependency/CloudTrail/handoff twin with prompt-injection red-team suite proving untrusted text cannot coerce mutations.',
          },
          {
            tag: '04 · STEP FUNCTIONS SAGA',
            title: 'Dual-Custody & Holiday DND Protection',
            body: 'Canonical waitForTaskToken ASL enforcing Tier 0 auto-read, Tier 1 peer witness + consent phrase, and Tier 2 dual-witness SEV-1 DND breaks.',
          },
          {
            tag: '05 · MCP GUARDRAIL + CLI',
            title: 'AI Tool Gate & Offline Audit Verifier',
            body: 'Stdio JSON-RPC 2.0 MCP server blocking autonomous mutations, CI freeze-gate CLI (exit 2), and offline Ed25519 compliance bundle verification.',
          },
          {
            tag: '06 · AWS CDK V2',
            title: 'Cold-Start-Safe Cedar WASM Lambda Bundle',
            body: '10 arm64 Lambdas using real AWS SDK v3 + bundled Cedar WASM, KMS + PITR DynamoDB ledgers, AWS_IAM HTTP routes, and WebSocket API.',
          },
        ].map((p) => (
          <div key={p.tag} className="panel">
            <div className="panel-body stack" style={{ gap: 6 }}>
              <span className="mono" style={{ fontSize: 10, color: 'var(--ice)', fontWeight: 700, letterSpacing: '0.08em' }}>
                <CheckCircle2 size={11} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                {p.tag}
              </span>
              <div style={{ fontSize: 15, fontWeight: 700 }}>{p.title}</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>{p.body}</div>
            </div>
          </div>
        ))}
      </div>

      <section className="panel">
        <div className="panel-header">
          <div className="panel-title"><Terminal size={14} color="#38bdf8" /> Zero-Account Local Verification &amp; MCP CLI</div>
        </div>
        <div className="panel-body">
          <pre className="code-block" style={{ margin: 0 }}>{`npm run prove   # Runs all 66 local tests + 600 Cedar fuzz trials + self-contained CDK bundle + UI build
npm run local   # Launches live Control Plane, L4 TCP/HTTP proxy, isolated targets, and UI
npm run mcp     # Starts Cedar-enforced JSON-RPC 2.0 stdio MCP server for AI agents

# Gate CI/CD deploys during holiday freeze (exits 2 on DENY):
node cli/frostlock.mjs ci-gate --service checkout-ledger --action DeployRelease

# Verify exported Return-from-Vacation Compliance Bundle 100% offline:
node cli/frostlock.mjs verify-bundle frostlock-audit-bundle-maya.json`}</pre>
        </div>
      </section>
    </div>
  );
}
