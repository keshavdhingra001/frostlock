import { useEffect, useRef } from 'react';
import type { GlobeLevel } from './globeTypes';

interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  a: number;
}

/**
 * A snow globe: an SVG Hokkaido night scene (Mt. Yotei, pines, a ski cabin with a warm window)
 * under glass, with canvas snow. It only shakes when Maya is truly needed.
 */
export function SnowGlobe({ level, pulseKey, size = 250 }: { level: GlobeLevel; pulseKey: number; size?: number }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const levelRef = useRef(level);
  const burstRef = useRef(0);
  levelRef.current = level;

  useEffect(() => {
    burstRef.current = 1;
  }, [pulseKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    ctx.scale(dpr, dpr);
    const R = size / 2;
    const flakes: Flake[] = Array.from({ length: 140 }, () => ({
      x: Math.random() * size,
      y: Math.random() * size,
      r: 0.6 + Math.random() * 1.9,
      vy: 0.12 + Math.random() * 0.35,
      vx: 0,
      phase: Math.random() * Math.PI * 2,
      a: 0.45 + Math.random() * 0.55,
    }));
    let raf = 0;
    let t = 0;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const tick = () => {
      t += 1;
      const lvl = levelRef.current;
      const storm = lvl === 'needs-you' ? 2.6 : lvl === 'watching' ? 1.25 : 1;
      if (burstRef.current > 0) {
        for (const f of flakes) {
          f.vx += (Math.random() - 0.5) * 3.2 * burstRef.current;
          f.vy -= Math.random() * 2.2 * burstRef.current;
        }
        burstRef.current = 0;
      }
      if (lvl === 'needs-you' && t % 40 === 0) {
        for (const f of flakes) {
          f.vx += (Math.random() - 0.5) * 1.6;
          f.vy -= Math.random() * 0.9;
        }
      }
      ctx.clearRect(0, 0, size, size);
      for (const f of flakes) {
        f.phase += 0.012;
        f.vx *= 0.97;
        f.vy += ((0.22 + f.r * 0.16) * storm * 0.6 - f.vy) * 0.03;
        f.x += f.vx + Math.sin(f.phase) * 0.22 * storm;
        f.y += reduce ? f.vy * 0.3 : f.vy;
        const dx = f.x - R;
        const dy = f.y - R;
        if (f.y > size * 0.86 || dx * dx + dy * dy > (R - 4) * (R - 4)) {
          if (f.y > R) {
            f.y = Math.random() * size * 0.25 + size * 0.06;
            f.x = R + (Math.random() - 0.5) * size * 0.8;
            f.vx = 0;
          } else {
            f.x = R + (f.x - R) * 0.92;
            f.y = R + (f.y - R) * 0.92;
          }
        }
        ctx.beginPath();
        ctx.fillStyle = `rgba(255,255,255,${f.a})`;
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [size]);

  return (
    <div className={`snowglobe lvl-${level}`} style={{ width: size, ['--sg' as string]: `${size}px` }} aria-label={`Snow globe: ${level}`}>
      <div className="sg-shake">
        <div className="sg-sphere" style={{ width: size, height: size }}>
          <svg className="sg-scene" viewBox="0 0 200 200" width={size} height={size} aria-hidden>
            <defs>
              <radialGradient id="sgSky" cx="50%" cy="30%" r="75%">
                <stop offset="0%" stopColor="var(--sg-sky-1)" />
                <stop offset="70%" stopColor="var(--sg-sky-2)" />
                <stop offset="100%" stopColor="#05070c" />
              </radialGradient>
              <linearGradient id="sgAurora" x1="0" x2="1" y1="0" y2="0">
                <stop offset="0%" stopColor="rgba(242, 184, 75,0)" />
                <stop offset="40%" stopColor="var(--sg-aurora)" />
                <stop offset="100%" stopColor="rgba(169, 203, 219,0)" />
              </linearGradient>
              <linearGradient id="sgSnow" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="#f3f8ff" />
                <stop offset="100%" stopColor="#b9c9de" />
              </linearGradient>
              <radialGradient id="sgWindow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="var(--sg-window)" stopOpacity="0.95" />
                <stop offset="100%" stopColor="var(--sg-window)" stopOpacity="0" />
              </radialGradient>
            </defs>
            <rect width="200" height="200" fill="url(#sgSky)" />
            {/* stars */}
            {[
              [40, 40], [62, 28], [120, 22], [150, 46], [88, 52], [172, 70], [30, 74], [134, 64], [102, 34],
            ].map(([x, y], i) => (
              <circle key={i} cx={x} cy={y} r={i % 3 === 0 ? 0.9 : 0.6} fill="#fff" className="sg-star" style={{ animationDelay: `${i * 0.4}s` }} />
            ))}
            {/* aurora */}
            <path className="sg-aurora" d="M10 70 C 50 40, 90 80, 130 50 S 190 60, 200 40 L200 62 C 170 78, 150 70, 130 74 S 60 70, 10 92 Z" fill="url(#sgAurora)" />
            {/* Mt. Yotei */}
            <path d="M18 142 L74 86 Q 86 76 98 74 Q 110 76 122 86 L 186 142 Z" fill="#26344a" />
            <path d="M74 86 Q 86 76 98 74 Q 110 76 122 86 L 112 92 L 104 88 L 96 95 L 88 89 L 82 94 Z" fill="url(#sgSnow)" />
            <path d="M-4 150 L40 116 L70 140 L104 120 L150 146 L210 128 L210 200 L-4 200 Z" fill="#1a2536" />
            {/* snow ground */}
            <path d="M-4 156 Q 60 140 110 150 T 210 148 L 210 200 L -4 200 Z" fill="url(#sgSnow)" />
            {/* pines */}
            {[
              [30, 152, 1], [44, 156, 0.8], [150, 150, 1.1], [166, 154, 0.85], [138, 156, 0.7],
            ].map(([x, y, s], i) => (
              <g key={i} transform={`translate(${x} ${y}) scale(${s})`}>
                <path d="M0 -30 L9 -14 L5 -14 L12 -2 L-12 -2 L-5 -14 L-9 -14 Z" fill="#0f3d33" />
                <path d="M0 -30 L5 -21 L-5 -21 Z M-5 -14 L5 -14 L2 -11 L-2 -11 Z" fill="#f1eadb" opacity="0.85" />
                <rect x="-1.5" y="-2" width="3" height="4" fill="#3b2a20" />
              </g>
            ))}
            {/* ski cabin */}
            <g transform="translate(84 128)">
              <circle cx="16" cy="18" r="22" fill="url(#sgWindow)" className="sg-glow" />
              <rect x="0" y="10" width="32" height="20" fill="#5a3b28" />
              <path d="M-5 12 L16 -4 L37 12 Z" fill="#f1eadb" />
              <path d="M-2 12 L16 -1 L34 12 Z" fill="#3a2518" opacity="0.4" />
              <rect x="22" y="-4" width="5" height="10" fill="#4a3022" />
              <rect x="5" y="15" width="8" height="7" rx="1" fill="var(--sg-window)" className="sg-window" />
              <rect x="20" y="17" width="7" height="13" rx="1" fill="#2c1b12" />
              <circle cx="25" cy="24" r="0.7" fill="var(--sg-window)" />
              <path className="sg-smoke" d="M24 -6 q -3 -6 1 -11 q 4 -5 0 -11" stroke="rgba(241, 234, 219,0.35)" strokeWidth="2.2" fill="none" strokeLinecap="round" />
            </g>
          </svg>
          <canvas ref={canvasRef} className="sg-snow" style={{ width: size, height: size }} />
          <div className="sg-tint" />
          <div className="sg-glass" />
        </div>
        <div className="sg-base">
          <div className="sg-base-top" />
          <div className="sg-base-body">
            <span>NISEKO · HOKKAIDO</span>
          </div>
        </div>
      </div>
    </div>
  );
}
