import { useState } from 'react';
import { PageIntro } from '../components/PageIntro';
import { GitBranch, Mic, UserCheck } from 'lucide-react';
import { api } from '../api';
import { SagaDiagram } from '../components/SagaDiagram';
import type { ControlPlaneState } from '../types';

interface Props {
  state: ControlPlaneState;
  onRefresh: () => void;
  pushNotice: (msg: string, tone?: 'ice' | 'emerald' | 'crimson' | 'amber') => void;
}

export function SagaPage({ state, onRefresh, pushNotice }: Props) {
  const [requesterId, setRequesterId] = useState('alice');
  const [targetServiceId, setTargetServiceId] = useState('promo-engine');
  const [action, setAction] = useState('ShedTraffic');
  const [severity, setSeverity] = useState<'SEV-1' | 'SEV-2' | 'SEV-3'>('SEV-2');
  const [ttlSeconds, setTtlSeconds] = useState(60);
  const [dryRunVerified, setDryRunVerified] = useState(true);
  const [witnessId, setWitnessId] = useState('devon');
  const [consentPhrase, setConsentPhrase] = useState('');

  const [handoffOwner, setHandoffOwner] = useState('maya');
  const [handoffText, setHandoffText] = useState(
    'Off-grid in Hokkaido until Jan 5. Never flush cart-redis during peak traffic. Safe to shed promo-engine traffic. Wake me only for SEV-1 ledger stalls.',
  );

  const activeSaga = state.sagas[0];
  const pendingSagas = state.sagas.filter((s) => s.status === 'WAITING_FOR_WITNESS');

  async function submitRequest() {
    const res = await api.requestLease({
      incidentId: 'INC-2026-1224',
      requesterId,
      targetServiceId,
      action,
      ttlSeconds,
      ticketSeverity: severity,
      dryRunVerified,
      justification: `Saga UI break-glass request for ${action} on ${targetServiceId}`,
    });
    if (res.execution?.expectedConsentPhrase) {
      setConsentPhrase(res.execution.expectedConsentPhrase);
    }
    pushNotice(
      res.lease
        ? `Tier 0 lease minted: ${res.lease.leaseId}`
        : res.execution?.status === 'WAITING_FOR_WITNESS'
          ? `Saga paused at waitForTaskToken (${res.execution.requiredWitnesses} witness required)`
          : `Saga denied fail-closed: ${res.error ?? res.execution?.status}`,
      res.lease ? 'emerald' : res.execution?.status === 'WAITING_FOR_WITNESS' ? 'amber' : 'crimson',
    );
    onRefresh();
  }

  async function signWitness(executionId: string, wId: string, phrase: string) {
    const res = await api.submitWitness(executionId, wId, phrase);
    if (res.error) {
      pushNotice(`Witness rejected: ${res.error}`, 'crimson');
    } else if (res.lease) {
      pushNotice(`Dual-custody satisfied! Minted ${res.lease.leaseId}`, 'emerald');
    } else {
      pushNotice(`Witness recorded (${res.execution.witnesses.length}/${res.execution.requiredWitnesses})`, 'amber');
    }
    onRefresh();
  }

  async function recordHandoff() {
    await api.saveHandoff({
      ownerId: handoffOwner,
      rawNote: handoffText,
      dndMode: 'SEV1_ONLY',
      sourceType: 'voice_transcript',
    });
    pushNotice(`Saved ${handoffOwner}'s handoff note`, 'ice');
    onRefresh();
  }

  return (
    <div className="stack">
      <PageIntro eyebrow="Approvals" title="Two-person approval">
        Nobody can approve their own emergency fix. A colleague who is on duty must say yes — and the rules are checked again right before it runs.
      </PageIntro>
      <section className="panel">
        <div className="panel-header">
          <div className="panel-title">
            <GitBranch size={14} color="#a9cbdb" />
            How an emergency request gets approved
          </div>
          {activeSaga && (
            <span className="pill pill-ice mono">{activeSaga.executionId} · {activeSaga.status}</span>
          )}
        </div>
        <div className="panel-body">
          <SagaDiagram execution={activeSaga} />
        </div>
      </section>

      <div className="grid-2">
        <section className="panel">
          <div className="panel-header">
            <div className="panel-title">Ask for an emergency pass</div>
          </div>
          <div className="panel-body stack">
            <div className="grid-2" style={{ gap: 10 }}>
              <div className="field">
                <label>Who is asking</label>
                <select className="select" value={requesterId} onChange={(e) => setRequesterId(e.target.value)}>
                  {state.actors.map((a) => (
                    <option key={a.id} value={a.id}>{a.displayName} ({a.kind})</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Which service</label>
                <select className="select" value={targetServiceId} onChange={(e) => setTargetServiceId(e.target.value)}>
                  {state.services.map((s) => (
                    <option key={s.id} value={s.id}>{s.id} ({s.blastRadius})</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Action</label>
                <select className="select" value={action} onChange={(e) => setAction(e.target.value)}>
                  <option value="ReadDiagnostics">ReadDiagnostics (Tier 0)</option>
                  <option value="ShedTraffic">ShedTraffic (Tier 1)</option>
                  <option value="ToggleFeatureFlag">ToggleFeatureFlag (Tier 1)</option>
                  <option value="BreakHolidayDnd">BreakHolidayDnd (Tier 2 DND)</option>
                  <option value="FlushCache">FlushCache (FORBIDDEN)</option>
                  <option value="DeployRelease">DeployRelease (FORBIDDEN)</option>
                </select>
              </div>
              <div className="field">
                <label>How urgent / pass length (seconds)</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <select className="select" value={severity} onChange={(e) => setSeverity(e.target.value as 'SEV-1' | 'SEV-2' | 'SEV-3')}>
                    <option value="SEV-1">SEV-1</option>
                    <option value="SEV-2">SEV-2</option>
                    <option value="SEV-3">SEV-3</option>
                  </select>
                  <input className="input mono" type="number" min={5} max={900} value={ttlSeconds} onChange={(e) => setTtlSeconds(Number(e.target.value))} />
                </div>
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              <input type="checkbox" checked={dryRunVerified} onChange={(e) => setDryRunVerified(e.target.checked)} />
              I tested this as a dry run first
            </label>

            <button className="btn btn-ice" onClick={() => void submitRequest()}>
              Send for approval
            </button>
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <div className="panel-title">
              <UserCheck size={14} color="#dcc79a" />
              Waiting for a colleague to approve ({pendingSagas.length})
            </div>
          </div>
          <div className="panel-body stack">
            {pendingSagas.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                Nothing waiting. Send a request that changes something, and it will wait here for a colleague.
              </div>
            ) : (
              pendingSagas.map((exec) => (
                <div key={exec.executionId} className="lease-card" style={{ borderColor: 'rgba(220, 199, 154,0.45)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                      {exec.action} → {exec.targetServiceId}
                    </span>
                    <span className="pill pill-amber mono">
                      {exec.witnesses.length}/{exec.requiredWitnesses} WITNESS
                    </span>
                  </div>
                  <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    required phrase: {exec.expectedConsentPhrase}
                  </div>
                  <div className="field">
                    <label>Witness Signer (try alice to test self-approval block!)</label>
                    <select className="select" value={witnessId} onChange={(e) => setWitnessId(e.target.value)}>
                      {state.actors.filter((a) => a.kind === 'Human').map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.displayName} {a.onVacation ? '(Vacationing)' : '(On-Duty)'}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>Exact Consent Phrase</label>
                    <input
                      className="input mono"
                      value={consentPhrase}
                      onChange={(e) => setConsentPhrase(e.target.value)}
                      placeholder={exec.expectedConsentPhrase}
                    />
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    <button
                      className="btn btn-sm btn-emerald"
                      onClick={() => void signWitness(exec.executionId, witnessId, consentPhrase)}
                    >
                      Approve
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => setConsentPhrase(exec.expectedConsentPhrase)}
                    >
                      Fill in the phrase
                    </button>
                    <button
                      className="btn btn-sm btn-crimson"
                      onClick={() => void signWitness(exec.executionId, exec.requesterId, exec.expectedConsentPhrase)}
                    >
                      Try approving my own request
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      <section className="panel">
        <div className="panel-header">
          <div className="panel-title">
            <Mic size={14} color="#a9cbdb" />
            Owner's handoff note before leaving
          </div>
        </div>
        <div className="panel-body stack">
          <div className="grid-2" style={{ gap: 12 }}>
            <div className="stack" style={{ gap: 10 }}>
              <div className="field">
                <label>Who is going on holiday</label>
                <select className="select" value={handoffOwner} onChange={(e) => setHandoffOwner(e.target.value)}>
                  <option value="maya">Maya Lin (checkout-ledger / cart-redis)</option>
                  <option value="tomas">Tomas Rivera (promo-engine)</option>
                </select>
              </div>
              <div className="field">
                <label>What they said before leaving</label>
                <textarea className="textarea" rows={4} value={handoffText} onChange={(e) => setHandoffText(e.target.value)} />
              </div>
              <button className="btn btn-ice" onClick={() => void recordHandoff()}>
                Save handoff note
              </button>
            </div>
            <div className="stack" style={{ gap: 8 }}>
              {state.handoffs.map((h) => (
                <div key={h.id} style={{ background: 'var(--bg-code)', border: '1px solid var(--border-hairline)', borderRadius: 4, padding: 11 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <span className="mono" style={{ fontWeight: 700, fontSize: 11.5 }}>{h.ownerId}</span>
                    <span className="pill pill-amber mono">{h.dndMode}</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{h.rawNote}</div>
                  <div className="mono" style={{ fontSize: 10, color: '#ff8a6e', marginTop: 6 }}>
                    DO NOT TOUCH: {h.doNotTouch.join(' | ') || 'none parsed'}
                  </div>
                  <div className="mono" style={{ fontSize: 10, color: '#f2c66e', marginTop: 2 }}>
                    SAFE: {h.safeActions.join(' | ') || 'none parsed'}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
