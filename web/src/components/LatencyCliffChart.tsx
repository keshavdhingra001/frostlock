interface Sample {
  atIso: string;
  promoP99Ms: number;
  checkoutP99Ms: number;
  redisLatencyMs: number;
}

export function LatencyCliffChart({ samples }: { samples: Sample[] }) {
  const data = samples.slice(-24);
  const w = 540;
  const h = 110;
  const padX = 16;
  const padY = 16;

  const toCoords = (vals: number[], maxVal: number) =>
    vals
      .map((v, i) => {
        const x = padX + (vals.length <= 1 ? 0 : (i / Math.max(1, vals.length - 1)) * (w - padX * 2));
        const y = h - padY - Math.min(1, v / maxVal) * (h - padY * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  const latest = data[data.length - 1] ?? { promoP99Ms: 1840, checkoutP99Ms: 245, redisLatencyMs: 19 };
  const promoPts = toCoords(data.map((d) => d.promoP99Ms), 2100);
  const checkoutPts = toCoords(data.map((d) => d.checkoutP99Ms), 320);

  return (
    <div style={{ background: '#070c16', border: '1px solid var(--border-hairline)', borderRadius: 4, padding: '8px 10px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, flexWrap: 'wrap', gap: 6 }}>
        <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', letterSpacing: '0.07em' }}>
          CHECKOUT SPEED (LOWER IS BETTER)
        </span>
        <div style={{ display: 'flex', gap: 10, fontSize: 10.5 }} className="mono">
          <span style={{ color: '#dcc79a' }}>promo p99: {latest.promoP99Ms}ms</span>
          <span style={{ color: '#a9cbdb' }}>checkout p99: {latest.checkoutP99Ms}ms</span>
          <span style={{ color: '#f2b84b' }}>redis: {latest.redisLatencyMs}ms</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 90, display: 'block' }}>
        {[24, 55, 86].map((gy) => (
          <line key={gy} x1={padX} y1={gy} x2={w - padX} y2={gy} stroke="rgba(241, 234, 219,0.09)" strokeDasharray="3 4" />
        ))}
        {data.length > 1 && (
          <>
            <polyline fill="none" stroke="#dcc79a" strokeWidth="1.9" strokeLinejoin="round" points={promoPts} />
            <polyline fill="none" stroke="#a9cbdb" strokeWidth="2.1" strokeLinejoin="round" points={checkoutPts} />
          </>
        )}
      </svg>
    </div>
  );
}
