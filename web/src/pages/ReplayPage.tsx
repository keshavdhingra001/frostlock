import { useEffect, useState } from 'react';
import { AlertTriangle, Download, FileText, History, ShieldCheck, ShieldX } from 'lucide-react';
import { api } from '../api';
import type { ControlPlaneState, ReplayDiff } from '../types';

interface Props {
  state: ControlPlaneState;
  pushNotice: (msg: string, tone?: 'ice' | 'emerald' | 'crimson' | 'amber') => void;
}

export function ReplayPage({ state, pushNotice }: Props) {
  const [ownerId, setOwnerId] = useState('maya');
  const [diff, setDiff] = useState<ReplayDiff | null>(null);
  const [tamperReport, setTamperReport] = useState<{
    targetSeq: number;
    originalValid: boolean;
    tamperedResult: { valid: boolean; brokenAtSeq?: number; reason?: string };
    note: string;
  } | null>(null);
  const [bundleMeta, setBundleMeta] = useState<{ hash: string; sig: string } | null>(null);

  useEffect(() => {
    void api.getReplayDiff(ownerId).then(setDiff);
  }, [ownerId, state.ledgerIntegrity.count]);

  function triggerDownload(filename: string, content: string, mime: string) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function exportSignedBundle(format: 'json' | 'md') {
    const bundle = await api.getComplianceBundle(ownerId);
    setBundleMeta({ hash: String(bundle.bundleHash), sig: String(bundle.bundleSignatureHex) });
    if (format === 'json') {
      triggerDownload(`frostlock-audit-bundle-${ownerId}.json`, JSON.stringify(bundle, null, 2), 'application/json');
      pushNotice(`Exported Ed25519-signed bundle (verify offline via cli/frostlock.mjs verify-bundle)`, 'emerald');
    } else {
      triggerDownload(`frostlock-compliance-report-${ownerId}.md`, String(bundle.markdownReport), 'text/markdown');
      pushNotice(`Exported SOC2/PCI Markdown Compliance Report for ${ownerId}`, 'ice');
    }
  }

  async function runTamperProof() {
    const out = await api.tamperCheck();
    setTamperReport(out);
    pushNotice(
      out.tamperedResult.valid
        ? 'Unexpected: tamper check passed'
        : `Tamper detected at seq #${out.tamperedResult.brokenAtSeq}! Live chain stays valid.`,
      'emerald',
    );
  }

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-header">
          <div className="panel-title">
            <History size={14} color="#38bdf8" />
            Return-from-Vacation Replay Diff
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {['maya', 'tomas', 'all'].map((id) => (
              <button key={id} className={`btn btn-sm ${ownerId === id ? 'btn-ice' : ''}`} onClick={() => setOwnerId(id)}>
                {id === 'all' ? 'All Owners' : id === 'maya' ? 'Maya Lin (Hokkaido)' : 'Tomas Rivera (Patagonia)'}
              </button>
            ))}
            <button className="btn btn-sm btn-emerald" onClick={() => void exportSignedBundle('json')}>
              <Download size={11} /> Export Signed Bundle (.json)
            </button>
            <button className="btn btn-sm" onClick={() => void exportSignedBundle('md')}>
              <FileText size={11} /> Export Report (.md)
            </button>
            <button className="btn btn-sm btn-amber" onClick={() => void runTamperProof()}>
              Run 1-Byte Tamper Test
            </button>
          </div>
        </div>
        {diff && (
          <div className="panel-body stack">
            <div className="kpi-strip" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', marginBottom: 0 }}>
              <div className="kpi-card">
                <span className="kpi-label">Holiday DND Status</span>
                <span className="kpi-value" style={{ color: diff.dndMaintained ? 'var(--emerald)' : 'var(--crimson)', fontSize: 16 }}>
                  {diff.dndMaintained ? 'PRESERVED' : `BROKEN (${diff.dndBreakCount})`}
                </span>
                <span className="kpi-sub">Returns {diff.returnDate}</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">Freeze Exceptions</span>
                <span className="kpi-value mono">{diff.approvedExceptionsCount}</span>
                <span className="kpi-sub">Time-boxed &amp; witnessed</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">Blocked Attempts</span>
                <span className="kpi-value mono" style={{ color: 'var(--crimson)' }}>{diff.blockedAttemptsCount}</span>
                <span className="kpi-sub">Cedar + proxy hard blocks</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">Ledger Integrity</span>
                <span className="kpi-value" style={{ color: diff.ledgerIntegrity.valid ? 'var(--emerald)' : 'var(--crimson)', fontSize: 16 }}>
                  {diff.ledgerIntegrity.valid ? 'VERIFIED' : 'BROKEN'}
                </span>
                <span className="kpi-sub mono">{diff.ledgerIntegrity.headHash.slice(0, 12)}…</span>
              </div>
            </div>

            <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)', borderRadius: 10, padding: 13 }}>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--ice)', marginBottom: 4 }}>
                EXECUTIVE REPLAY SUMMARY — {diff.ownerName.toUpperCase()}
              </div>
              <div style={{ fontSize: 13, lineHeight: 1.5 }}>{diff.executiveSummary}</div>
              {bundleMeta && (
                <div className="mono" style={{ fontSize: 10.5, color: '#6ee7b7', marginTop: 8 }}>
                  SIGNED BUNDLE READY · sha256={bundleMeta.hash.slice(0, 18)}… · ed25519={bundleMeta.sig.slice(0, 18)}… · verify: node cli/frostlock.mjs verify-bundle frostlock-audit-bundle-{ownerId}.json
                </div>
              )}
            </div>

            {tamperReport && (
              <div style={{ background: 'var(--emerald-dim)', border: '1px solid rgba(16,185,129,0.42)', borderRadius: 10, padding: 12 }}>
                <div className="mono" style={{ fontSize: 11.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <ShieldCheck size={14} /> CRYPTOGRAPHIC TAMPER PROOF PASSED
                </div>
                <div style={{ fontSize: 12, marginTop: 4 }}>
                  Original live chain valid: <strong>{String(tamperReport.originalValid)}</strong> · Mutated 1 byte in clone at seq #{tamperReport.targetSeq}:{' '}
                  <strong style={{ color: '#fca5a5' }}>valid={String(tamperReport.tamperedResult.valid)}</strong> ({tamperReport.tamperedResult.reason})
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {diff && (
        <div className="grid-2">
          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">Approved Ephemeral Break-Glass Trace</div>
            </div>
            <div className="panel-body stack">
              {diff.exceptions.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  No break-glass leases were issued for {diff.ownerName}&apos;s services.
                </div>
              ) : (
                diff.exceptions.map((ex) => (
                  <div key={ex.leaseId} className="lease-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                        {ex.serviceId} · {ex.action} (Tier {ex.tier})
                      </span>
                      <span className={`pill ${ex.status === 'ACTIVE' ? 'pill-emerald' : 'pill-crimson'}`}>{ex.status}</span>
                    </div>
                    <div className="kv-grid">
                      <span className="kv-k">principal</span><span>{ex.principalId}</span>
                      <span className="kv-k">witnesses</span><span>{ex.witnesses.join(', ') || 'Tier 0 read-only'}</span>
                      <span className="kv-k">stsTag</span><span className="mono">frostlock:breakglass={ex.stsBreakglassTag}</span>
                      <span className="kv-k">opened</span><span className="mono">{ex.issuedAtIso}</span>
                      <span className="kv-k">severed</span><span className="mono">{ex.severedAtIso ?? 'still open'} {ex.severReason ? `(${ex.severReason})` : ''}</span>
                      <span className="kv-k">packets</span><span className="mono">fwd={ex.packetsForwarded} · rejectedPostExpiry={ex.packetsRejectedPostExpiry}</span>
                    </div>
                    <div className="terminal-log" style={{ maxHeight: 140 }}>
                      {ex.commands.map((c, idx) => (
                        <div key={idx} style={{ color: c.outcome === 'FORWARDED' ? '#6ee7b7' : '#fca5a5' }}>
                          [{c.atIso.slice(11, 23)}] {c.outcome} {c.command} — {c.detail}
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <div className="panel-title">
                <ShieldX size={14} color="#ef4444" />
                Blocked Violations &amp; Cedar Denials
              </div>
            </div>
            <div className="panel-body stack">
              {diff.blockedHighlights.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  No blocked violations recorded yet. Run the 90s Live Demo to see hard denials captured here.
                </div>
              ) : (
                diff.blockedHighlights.map((b, idx) => (
                  <div key={idx} style={{ background: 'var(--crimson-dim)', border: '1px solid rgba(239,68,68,0.28)', borderRadius: 8, padding: 9, fontSize: 11.5 }}>
                    <div className="mono" style={{ fontSize: 10, color: '#fca5a5' }}>
                      <AlertTriangle size={10} style={{ verticalAlign: 'middle' }} /> {b.atIso.slice(11, 23)} · actor={b.actor} · {b.serviceId ?? 'global'}
                    </div>
                    <div style={{ marginTop: 3 }}>{b.summary}</div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
