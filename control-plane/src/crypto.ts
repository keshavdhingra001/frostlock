import crypto from 'node:crypto';
import type { RuntimeMode, SignedLeasePayload, SignedLeaseToken, StsSessionProjection } from './domain.js';

export interface FrostlockKeyring {
  keyId: string;
  publicKeyPem: string;
  publicKey: crypto.KeyObject;
  privateKey: crypto.KeyObject;
}

export function createKeyring(seedLabel = 'frostlock-control-plane-ed25519'): FrostlockKeyring {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyDigest = crypto.createHash('sha256').update(publicKeyPem).update(seedLabel).digest('hex').slice(0, 12);
  return {
    keyId: `ed25519-${keyDigest}`,
    publicKeyPem,
    publicKey,
    privateKey,
  };
}

export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(',')}}`;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function signCanonical(keyring: FrostlockKeyring, value: unknown): string {
  const bytes = Buffer.from(canonicalJson(value), 'utf8');
  return crypto.sign(null, bytes, keyring.privateKey).toString('hex');
}

export function verifyCanonical(publicKey: crypto.KeyObject, value: unknown, signatureHex: string): boolean {
  try {
    const bytes = Buffer.from(canonicalJson(value), 'utf8');
    const sig = Buffer.from(signatureHex, 'hex');
    if (sig.length !== 64) return false;
    return crypto.verify(null, bytes, publicKey, sig);
  } catch {
    return false;
  }
}

export function mintSignedLeaseToken(keyring: FrostlockKeyring, payload: SignedLeasePayload): SignedLeaseToken {
  const bodyB64 = Buffer.from(canonicalJson(payload), 'utf8').toString('base64url');
  const signatureHex = crypto
    .sign(null, Buffer.from(bodyB64, 'utf8'), keyring.privateKey)
    .toString('hex');
  return {
    payload,
    tokenString: `${bodyB64}.${signatureHex}`,
    signatureHex,
    signerKeyId: keyring.keyId,
  };
}

export function verifySignedLeaseToken(
  publicKey: crypto.KeyObject,
  tokenString: string,
  nowMs = Date.now(),
): { valid: true; payload: SignedLeasePayload } | { valid: false; reason: string } {
  const parts = tokenString.split('.');
  if (parts.length !== 2) return { valid: false, reason: 'MALFORMED_TOKEN' };
  const [bodyB64, signatureHex] = parts;
  if (!bodyB64 || !signatureHex) return { valid: false, reason: 'MISSING_TOKEN_SEGMENT' };

  let sig: Buffer;
  try {
    sig = Buffer.from(signatureHex, 'hex');
  } catch {
    return { valid: false, reason: 'INVALID_SIGNATURE_HEX' };
  }
  if (sig.length !== 64) return { valid: false, reason: 'INVALID_SIGNATURE_LENGTH' };

  const ok = crypto.verify(null, Buffer.from(bodyB64, 'utf8'), publicKey, sig);
  if (!ok) return { valid: false, reason: 'INVALID_SIGNATURE' };

  let payload: SignedLeasePayload;
  try {
    payload = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8')) as SignedLeasePayload;
  } catch {
    return { valid: false, reason: 'INVALID_PAYLOAD_JSON' };
  }

  if (!payload.leaseId || !payload.targetServiceId || !payload.principalId) {
    return { valid: false, reason: 'MISSING_REQUIRED_CLAIM' };
  }
  if (!payload.stsBreakglassTag) {
    return { valid: false, reason: 'MISSING_STS_BREAKGLASS_TAG' };
  }
  if (typeof payload.expiresAtMs !== 'number' || nowMs >= payload.expiresAtMs) {
    return { valid: false, reason: 'LEASE_EXPIRED' };
  }
  if (typeof payload.issuedAtMs !== 'number' || nowMs + 5000 < payload.issuedAtMs) {
    return { valid: false, reason: 'LEASE_NOT_YET_VALID' };
  }
  return { valid: true, payload };
}

export function buildStsSessionProjection(params: {
  mode: RuntimeMode;
  principalId: string;
  targetServiceId: string;
  action: string;
  tier: 0 | 1 | 2;
  leaseId: string;
  expiresAtMs: number;
  awsAccountId?: string;
}): StsSessionProjection {
  const account = params.awsAccountId ?? '000000000000';
  const sessionName = `frostlock-${params.leaseId}`.slice(0, 64);
  const expiresAtIso = new Date(params.expiresAtMs).toISOString();
  const isRead = params.action === 'ReadDiagnostics';
  const allowedActions = isRead
    ? ['cloudwatch:GetMetricData', 'logs:FilterLogEvents', 'ssm:DescribeInstanceInformation']
    : ['ssm:SendCommand', 'appconfig:StartDeployment'];

  const inlinePolicy = {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'FrostlockScopedBreakglass',
        Effect: 'Allow',
        Action: allowedActions,
        Resource: [`arn:aws:ssm:*:*:managed-instance/${params.targetServiceId}*`, `arn:aws:appconfig:*:*:application/${params.targetServiceId}*`],
        Condition: {
          StringEquals: {
            'aws:RequestTag/frostlock:breakglass': 'true',
            'aws:ResourceTag/frostlock:service': params.targetServiceId,
          },
        },
      },
      {
        Sid: 'DenyTagRemoval',
        Effect: 'Deny',
        Action: ['sts:TagSession', 'iam:*', 'rds:Delete*', 'dynamodb:Delete*'],
        Resource: '*',
      },
    ],
  };

  return {
    mode: params.mode,
    roleArn: `arn:aws:iam::${account}:role/FrostlockBreakGlass-Tier${params.tier}`,
    sessionName,
    externalId: `flk-${params.leaseId}`,
    tags: {
      'frostlock:breakglass': 'true',
      'frostlock:lease-id': params.leaseId,
      'frostlock:principal': params.principalId,
      'frostlock:service': params.targetServiceId,
      'frostlock:tier': String(params.tier),
      'frostlock:action': params.action,
    },
    inlinePolicy,
    expiresAtIso,
    note:
      params.mode === 'AWS_LIVE'
        ? 'Issued via live AWS STS AssumeRole with session tags and scope-down policy.'
        : 'LOCAL_SIM synthesized STS session policy projection (no live AWS credentials configured).',
  };
}

export function signRawString(keyring: FrostlockKeyring, text: string): string {
  return crypto.sign(null, Buffer.from(text, 'utf8'), keyring.privateKey).toString('hex');
}

export function randomId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
}
