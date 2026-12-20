import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { shortHash, type GlobeProof } from './globeTypes';
import { humanizeText } from '../../humanize';

const EVENT_LABELS: Record<string, string> = {
  CEDAR_DECISION: 'Rule check',
  HANDOFF_RECORDED: 'Handoff note',
  AGENT_INVESTIGATION: 'AI investigation',
  WITNESS_SIGNED: 'Colleague signed',
  DND_BREAK_APPROVED: 'Owner woken',
  FREEZE_ENGAGED: 'Freeze on',
  LEASE_MINTED: 'Timed pass issued',
  TUNNEL_SEVERED: 'Access cut off',
  TUNNEL_REJECTED: 'Late request blocked',
};

export function ProofChips({ proofs }: { proofs: GlobeProof[] }) {
  const [open, setOpen] = useState(false);
  if (proofs.length === 0) return null;
  return (
    <div className="proofs">
      <button className={`proof-toggle ${open ? 'open' : ''}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <ShieldCheck size={11} />
        {proofs.length} signed {proofs.length === 1 ? 'proof' : 'proofs'}
      </button>
      {!open &&
        proofs.slice(0, 3).map((p) => (
          <span key={p.ledgerHash} className="proof-chip mono" title={`${humanizeText(p.summary)}\n${p.summary}`}>
            #{p.seq} {p.ledgerHash.slice(0, 6)}
          </span>
        ))}
      {!open && proofs.length > 3 && (
        <button className="proof-chip proof-more mono" onClick={() => setOpen(true)} aria-label={`Show all ${proofs.length} proofs`}>
          +{proofs.length - 3}
        </button>
      )}
      {open && (
        <ul className="proof-list">
          {proofs.map((p) => (
            <li key={p.ledgerHash}>
              <div className="proof-row">
                <span className="proof-type">{EVENT_LABELS[p.eventType] ?? p.eventType}</span>
                <span className="mono proof-seq">seq {p.seq}</span>
                <span className="mono proof-time">
                  {new Date(p.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              </div>
              <div className="mono proof-hash" title={p.ledgerHash}>
                sha256 {shortHash(p.ledgerHash)}
              </div>
              <div className="proof-summary" title={p.summary}>{humanizeText(p.summary)}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
