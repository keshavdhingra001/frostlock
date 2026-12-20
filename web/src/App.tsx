import { useCallback, useEffect, useState } from 'react';
import { Activity, FileCode2, Film, GitBranch, History, PlayCircle, Shield } from 'lucide-react';
import { api } from './api';
import { CommandPlane } from './pages/CommandPlane';
import { DemoPage } from './pages/DemoPage';
import { LandingPage } from './pages/LandingPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { ReplayPage } from './pages/ReplayPage';
import { SagaPage } from './pages/SagaPage';
import type { ControlPlaneState, ProbeEvent, TerminalEvent } from './types';

const ROUTES = [
  { path: '/landing', label: 'Overview', icon: Film },
  { path: '/', label: 'Command Plane', icon: Activity },
  { path: '/demo', label: '90s Live Demo', icon: PlayCircle },
  { path: '/policies', label: 'Cedar Inspector', icon: FileCode2 },
  { path: '/saga', label: 'Dual-Custody Saga', icon: GitBranch },
  { path: '/replay', label: 'Replay Diff', icon: History },
];

export function App() {
  const [route, setRoute] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('replay') === 'nye-surge-2026') return '/demo';
    return window.location.pathname || '/';
  });
  const [autoReplayMode, setAutoReplayMode] = useState<boolean>(
    () => new URLSearchParams(window.location.search).get('replay') === 'nye-surge-2026',
  );
  const [state, setState] = useState<ControlPlaneState | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [wsConnected, setWsConnected] = useState(false);
  const [probeEvents, setProbeEvents] = useState<ProbeEvent[]>([]);
  const [terminalEvents, setTerminalEvents] = useState<TerminalEvent[]>([]);
  const [notice, setNotice] = useState<{ msg: string; tone: 'ice' | 'emerald' | 'crimson' | 'amber' } | null>(null);

  const navigate = useCallback((nextPath: string) => {
    window.history.pushState({}, '', nextPath);
    setRoute(nextPath);
  }, []);

  const pushNotice = useCallback((msg: string, tone: 'ice' | 'emerald' | 'crimson' | 'amber' = 'ice') => {
    setNotice({ msg, tone });
  }, []);

  const refresh = useCallback(() => {
    void api.getState().then(setState).catch(() => {});
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(window.location.pathname || '/');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    refresh();
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => {
        setWsConnected(false);
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      };
      ws.onerror = () => ws?.close();
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { event: string; data: any };
          if (msg.event === 'state_update') {
            setState(msg.data as ControlPlaneState);
          } else if (msg.event === 'probe_event') {
            setProbeEvents((prev) => [...prev.slice(-60), msg.data as ProbeEvent]);
          } else if (msg.event === 'terminal_event') {
            setTerminalEvents((prev) => [...prev.slice(-60), msg.data as TerminalEvent]);
          } else if (msg.event === 'lease_severed') {
            pushNotice(`Tunnel severed (${msg.data.reason}) for ${msg.data.serviceId}`, 'crimson');
          }
        } catch {
          // ignore malformed event
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [refresh, pushNotice]);

  // Smooth 50ms UI clock for millisecond lease countdown precision
  useEffect(() => {
    const hasActive = state?.leases.some((l) => l.status === 'ACTIVE');
    if (!hasActive) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 50);
    return () => window.clearInterval(id);
  }, [state?.leases]);

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(id);
  }, [notice]);

  return (
    <div className="shell">
      <header className="topbar">
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate('/');
          }}
        >
          <div className="brand-mark">
            <Shield size={16} />
          </div>
          <div className="brand-text">
            <span className="brand-name">FROSTLOCK</span>
            <span className="brand-sub">Break-Glass Control Plane</span>
          </div>
        </a>

        <nav className="nav" aria-label="Primary navigation">
          {ROUTES.map((r) => {
            const Icon = r.icon;
            return (
              <button
                key={r.path}
                className={`nav-btn ${route === r.path ? 'active' : ''}`}
                onClick={() => navigate(r.path)}
              >
                <Icon size={13} />
                {r.label}
              </button>
            );
          })}
        </nav>

        <div className="status-rail">
          <span className={`pill ${wsConnected ? 'pill-emerald' : 'pill-amber'} mono`}>
            <span className={`dot ${wsConnected ? 'dot-pulse' : ''}`} />
            {wsConnected ? 'WS LIVE' : 'SYNCING'}
          </span>
          <span className="pill pill-ice mono">
            {state?.mode ?? 'LOCAL_SIM'}
          </span>
        </div>
      </header>

      <main className="main">
        {notice && (
          <div
            className={`pill pill-${notice.tone} mono`}
            style={{
              position: 'fixed',
              bottom: 20,
              right: 22,
              zIndex: 60,
              maxWidth: 'min(620px, calc(100vw - 44px))',
              justifyContent: 'space-between',
              padding: '10px 14px',
              borderRadius: 9,
              fontSize: 12,
              whiteSpace: 'normal',
              backdropFilter: 'blur(12px)',
              boxShadow: '0 12px 32px rgba(0, 0, 0, 0.55)',
            }}
          >
            <span>{notice.msg}</span>
            <button
              style={{ background: 'transparent', border: 'none', color: 'inherit', fontWeight: 700, marginLeft: 10 }}
              onClick={() => setNotice(null)}
            >
              ×
            </button>
          </div>
        )}

        {!state ? (
          <div className="panel">
            <div className="panel-body mono" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Connecting to FROSTLOCK Control Plane (/api/state)…
            </div>
          </div>
        ) : route === '/landing' ? (
          <LandingPage onNavigate={navigate} />
        ) : route === '/demo' ? (
          <DemoPage
            state={state}
            nowMs={nowMs}
            probeEvents={probeEvents}
            terminalEvents={terminalEvents}
            autoReplay={autoReplayMode}
            onConsumeAutoReplay={() => setAutoReplayMode(false)}
            onRefresh={refresh}
            onNavigate={navigate}
            pushNotice={pushNotice}
          />
        ) : route === '/policies' ? (
          <PoliciesPage state={state} onRefresh={refresh} />
        ) : route === '/saga' ? (
          <SagaPage state={state} onRefresh={refresh} pushNotice={pushNotice} />
        ) : route === '/replay' ? (
          <ReplayPage state={state} pushNotice={pushNotice} />
        ) : (
          <CommandPlane
            state={state}
            nowMs={nowMs}
            probeEvents={probeEvents}
            terminalEvents={terminalEvents}
            onRefresh={refresh}
            onNavigate={navigate}
            pushNotice={pushNotice}
          />
        )}
      </main>
    </div>
  );
}
