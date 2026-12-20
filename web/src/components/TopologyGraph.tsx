import type { Actor, DependencyEdge, LeaseRecord, ServiceNode } from '../types';
import { actorName } from '../humanize';

const RELATION_WORDS: Record<string, string> = {
  calls_sync: 'calls',
  shares_cache: 'shares a cache',
  reads_store: 'reads from',
  publishes_event: 'sends events',
};

interface Props {
  services: ServiceNode[];
  edges: DependencyEdge[];
  leases: LeaseRecord[];
  selectedServiceId: string;
  onSelect: (serviceId: string) => void;
  highlightedEdges?: string[];
  actors?: Actor[];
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
  actors,
}: Props) {
  const activeLeaseServices = new Set(leases.filter((l) => l.status === 'ACTIVE').map((l) => l.targetServiceId));
  const severedLeaseServices = new Set(leases.filter((l) => l.status !== 'ACTIVE').map((l) => l.targetServiceId));

  const actorLabel = (id: string) => actors?.find((a) => a.id === id)?.displayName?.split(' ')[0] ?? actorName(id);
  const awayOwners = Array.from(
    new Set(services.filter((sv) => sv.frozen && sv.ownerOnVacation).map((sv) => actorLabel(sv.ownerId))),
  );
  const frozenLabel = awayOwners.length
    ? `FROZEN FOR THE HOLIDAY · ${awayOwners.join(' & ').toUpperCase()} AWAY`
    : 'FROZEN FOR THE HOLIDAY';
  const INK = '#f1eadb';
  const MUTED = '#8d8878';

  return (
    <div className="topo-wrap">
      <svg className="topo-svg" viewBox="0 0 780 450" role="img" aria-label="Map of the shop's services and how they depend on each other">
        <defs>
          <pattern id="topo-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="7" stroke="rgba(169, 203, 219, 0.09)" strokeWidth="2" />
          </pattern>
          <marker id="arrow-dim" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10" fill="none" stroke="rgba(241, 234, 219,0.5)" strokeWidth="1.4" />
          </marker>
          <marker id="arrow-crit" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10" fill="none" stroke="#dcc79a" strokeWidth="1.4" />
          </marker>
          <marker id="arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10" fill="none" stroke="#f2b84b" strokeWidth="1.6" />
          </marker>
        </defs>

        {/* survey-map ticks along the edges, like a printed trail map */}
        {Array.from({ length: 31 }, (_, i) => (
          <line key={`tx${i}`} x1={i * 26} y1={0} x2={i * 26} y2={i % 5 === 0 ? 7 : 3} stroke="rgba(241,234,219,0.22)" />
        ))}
        {Array.from({ length: 18 }, (_, i) => (
          <line key={`ty${i}`} x1={0} y1={i * 26} x2={i % 5 === 0 ? 7 : 3} y2={i * 26} stroke="rgba(241,234,219,0.22)" />
        ))}

        {/* Frozen zone: hatched, like a closed run on a piste map */}
        <rect x="284" y="236" width="474" height="196" fill="url(#topo-hatch)" stroke="rgba(169, 203, 219, 0.45)" strokeDasharray="2 4" strokeWidth="1" />
        <rect x="284" y="236" width={frozenLabel.length * 7 + 24} height="20" fill="#a9cbdb" />
        <text x="295" y="250" fill="#0b1322" fontSize="10" fontWeight="700" fontFamily="var(--font-mono)" letterSpacing="0.8">
          {frozenLabel}
        </text>

        {/* Gatekeeper sign */}
        <g transform="translate(18, 16)">
          <rect width="250" height="26" fill="none" stroke="rgba(242, 184, 75,0.55)" />
          <rect width="26" height="26" fill="#f2b84b" />
          <path d="M8 13 h10 M13 8 v10" stroke="#0b1322" strokeWidth="2.4" transform="rotate(45 13 13)" />
          <text x="36" y="17" fill="#f2b84b" fontSize="10" fontFamily="var(--font-mono)" letterSpacing="0.6">
            GATE SHUT · NOTHING PASSES BY DEFAULT
          </text>
        </g>

        {/* Legend */}
        <g transform="translate(486, 22)" fontSize="9.5" fontFamily="var(--font-mono)" fill={MUTED} letterSpacing="0.5">
          <rect x="0" y="3" width="10" height="10" fill="url(#topo-hatch)" stroke="#a9cbdb" />
          <text x="15" y="12">FROZEN</text>
          <rect x="72" y="3" width="10" height="10" fill="#f2b84b" />
          <text x="87" y="12">PASS OPEN</text>
          <rect x="164" y="3" width="10" height="10" fill="#ff5a36" />
          <text x="179" y="12">IN TROUBLE</text>
        </g>

        {/* Dependency edges */}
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
            ? '#a9cbdb'
            : hasActiveTarget
              ? '#f2b84b'
              : edge.critical
                ? 'rgba(220, 199, 154, 0.6)'
                : 'rgba(241, 234, 219, 0.32)';
          const label = RELATION_WORDS[edge.relation] ?? edge.relation.replace(/_/g, ' ');

          return (
            <g key={edge.id}>
              <title>{`${edge.from} → ${edge.to} · ${edge.relation}${edge.label ? ` · ${edge.label}` : ''}`}</title>
              <path
                id={`path-${edge.id}`}
                d={pathD}
                fill="none"
                stroke={stroke}
                strokeWidth={isHighlighted ? 2.4 : edge.critical ? 1.6 : 1.1}
                strokeDasharray={edge.critical || isHighlighted || hasActiveTarget ? undefined : '5 4'}
                markerEnd={hasActiveTarget ? 'url(#arrow-active)' : edge.critical ? 'url(#arrow-crit)' : 'url(#arrow-dim)'}
              />
              {(hasActiveTarget || isHighlighted) && (
                <rect x="-3" y="-3" width="6" height="6" fill={isHighlighted ? '#a9cbdb' : '#f2b84b'}>
                  <animateMotion dur="2.2s" repeatCount="indefinite" path={pathD} />
                </rect>
              )}
              <rect x={labelX - label.length * 2.9 - 6} y={labelY - 8} width={label.length * 5.8 + 12} height="15" fill="#0b1322" />
              <text
                x={labelX}
                y={labelY + 3}
                textAnchor="middle"
                fill={isHighlighted ? '#a9cbdb' : edge.critical ? '#dcc79a' : MUTED}
                fontSize="9"
                fontFamily="var(--font-mono)"
                letterSpacing="0.3"
              >
                {label}
              </text>
            </g>
          );
        })}

        {/* Service plates */}
        {services.map((svc) => {
          const pos = NODE_POS[svc.id] ?? { x: svc.x, y: svc.y };
          const isSelected = svc.id === selectedServiceId;
          const isActiveTunnel = activeLeaseServices.has(svc.id);
          const isSevered = !isActiveTunnel && severedLeaseServices.has(svc.id);
          const isSpiking = svc.latencyP99Ms >= 600 || svc.errorRatePct >= 5;

          const signal = isActiveTunnel ? '#f2b84b' : isSpiking ? '#ff5a36' : isSevered ? '#ff5a36' : svc.frozen ? '#a9cbdb' : MUTED;
          const statusText = isActiveTunnel
            ? 'PASS OPEN'
            : isSpiking
              ? 'SLOW · IN TROUBLE'
              : isSevered
                ? 'ACCESS CUT OFF'
                : svc.frozen
                  ? 'FROZEN'
                  : 'READ-ONLY';

          return (
            <g
              key={svc.id}
              transform={`translate(${pos.x - 84}, ${pos.y - 34})`}
              onClick={() => onSelect(svc.id)}
              style={{ cursor: 'pointer' }}
              role="button"
              aria-label={`${svc.displayName}: ${statusText.toLowerCase()}`}
            >
              <title>{`${svc.displayName} (${svc.id}) · owner ${svc.ownerId}${svc.ownerDndActive ? ' · do not disturb' : ''}`}</title>
              <rect width="168" height="68" fill={isSelected ? '#f1eadb' : '#0f192b'} stroke={isSelected ? '#f1eadb' : 'rgba(241,234,219,0.28)'} strokeWidth="1" />
              <rect width="5" height="68" fill={signal} />
              {isActiveTunnel && <rect x="-4" y="-4" width="176" height="76" fill="none" stroke="#f2b84b" strokeWidth="1.2" strokeDasharray="3 3" />}
              <text
                x="15"
                y="22"
                fill={isSelected ? '#1a1712' : INK}
                fontSize="15"
                fontWeight="800"
                fontFamily="var(--font-display)"
                style={{ fontStretch: '70%', textTransform: 'uppercase', letterSpacing: '0.02em' }}
              >
                {svc.displayName.toUpperCase()}
              </text>
              <text x="15" y="39" fill={isSelected ? (signal === MUTED ? '#4a463c' : '#1a1712') : signal} fontSize="9" fontWeight="600" fontFamily="var(--font-mono)" letterSpacing="0.6">
                {statusText}
                {svc.ownerDndActive ? ' · OWNER ASLEEP' : ''}
              </text>
              <line x1="15" y1="46" x2="156" y2="46" stroke={isSelected ? 'rgba(26,23,18,0.25)' : 'rgba(241,234,219,0.12)'} />
              <text x="15" y="59" fill={isSelected ? '#4a463c' : MUTED} fontSize="9.5" fontFamily="var(--font-mono)">
                {svc.latencyP99Ms} ms · {svc.errorRatePct}% errors
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
