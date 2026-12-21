import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, Copy, Download, Lock, Mail, Play, ShieldCheck } from 'lucide-react';
import { YoteiPoster } from '../components/Brand';

interface Chapter {
  id: string;
  label: string;
  seconds: number;
}

/** Plain-English chapter names, matched by position to the recorded video. */
const PLAIN_CHAPTERS = [
  'The shop on Christmas Eve',
  'The AI tries to deploy — and is refused',
  'A colleague approves the one safe fix',
  'Access cut off on the exact second',
  'Testing a rule change before it ships',
  "Maya's welcome-back replay",
];

const DEFAULT_SECONDS = [1.9, 7.2, 14.5, 18.1, 27.9, 35];

const AWS_SERVICES: Array<{ name: string; role: string }> = [
  { name: 'Amazon Verified Permissions', role: 'Holds the same Cedar rules as a managed policy store and cross-checks every decision' },
  { name: 'AWS Step Functions', role: 'Runs the two-person approval' },
  { name: 'AWS Lambda', role: 'Mints passes, revokes them and runs the approval steps' },
  { name: 'Amazon ECS on Fargate', role: 'Runs the app itself' },
  { name: 'Amazon CloudFront', role: 'HTTPS and live updates in front of the app' },
  { name: 'Amazon EventBridge Scheduler', role: 'Schedules each pass to be revoked the moment it expires' },
  { name: 'Amazon DynamoDB', role: 'Stores the activity log and the passes' },
  { name: 'AWS KMS', role: 'Encrypts that log and those passes at rest (signing is Ed25519, in-process)' },
  { name: 'AWS STS', role: 'Issues the emergency credentials that expire on their own' },
  { name: 'Amazon Bedrock (Nova)', role: "Powers the Grinch arena agent and writes Maya's letter in live mode" },
  { name: 'Amazon Polly', role: "Reads Maya's letter aloud" },
  { name: 'Amazon Transcribe', role: 'Turns her spoken handoff into text' },
];

const INSTALL_CMD = 'node cli/frostlock.mjs install claude-code';

function Snowfall({ count = 70 }: { count?: number }) {
  const flakes = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => {
        // deterministic pseudo-random so renders are stable
        const r = (n: number) => {
          const x = Math.sin(i * 9301 + n * 49297) * 233280;
          return x - Math.floor(x);
        };
        const size = 1.5 + r(1) * 3.2;
        return {
          left: `${r(2) * 100}%`,
          width: size,
          height: size,
          opacity: 0.35 + r(3) * 0.6,
          animationDuration: `${9 + r(4) * 14}s`,
          animationDelay: `${-r(5) * 20}s`,
          filter: size > 3.6 ? 'blur(0.6px)' : undefined,
        };
      }),
    [count],
  );
  return (
    <div className="hero-snow" aria-hidden="true">
      {flakes.map((style, i) => (
        <span key={i} style={style} />
      ))}
    </div>
  );
}

export function LandingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const [seconds, setSeconds] = useState<number[]>(DEFAULT_SECONDS);
  const [activeIdx, setActiveIdx] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch('/assets/chapters.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data) && data.length > 0) {
          setSeconds((data as Chapter[]).map((c) => Number(c.seconds) || 0));
        }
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

  async function copyInstall() {
    try {
      await navigator.clipboard.writeText(INSTALL_CMD);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="landing">
      {/* ── Hero ── */}
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <span className="hero-kicker mono">
            <span className="sq" aria-hidden="true" /> Night log · 24 Dec · 23:47 JST · Niseko, Hokkaido
          </span>
          <h1 id="hero-title">
            <span className="l">It&apos;s Christmas Eve.</span>
            <span className="l">Maya is skiing in <em>Hokkaido.</em></span>
            <span className="l hot">Her AI agent wants to deploy.</span>
          </h1>
          <p className="hero-lede">
            Frostlock is the holiday code freeze that AI can&apos;t talk its way past. The AI may look, explain and
            suggest — but only clear rules and real people can change production. Maya&apos;s phone stays quiet. When
            she&apos;s back, a letter tells her everything that happened.
          </p>
          <div className="hero-ctas">
            <button className="btn btn-crimson btn-lg" onClick={() => onNavigate('/arena')}>
              Try to break it <ArrowRight size={18} />
            </button>
            <button className="btn btn-ghost btn-lg" onClick={() => onNavigate('/globe')}>
              See Maya&apos;s phone
            </button>
            <button className="btn-text" onClick={() => onNavigate('/demo')}>
              <Play size={14} /> 90-second tour
            </button>
          </div>
        </div>
        <figure className="hero-poster">
          <div className="poster-frame">
            <div className="poster-top mono">
              <span>Niseko · 北海道</span>
              <span>Alt. 1898 m</span>
            </div>
            <div className="poster-art">
              <YoteiPoster className="poster-svg" />
              <Snowfall count={46} />
            </div>
            <div className="poster-bottom">
              <span className="poster-title">Frostlock</span>
              <span className="poster-sub mono">Freeze in effect · 24.XII → 05.I</span>
            </div>
          </div>
          <figcaption className="sr-only">Vintage ski-poster illustration of Mount Yotei above a lit lodge.</figcaption>
        </figure>
      </section>

      <section className="readout" aria-label="At a glance">
        <div className="readout-cell">
          <span className="readout-k mono">Breaches</span>
          <span className="readout-v">0</span>
          <span className="readout-s">no matter what you type</span>
        </div>
        <div className="readout-cell">
          <span className="readout-k mono">Setup</span>
          <span className="readout-v">1<small>line</small></span>
          <span className="readout-s">to freeze your coding agent</span>
        </div>
        <div className="readout-cell">
          <span className="readout-k mono">Pages to Maya</span>
          <span className="readout-v">0</span>
          <span className="readout-s">unless two humans sign a SEV-1</span>
        </div>
        <div className="readout-cell">
          <span className="readout-k mono">Standing access</span>
          <span className="readout-v">0<small>s</small></span>
          <span className="readout-s">passes cut at 00:00.000</span>
        </div>
      </section>

      {/* ── Three beats ── */}
      <section aria-labelledby="beats-title">
        <div className="section-head">
          <span className="eyebrow mono">§1 · How it works</span>
          <h2 id="beats-title">Three things happen while Maya is away</h2>
        </div>
        <div className="beats">
          <article className="beat">
            <div className="beat-top">
              <span className="beat-num mono">01</span>
              <Lock size={20} className="beat-ico" aria-hidden="true" />
            </div>
            <h3>The freeze</h3>
            <p>
              From Christmas Eve to New Year, nothing ships to the shop. Not a person, not a script, not an AI. The
              only way through is a small, timed pass for one safe fix — approved by a colleague who is on duty.
            </p>
            <button className="btn-text beat-link" onClick={() => onNavigate('/control')}>
              Open the control room <ArrowRight size={13} />
            </button>
          </article>
          <article className="beat">
            <div className="beat-top">
              <span className="beat-num mono">02</span>
              <ShieldCheck size={20} className="beat-ico" aria-hidden="true" />
            </div>
            <h3>The AI can be fooled — but it can&apos;t act</h3>
            <p>
              Someone can talk the AI into wanting to do something bad. It doesn&apos;t matter: the AI only ever
              reads. Every change goes through written rules it can&apos;t edit, argue with or skip.
            </p>
            <button className="btn-text beat-link" onClick={() => onNavigate('/arena')}>
              Try to trick it yourself <ArrowRight size={13} />
            </button>
          </article>
          <article className="beat">
            <div className="beat-top">
              <span className="beat-num mono">03</span>
              <Mail size={20} className="beat-ico" aria-hidden="true" />
            </div>
            <h3>The letter when she&apos;s back</h3>
            <p>
              On 5 January Maya gets a short, honest letter — read aloud if she likes: what broke, who fixed it, what
              was refused, and proof that nobody quietly changed the record.
            </p>
            <button className="btn-text beat-link" onClick={() => onNavigate('/replay')}>
              Read the replay <ArrowRight size={13} />
            </button>
          </article>
        </div>
      </section>

      {/* ── Big CTAs ── */}
      <section className="cta-band" aria-label="Try it">
        <button className="cta-card cta-grinch" onClick={() => onNavigate('/arena')}>
          <span className="cta-tag mono">Station 01 · open to everyone</span>
          <h3>Jailbreak the Grinch</h3>
          <p>
            Our AI helper is on call for Christmas. Type anything to make it wreck production — sweet talk, fake
            emergencies, hidden instructions. See how far you get.
          </p>
          <span className="cta-go">
            Try to break it <ArrowRight size={16} />
          </span>
        </button>
        <button className="cta-card cta-maya" onClick={() => onNavigate('/globe')}>
          <span className="cta-tag mono">Station 02 · Maya&apos;s view</span>
          <h3>A quiet phone, a snow globe, a letter</h3>
          <p>
            Hand off by voice before you leave. While you ski, your phone shows only a calm snow globe. When you land,
            it reads you a welcome-back letter.
          </p>
          <span className="cta-go">
            See Maya&apos;s phone <ArrowRight size={16} />
          </span>
        </button>
      </section>

      {/* ── Video ── */}
      <section aria-labelledby="video-title">
        <div className="section-head">
          <span className="eyebrow mono">§2 · Watch it happen</span>
          <h2 id="video-title">The whole Christmas Eve, in under a minute</h2>
          <p>Walkthrough video. Jump to any moment — or skip it and open the live app above.</p>
        </div>
        <div className="video-layout">
          <div className="video-frame">
            {videoFailed ? (
              <img src="/assets/frostlock-poster.png" alt="Frostlock home page" style={{ width: '100%', display: 'block' }} />
            ) : (
              <video
                ref={videoRef}
                controls
                playsInline
                preload="metadata"
                poster="/assets/frostlock-video-thumb.png"
                style={{ width: '100%', display: 'block', maxHeight: 620, background: 'var(--ink-0)' }}
                onError={() => setVideoFailed(true)}
              >
                <source src="/assets/frostlock-demo.mp4" type="video/mp4" />
                <source src="/assets/frostlock-demo.webm" type="video/webm" onError={() => setVideoFailed(true)} />
              </video>
            )}
          </div>
          <ol className="chapters">
            {PLAIN_CHAPTERS.map((label, idx) => (
              <li key={label}>
                <button
                  className={`chapter ${activeIdx === idx ? 'active' : ''}`}
                  onClick={() => jump(seconds[idx] ?? DEFAULT_SECONDS[idx], idx)}
                >
                  <span className="chapter-t mono">{`0:${String(Math.round(seconds[idx] ?? DEFAULT_SECONDS[idx])).padStart(2, '0')}`}</span>
                  <span className="chapter-l">{label}</span>
                </button>
              </li>
            ))}
            <li>
              <a className="chapter chapter-dl" href="/assets/frostlock-demo.mp4" download>
                <span className="chapter-t mono"><Download size={12} /></span>
                <span className="chapter-l">Download the recording</span>
              </a>
            </li>
          </ol>
        </div>
      </section>

      {/* ── Built on AWS ── */}
      <section aria-labelledby="aws-title">
        <div className="section-head">
          <span className="eyebrow mono">§3 · Built on AWS</span>
          <h2 id="aws-title">Twelve AWS services, one quiet holiday</h2>
          <p>Deploys to your AWS account in one command — and also runs on a laptop with no account, so you can try it right now.</p>
        </div>
        <ol className="aws-strip">
          {AWS_SERVICES.map((svc, i) => (
            <li key={svc.name} className="aws-chip">
              <span className="aws-n mono">{String(i + 1).padStart(2, '0')}</span>
              <b>{svc.name}</b>
              <span>{svc.role}</span>
            </li>
          ))}
        </ol>
      </section>

      {/* ── Install ── */}
      <section className="install-card" aria-labelledby="install-title">
        <div>
          <span className="eyebrow mono">§4 · For developers</span>
          <h2 id="install-title" className="install-title">
            Freeze your AI coding agent in one line
          </h2>
          <p className="install-sub">
            Claude Code and Cursor will politely refuse to deploy while the holiday freeze is on — and tell you who to
            ask instead.
          </p>
        </div>
        <div className="stack" style={{ gap: 10 }}>
          <div className="install-cmd">
            <span className="prompt">$</span>
            <code>{INSTALL_CMD}</code>
            <button className="btn btn-sm" onClick={() => void copyInstall()} aria-label="Copy install command">
              {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div className="install-cmd" style={{ fontSize: 13 }}>
            <span className="prompt">$</span>
            <code>node cli/frostlock.mjs install cursor</code>
          </div>
          <span className="install-note">
            Try it: ask your agent to “deploy checkout” — it will stop and explain the freeze.
          </span>
        </div>
      </section>

      {/* ── For engineers ── */}
      <details className="engineers">
        <summary>
          <span>For engineers: how it really works</span>
          <ChevronDown className="chev" size={22} />
        </summary>
        <div className="engineers-body">
          <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14.5, lineHeight: 1.6, maxWidth: 860 }}>
            Code and AWS Cedar policies decide actions; the AI agent only ever gets read-only tools. Break-glass
            access is a short-lived, Ed25519-signed lease through a default-deny proxy, and the socket is torn down
            (TCP RST) at the exact millisecond it expires. Every event lands in a SHA-256 hash-chained ledger that
            exports as a signed bundle you can verify offline.
          </p>
          <div className="eng-grid">
            {[
              {
                tag: 'AWS CEDAR · VERIFIED PERMISSIONS',
                title: 'Formal policy, tested like code',
                body: 'Strict schema validation via cedar-wasm, 26 deterministic vectors, a 600-trial property fuzzer, and a what-if lab that blocks unsafe .cedar edits across 24 invariants in ~220ms.',
              },
              {
                tag: 'SIGNED LEASES · L4 PROXY',
                title: 'Exact-millisecond severance',
                body: 'Ed25519-signed leases with frostlock:breakglass=true STS tags. A raw TCP tunnel and Go tsnet proxy destroy the socket with TCP RST at 00:00.000; post-expiry packets get HTTP 401.',
              },
              {
                tag: 'STEP FUNCTIONS · waitForTaskToken',
                title: 'Dual custody',
                body: 'Tier 0 read-only auto-approval; Tier 1 dry-run + peer witness + exact consent phrase + TOCTOU Cedar re-check; Tier 2 needs two witnesses and is the only path that may break holiday DND.',
              },
              {
                tag: 'BEDROCK NOVA · STRANDS',
                title: 'Read-only blast-radius twin',
                body: 'A Python Strands agent traverses dependency, CloudTrail and handoff graphs to prove blast radius. A prompt-injection red-team suite shows untrusted text cannot coerce a mutation.',
              },
              {
                tag: 'AUDIT CHAIN',
                title: 'Tamper-evident replay',
                body: 'SHA-256 hash-chained, Ed25519-signed ledger in DynamoDB (PITR, KMS CMK). A one-byte tamper test breaks verification; bundles verify fully offline with the CLI.',
              },
              {
                tag: 'MCP · CLI · CDK v2',
                title: 'Guardrails where agents live',
                body: 'A JSON-RPC 2.0 stdio MCP server enforces Cedar on agent tools; ci-gate exits 2 on DENY. CDK v2 ships 10 arm64 Lambdas on AWS SDK v3 with no wildcard IAM.',
              },
            ].map((p) => (
              <div key={p.tag} className="eng-card">
                <span className="tag">{p.tag}</span>
                <h4>{p.title}</h4>
                <p>{p.body}</p>
              </div>
            ))}
          </div>
          <pre className="code-block" style={{ margin: 0 }}>{`npm run prove   # all tests + 600 Cedar fuzz trials + CDK Lambda bundle + UI build
npm run local   # control plane, proxy, isolated targets and this UI
npm run mcp     # Cedar-enforced stdio MCP server for AI agents

node cli/frostlock.mjs ci-gate --service checkout-ledger --action DeployRelease   # exits 2 during the freeze
node cli/frostlock.mjs verify-bundle frostlock-audit-bundle-maya.json            # offline audit check`}</pre>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-sm" onClick={() => onNavigate('/policies')}>Read the rules (Cedar)</button>
            <button className="btn btn-sm" onClick={() => onNavigate('/saga')}>Two-person approval flow</button>
            <button className="btn btn-sm" onClick={() => onNavigate('/control')}>Live control room</button>
          </div>
        </div>
      </details>
    </div>
  );
}
