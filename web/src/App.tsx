import { useCallback, useEffect, useState } from 'react';
import { Menu, Snowflake, X } from 'lucide-react';
import { BrandMark } from './components/Brand';
import { api } from './api';
import { ArenaPage } from './pages/ArenaPage';
import { CommandPlane } from './pages/CommandPlane';
import { GlobePage } from './pages/GlobePage';
import { DemoPage } from './pages/DemoPage';
import { LandingPage } from './pages/LandingPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { ReplayPage } from './pages/ReplayPage';
import { SagaPage } from './pages/SagaPage';
import type { ControlPlaneState, ProbeEvent, TerminalEvent } from './types';

const ROUTES = [
  { path: '/', label: 'Home', short: 'Home', hot: false },
  { path: '/arena', label: 'Jailbreak the Grinch', short: 'Grinch', hot: true },
  { path: '/globe', label: "Maya's phone", short: "Maya's phone", hot: true },
  { path: '/control', label: 'Control room', short: 'Control', hot: false },
  { path: '/policies', label: 'Rules', short: 'Rules', hot: false },
  { path: '/saga', label: 'Approvals', short: 'Approvals', hot: false },
  { path: '/replay', label: 'Replay', short: 'Replay', hot: false },
  { path: '/demo', label: '90-second tour', short: 'Tour', hot: false },
];

const KNOWN = new Set(['/', '/landing', '/arena', '/globe', '/control', '/policies', '/saga', '/replay', '/demo']);
const ALIASES: Record<string, string> = {
  '/landing': '/',
  '/command': '/control',
  '/command-plane': '/control',
  '/cedar': '/policies',
  '/rules': '/policies',
  '/approvals': '/saga',
  '/tour': '/demo',
};

function normalize(path: string): string {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (ALIASES[clean]) return ALIASES[clean];
  return KNOWN.has(clean) ? clean : '/';
}

export function App() {
  const [route, setRoute] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('replay') === 'nye-surge-2026') return '/demo';
    return normalize(window.location.pathname || '/');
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

  const [menuOpen, setMenuOpen] = useState(false);

  const navigate = useCallback((nextPath: string) => {
    setMenuOpen(false);
    window.history.pushState({}, '', nextPath);
    setRoute(normalize(nextPath.split('?')[0]));
    window.scrollTo({ top: 0 });
  }, []);

  const pushNotice = useCallback((msg: string, tone: 'ice' | 'emerald' | 'crimson' | 'amber' = 'ice') => {
    setNotice({ msg, tone });
  }, []);

  const refresh = useCallback(() => {
    void api.getState().then(setState).catch(() => {});
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(normalize(window.location.pathname || '/'));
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
            pushNotice(`Access to ${msg.data.serviceId} was cut off (${msg.data.reason})`, 'crimson');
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

  const activeNav = route === '/landing' ? '/' : route;

  return (
    <div className="shell">
      <a className="skip-link" href="#main">Skip to content</a>
      <header className={`topbar ${menuOpen ? 'menu-open' : ''}`}>
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate('/');
          }}
        >
          <BrandMark size={30} />
          <span className="brand-text">
            <span className="brand-name">Frostlock</span>
            <span className="brand-sub">Holiday freeze station · Niseko</span>
          </span>
        </a>

        <button
          className="nav-toggle"
          aria-expanded={menuOpen}
          aria-controls="primary-nav"
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          onClick={() => setMenuOpen((v) => !v)}
        >
          {menuOpen ? <X size={18} /> : <Menu size={18} />}
          <span>Menu</span>
        </button>

        <nav className="nav" id="primary-nav" aria-label="Primary navigation">
          {ROUTES.map((r, i) => {
            const active = activeNav === r.path;
            return (
              <button
                key={r.path}
                className={`nav-btn ${active ? 'active' : ''} ${r.hot ? 'nav-hot' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate(r.path)}
                title={r.label}
              >
                <span className="nav-num mono" aria-hidden="true">{String(i).padStart(2, '0')}</span>
                <span className="nav-label-long">{r.label}</span>
                <span className="nav-label-short">{r.short}</span>
              </button>
            );
          })}
        </nav>

        <div className="status-rail">
          <span
            className={`station-status ${wsConnected ? 'is-live' : 'is-wait'}`}
            title={wsConnected ? `Live connection to the control room (${state?.mode ?? 'LOCAL_SIM'})` : 'Reconnecting…'}
          >
            <span className={`dot ${wsConnected ? 'dot-pulse' : ''}`} />
            {wsConnected ? (state?.freezeWindow.active ? 'Freeze on · live' : 'Live') : 'Connecting…'}
          </span>
        </div>
      </header>

      <main className="main" id="main">
        {notice && (
          <div className={`toast toast-${notice.tone}`} role="status" aria-live="polite">
            <span>{notice.msg}</span>
            <button className="toast-close" aria-label="Dismiss" onClick={() => setNotice(null)}>
              ×
            </button>
          </div>
        )}

        {route === '/' ? (
          <LandingPage onNavigate={navigate} />
        ) : route === '/arena' ? (
          <ArenaPage onNavigate={navigate} />
        ) : route === '/globe' ? (
          <GlobePage onNavigate={navigate} />
        ) : !state ? (
          <div className="panel">
            <div className="loading-card">
              <Snowflake className="spinner-flake" size={32} />
              <div className="loading-title">Warming up the control room…</div>
              <div style={{ fontSize: 13 }}>Connecting to the Frostlock server. This usually takes a second.</div>
            </div>
          </div>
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

      <footer className="footer">
        <div className="footer-inner">
          <span className="footer-brand">
            <BrandMark size={20} /> Frostlock
          </span>
          <span className="footer-line">Holiday freeze station · 24.XII → 05.I · so nobody gets paged on Christmas Eve.</span>
          <span className="footer-meta mono">Built on AWS · WeMakeDevs × AWS Winter Hacks</span>
        </div>
      </footer>
    </div>
  );
}
