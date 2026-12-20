import type { DependencyEdge, LeaseRecord, ServiceNode } from '../types';

interface Props {
  services: ServiceNode[];
  edges: DependencyEdge[];
  leases: LeaseRecord[];
  selectedServiceId: string;
  onSelect: (serviceId: string) => void;
  highlightedEdges?: string[];
}

// Explicit non-overlapping coordinates & label offsets tuned for crisp 780x450 visual geometry
const NODE_POS: Record<string, { x: number; y: number }> = {
  'edge-ingress': { x: 112, y: 175 },
  'promo-engine': { x: 390, y: 92 },
  'checkout-ledger': { x: 390, y: 315 },
  'cart-redis': { x: 660, y: 185 },
  'payments-gateway': { x: 660, y: 365 },
  'telemetry-reader': { x: 112, y: 375 },
};

const EDGE_CURVE: Record<string, { dx: number; dy: number; lx: number; ly: number }> = {
  'e-ingress-promo': { dx: 0, dy: -26, lx: 0, ly: -16 },
  'e-ingress-checkout': { dx: 0, dy: 24, lx: -4, ly: 16 },
  'e-promo-redis': { dx: 18, dy: -24, lx: 12, ly: -16 },
  'e-checkout-redis': { dx: -16, dy: -16, lx: -12, ly: -10 },
  'e-checkout-payments': { dx: 0, dy: 22, lx: 0, ly: 16 },
  'e-telemetry-promo': { dx: -38, dy: -10, lx: -46, ly: -6 },
  'e-telemetry-checkout': { dx: 0, dy: 24, lx: -10, ly: 14 },
};

export function TopologyGraph({
  services,
  edges,
  leases,
  selectedServiceId,
  onSelect,
  highlightedEdges = [],
}: Props) {
  const activeLeaseServices = new Set(leases.filter((l) => l.status === 'ACTIVE').map((l) => l.targetServiceId));
  const severedLeaseServices = new Set(leases.filter((l) => l.status !== 'ACTIVE').map((l) => l.targetServiceId));

  return (
    <div className="topo-wrap">
      <svg className="topo-svg" viewBox="0 0 780 450" role="img" aria-label="FROSTLOCK Service and WireGuard Mesh Topology">
        <defs>
          <pattern id="grid-sm" width="26" height="26" patternUnits="userSpaceOnUse">
            <path d="M 26 0 L 0 0 0 26" fill="none" stroke="rgba(148,163,184,0.055)" strokeWidth="1" />
          </pattern>
          <marker id="arrow-dim" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="rgba(148,163,184,0.45)" />
          </marker>
          <marker id="arrow-crit" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
          </marker>
          <marker id="arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981" />
          </marker>
          <filter id="glow-ice" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <rect width="780" height="450" fill="url(#grid-sm)" />

        {/* Frozen Blast-Zone Perimeter */}
        <rect
          x="284"
          y="236"
          width="474"
          height="196"
          rx="16"
          fill="rgba(56, 189, 248, 0.04)"
          stroke="rgba(56, 189, 248, 0.34)"
          strokeDasharray="6 5"
          strokeWidth="1.2"
        />
        <text x="300" y="255" fill="#38bdf8" fontSize="9.2" fontFamily="var(--font-mono)" letterSpacing="0.6">
          FROZEN BLAST ZONE · MAYA LIN HOLIDAY DND (TIER 2 GATE)
        </text>

        {/* Tailscale Break-Glass Proxy Gate label */}
        <rect x="18" y="14" width="246" height="30" rx="7" fill="rgba(16,185,129,0.08)" stroke="rgba(16,185,129,0.35)" />
        <circle cx="33" cy="29" r="4" fill="#10b981" />
        <text x="45" y="33" fill="#a7f3d0" fontSize="10" fontFamily="var(--font-mono)">
          tsnet / LOCAL DEFAULT-DENY PROXY
        </text>

        {/* Legend */}
        <g transform="translate(490, 20)" fontSize="9.5" fontFamily="var(--font-mono)" fill="#94a3b8">
          <circle cx="6" cy="8" r="4" fill="#38bdf8" />
          <text x="15" y="11">Frozen</text>
          <circle cx="72" cy="8" r="4" fill="#10b981" />
          <text x="81" y="11">Lease Open</text>
          <circle cx="164" cy="8" r="4" fill="#ef4444" />
          <text x="173" y="11">Spike / Severed</text>
        </g>

        {/* Curved Dependency Edges */}
        {edges.map((edge) => {
          const from = NODE_POS[edge.from];
          const to = NODE_POS[edge.to];
          if (!from || !to) return null;
          const curve = EDGE_CURVE[edge.id] ?? { dx: 0, dy: 0, lx: 0, ly: 0 };
          const cx = (from.x + to.x) / 2 + curve.dx;
          const cy = (from.y + to.y) / 2 + curve.dy;
          const pathD = `M ${from.x} ${from.y} Q ${cx} ${cy} ${to.x} ${to.y}`;
          const labelX = (from.x + 2 * cx + to.x) / 4 + curve.lx;
          const labelY = (from.y + 2 * cy + to.y) / 4 + curve.ly;

          const isHighlighted = highlightedEdges.includes(edge.id);
          const hasActiveTarget = activeLeaseServices.has(edge.to) || activeLeaseServices.has(edge.from);
          const stroke = isHighlighted
            ? '#38bdf8'
            : hasActiveTarget && (edge.to === 'promo-engine' || edge.from === 'promo-engine')
              ? '#10b981'
              : edge.critical
                ? 'rgba(245, 158, 11, 0.52)'
                : 'rgba(148, 163, 184, 0.30)';

          return (
            <g key={edge.id}>
              <path
                id={`path-${edge.id}`}
                d={pathD}
                fill="none"
                stroke={stroke}
                strokeWidth={isHighlighted ? 2.5 : edge.critical ? 1.7 : 1.2}
                className={hasActiveTarget || isHighlighted ? 'edge-flow' : undefined}
                markerEnd={
                  hasActiveTarget && edge.to === 'promo-engine'
                    ? 'url(#arrow-active)'
                    : edge.critical
                      ? 'url(#arrow-crit)'
                      : 'url(#arrow-dim)'
                }
              />
              {(hasActiveTarget || isHighlighted) && (
                <circle r="3.2" fill={isHighlighted ? '#38bdf8' : '#10b981'}>
                  <animateMotion dur="2.2s" repeatCount="indefinite" path={pathD} />
                </circle>
              )}
              <rect
                x={labelX - 46}
                y={labelY - 8}
                width="92"
                height="15"
                rx="4"
                fill="rgba(8,10,13,0.92)"
                stroke="rgba(148,163,184,0.16)"
              />
              <text
                x={labelX}
                y={labelY + 2.5}
                textAnchor="middle"
                fill={isHighlighted ? '#7dd3fc' : edge.critical ? '#fcd34d' : '#94a3b8'}
                fontSize="8.2"
                fontFamily="var(--font-mono)"
              >
                {edge.relation}
              </text>
            </g>
          );
        })}

        {/* Service Nodes */}
        {services.map((svc) => {
          const pos = NODE_POS[svc.id] ?? { x: svc.x, y: svc.y };
          const isSelected = svc.id === selectedServiceId;
          const isActiveTunnel = activeLeaseServices.has(svc.id);
          const isSevered = !isActiveTunnel && severedLeaseServices.has(svc.id);
          const isSpiking = svc.latencyP99Ms >= 600 || svc.errorRatePct >= 5;

          const border = isActiveTunnel
            ? '#10b981'
            : isSpiking
              ? '#ef4444'
              : isSelected
                ? '#38bdf8'
                : svc.frozen
                  ? 'rgba(56, 189, 248, 0.55)'
                  : 'rgba(148, 163, 184, 0.45)';

          const badgeColor = isActiveTunnel
            ? '#10b981'
            : isSpiking
              ? '#ef4444'
              : isSevered
                ? '#f87171'
                : svc.frozen
                  ? '#38bdf8'
                  : '#94a3b8';

          const statusText = isActiveTunnel
            ? 'LEASE OPEN'
            : isSpiking
              ? 'LATENCY SPIKE'
              : isSevered
                ? 'TUNNEL SEVERED'
                : svc.frozen
                  ? 'FROZEN'
                  : 'DIAGNOSTIC';

          return (
            <g
              key={svc.id}
              transform={`translate(${pos.x - 84}, ${pos.y - 34})`}
              onClick={() => onSelect(svc.id)}
              style={{ cursor: 'pointer' }}
            >
              {isActiveTunnel && (
                <rect
                  x="-4"
                  y="-4"
                  width="176"
                  height="76"
                  rx="13"
                  fill="none"
                  stroke="#10b981"
                  strokeWidth="1.5"
                  opacity="0.55"
                />
              )}
              <rect
                width="168"
                height="68"
                rx="10"
                fill={isSelected ? '#141f2e' : '#0f141c'}
                stroke={border}
                strokeWidth={isSelected ? 2 : 1.3}
                filter={isSelected ? 'url(#glow-ice)' : undefined}
              />
              <circle cx="15" cy="18" r="4" fill={badgeColor} />
              <text x="25" y="21" fill="#e6edf3" fontSize="11.5" fontWeight="700" fontFamily="var(--font-mono)">
                {svc.displayName}
              </text>
              <text x="15" y="38" fill={badgeColor} fontSize="8.6" fontWeight="600" fontFamily="var(--font-mono)" letterSpacing="0.5">
                {statusText} {svc.ownerDndActive ? '· DND' : ''}
              </text>
              <text x="15" y="54" fill="#94a3b8" fontSize="9.1" fontFamily="var(--font-mono)">
                p99 {svc.latencyP99Ms}ms · err {svc.errorRatePct}%
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
