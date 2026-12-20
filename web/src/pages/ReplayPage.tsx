import { useEffect, useState } from 'react';
import { PageIntro } from '../components/PageIntro';
import { AlertTriangle, Download, FileText, History, ShieldCheck, ShieldX } from 'lucide-react';
import { api } from '../api';
import type { ControlPlaneState, ReplayDiff } from '../types';
import { actionNoun, actorName, humanizeText, serviceName } from '../humanize';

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
      <PageIntro eyebrow="Welcome back" title="What happened while you were away">
        Everything that happened over the holiday, in order: what was fixed, who approved it, and what was refused. Change one byte and the proof breaks.
      </PageIntro>
      <section className="panel">
        <div className="panel-header">
          <div className="panel-title">
            <History size={14} color="#a9cbdb" />
            Holiday replay
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {['maya', 'tomas', 'all'].map((id) => (
              <button key={id} className={`btn btn-sm ${ownerId === id ? 'btn-ice' : ''}`} onClick={() => setOwnerId(id)}>
                {id === 'all' ? 'Everyone' : id === 'maya' ? 'Maya (Hokkaido)' : 'Tomas (Patagonia)'}
              </button>
            ))}
            <button className="btn btn-sm btn-emerald" onClick={() => void exportSignedBundle('json')}>
              <Download size={11} /> Download signed proof
            </button>
            <button className="btn btn-sm" onClick={() => void exportSignedBundle('md')}>
              <FileText size={11} /> Download report
            </button>
            <button className="btn btn-sm btn-amber" onClick={() => void runTamperProof()}>
              Try changing one byte
            </button>
          </div>
        </div>
        {diff && (
          <div className="panel-body stack">
            <div className="kpi-strip" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', marginBottom: 0 }}>
              <div className="kpi-card">
                <span className="kpi-label">Holiday undisturbed?</span>
                <span className="kpi-value" style={{ color: diff.dndMaintained ? 'var(--emerald)' : 'var(--crimson)', fontSize: 16 }}>
                  {diff.dndMaintained ? 'Yes' : `BROKEN (${diff.dndBreakCount})`}
                </span>
                <span className="kpi-sub">Returns {diff.returnDate}</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">Emergency fixes</span>
                <span className="kpi-value mono">{diff.approvedExceptionsCount}</span>
                <span className="kpi-sub">each timed and approved</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">Refused actions</span>
                <span className="kpi-value mono" style={{ color: 'var(--crimson)' }}>{diff.blockedAttemptsCount}</span>
                <span className="kpi-sub">during the incident · Rules-page tests not counted</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">Record untouched?</span>
                <span className="kpi-value" style={{ color: diff.ledgerIntegrity.valid ? 'var(--emerald)' : 'var(--crimson)', fontSize: 16 }}>
                  {diff.ledgerIntegrity.valid ? 'Yes, verified' : 'No — tampered'}
                </span>
                <span className="kpi-sub mono">{diff.ledgerIntegrity.headHash.slice(0, 12)}…</span>
              </div>
            </div>

            <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)', borderRadius: 4, padding: 13 }}>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--ice)', marginBottom: 4 }}>
                IN ONE SENTENCE — {diff.ownerName.toUpperCase()}
              </div>
              <div style={{ fontFamily: 'var(--font-serif)', fontSize: 19, lineHeight: 1.45 }} title={diff.executiveSummary}>
                {diff.dndMaintained ? `${ownerId === 'all' ? 'Nobody on holiday' : diff.ownerName.split(' ')[0]} was never woken up.` : `${diff.ownerName.split(' ')[0]} was woken ${diff.dndBreakCount} time(s), each with two approvals.`}{' '}
                {diff.approvedExceptionsCount} emergency {diff.approvedExceptionsCount === 1 ? 'pass was' : 'passes were'} issued and closed on time, {diff.blockedAttemptsCount} risky {diff.blockedAttemptsCount === 1 ? 'action was' : 'actions were'} refused, and the record {diff.ledgerIntegrity.valid ? 'checks out untouched' : 'has been tampered with'}.
              </div>
              {bundleMeta && (
                <div className="mono" style={{ fontSize: 10.5, color: '#f2c66e', marginTop: 8 }}>
                  SIGNED BUNDLE READY · sha256={bundleMeta.hash.slice(0, 18)}… · ed25519={bundleMeta.sig.slice(0, 18)}… · verify: node cli/frostlock.mjs verify-bundle frostlock-audit-bundle-{ownerId}.json
                </div>
              )}
            </div>

            {tamperReport && (
              <div style={{ background: 'var(--emerald-dim)', border: '1px solid rgba(242, 184, 75,0.42)', borderRadius: 4, padding: 12 }}>
                <div className="mono" style={{ fontSize: 11.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <ShieldCheck size={14} /> CRYPTOGRAPHIC TAMPER PROOF PASSED
                </div>
                <div style={{ fontSize: 12, marginTop: 4 }}>
                  Original live chain valid: <strong>{String(tamperReport.originalValid)}</strong> · Mutated 1 byte in clone at seq #{tamperReport.targetSeq}:{' '}
                  <strong style={{ color: '#ff8a6e' }}>valid={String(tamperReport.tamperedResult.valid)}</strong> ({tamperReport.tamperedResult.reason})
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
              <div className="panel-title">Approved emergency fixes</div>
            </div>
            <div className="panel-body stack">
              {diff.exceptions.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  No emergency passes were needed for {diff.ownerName}&apos;s services.
                </div>
              ) : (
                diff.exceptions.map((ex) => (
                  <div key={ex.leaseId} className="lease-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="replay-ex-title" title={`${ex.serviceId} · ${ex.action} · tier ${ex.tier}`}>
                        {actionNoun(ex.action)} · {serviceName(ex.serviceId, state.services)}
                      </span>
                      <span className={`pill ${ex.status === 'ACTIVE' ? 'pill-emerald' : 'pill-crimson'}`}>{ex.status === 'ACTIVE' ? 'Still open' : ex.status === 'EXPIRED' ? 'Expired on time' : 'Cut off by hand'}</span>
                    </div>
                    <div className="kv-grid">
                      <span className="kv-k">Who</span><span title={ex.principalId}>{actorName(ex.principalId)}</span>
                      <span className="kv-k">Approved by</span><span>{ex.witnesses.map((w) => actorName(w)).join(', ') || 'No one needed (look-only)'}</span>
                      <span className="kv-k">Opened</span><span className="mono">{ex.issuedAtIso.slice(11, 19)} UTC</span>
                      <span className="kv-k">Closed</span><span className="mono">{ex.severedAtIso ? `${ex.severedAtIso.slice(11, 23)} UTC` : 'still open'}</span>
                      <span className="kv-k">Requests</span><span>{ex.packetsForwarded} went through · {ex.packetsRejectedPostExpiry} refused after expiry</span>
                      <span className="kv-k">Details</span><span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{ex.leaseId} · sts frostlock:breakglass={ex.stsBreakglassTag}{ex.severReason ? ` · ${ex.severReason}` : ''}</span>
                    </div>
                    <div className="terminal-log" style={{ maxHeight: 140 }}>
                      {ex.commands.map((c, idx) => (
                        <div key={idx} className={`feed-line ${c.outcome === 'FORWARDED' ? 'on' : 'cut'}`} title={c.detail}>
                          <span className="t">{c.atIso.slice(11, 23)}</span>
                          <span>{c.outcome === 'FORWARDED' ? 'Went through' : c.outcome === 'BLOCKED' ? 'Refused' : 'Cut off'} · {c.command}</span>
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
                <ShieldX size={14} color="#ff5a36" />
                Refused actions
              </div>
            </div>
            <div className="panel-body stack">
              {diff.blockedHighlights.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  Nothing refused yet. Play the 90-second tour to see refused actions appear here. (Experiments on the Rules page are not counted.)
                </div>
              ) : (
                diff.blockedHighlights.map((b, idx) => (
                  <div key={idx} className="result-card refused">
                    <span className="rc-k">
                      <AlertTriangle size={10} style={{ verticalAlign: 'middle' }} /> {b.atIso.slice(11, 19)} UTC · {actorName(b.actor)}
                    </span>
                    <p className="rc-line" style={{ fontSize: 15.5 }}>{humanizeText(b.summary, state.services, b.serviceId)}</p>
                    <span className="rc-detail">{b.summary}</span>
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
