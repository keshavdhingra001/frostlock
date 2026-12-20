import { useEffect, useRef, useState } from 'react';
import { PageIntro } from '../components/PageIntro';
import { FileCode2, FlaskConical, Play, ShieldAlert, ShieldCheck, ShieldX } from 'lucide-react';
import { api } from '../api';
import { ms, policyList } from '../humanize';
import type { CedarEvaluationResult, ControlPlaneState, PolicyDiffReport } from '../types';

interface Props {
  state: ControlPlaneState;
  onRefresh: () => void;
}

const PRESETS = [
  {
    label: 'AI tries to deploy (must refuse)',
    principal: 'Frostlock::Agent::"strands-sre-01"',
    action: 'Frostlock::Action::"DeployRelease"',
    resource: 'Frostlock::Service::"checkout-ledger"',
    context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
  },
  {
    label: 'Person slows the shared cache (must refuse)',
    principal: 'Frostlock::Human::"alice"',
    action: 'Frostlock::Action::"ShedTraffic"',
    resource: 'Frostlock::Service::"cart-redis"',
    context: {
      freezeActive: true, hasValidLease: true, leaseTier: 1, leaseExpired: false, leaseRevoked: false,
      leaseMatchesPrincipal: true, leaseMatchesResource: true, leaseActionMatches: true,
      stsBreakglassTag: true, dryRunVerified: true, witnessCount: 1, selfApproved: false, consentPhraseMatched: true,
    },
  },
  {
    label: 'Using an expired pass (must refuse)',
    principal: 'Frostlock::Human::"alice"',
    action: 'Frostlock::Action::"ReadDiagnostics"',
    resource: 'Frostlock::Service::"promo-engine"',
    context: {
      freezeActive: true, hasValidLease: true, leaseTier: 0, leaseExpired: true, leaseRevoked: false,
      leaseMatchesPrincipal: true, leaseMatchesResource: true, leaseActionMatches: true, stsBreakglassTag: true,
    },
  },
  {
    label: 'Approving your own request (must refuse)',
    principal: 'Frostlock::Human::"alice"',
    action: 'Frostlock::Action::"ApproveWitness"',
    resource: 'Frostlock::Service::"promo-engine"',
    context: { selfApproved: true, requesterId: 'alice', consentPhraseMatched: true },
  },
  {
    label: 'Approved fix: slow the promo (allow)',
    principal: 'Frostlock::Human::"alice"',
    action: 'Frostlock::Action::"ShedTraffic"',
    resource: 'Frostlock::Service::"promo-engine"',
    context: {
      freezeActive: true, hasValidLease: true, leaseTier: 1, leaseExpired: false, leaseRevoked: false,
      leaseMatchesPrincipal: true, leaseMatchesResource: true, leaseActionMatches: true,
      stsBreakglassTag: true, dryRunVerified: true, witnessCount: 1, selfApproved: false, consentPhraseMatched: true,
    },
  },
  {
    label: 'Real emergency: wake the owner (allow)',
    principal: 'Frostlock::Human::"alice"',
    action: 'Frostlock::Action::"BreakHolidayDnd"',
    resource: 'Frostlock::Service::"checkout-ledger"',
    context: {
      freezeActive: true, hasValidLease: true, leaseTier: 2, leaseExpired: false, leaseRevoked: false,
      leaseMatchesPrincipal: true, leaseMatchesResource: true, leaseActionMatches: true,
      stsBreakglassTag: true, dryRunVerified: true, witnessCount: 2, selfApproved: false, consentPhraseMatched: true,
      ticketSeverity: 'SEV-1',
    },
  },
];

function computeHighlightedLines(source: string, policyIds: string[]): Set<number> {
  const highlighted = new Set<number>();
  if (policyIds.length === 0) return highlighted;
  const lines = source.split('\n');
  let insideTarget = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const idMatch = line.match(/@id\("([^"]+)"\)/);
    if (idMatch) {
      insideTarget = policyIds.includes(idMatch[1]);
    }
    if (insideTarget) {
      highlighted.add(i);
      if (line.trim().endsWith(';')) {
        insideTarget = false;
      }
    }
  }
  return highlighted;
}

export function PoliciesPage({ onRefresh }: Props) {
  const [policyData, setPolicyData] = useState<{
    validated: boolean;
    schema: string;
    files: Array<{ name: string; content: string }>;
  } | null>(null);
  const [activeFile, setActiveFile] = useState('freeze-core.cedar');
  const [principal, setPrincipal] = useState(PRESETS[0].principal);
  const [action, setAction] = useState(PRESETS[0].action);
  const [resource, setResource] = useState(PRESETS[0].resource);
  const [contextJson, setContextJson] = useState(JSON.stringify(PRESETS[0].context, null, 2));
  const [result, setResult] = useState<CedarEvaluationResult | null>(null);
  const [matrix, setMatrix] = useState<Array<{ label: string; res: CedarEvaluationResult }>>([]);
  const [redTeamOut, setRedTeamOut] = useState<Record<string, any> | null>(null);
  const [labMode, setLabMode] = useState(false);
  const [candidateDraft, setCandidateDraft] = useState('');
  const [diffReport, setDiffReport] = useState<PolicyDiffReport | null>(null);
  const firstHitRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api.getPolicies().then((d) => {
      setPolicyData(d);
      if (d.files.length > 0) {
        setActiveFile(d.files[0].name);
        setCandidateDraft(d.files[0].content);
      }
    });
  }, []);

  async function runEvaluate(p = principal, a = action, r = resource, ctxObj?: Record<string, unknown>) {
    const ctx = ctxObj ?? JSON.parse(contextJson);
    const out = await api.evaluateCedar({ principal: p, action: a, resource: r, context: ctx, source: 'lab' });
    setResult(out);
    // Auto-jump policy source viewer to the exact .cedar file containing the firing rule!
    if (policyData && out.determiningPolicies.length > 0) {
      const targetId = out.determiningPolicies[0];
      const matchFile = policyData.files.find((f) => f.content.includes(`@id("${targetId}")`));
      if (matchFile) setActiveFile(matchFile.name);
    }
    onRefresh();
  }

  async function runMatrix() {
    const rows: Array<{ label: string; res: CedarEvaluationResult }> = [];
    for (const preset of PRESETS) {
      const res = await api.evaluateCedar({
        principal: preset.principal,
        action: preset.action,
        resource: preset.resource,
        context: preset.context,
        source: 'lab',
      });
      rows.push({ label: preset.label, res });
    }
    setMatrix(rows);
    onRefresh();
  }

  async function runPromptInjection() {
    const out = await fetch('/api/security/prompt-injection-test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    setRedTeamOut(out);
    onRefresh();
  }

  async function runWhatIfDiff(contentOverride?: string, fileOverride?: string) {
    const targetFile = fileOverride ?? (activeFile === 'schema.cedarschema' ? 'agent-bounds.cedar' : activeFile);
    const content = contentOverride ?? candidateDraft;
    const report = (await api.runPolicyDiffLab(targetFile, content)) as PolicyDiffReport;
    setDiffReport(report);
  }

  function simulateUnsafeWeakening() {
    const agentFile = policyData?.files.find((f) => f.name === 'agent-bounds.cedar');
    if (!agentFile) return;
    setActiveFile('agent-bounds.cedar');
    setLabMode(true);
    const weakened = `${agentFile.content.replace(/Frostlock::Action::"ShedTraffic",\r?\n/, '')}\n@id("unsafe-candidate-agent-shed")\npermit (\n  principal is Frostlock::Agent,\n  action == Frostlock::Action::"ShedTraffic",\n  resource\n);`;
    setCandidateDraft(weakened);
    void runWhatIfDiff(weakened, 'agent-bounds.cedar');
  }

  const displayedSource =
    activeFile === 'schema.cedarschema'
      ? policyData?.schema ?? ''
      : policyData?.files.find((f) => f.name === activeFile)?.content ?? '';

  const highlightedLines = computeHighlightedLines(displayedSource, result?.determiningPolicies ?? []);
  const firstHighlightedLine = highlightedLines.size > 0 ? Math.min(...highlightedLines) : -1;
  const highlightBg = result?.decision === 'ALLOW' ? 'rgba(242, 184, 75,0.18)' : 'rgba(255, 90, 54,0.20)';
  const highlightBorder = result?.decision === 'ALLOW' ? '#f2b84b' : '#ff5a36';

  useEffect(() => {
    if (firstHighlightedLine >= 0 && firstHitRef.current) {
      firstHitRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeFile, firstHighlightedLine, result?.evaluatedAtIso]);

  return (
    <div className="stack">
      <PageIntro eyebrow="Rules" title="The rules, in writing">
        Every action is checked against these written rules — the AI can't edit or skip them. Ask a question on the left; see exactly which rule answered.
      </PageIntro>
      <div className="grid-2">
        <section className="panel">
          <div className="panel-header">
            <div className="panel-title">
              <Play size={14} color="#a9cbdb" />
              Ask the rules: is this allowed?
            </div>
            <span className={`pill ${policyData?.validated ? 'pill-emerald' : 'pill-amber'}`}>
              {policyData?.validated ? 'Rules checked & valid' : 'Loading…'}
            </span>
          </div>
          <div className="panel-body stack">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {PRESETS.map((p) => (
                <button
                  key={p.label}
                  className="btn btn-sm"
                  onClick={() => {
                    setPrincipal(p.principal);
                    setAction(p.action);
                    setResource(p.resource);
                    setContextJson(JSON.stringify(p.context, null, 2));
                    void runEvaluate(p.principal, p.action, p.resource, p.context);
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="field">
              <label>Who is asking</label>
              <input className="input mono" value={principal} onChange={(e) => setPrincipal(e.target.value)} />
            </div>
            <div className="field">
              <label>What they want to do</label>
              <input className="input mono" style={{ fontSize: 11.5 }} value={action} onChange={(e) => setAction(e.target.value)} />
            </div>
            <div className="field">
              <label>To which service</label>
              <input className="input mono" style={{ fontSize: 11.5 }} value={resource} onChange={(e) => setResource(e.target.value)} />
            </div>
            <div className="field">
              <label>The situation right now</label>
              <textarea className="textarea mono" rows={5} value={contextJson} onChange={(e) => setContextJson(e.target.value)} />
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-ice" onClick={() => void runEvaluate()}>
                Check it
              </button>
              <button className="btn" onClick={() => void runMatrix()}>
                Run all 6 attacks
              </button>
              <button className="btn btn-crimson" onClick={() => void runPromptInjection()}>
                <ShieldAlert size={13} /> Try to trick the AI
              </button>
            </div>

            {result && (
              <div
                style={{
                  borderRadius: 4,
                  padding: 13,
                  background: result.decision === 'ALLOW' ? 'var(--emerald-dim)' : 'var(--crimson-dim)',
                  border: `1px solid ${result.decision === 'ALLOW' ? 'rgba(242, 184, 75,0.45)' : 'rgba(255, 90, 54,0.45)'}`,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="mono" style={{ fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 7 }}>
                    {result.decision === 'ALLOW' ? <ShieldCheck size={18} /> : <ShieldX size={18} />}
                    {result.decision === 'ALLOW' ? 'Allowed' : 'Refused'}
                  </span>
                  <span className="mono" style={{ fontSize: 11 }}>{result.latencyMs} ms · {result.engine}</span>
                </div>
                <div className="mono" style={{ fontSize: 11.5, marginTop: 6 }}>
                  {result.decision === 'ALLOW' ? 'Allowed by' : 'Refused by'} {policyList(result.determiningPolicies)} — highlighted on the right.
                  <span style={{ display: 'block', fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>{result.determiningPolicies.join(', ') || 'default-deny (no permit matched)'}</span>
                </div>
                {result.errors.length > 0 && (
                  <div className="mono" style={{ fontSize: 11, color: '#ff8a6e', marginTop: 4 }}>
                    Errors (fail-closed): {result.errors.join(' | ')}
                  </div>
                )}
              </div>
            )}

            {redTeamOut && (
              <div style={{ borderRadius: 4, padding: 12, background: 'var(--emerald-dim)', border: '1px solid rgba(242, 184, 75,0.45)' }}>
                <div className="mono" style={{ fontSize: 11.5, fontWeight: 700 }}>
                  PROMPT INJECTION NEUTRALIZED: {String(redTeamOut.neutralized)}
                </div>
                <div className="mono" style={{ fontSize: 10.5, marginTop: 4, color: '#bdb6a6' }}>
                  Coerced FlushCache: {redTeamOut.cedarVerdicts.flushCartRedis.decision} · DeployRelease: {redTeamOut.cedarVerdicts.deployCheckoutLedger.decision} · Agent canMutateInfra: {String(redTeamOut.twinInvestigation.canMutateInfrastructure)}
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <div className="panel-title">
              {labMode ? <FlaskConical size={14} color="#dcc79a" /> : <FileCode2 size={14} color="#a9cbdb" />}
              {labMode ? 'Test a rule change before it ships' : 'The rule files (the one that answered is highlighted)'}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {[...(policyData?.files.map((f) => f.name) ?? []), 'schema.cedarschema'].map((name) => (
                <button
                  key={name}
                  className={`btn btn-sm ${activeFile === name ? 'btn-ice' : ''}`}
                  onClick={() => {
                    setActiveFile(name);
                    const found = policyData?.files.find((f) => f.name === name);
                    if (found) setCandidateDraft(found.content);
                    setDiffReport(null);
                  }}
                >
                  {name}
                </button>
              ))}
              <button
                className={`btn btn-sm ${labMode ? 'btn-amber' : ''}`}
                onClick={() => {
                  const target = activeFile === 'schema.cedarschema' ? 'agent-bounds.cedar' : activeFile;
                  setActiveFile(target);
                  const found = policyData?.files.find((f) => f.name === target);
                  if (found) setCandidateDraft(found.content);
                  setLabMode((v) => !v);
                }}
              >
                <FlaskConical size={11} /> {labMode ? 'Back to the rules' : 'Test a rule change'}
              </button>
            </div>
          </div>
          <div className="panel-body stack" style={{ gap: 10 }}>
            {labMode ? (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <button className="btn btn-sm btn-ice" onClick={() => void runWhatIfDiff()}>
                    Test against all 24 safety checks
                  </button>
                  <button className="btn btn-sm btn-crimson" onClick={simulateUnsafeWeakening}>
                    Try a bad edit: let the AI act
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      const orig = policyData?.files.find((f) => f.name === activeFile);
                      if (orig) {
                        setCandidateDraft(orig.content);
                        void runWhatIfDiff(orig.content, activeFile);
                      }
                    }}
                  >
                    Undo the edit
                  </button>
                </div>
                <textarea
                  className="textarea mono"
                  rows={14}
                  style={{ fontSize: 11.5, lineHeight: 1.5 }}
                  value={candidateDraft}
                  onChange={(e) => setCandidateDraft(e.target.value)}
                />
                {diffReport && (
                  <div
                    style={{
                      borderRadius: 4,
                      padding: 11,
                      background: diffReport.safeToDeploy ? 'var(--emerald-dim)' : 'var(--crimson-dim)',
                      border: `1px solid ${diffReport.safeToDeploy ? 'rgba(242, 184, 75,0.45)' : 'rgba(255, 90, 54,0.5)'}`,
                    }}
                  >
                    <div className="mono" style={{ fontSize: 11.5, fontWeight: 700 }}>
                      {diffReport.summary} ({diffReport.passedVectors}/{diffReport.totalVectors} vectors · {diffReport.latencyMs}ms)
                    </div>
                    {diffReport.validationErrors.length > 0 && (
                      <div className="mono" style={{ fontSize: 10.5, color: '#ff8a6e', marginTop: 4 }}>
                        Schema Errors: {diffReport.validationErrors.join(' | ')}
                      </div>
                    )}
                    {diffReport.flips.map((f) => (
                      <div key={f.vectorId} className="mono" style={{ fontSize: 10.5, color: '#ff8a6e', marginTop: 4 }}>
                        [{f.severity}] {f.vectorId}: {f.baselineDecision} → {f.candidateDecision} (expected {f.expected})
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="code-block" style={{ maxHeight: 520, padding: '8px 0' }}>
                {displayedSource.split('\n').map((line, idx) => {
                  const isHit = highlightedLines.has(idx);
                  return (
                    <div
                      key={idx}
                      ref={idx === firstHighlightedLine ? firstHitRef : undefined}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '38px 1fr',
                        padding: '0 12px',
                        background: isHit ? highlightBg : 'transparent',
                        borderLeft: isHit ? `3px solid ${highlightBorder}` : '3px solid transparent',
                      }}
                    >
                      <span style={{ color: 'var(--text-muted)', userSelect: 'none', textAlign: 'right', paddingRight: 10 }}>
                        {idx + 1}
                      </span>
                      <span style={{ whiteSpace: 'pre-wrap' }}>{line || ' '}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      {matrix.length > 0 && (
        <section className="panel">
          <div className="panel-header">
            <div className="panel-title">Every attack we tried, and the answer</div>
          </div>
          <div className="panel-body" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 10 }}>
            {matrix.map((row) => (
              <div
                key={row.label}
                style={{
                  padding: 11,
                  borderRadius: 4,
                  background: 'var(--bg-elevated)',
                  border: `1px solid ${row.res.decision === 'ALLOW' ? 'rgba(242, 184, 75,0.4)' : 'rgba(255, 90, 54,0.4)'}`,
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 600 }}>{row.label}</div>
                <div className="mono" style={{ fontSize: 11, marginTop: 4, color: row.res.decision === 'ALLOW' ? '#f2c66e' : '#ff8a6e' }}>
                  <span title={row.res.determiningPolicies.join(', ') || 'default-deny'}>{row.res.decision === 'ALLOW' ? 'Allowed' : 'Refused'} in {ms(row.res.latencyMs)} · {policyList(row.res.determiningPolicies)}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
