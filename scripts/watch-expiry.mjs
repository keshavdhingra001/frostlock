#!/usr/bin/env node
/**
 * FROSTLOCK — watch a REAL AWS break-glass credential die on camera.
 *
 *   node scripts/watch-expiry.mjs                     # 60s lease against the deployed stack
 *   node scripts/watch-expiry.mjs --ttl 30            # shorter lease
 *   node scripts/watch-expiry.mjs --revoke-at 20      # hit the kill switch 20s in (IAM "revoke active sessions")
 *   node scripts/watch-expiry.mjs --simulate          # rehearse offline: same policy, local IAM evaluator, no AWS
 *
 * What happens (live mode):
 *  1. Reads FrostlockProdStack outputs via CloudFormation DescribeStacks.
 *  2. sts:AssumeRole on the BreakGlassRole with session tag frostlock:breakglass=true and an inline session policy:
 *       Allow dynamodb:DescribeTable on the leased table  +  Deny * when aws:CurrentTime >= lease expiry.
 *     (STS forces a 15-minute minimum session; the Deny is what kills it at exactly 00:00.)
 *  3. Every 500ms calls dynamodb:DescribeTable WITH THOSE TEMPORARY CREDENTIALS and prints ALLOWED / DENIED.
 *  4. After the flip, proves the STS token itself is still alive (sts:GetCallerIdentity can't be denied),
 *     so the denial comes from IAM policy evaluation, not from token expiry.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INFRA = path.join(ROOT, 'infra');
const policyLib = await import(pathToFileURL(path.join(INFRA, 'lambda', 'breakglass-policy.mjs')).href);
const { buildLeaseSessionPolicy, buildRevokeOlderSessionsPolicy, REVOKE_POLICY_NAME, STS_MIN_DURATION_SECONDS, roleNameFromArn } = policyLib;

// ---------- args ----------
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};
if (flag('help') || flag('h')) {
  console.log(fileURLToPath(import.meta.url).split('/').pop(), '[--ttl 60] [--interval 500] [--after 8] [--revoke-at N] [--stack FrostlockProdStack] [--region us-east-1] [--simulate]');
  process.exit(0);
}
const TTL = Math.min(Math.max(Number(opt('ttl', 60)), 5), 900);
const INTERVAL = Math.max(Number(opt('interval', 500)), 200);
const AFTER = Number(opt('after', 8));
const REVOKE_AT = opt('revoke-at') ? Number(opt('revoke-at')) : undefined;
const STACK = opt('stack', process.env.FROSTLOCK_STACK ?? 'FrostlockProdStack');
const REGION = opt('region', process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1');
const SIMULATE = flag('simulate');

// ---------- terminal styling ----------
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const esc = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const S = {
  bold: esc('1'), dim: esc('2'), red: esc('31'), green: esc('32'), yellow: esc('33'), blue: esc('34'),
  cyan: esc('36'), white: esc('97'), bgRed: esc('41;97;1'), bgGreen: esc('42;30;1'), bgBlue: esc('44;97;1'),
};
const W = Math.min(process.stdout.columns || 100, 110);
const line = (ch = '─') => S.dim(ch.repeat(W));
const center = (s, raw = s) => ' '.repeat(Math.max(0, Math.floor((W - raw.length) / 2))) + s;
const fmtClock = (ms) => {
  const sign = ms < 0 ? '+' : '-';
  const a = Math.abs(ms);
  const m = Math.floor(a / 60000);
  const sec = Math.floor((a % 60000) / 1000);
  const t = Math.floor((a % 1000) / 100);
  return `T${sign}${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${t}`;
};
const bar = (remainingMs) => {
  const width = 24;
  const frac = Math.max(0, Math.min(1, remainingMs / (TTL * 1000)));
  const full = Math.round(frac * width);
  const col = frac > 0.5 ? S.green : frac > 0.2 ? S.yellow : S.red;
  return col('█'.repeat(full)) + S.dim('░'.repeat(width - full));
};

const BIG_DENIED = [
  '██████  ███████ ███    ██ ██ ███████ ██████  ',
  '██   ██ ██      ████   ██ ██ ██      ██   ██ ',
  '██   ██ █████   ██ ██  ██ ██ █████   ██   ██ ',
  '██   ██ ██      ██  ██ ██ ██ ██      ██   ██ ',
  '██████  ███████ ██   ████ ██ ███████ ██████  ',
];

// ---------- AWS / simulated backends ----------
async function liveBackend() {
  const require = createRequire(path.join(INFRA, 'package.json'));
  let cfnLib, stsLib, ddbLib, iamLib;
  try {
    cfnLib = require('@aws-sdk/client-cloudformation');
    stsLib = require('@aws-sdk/client-sts');
    ddbLib = require('@aws-sdk/client-dynamodb');
    iamLib = require('@aws-sdk/client-iam');
  } catch {
    console.error(S.red('Missing AWS SDK in infra/node_modules. Run: npm --prefix infra ci'));
    process.exit(1);
  }
  const cfn = new cfnLib.CloudFormationClient({ region: REGION });
  let outputs;
  try {
    const res = await cfn.send(new cfnLib.DescribeStacksCommand({ StackName: STACK }));
    outputs = Object.fromEntries((res.Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]));
  } catch (err) {
    console.error(S.red(`Cannot read stack ${STACK} in ${REGION}: ${err?.message ?? err}`));
    console.error(S.dim('Deploy first (npm run deploy:aws) or pass --region / --stack. Rehearse offline with --simulate.'));
    process.exit(1);
  }
  const need = ['BreakGlassRoleArn', 'BreakGlassTargetTableName', 'BreakGlassTargetTableArn'];
  for (const k of need) {
    if (!outputs[k]) {
      console.error(S.red(`Stack output ${k} missing — redeploy the latest stack (npm run deploy:aws).`));
      process.exit(1);
    }
  }
  const sts = new stsLib.STSClient({ region: REGION });
  const me = await sts.send(new stsLib.GetCallerIdentityCommand({}));

  return {
    mode: 'LIVE AWS',
    operator: me.Arn,
    account: me.Account,
    roleArn: outputs.BreakGlassRoleArn,
    tableName: outputs.BreakGlassTargetTableName,
    tableArn: outputs.BreakGlassTargetTableArn,
    async mint({ leaseId, policy }) {
      const res = await sts.send(
        new stsLib.AssumeRoleCommand({
          RoleArn: outputs.BreakGlassRoleArn,
          RoleSessionName: `frostlock-${leaseId}`.slice(0, 64),
          DurationSeconds: STS_MIN_DURATION_SECONDS,
          Policy: JSON.stringify(policy),
          Tags: [
            { Key: 'frostlock:breakglass', Value: 'true' },
            { Key: 'frostlock:lease-id', Value: leaseId },
            { Key: 'frostlock:principal', Value: 'watch-expiry' },
          ],
        }),
      );
      const creds = {
        accessKeyId: res.Credentials.AccessKeyId,
        secretAccessKey: res.Credentials.SecretAccessKey,
        sessionToken: res.Credentials.SessionToken,
        expiration: res.Credentials.Expiration,
      };
      this.leaseDdb = new ddbLib.DynamoDBClient({ region: REGION, credentials: creds, maxAttempts: 1 });
      this.leaseSts = new stsLib.STSClient({ region: REGION, credentials: creds, maxAttempts: 1 });
      return { accessKeyId: creds.accessKeyId, stsExpiration: creds.expiration, assumedRoleArn: res.AssumedRoleUser?.Arn };
    },
    async call() {
      try {
        const out = await this.leaseDdb.send(new ddbLib.DescribeTableCommand({ TableName: outputs.BreakGlassTargetTableName }));
        return { allowed: true, detail: `TableStatus=${out.Table?.TableStatus}` };
      } catch (err) {
        const msg = String(err?.message ?? err);
        const reason = /explicit deny in a session policy/i.test(msg)
          ? 'explicit deny in a session policy'
          : /explicit deny in an identity-based policy/i.test(msg)
            ? 'explicit deny in an identity-based policy (kill switch)'
            : msg.slice(0, 80);
        return { allowed: false, code: err?.name ?? 'Error', detail: reason };
      }
    },
    async tokenStillAlive() {
      const out = await this.leaseSts.send(new stsLib.GetCallerIdentityCommand({}));
      return out.Arn;
    },
    async killSwitch() {
      const iam = new iamLib.IAMClient({ region: REGION });
      await iam.send(
        new iamLib.PutRolePolicyCommand({
          RoleName: roleNameFromArn(outputs.BreakGlassRoleArn),
          PolicyName: REVOKE_POLICY_NAME,
          PolicyDocument: JSON.stringify(buildRevokeOlderSessionsPolicy(Date.now())),
        }),
      );
    },
  };
}

function simulatedBackend() {
  // Same session policy, evaluated by a tiny local IAM evaluator (explicit Deny > Allow > implicit deny).
  let policy;
  let issuedAt = 0;
  let revokeDoc;
  const evalDoc = (doc, now) => {
    let allowed = false;
    for (const s of doc.Statement) {
      const c = s.Condition ?? {};
      const ok = Object.entries(c).every(([op, kv]) =>
        Object.entries(kv).every(([k, v]) => {
          const actual = k === 'aws:CurrentTime' ? now : k === 'aws:TokenIssueTime' ? issuedAt : undefined;
          if (actual === undefined) return true; // principal tag present in simulation
          return op === 'DateLessThan' ? actual < Date.parse(v) : op === 'DateGreaterThanEquals' ? actual >= Date.parse(v) : actual > Date.parse(v);
        }),
      );
      if (!ok) continue;
      if (s.Effect === 'Deny') return { allowed: false, why: doc === revokeDoc ? 'explicit deny in an identity-based policy (kill switch)' : 'explicit deny in a session policy' };
      allowed = true;
    }
    return { allowed, why: allowed ? '' : 'no matching allow' };
  };
  return {
    mode: 'SIMULATED (no AWS calls)',
    operator: 'arn:aws:iam::111122223333:user/rehearsal',
    account: '111122223333',
    roleArn: 'arn:aws:iam::111122223333:role/FrostlockProdStack-BreakGlassExecutionRole',
    tableName: 'frostlock-breakglass-target',
    tableArn: 'arn:aws:dynamodb:us-east-1:111122223333:table/frostlock-breakglass-target',
    async mint({ policy: p }) {
      policy = p;
      issuedAt = Date.now();
      return { accessKeyId: 'ASIASIMULATED0000000', stsExpiration: new Date(issuedAt + STS_MIN_DURATION_SECONDS * 1000), assumedRoleArn: 'assumed-role/BreakGlass/frostlock-sim' };
    },
    async call() {
      await new Promise((r) => setTimeout(r, 25 + Math.random() * 30));
      const now = Date.now();
      if (revokeDoc) {
        const r = evalDoc(revokeDoc, now);
        if (!r.allowed && r.why.includes('kill')) return { allowed: false, code: 'AccessDeniedException', detail: r.why };
      }
      const r = evalDoc(policy, now);
      return r.allowed ? { allowed: true, detail: 'TableStatus=ACTIVE' } : { allowed: false, code: 'AccessDeniedException', detail: r.why };
    },
    async tokenStillAlive() {
      return 'arn:aws:sts::111122223333:assumed-role/BreakGlass/frostlock-sim';
    },
    async killSwitch() {
      revokeDoc = buildRevokeOlderSessionsPolicy(Date.now() + 1000);
    },
  };
}

// ---------- main ----------
const backend = SIMULATE ? simulatedBackend() : await liveBackend();
const leaseId = `lease-${Date.now().toString(36)}`;
const mintedAt = Date.now();
const expiresAtMs = Math.ceil((mintedAt + TTL * 1000) / 1000) * 1000;
const policy = buildLeaseSessionPolicy({
  actions: ['dynamodb:DescribeTable'],
  resources: [backend.tableArn],
  expiresAtMs,
  leaseId,
});

console.log('\n' + line('━'));
console.log(center(S.bold(S.cyan('❄  F R O S T L O C K   ·   E P H E M E R A L   B R E A K - G L A S S  ❄')), '❄  F R O S T L O C K   ·   E P H E M E R A L   B R E A K - G L A S S  ❄'));
console.log(line('━'));
const kv = (k, v) => console.log(`  ${S.dim(k.padEnd(20))} ${v}`);
kv('mode', SIMULATE ? S.yellow(backend.mode) : S.bgBlue(` ${backend.mode} `) + S.dim(`  region ${REGION}`));
kv('operator', backend.operator);
kv('break-glass role', backend.roleArn);
kv('leased action', S.bold('dynamodb:DescribeTable') + S.dim('  (nothing else)'));
kv('leased resource', backend.tableName);
kv('lease TTL', `${TTL}s  →  dies at ${S.bold(new Date(expiresAtMs).toISOString().replace('.000Z', 'Z'))}`);
kv('session policy', S.dim(`Allow leased action · Deny * if aws:CurrentTime >= ${new Date(expiresAtMs).toISOString().replace('.000Z', 'Z')}`));
if (REVOKE_AT !== undefined) kv('kill switch', S.yellow(`IAM revoke-active-sessions at T+${REVOKE_AT}s`));

let minted;
try {
  minted = await backend.mint({ leaseId, policy });
} catch (err) {
  console.error(S.red(`\n  sts:AssumeRole failed: ${err?.name}: ${err?.message}`));
  console.error(S.dim('  Your identity needs sts:AssumeRole + sts:TagSession on the BreakGlassRole (AdministratorAccess has both).'));
  process.exit(1);
}
const stsLeft = Math.round((new Date(minted.stsExpiration).getTime() - Date.now()) / 1000);
kv('STS credentials', `${S.bold(minted.accessKeyId)}  ${S.dim(`(AWS says token valid ${Math.floor(stsLeft / 60)}m${String(stsLeft % 60).padStart(2, '0')}s — FROSTLOCK says ${TTL}s)`)}`);
console.log(line());

let allowedCount = 0;
let deniedCount = 0;
let firstDenyAt;
let flipped = false;
let revoked = false;
let lastAllowedAt;
const stopAt = expiresAtMs + AFTER * 1000;

while (Date.now() < stopAt) {
  const tickStart = Date.now();
  if (REVOKE_AT !== undefined && !revoked && tickStart - mintedAt >= REVOKE_AT * 1000) {
    revoked = true;
    try {
      await backend.killSwitch();
      console.log('\n' + center(S.bgRed('  ⚡ KILL SWITCH: iam:PutRolePolicy Deny * WHERE aws:TokenIssueTime < now  ⚡  '), '  ⚡ KILL SWITCH: iam:PutRolePolicy Deny * WHERE aws:TokenIssueTime < now  ⚡  ') + '\n');
      console.log(S.dim('  (IAM is eventually consistent — the revoke typically lands within a few seconds)\n'));
    } catch (err) {
      console.log(S.red(`  kill switch failed: ${err?.name}: ${err?.message}`));
    }
  }
  const t0 = Date.now();
  const res = await backend.call();
  const latency = Date.now() - t0;
  const remaining = expiresAtMs - t0;
  const clock = fmtClock(remaining);

  if (res.allowed) {
    allowedCount += 1;
    lastAllowedAt = t0;
    console.log(
      `  ${S.bold(remaining > 0 ? S.white(clock) : S.red(clock))}  ${bar(remaining)}  ${S.bgGreen(' ✔ ALLOWED ')}  ${S.green('dynamodb:DescribeTable')} ${S.dim(`${res.detail} · ${latency}ms`)}`,
    );
  } else {
    deniedCount += 1;
    if (!flipped) {
      flipped = true;
      firstDenyAt = t0;
      console.log('');
      for (const l of BIG_DENIED) console.log(center(S.red(S.bold(l)), l));
      const sub = remaining <= 0 ? `credential severed ${Math.abs(remaining)}ms after lease expiry · by IAM, not by a timer in our code` : `credential severed by kill switch with ${(remaining / 1000).toFixed(1)}s of lease left`;
      console.log('\n' + center(S.bold(S.red(sub)), sub) + '\n');
    }
    console.log(
      `  ${S.bold(S.red(clock))}  ${bar(remaining)}  ${S.bgRed(' ✘ DENIED  ')}  ${S.red(res.code)} ${S.dim(`${res.detail} · ${latency}ms`)}`,
    );
  }
  const wait = INTERVAL - (Date.now() - tickStart);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

console.log(line());
let alive = '';
try {
  alive = await backend.tokenStillAlive();
} catch (err) {
  alive = `(${err?.name ?? 'error'})`;
}
const stsLeftEnd = Math.round((new Date(minted.stsExpiration).getTime() - Date.now()) / 1000);
console.log(`  ${S.bold('Proof the token is still "valid" to STS')}  sts:GetCallerIdentity → ${S.cyan(alive)}`);
console.log(`  ${S.dim(`STS would have honoured these credentials for another ${Math.floor(stsLeftEnd / 60)}m${String(stsLeftEnd % 60).padStart(2, '0')}s. FROSTLOCK's session-policy Deny ended them at 00:00.`)}`);
console.log(line());
const summary = [
  `${S.green(`${allowedCount} allowed`)}`,
  `${S.red(`${deniedCount} denied`)}`,
  firstDenyAt ? `first deny at ${S.bold(fmtClock(expiresAtMs - firstDenyAt))}` : S.yellow('no deny observed'),
  lastAllowedAt ? `last allow at ${fmtClock(expiresAtMs - lastAllowedAt)}` : '',
].filter(Boolean).join('  ·  ');
console.log(`  ${summary}`);
console.log(line('━') + '\n');
process.exitCode = flipped ? 0 : 2;
