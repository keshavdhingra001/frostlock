/** Rescue-station enamel badge: Mount Yotei on signal orange. */
export function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="brand-mark">
      <rect width="64" height="64" rx="5" fill="var(--rescue)" />
      <path d="M6 50 L24 26 Q30 19 32 19 Q34 19 40 26 L58 50 Z" fill="var(--paper)" />
      <path d="M24 26 Q30 19 32 19 Q34 19 40 26 L36.5 29 L33.5 26.5 L30.5 30 L27.5 27.5 Z" fill="var(--ink-1)" />
      <rect x="6" y="50" width="52" height="4" fill="var(--ink-1)" />
    </svg>
  );
}

/**
 * Poster illustration: Mount Yotei over Niseko at 23:47 on Christmas Eve.
 * Pure flat layered shapes — no gradients — in the style of a 1960s ski-resort poster.
 */
export function YoteiPoster({ className, lit = true }: { className?: string; lit?: boolean }) {
  return (
    <svg className={className} viewBox="0 0 600 760" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Poster: Mount Yotei at night over a lit ski lodge in Niseko">
      {/* sky bands */}
      <rect width="600" height="760" fill="#0e1830" />
      <rect y="250" width="600" height="510" fill="#14223f" />
      <rect y="330" width="600" height="430" fill="#1b2c4e" />
      {/* moon */}
      <circle cx="452" cy="150" r="54" fill="#f1eadb" />
      <circle cx="436" cy="138" r="7" fill="#e4dac5" />
      <circle cx="470" cy="170" r="10" fill="#e4dac5" />
      {/* stars */}
      {[[60, 70], [118, 150], [200, 60], [262, 120], [330, 48], [540, 260], [90, 240], [560, 70], [380, 210], [30, 170]].map(([x, y], i) => (
        <rect key={i} x={x} y={y} width={i % 3 ? 2 : 3} height={i % 3 ? 2 : 3} fill="#f1eadb" opacity={i % 2 ? 0.55 : 0.9} />
      ))}
      {/* far ridge */}
      <path d="M0 430 L70 392 L130 410 L210 370 L260 386 L600 380 L600 520 L0 520 Z" fill="#24365e" />
      {/* Mount Yotei */}
      <path d="M40 520 L236 304 Q286 254 300 252 Q314 254 364 304 L560 520 Z" fill="#33497a" />
      <path d="M300 252 Q314 254 364 304 L560 520 L300 520 Z" fill="#2a3d68" />
      {/* snowcap */}
      <path d="M236 304 Q286 254 300 252 Q314 254 364 304 L346 322 L330 306 L318 330 L300 312 L284 334 L270 310 L254 326 Z" fill="#f1eadb" />
      <path d="M300 252 Q314 254 364 304 L346 322 L330 306 L318 330 L300 312 Z" fill="#d9cfba" />
      {/* snow streaks */}
      <path d="M254 326 L238 352 L262 336 Z M284 334 L280 360 L292 340 Z M318 330 L326 356 L334 334 Z M346 322 L370 344 L352 318 Z" fill="#f1eadb" />
      {/* mid hills */}
      <path d="M0 540 Q120 470 250 520 Q380 566 600 500 L600 760 L0 760 Z" fill="#101c33" />
      {/* snowfield */}
      <path d="M0 600 Q160 548 320 590 Q470 628 600 586 L600 760 L0 760 Z" fill="#e9e1cf" />
      <path d="M0 640 Q200 600 360 640 Q500 672 600 650 L600 760 L0 760 Z" fill="#d8cdb6" />
      {/* ski lift line */}
      <path d="M-10 470 L610 610" stroke="#0b1322" strokeWidth="1.6" />
      {[[70, 486], [210, 518], [350, 549], [490, 581]].map(([x, y], i) => (
        <g key={i} transform={`translate(${x} ${y})`}>
          <path d="M0 0 L0 12" stroke="#0b1322" strokeWidth="1.4" />
          <rect x="-7" y="12" width="14" height="9" fill={i === 1 ? '#ff5a36' : '#0b1322'} />
        </g>
      ))}
      {/* pines */}
      {[[40, 610, 1.3], [90, 596, 1], [128, 618, 1.5], [470, 600, 1.2], [520, 590, 1.6], [568, 612, 1.1], [180, 640, 0.9]].map(([x, y, s], i) => (
        <g key={i} transform={`translate(${x} ${y}) scale(${s})`}>
          <path d="M0 -62 L16 -34 L8 -34 L22 -10 L-22 -10 L-8 -34 L-16 -34 Z" fill="#12302b" />
          <path d="M0 -62 L8 -48 L-8 -48 Z" fill="#f1eadb" />
          <rect x="-3" y="-10" width="6" height="8" fill="#0b1322" />
        </g>
      ))}
      {/* lodge */}
      <g transform="translate(250 560)">
        <path d="M-18 44 L50 -6 L118 44 Z" fill="#f1eadb" />
        <rect x="-6" y="40" width="112" height="56" fill="#3a2a1f" />
        <path d="M-18 44 L50 -6 L118 44 L108 44 L50 4 L-8 44 Z" fill="#0b1322" opacity="0.35" />
        <rect x="74" y="-4" width="12" height="24" fill="#2a1d15" />
        <rect x="8" y="54" width="20" height="18" fill={lit ? '#f2b84b' : '#2a1d15'} className="poster-window" />
        <rect x="40" y="54" width="20" height="18" fill={lit ? '#f2b84b' : '#2a1d15'} className="poster-window" />
        <rect x="74" y="58" width="18" height="38" fill="#1a120c" />
        <rect x="17" y="54" width="2" height="18" fill="#3a2a1f" />
        <rect x="49" y="54" width="2" height="18" fill="#3a2a1f" />
        <path d="M-6 96 L106 96 L130 112 L-30 112 Z" fill="#f2b84b" opacity="0.18" />
      </g>
    </svg>
  );
}
