import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, randomId, sha256Hex, signCanonical, verifyCanonical, type FrostlockKeyring } from './crypto.js';
import type { LedgerEntry } from './domain.js';
import { loadPersistedLedgerEntries } from './persistence.js';

export const GENESIS_HASH = '0'.repeat(64);

export interface LedgerVerificationResult {
  valid: boolean;
  count: number;
  headHash: string;
  brokenAtSeq?: number;
  reason?: string;
  verifiedAtIso: string;
}

export class ImmutableAuditLedger {
  private entries: LedgerEntry[] = [];
  private readonly keyring: FrostlockKeyring;
  private readonly persistPath?: string;

  constructor(keyring: FrostlockKeyring, persistPath?: string) {
    this.keyring = keyring;
    this.persistPath = persistPath;
    if (this.persistPath) {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      const loaded = loadPersistedLedgerEntries(this.persistPath);
      if (loaded.length > 0) {
        const verification = this.verifyEntries(loaded);
        if (!verification.valid) {
          throw new Error(
            `FAIL-CLOSED: Persisted audit ledger at ${this.persistPath} failed integrity verification at seq ${verification.brokenAtSeq}: ${verification.reason}`,
          );
        }
        this.entries = loaded;
      }
    }
  }

  getHeadHash(): string {
    return this.entries.length === 0 ? GENESIS_HASH : this.entries[this.entries.length - 1].entryHash;
  }

  list(limit?: number): LedgerEntry[] {
    if (typeof limit === 'number' && limit > 0) {
      return this.entries.slice(-limit);
    }
    return [...this.entries];
  }

  append(input: {
    eventType: LedgerEntry['eventType'];
    actor: string;
    serviceId?: string;
    leaseId?: string;
    summary: string;
    payload?: Record<string, unknown>;
    timestampIso?: string;
  }): LedgerEntry {
    const prevHash = this.getHeadHash();
    const seq = this.entries.length + 1;
    const id = randomId('evt');
    const timestampIso = input.timestampIso ?? new Date().toISOString();
    const payload = input.payload ?? {};

    const unsigned = {
      seq,
      id,
      timestampIso,
      eventType: input.eventType,
      actor: input.actor,
      serviceId: input.serviceId ?? null,
      leaseId: input.leaseId ?? null,
      summary: input.summary,
      payload,
      prevHash,
    };

    const entryHash = sha256Hex(`${prevHash}|${canonicalJson(unsigned)}`);
    const signatureHex = signCanonical(this.keyring, { entryHash, seq, prevHash });

    const entry: LedgerEntry = {
      seq,
      id,
      timestampIso,
      eventType: input.eventType,
      actor: input.actor,
      serviceId: input.serviceId,
      leaseId: input.leaseId,
      summary: input.summary,
      payload,
      prevHash,
      entryHash,
      signatureHex,
      signerKeyId: this.keyring.keyId,
    };

    this.entries.push(entry);
    if (this.persistPath) {
      fs.appendFileSync(this.persistPath, `${canonicalJson(entry)}\n`, 'utf8');
    }
    return entry;
  }

  verifyEntries(entries: LedgerEntry[]): LedgerVerificationResult {
    let expectedPrev = GENESIS_HASH;
    for (const entry of entries) {
      if (entry.prevHash !== expectedPrev) {
        return {
          valid: false,
          count: entries.length,
          headHash: entries.length > 0 ? entries[entries.length - 1].entryHash : GENESIS_HASH,
          brokenAtSeq: entry.seq,
          reason: `prevHash mismatch at seq ${entry.seq}`,
          verifiedAtIso: new Date().toISOString(),
        };
      }
      const unsigned = {
        seq: entry.seq,
        id: entry.id,
        timestampIso: entry.timestampIso,
        eventType: entry.eventType,
        actor: entry.actor,
        serviceId: entry.serviceId ?? null,
        leaseId: entry.leaseId ?? null,
        summary: entry.summary,
        payload: entry.payload,
        prevHash: entry.prevHash,
      };
      const recomputedHash = sha256Hex(`${entry.prevHash}|${canonicalJson(unsigned)}`);
      if (recomputedHash !== entry.entryHash) {
        return {
          valid: false,
          count: entries.length,
          headHash: entries.length > 0 ? entries[entries.length - 1].entryHash : GENESIS_HASH,
          brokenAtSeq: entry.seq,
          reason: `entryHash mismatch at seq ${entry.seq} (payload tampered)`,
          verifiedAtIso: new Date().toISOString(),
        };
      }
      const sigOk = verifyCanonical(
        this.keyring.publicKey,
        { entryHash: entry.entryHash, seq: entry.seq, prevHash: entry.prevHash },
        entry.signatureHex,
      );
      if (!sigOk) {
        return {
          valid: false,
          count: entries.length,
          headHash: entries.length > 0 ? entries[entries.length - 1].entryHash : GENESIS_HASH,
          brokenAtSeq: entry.seq,
          reason: `Ed25519 attestation signature invalid at seq ${entry.seq}`,
          verifiedAtIso: new Date().toISOString(),
        };
      }
      expectedPrev = entry.entryHash;
    }

    return {
      valid: true,
      count: entries.length,
      headHash: expectedPrev,
      verifiedAtIso: new Date().toISOString(),
    };
  }

  verify(): LedgerVerificationResult {
    return this.verifyEntries(this.entries);
  }

  simulateTamperProof(targetSeq?: number): {
    targetSeq: number;
    originalValid: boolean;
    tamperedResult: LedgerVerificationResult;
    note: string;
  } {
    const cloned: LedgerEntry[] = JSON.parse(JSON.stringify(this.entries));
    if (cloned.length === 0) {
      throw new Error('Ledger is empty; cannot simulate tamper check.');
    }
    const idx = targetSeq ? cloned.findIndex((e) => e.seq === targetSeq) : Math.max(0, Math.floor(cloned.length / 2));
    const chosen = cloned[idx >= 0 ? idx : 0];
    chosen.summary = `${chosen.summary} [MUTATED-1-BYTE]`;
    return {
      targetSeq: chosen.seq,
      originalValid: this.verify().valid,
      tamperedResult: this.verifyEntries(cloned),
      note: 'Tested on an in-memory clone; live audit ledger remains untouched and valid.',
    };
  }

  reset(): void {
    this.entries = [];
    if (this.persistPath && fs.existsSync(this.persistPath)) {
      fs.writeFileSync(this.persistPath, '', 'utf8');
    }
  }
}
