import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FrostlockKeyring } from './crypto.js';
import type { LedgerEntry, VacationHandoff } from './domain.js';

export interface PersistentPaths {
  dir: string;
  keyPairPath: string;
  ledgerPath: string;
  handoffsPath: string;
}

export function resolvePersistentPaths(dataDir: string): PersistentPaths {
  return {
    dir: dataDir,
    keyPairPath: path.join(dataDir, 'signer-ed25519.json'),
    ledgerPath: path.join(dataDir, 'audit-ledger.jsonl'),
    handoffsPath: path.join(dataDir, 'handoffs.json'),
  };
}

/**
 * Loads or initializes an Ed25519 signing keypair inside `dataDir` so persisted
 * hash-chained ledger entries remain cryptographically verifiable across restarts.
 */
export function loadOrCreatePersistentKeyring(dataDir: string): FrostlockKeyring {
  const paths = resolvePersistentPaths(dataDir);
  fs.mkdirSync(paths.dir, { recursive: true });

  if (fs.existsSync(paths.keyPairPath)) {
    const saved = JSON.parse(fs.readFileSync(paths.keyPairPath, 'utf8')) as {
      keyId: string;
      publicKeyPem: string;
      privateKeyPem: string;
    };
    return {
      keyId: saved.keyId,
      publicKeyPem: saved.publicKeyPem,
      publicKey: crypto.createPublicKey(saved.publicKeyPem),
      privateKey: crypto.createPrivateKey(saved.privateKeyPem),
    };
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const keyDigest = crypto.createHash('sha256').update(publicKeyPem).digest('hex').slice(0, 12);
  const keyId = `ed25519-${keyDigest}`;

  fs.writeFileSync(
    paths.keyPairPath,
    JSON.stringify({ keyId, publicKeyPem, privateKeyPem }, null, 2),
    { encoding: 'utf8', mode: 0o600 },
  );

  return { keyId, publicKeyPem, publicKey, privateKey };
}

export function loadPersistedLedgerEntries(ledgerPath: string): LedgerEntry[] {
  if (!fs.existsSync(ledgerPath)) return [];
  const raw = fs.readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as LedgerEntry);
}

export function savePersistedHandoffs(handoffsPath: string, handoffs: VacationHandoff[]): void {
  fs.mkdirSync(path.dirname(handoffsPath), { recursive: true });
  fs.writeFileSync(handoffsPath, JSON.stringify(handoffs, null, 2), 'utf8');
}

export function loadPersistedHandoffs(handoffsPath: string): VacationHandoff[] | null {
  if (!fs.existsSync(handoffsPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(handoffsPath, 'utf8')) as VacationHandoff[];
  } catch {
    return null;
  }
}
