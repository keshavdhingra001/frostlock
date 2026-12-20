import { serviceName as humanServiceName } from '../humanize';
import type { ProbeEvent } from '../types';

interface Props {
  events: ProbeEvent[];
  activeServiceId?: string;
}

/**
 * Flight-recorder style live SVG oscilloscope tracking real TCP telemetry frames
 * flowing through the break-glass proxy and flatlining with a crimson blade on severance.
 */
export function SocketOscilloscope({ events, activeServiceId }: Props) {
  const forService = activeServiceId ? events.filter((e) => e.serviceId === activeServiceId) : events;
  // Only trace the newest pass: when a new lease starts, the old one's SEVERED frames drop off.
  const latestLeaseId = forService[forService.length - 1]?.leaseId;
  const filtered = latestLeaseId ? forService.filter((e) => e.leaseId === latestLeaseId) : forService;
  const recent = filtered.slice(-28);
  const w = 520;
  const h = 112;
  const padX = 14;
  const padY = 16;

  const points: Array<{ x: number; y: number; severed: boolean; latency: number }> = recent.map((ev, idx) => {
    const x = padX + (recent.length <= 1 ? 0 : (idx / Math.max(27, recent.length - 1)) * (w - padX * 2));
    if (ev.phase === 'SEVERED' || ev.phase === 'ERROR') {
      return { x, y: h - padY, severed: true, latency: 0 };
    }
    const latency = Number(ev.frame?.latencyP99Ms ?? 60);
    const norm = Math.min(1, Math.max(0.08, Math.log10(Math.max(10, latency)) / 3.4));
    const y = h - padY - norm * (h - padY * 2);
    return { x, y, severed: false, latency };
  });

  const severIdx = points.findIndex((p) => p.severed);
  const lastPoint = points[points.length - 1];
  const isSevered = recent.some((e) => e.phase === 'SEVERED') && lastPoint?.severed;

  const polyline = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  return (
    <div
      style={{
        background: '#070c16',
        border: `1px solid ${isSevered ? 'rgba(255, 90, 54,0.45)' : 'var(--border-hairline)'}`,
        borderRadius: 4,
        padding: '8px 10px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', letterSpacing: '0.07em' }}>
          LIVE CONNECTION · {activeServiceId ? humanServiceName(activeServiceId).toUpperCase() : 'ALL PASSES'}
        </span>
        <span className={`pill ${isSevered ? 'pill-crimson' : recent.length > 0 ? 'pill-emerald' : 'pill-muted'} mono`} style={{ padding: '2px 8px', fontSize: 9.5 }}>
          {isSevered ? 'CUT OFF' : recent.length > 0 ? `LIVE · ${recent.length} messages` : 'NOTHING CONNECTED'}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 96, display: 'block' }}>
        <defs>
          <linearGradient id="osc-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={isSevered ? '#ff5a36' : '#f2b84b'} stopOpacity="0.14" />
            <stop offset="100%" stopColor={isSevered ? '#ff5a36' : '#f2b84b'} stopOpacity="0.14" />
          </linearGradient>
        </defs>
        {/* Horizontal graticule */}
        {[24, 56, 88].map((gy) => (
          <line key={gy} x1={padX} y1={gy} x2={w - padX} y2={gy} stroke="rgba(241, 234, 219,0.09)" strokeDasharray="3 4" />
        ))}

        {points.length === 0 ? (
          <>
            <line x1={padX} y1={h - padY} x2={w - padX} y2={h - padY} stroke="rgba(241, 234, 219,0.28)" strokeWidth="1.4" />
            <text x={w / 2} y={h / 2} textAnchor="middle" fill="#8d8878" fontSize="10.5" fontFamily="var(--font-mono)">
              No pass is open, so nothing can get through
            </text>
          </>
        ) : (
          <>
            {points.length > 1 && (
              <polygon
                points={`${points[0].x},${h - padY} ${polyline} ${points[points.length - 1].x},${h - padY}`}
                fill="url(#osc-fill)"
              />
            )}
            <polyline
              fill="none"
              stroke={isSevered ? '#ff5a36' : '#f2b84b'}
              strokeWidth="2"
              strokeLinejoin="round"
              points={polyline}
            />
            {points.map((p, i) => (
              <circle
                key={i}
                cx={p.x}
                cy={p.y}
                r={p.severed ? 3.8 : 2.3}
                fill={p.severed ? '#ff5a36' : '#f2b84b'}
              />
            ))}
            {severIdx >= 0 && (
              <g>
                <line
                  x1={points[severIdx].x}
                  y1={6}
                  x2={points[severIdx].x}
                  y2={h - 6}
                  stroke="#ff5a36"
                  strokeWidth="1.6"
                  strokeDasharray="4 3"
                />
                <text
                  x={Math.min(w - 132, points[severIdx].x + 6)}
                  y={16}
                  fill="#ff8a6e"
                  fontSize="9.5"
                  fontWeight="700"
                  fontFamily="var(--font-mono)"
                >
                  CUT OFF · 00:00.000
                </text>
              </g>
            )}
          </>
        )}
      </svg>
    </div>
  );
}
