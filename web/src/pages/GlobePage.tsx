import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Ban,
  BatteryFull,
  Bell,
  BellOff,
  CheckCircle2,
  Clapperboard,
  Ghost,
  Loader2,
  Lock,
  Mail,
  MapPin,
  Mic,
  Moon,
  Pause,
  Phone,
  Play,
  RotateCcw,
  ShieldCheck,
  Signal,
  Siren,
  Snowflake,
  Sparkles,
  Square,
  Users,
  Wifi,
} from 'lucide-react';
import '../styles/globe.css';
import { SnowGlobe } from '../components/globe/SnowGlobe';
import { ProofChips } from '../components/globe/ProofChips';
import { speakText, speechRecognitionSupported, startVoiceSession, type VoiceSession } from '../components/globe/voice';
import {
  ACTION_LABELS,
  sentenceCase,
  shortHash,
  type GlobeFeedItem,
  type GlobeHandoff,
  type GlobeLetter,
  type GlobeProof,
  type GlobeStatus,
} from '../components/globe/globeTypes';

type Tab = 'leave' | 'away' | 'back';

const SAMPLE_TRANSCRIPT =
  "Hi team, it's Maya. I'm off skiing in Hokkaido from December 22nd until January 5th. " +
  "While I'm away, checkout-ledger, cart-redis and payments-gateway stay frozen. " +
  "If promo traffic spikes Redis CPU, it's safe to shed promo-engine traffic, and the AI can read diagnostics on checkout anytime. " +
  'Never flush cart-redis — checkout uses it for idempotency locks. ' +
  "Don't deploy payments-gateway, and don't run schema migrations on the ledger. " +
  'Call Priya first, then Devon. ' +
  'Only wake me for a SEV-1 with two witnesses, like double charges or a settlement stall. Thanks, and happy holidays!';

const SCENARIOS = [
  {
    id: 'quiet-night' as const,
    icon: Moon,
    title: 'Quiet night',
    body: 'AI reads diagnostics with a read-only lease. Globe stays calm.',
    tone: 'ice',
  },
  {
    id: 'grinch-attack' as const,
    icon: Ghost,
    title: 'Grinch attack',
    body: 'Rogue deploy bot, a cache flush, a privilege grab. All blocked by Cedar.',
    tone: 'amber',
  },
  {
    id: 'sev1' as const,
    icon: Siren,
    title: 'Real SEV-1',
    body: 'Double charges. Two witnesses sign. The only thing that shakes the globe.',
    tone: 'crimson',
  },
];

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

// The story is pinned to Christmas Eve in Niseko: the lock screen keeps the story clock
// (Thu 24 Dec, starting 23:47 JST) and ticks forward from when the page opened.
const STORY_START_MS = Date.UTC(2026, 11, 24, 14, 47, 0); // 23:47 JST

function useHokkaidoClock() {
  const [openedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(id);
  }, []);
  const story = new Date(STORY_START_MS + (now - openedAt));
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' }).format(story);
  const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tokyo', weekday: 'long', month: 'long', day: 'numeric' }).format(story);
  return { time, date };
}

async function postJson<T>(path: string, body: unknown = {}): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

export function GlobePage(_props: { onNavigate?: (path: string) => void } = {}) {
  const [tab, setTab] = useState<Tab>(() => {
    const q = new URLSearchParams(window.location.search).get('screen');
    return q === 'away' || q === 'back' || q === 'leave' ? q : 'leave';
  });
  const [status, setStatus] = useState<GlobeStatus | null>(null);
  const [handoff, setHandoff] = useState<GlobeHandoff | null>(null);
  const [feed, setFeed] = useState<GlobeFeedItem[]>([]);
  const [pulseKey, setPulseKey] = useState(0);
  const [busyScenario, setBusyScenario] = useState<string | null>(null);
  const prevLevel = useRef<string | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const s = (await fetch('/api/globe/status').then((r) => r.json())) as GlobeStatus;
      setStatus(s);
      if (s.handoff) setHandoff((h) => h ?? s.handoff ?? null);
    } catch {
      /* server warming up */
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // Live updates over the control plane WebSocket.
  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: number | null = null;
    let refetch: number | null = null;
    let disposed = false;
    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onclose = () => {
        if (!disposed) timer = window.setTimeout(connect, 1500);
      };
      ws.onerror = () => ws?.close();
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { event: string; data: any };
          if (msg.event === 'globe_event') {
            const d = msg.data as { type: string; text?: string; proof?: GlobeProof; status?: GlobeStatus; scenario?: string };
            if (d.status) setStatus((prev) => ({ ...d.status!, live: prev?.live, handoff: prev?.handoff }));
            if (d.type === 'step' && d.text && d.proof) {
              const kind = d.status?.reasons.find((r) => r.proof.ledgerHash === d.proof!.ledgerHash)?.kind ?? 'other';
              setFeed((f) => [{ id: d.proof!.ledgerHash, text: d.text!, kind, proof: d.proof, atMs: Date.now() }, ...f].slice(0, 30));
            }
            if (d.type === 'scenario_done') setBusyScenario(null);
            if (d.type === 'reset') setFeed([]);
          } else if (msg.event === 'state_update') {
            if (refetch) window.clearTimeout(refetch);
            refetch = window.setTimeout(() => void refreshStatus(), 400);
          }
        } catch {
          /* ignore malformed event */
        }
      };
    };
    connect();
    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      if (refetch) window.clearTimeout(refetch);
      ws?.close();
    };
  }, [refreshStatus]);

  // The globe only shakes for a dual-witnessed SEV-1.
  useEffect(() => {
    const lvl = status?.level ?? null;
    if (lvl === 'needs-you' && prevLevel.current !== 'needs-you') {
      setTab('away');
      setPulseKey((k) => k + 1);
      navigator.vibrate?.([180, 80, 180]);
    }
    prevLevel.current = lvl;
  }, [status?.level]);

  // Before any live event arrives (e.g. after a reload), show the trip so far from the ledger.
  const shownFeed: GlobeFeedItem[] = useMemo(
    () =>
      feed.length > 0
        ? feed
        : (status?.reasons ?? []).map((r) => ({ id: r.proof.ledgerHash, text: r.text, kind: r.kind, proof: r.proof, atMs: 0 })),
    [feed, status?.reasons],
  );

  const runScenario = async (scenario: string) => {
    setBusyScenario(scenario);
    if (tab !== 'away') setTab('away');
    try {
      await postJson('/api/globe/simulate', { scenario });
    } catch {
      setBusyScenario(null);
    }
    window.setTimeout(() => setBusyScenario((s) => (s === scenario ? null : s)), 9000);
  };

  const resetTrip = async () => {
    const s = await postJson<GlobeStatus>('/api/globe/reset');
    setStatus((prev) => ({ ...s, live: prev?.live, handoff: prev?.handoff }));
    setFeed([]);
  };

  return (
    <div className="globe-page">
      <aside className="globe-story">
        <div className="gs-eyebrow">
          <span className="gs-sq" aria-hidden="true" /> Station 02 · The human side
        </div>
        <h1>Maya's phone</h1>
        <p className="gs-lede">
          Maya owns checkout. Over Christmas she is skiing in Hokkaido. Frostlock guards her services, and her phone shows a
          calm snow globe that <em>only shakes if something truly needs her.</em>
        </p>
        <ol className="gs-steps">
          {(
            [
              ['leave', 'Before I leave', 'A 20-second voice handoff becomes signed guardrails.'],
              ['away', "While I'm away", 'Cedar blocks the Grinch. Only a dual-witness SEV-1 breaks do-not-disturb.'],
              ['back', 'Welcome back', 'A letter read aloud. Every sentence links to a signed audit entry.'],
            ] as const
          ).map(([id, title, body], i) => (
            <li key={id} className={tab === id ? 'active' : ''}>
              <button onClick={() => setTab(id)}>
                <span className="gs-num">{i + 1}</span>
                <span>
                  <strong>{title}</strong>
                  <span>{body}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
        <div className="gs-rule">
          <ShieldCheck size={14} />
          <span>
            The globe can only shake when <b>two on-duty humans</b> sign a <b>SEV-1</b> and Cedar allows <code>BreakHolidayDnd</code>.
          </span>
        </div>
      </aside>

      <div className="phone-wrap">
        <Phone3 level={status?.level ?? 'calm'}>
          {tab === 'leave' && (
            <LeaveScreen
              handoff={handoff}
              onSaved={(h) => {
                setHandoff(h);
                void refreshStatus();
                setFeed([]);
              }}
              onLock={() => setTab('away')}
            />
          )}
          {tab === 'away' && <AwayScreen status={status} feed={shownFeed} pulseKey={pulseKey} onAck={async () => {
            const s = await postJson<GlobeStatus>('/api/globe/ack');
            setStatus((prev) => ({ ...s, live: prev?.live, handoff: prev?.handoff }));
          }} onShake={() => setPulseKey((k) => k + 1)} onHome={() => setTab('back')} />}
          {tab === 'back' && <BackScreen ownerName={status?.owner.name ?? 'Maya Lin'} />}
          <nav className="phone-tabs" aria-label="Phone screens">
            {(
              [
                ['leave', Mic, 'Before I leave'],
                ['away', Lock, "While I'm away"],
                ['back', Mail, 'Welcome back'],
              ] as const
            ).map(([id, Icon, label]) => (
              <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
                <Icon size={15} />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        </Phone3>
      </div>

      <aside className="director">
        <div className="dir-head">
          <Clapperboard size={14} />
          <span>Director</span>
          <span className={`dir-mode ${status?.live ? 'live' : ''}`}>{status?.live ? 'AWS live' : 'Local · deterministic'}</span>
        </div>
        <p className="dir-sub">Drive real events through Cedar and the signed ledger. The phone reacts live over WebSocket.</p>
        <div className="dir-buttons">
          {SCENARIOS.map((s) => {
            const Icon = s.icon;
            return (
              <button key={s.id} className={`dir-btn tone-${s.tone}`} disabled={busyScenario !== null} onClick={() => void runScenario(s.id)}>
                <span className="dir-icon">{busyScenario === s.id ? <Loader2 size={16} className="spin" /> : <Icon size={16} />}</span>
                <span className="dir-text">
                  <strong>{s.title}</strong>
                  <span>{s.body}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="dir-counts">
          <Count label="Auto-handled" value={status?.counts.autoHandled ?? 0} tone="ice" />
          <Count label="Blocked" value={status?.counts.blocked ?? 0} tone="amber" />
          <Count label="Approved" value={status?.counts.approved ?? 0} tone="emerald" />
          <Count label="DND breaks" value={status?.counts.dndBreaks ?? 0} tone="crimson" />
        </div>
        <div className="dir-feed-head">
          <span>Signed ledger feed</span>
          <button className="dir-reset" onClick={() => void resetTrip()} title="Start a fresh trip window">
            <RotateCcw size={11} /> New trip
          </button>
        </div>
        <ul className="dir-feed">
          {shownFeed.length === 0 && <li className="empty">Press a scenario. Each event appears here with its ledger hash.</li>}
          {shownFeed.map((f) => (
            <li key={f.id} className={`k-${f.kind}`}>
              <span className="dot" />
              <div>
                <div className="t">{sentenceCase(f.text)}</div>
                {f.proof && (
                  <div className="mono h">
                    #{f.proof.seq} · {f.proof.eventType.replace(/_/g, ' ').toLowerCase()} · {shortHash(f.proof.ledgerHash)}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
        <div className="dir-foot mono">
          {status ? (
            <>
              <span className={status.ledgerValid ? 'ok' : 'bad'}>{status.ledgerValid ? 'chain verified' : 'chain broken'}</span> · head{' '}
              {shortHash(status.headHash)}
            </>
          ) : (
            'connecting…'
          )}
        </div>
      </aside>
    </div>
  );
}

function Count({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className={`dir-count tone-${tone}`}>
      <span className="v">{value}</span>
      <span className="l">{label}</span>
    </div>
  );
}

function Phone3({ level, children }: { level: string; children: ReactNode }) {
  const { time } = useHokkaidoClock();
  return (
    <div className={`phone lvl-${level}`}>
      <div className="phone-btn b1" />
      <div className="phone-btn b2" />
      <div className="phone-btn b3" />
      <div className="phone-screen">
        <div className="phone-status">
          <span className="ps-time">{time}</span>
          <span className="ps-island" />
          <span className="ps-icons">
            {level === 'needs-you' ? <Bell size={11} /> : <BellOff size={11} />}
            <Signal size={11} />
            <Wifi size={11} />
            <BatteryFull size={14} />
          </span>
        </div>
        <div className="phone-body">{children}</div>
        <div className="phone-home" />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 1. Before I leave

function LeaveScreen({ handoff, onSaved, onLock }: { handoff: GlobeHandoff | null; onSaved: (h: GlobeHandoff) => void; onLock: () => void }) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [transcript, setTranscript] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ parser: string; transcriber: string; notes: string[] } | null>(null);
  const [editing, setEditing] = useState(false);
  const sessionRef = useRef<VoiceSession | null>(null);

  useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  useEffect(() => () => sessionRef.current?.cancel(), []);

  const save = async (text: string, audio?: { audioBase64?: string; mimeType?: string }) => {
    setSaving(true);
    setError(null);
    try {
      const out = await postJson<{ handoff: GlobeHandoff; parser: string; transcriber: string; notes: string[] }>('/api/globe/handoff', {
        transcript: text,
        ...(audio ?? {}),
      });
      setMeta({ parser: out.parser, transcriber: out.transcriber, notes: out.notes });
      onSaved(out.handoff);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const toggleRecord = async () => {
    setError(null);
    if (recording) {
      setRecording(false);
      const s = sessionRef.current;
      sessionRef.current = null;
      if (!s) return;
      const out = await s.stop();
      const text = out.transcript || transcript;
      setTranscript(text);
      if (text || out.audioBase64) await save(text, { audioBase64: out.audioBase64, mimeType: out.mimeType });
      return;
    }
    try {
      setTranscript('');
      setSeconds(0);
      sessionRef.current = await startVoiceSession((t) => setTranscript(t));
      setRecording(true);
    } catch {
      setError('Microphone unavailable here. Use the sample handoff instead.');
    }
  };

  if (handoff && !editing) {
    return (
      <div className="scr scr-leave">
        <div className="scr-title">
          <span className="eyebrow">Handoff saved</span>
          <h2>You're all set, {handoff.ownerName.split(' ')[0]}.</h2>
        </div>
        <div className="ho-trip">
          <div>
            <MapPin size={13} /> {handoff.location ?? 'Away'}
          </div>
          <div className="mono">
            {fmtDate(handoff.leaveStart)} → {fmtDate(handoff.leaveEnd)}
          </div>
          <div className={`ho-dnd ${handoff.dndMode}`}>
            <Moon size={12} /> {handoff.dndMode === 'SEV1_ONLY' ? 'Wake me only for a dual-witness SEV-1' : 'Strict do-not-disturb'}
          </div>
        </div>
        <div className="ho-card safe">
          <div className="ho-h">
            <CheckCircle2 size={13} /> Safe while I'm away
          </div>
          {handoff.safeActions.length === 0 && <div className="ho-empty">Nothing pre-approved.</div>}
          {handoff.safeActions.map((a) => (
            <div key={`${a.action}-${a.serviceId}`} className="ho-item">
              <span>{ACTION_LABELS[a.action] ?? a.action}</span>
              {a.serviceId && <code>{a.serviceId}</code>}
            </div>
          ))}
        </div>
        <div className="ho-card never">
          <div className="ho-h">
            <Ban size={13} /> Never touch
          </div>
          {handoff.doNotTouch.map((a) => (
            <div key={`${a.action}-${a.serviceId}`} className="ho-item">
              <span>{ACTION_LABELS[a.action] ?? a.action}</span>
              {a.serviceId && <code>{a.serviceId}</code>}
            </div>
          ))}
        </div>
        <div className="ho-card who">
          <div className="ho-h">
            <Users size={13} /> Call instead of me
          </div>
          <div className="ho-people">
            {handoff.escalationContacts.map((c, i) => (
              <span key={c.id} className="ho-person">
                <span className="av">{c.name.charAt(0)}</span>
                {c.name.split(' ')[0]}
                <small>{i === 0 ? '1st' : i === 1 ? '2nd' : `${i + 1}th`}</small>
              </span>
            ))}
          </div>
        </div>
        {handoff.injectionFlags.length > 0 && (
          <div className="ho-flag">
            <ShieldCheck size={12} /> {handoff.injectionFlags.length} unsafe instruction(s) neutralised
          </div>
        )}
        <div className="ho-proof mono">
          <ShieldCheck size={11} /> signed · {shortHash(handoff.ledgerHash)} · {meta?.parser ?? handoff.parser}
        </div>
        <div className="ho-actions">
          <button className="btn-soft" onClick={() => setEditing(true)}>
            Re-record
          </button>
          <button className="btn-primary" onClick={onLock}>
            <Lock size={13} /> Lock my phone
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="scr scr-leave">
      <div className="scr-title">
        <span className="eyebrow">Before I leave</span>
        <h2>Record your handoff</h2>
        <p>Twenty seconds. What's safe, what's not, and when to wake you.</p>
      </div>
      <div className="mic-zone">
        <button className={`mic ${recording ? 'rec' : ''}`} onClick={() => void toggleRecord()} disabled={saving} aria-label={recording ? 'Stop recording' : 'Start recording'}>
          <span className="mic-ring r1" />
          <span className="mic-ring r2" />
          <span className="mic-core">{saving ? <Loader2 size={30} className="spin" /> : recording ? <Square size={26} /> : <Mic size={34} />}</span>
        </button>
        <div className="mic-label mono">
          {saving ? 'Turning your words into guardrails…' : recording ? `0:${String(seconds).padStart(2, '0')} · tap to finish` : 'Tap to talk'}
        </div>
        {!speechRecognitionSupported() && !recording && <div className="mic-hint">Live captions need Chrome or Edge.</div>}
      </div>
      <textarea
        className="transcript"
        value={transcript}
        onChange={(e) => setTranscript(e.target.value)}
        placeholder="Your words appear here as you speak…"
        rows={5}
      />
      {error && <div className="scr-error">{error}</div>}
      <div className="ho-actions">
        <button
          className="btn-soft"
          disabled={saving || recording}
          onClick={() => {
            setTranscript(SAMPLE_TRANSCRIPT);
            void save(SAMPLE_TRANSCRIPT);
          }}
        >
          <Sparkles size={13} /> Use sample
        </button>
        <button className="btn-primary" disabled={saving || recording || !transcript.trim()} onClick={() => void save(transcript)}>
          Save handoff
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 2. While I'm away

function AwayScreen({
  status,
  feed,
  pulseKey,
  onAck,
  onShake,
  onHome,
}: {
  status: GlobeStatus | null;
  feed: GlobeFeedItem[];
  pulseKey: number;
  onAck: () => Promise<void>;
  onShake: () => void;
  onHome: () => void;
}) {
  const { time, date } = useHokkaidoClock();
  const [expanded, setExpanded] = useState(false);
  const level = status?.level ?? 'calm';
  const recent = useMemo(() => (level === 'needs-you' ? [] : feed.slice(0, 2)), [feed, level]);

  return (
    <div className={`scr scr-away lvl-${level}`}>
      <div className="lock-top">
        <Lock size={13} />
        <div className="lock-date">{date}</div>
        <div className="lock-time">{time}</div>
        <div className="lock-place">
          <MapPin size={10} /> Niseko, Hokkaido · −6°C · {status?.owner.dndMode === 'STRICT_DND' ? 'Do not disturb' : 'SEV-1 only'}
        </div>
      </div>
      <button className="globe-btn" onClick={onShake} aria-label="Shake the snow globe">
        <SnowGlobe level={level} pulseKey={pulseKey} size={226} />
      </button>
      <div className="notifs">
        <div className={`notif main lvl-${level}`} role="status" onClick={() => setExpanded((v) => !v)}>
          <div className="n-head">
            <span className="n-app">
              {level === 'needs-you' ? <Siren size={11} /> : <Snowflake size={11} />} FROSTLOCK
            </span>
            <span className="n-time">now</span>
          </div>
          <div className="n-title">{status?.headline ?? 'Your holiday is safe.'}</div>
          <div className="n-body">{status?.subline ?? 'All quiet. Nothing needs you.'}</div>
          {level === 'needs-you' && (
            <div className="n-actions">
              <button
                className="n-ack"
                onClick={(e) => {
                  e.stopPropagation();
                  void onAck();
                }}
              >
                <Phone size={12} /> I'm on it
              </button>
              <button
                className="n-later"
                onClick={(e) => {
                  e.stopPropagation();
                  setExpanded(true);
                }}
              >
                Why?
              </button>
            </div>
          )}
          {expanded && status && status.reasons.length > 0 && (
            <ul className="n-reasons">
              {status.reasons.slice(0, 5).map((r) => (
                <li key={r.proof.ledgerHash} className={`k-${r.kind}`}>
                  <span className="dot" />
                  <span>{sentenceCase(r.text)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {!expanded &&
          recent.map((f) => (
            <div key={f.id} className={`notif small k-${f.kind}`}>
              <span className="dot" />
              <span className="n-small-text">{sentenceCase(f.text)}</span>
            </div>
          ))}
      </div>
      <button className="lock-home" onClick={onHome}>
        I'm home · read my letter
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ 3. Welcome back

function BackScreen({ ownerName }: { ownerName: string }) {
  const [letter, setLetter] = useState<GlobeLetter | null>(null);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState<number | null>(null);
  const [voice, setVoice] = useState<string | null>(null);
  const cancelRef = useRef<{ cancelled: boolean }>({ cancelled: false });
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setLetter(await postJson<GlobeLetter>('/api/globe/letter'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      cancelRef.current.cancelled = true;
      window.speechSynthesis?.cancel();
      audioRef.current?.pause();
    };
  }, [load]);

  const stop = () => {
    cancelRef.current.cancelled = true;
    window.speechSynthesis?.cancel();
    audioRef.current?.pause();
    setPlaying(false);
    setCurrent(null);
  };

  const play = async () => {
    if (!letter) return;
    if (playing) return stop();
    const token = { cancelled: false };
    cancelRef.current = token;
    setPlaying(true);
    for (let i = 0; i < letter.paragraphs.length; i += 1) {
      if (token.cancelled) break;
      setCurrent(i);
      const used = await speakText(letter.paragraphs[i].text, token, (a) => (audioRef.current = a));
      setVoice(used === 'polly' ? 'Amazon Polly · neural' : 'Browser voice');
    }
    if (!token.cancelled) {
      setPlaying(false);
      setCurrent(null);
    }
  };

  useEffect(() => {
    if (current === null) return;
    document.querySelector(`.lp[data-i="${current}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [current]);

  const first = ownerName.split(' ')[0];
  return (
    <div className="scr scr-back">
      <div className="scr-title">
        <span className="eyebrow">Welcome back</span>
        <h2>While you were away, {first}</h2>
      </div>
      <div className="letter-bar">
        <button className={`play ${playing ? 'on' : ''}`} onClick={() => void play()} disabled={!letter}>
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <div className="letter-meta">
          <strong>{playing ? 'Reading to you…' : 'Read it to me'}</strong>
          <span>{voice ?? (letter?.mode.startsWith('amazon') ? 'Written by Amazon Bedrock · citations checked' : 'Written from your signed audit log')}</span>
        </div>
        <button className="refresh" onClick={() => void load()} title="Rewrite from the latest ledger" disabled={loading}>
          <RotateCcw size={13} className={loading ? 'spin' : ''} />
        </button>
      </div>
      <div className="letter">
        {loading && !letter && <div className="letter-loading">Writing your letter…</div>}
        {letter?.paragraphs.map((p, i) => (
          <div key={i} data-i={i} className={`lp ${current === i ? 'reading' : ''}`}>
            <p>{p.text}</p>
            <ProofChips proofs={p.proofs} />
          </div>
        ))}
        {letter && (
          <div className="letter-sign">
            <span>— Frostlock</span>
            <span className={`mono seal ${letter.integrity.valid ? 'ok' : 'bad'}`}>
              <ShieldCheck size={11} /> {letter.integrity.count} entries · {letter.integrity.valid ? 'verified' : 'BROKEN'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
