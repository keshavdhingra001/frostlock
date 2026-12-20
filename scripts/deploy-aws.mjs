#!/usr/bin/env node
/**
 * FROSTLOCK one-command AWS deploy.
 *
 *   npm run deploy:aws                      # preflight -> bundle Lambdas -> tests -> (bootstrap) -> cdk deploy -> URLs
 *   npm run deploy:aws -- --synth-only      # no AWS needed: build + test + synth CloudFormation into infra/cdk.out
 *   npm run deploy:aws -- --destroy         # tear everything down (cdk destroy)
 *
 * Options:
 *   --region us-east-1        (default: $AWS_REGION or us-east-1)
 *   --retain                  keep DynamoDB ledgers + KMS key on destroy (production mode; default is demo mode = delete all)
 *   --x86 | --arm64           Fargate CPU arch (default: same as this machine, so Docker never emulates)
 *   --no-cloudfront           skip CloudFront (HTTP-only ALB URL; browser mic features need HTTPS)
 *   --skip-preflight --skip-tests --no-invoke
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INFRA = path.join(ROOT, 'infra');
const OUTPUTS_FILE = path.join(INFRA, 'cdk-outputs.json');
const isWin = process.platform === 'win32';
const npmBin = isWin ? 'npm.cmd' : 'npm';
const npxBin = isWin ? 'npx.cmd' : 'npx';

const args = process.argv.slice(2);
const has = (f) => args.includes(`--${f}`);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : dflt;
};

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const esc = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = esc('1');
const cyan = esc('36');
const green = esc('32');
const red = esc('31');
const dim = esc('2');

const region = opt('region', process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1');
const stackName = opt('stack', 'FrostlockProdStack');
const arch = has('x86') ? 'x86_64' : has('arm64') ? 'arm64' : process.arch === 'arm64' ? 'arm64' : 'x86_64';
const env = { ...process.env, AWS_REGION: region, AWS_DEFAULT_REGION: region, CDK_DEFAULT_REGION: region };

const step = (n, total, msg) => console.log(`\n${cyan(bold(`[${n}/${total}]`))} ${bold(msg)}`);
function run(cmd, cmdArgs, { cwd = INFRA, allowFail = false } = {}) {
  console.log(dim(`  $ ${cmd} ${cmdArgs.join(' ')}`));
  const res = spawnSync(cmd, cmdArgs, { cwd, stdio: 'inherit', shell: isWin, env });
  if (res.status !== 0 && !allowFail) {
    console.error(red(`\n✘ Command failed (exit ${res.status}). Scroll up for the error; docs/DEPLOY.md has a troubleshooting table.`));
    process.exit(res.status ?? 1);
  }
  return res.status === 0;
}

const contextArgs = [
  '-c', `retainData=${has('retain') ? 'true' : 'false'}`,
  '-c', `cpuArchitecture=${arch}`,
  '-c', `cloudFront=${has('no-cloudfront') ? 'false' : 'true'}`,
  '-c', `stackName=${stackName}`,
  ...(process.env.FROSTLOCK_BEDROCK_MODEL_ID ? ['-c', `bedrockModelId=${process.env.FROSTLOCK_BEDROCK_MODEL_ID}`] : []),
];
// cdk.json already sets "app": "node dist/bin/frostlock.js" (no --app flag: keeps Windows shell quoting safe)
const cdkApp = [];

console.log(bold(cyan('\n  ❄  FROSTLOCK → AWS')) + dim(`   stack=${stackName} region=${region} fargate=${arch} ${has('retain') ? 'mode=production(retain)' : 'mode=demo(destroyable)'}`));

if (!fs.existsSync(path.join(INFRA, 'node_modules', 'aws-cdk-lib'))) {
  console.log(dim('  installing infra dependencies (first run only)...'));
  run(npmBin, ['ci']);
}

// ---------- destroy ----------
if (has('destroy')) {
  step(1, 2, `Building CDK app to destroy ${stackName}`);
  run(npmBin, ['run', 'build']);
  step(2, 2, `cdk destroy ${stackName} (${region})`);
  run(npxBin, ['cdk', 'destroy', stackName, '--force', ...cdkApp, ...contextArgs]);
  console.log(green(bold('\n✔ Stack deleted.')) + ' Leftovers to check in the console: CloudWatch log groups named /aws/lambda/' + stackName + '-* (pennies) and the CDKToolkit bootstrap stack (free when idle; its ECR repo holds the old image, a few cents/month).');
  if (has('retain')) console.log(dim('  --retain was used: DynamoDB ledger tables and the KMS key were kept on purpose. Delete them manually if you no longer need the audit trail.'));
  process.exit(0);
}

const synthOnly = has('synth-only');
const total = synthOnly ? 3 : 6;
let n = 0;

// ---------- 1. preflight ----------
let facts = {};
if (!synthOnly && !has('skip-preflight')) {
  step(++n, total, 'Preflight: Node, Docker, AWS credentials, region, CDK bootstrap, Bedrock Nova');
  const { runPreflight, printPreflight } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'aws-preflight.mjs')).href);
  const pre = await runPreflight({ region, invoke: !has('no-invoke'), stackName });
  printPreflight(pre);
  facts = pre.facts;
  if (!pre.ok) process.exit(1);
} else if (!synthOnly) {
  n += 1;
}

// ---------- 2. bundle + compile ----------
step(++n, total, 'Bundling Lambdas (Cedar WASM + policies) and compiling the CDK app');
run(npmBin, ['run', 'build']);

// ---------- 3. tests ----------
if (!has('skip-tests')) {
  step(++n, total, 'Running CDK security assertions + Lambda handler tests');
  run(npmBin, ['test']);
} else n += 1;

if (synthOnly) {
  step(++n, total, 'Synthesizing CloudFormation (no AWS credentials needed)');
  run(npxBin, ['cdk', 'synth', ...cdkApp, ...contextArgs, '-q']);
  console.log(green(bold('\n✔ Synth complete: infra/cdk.out/' + stackName + '.template.json')));
  process.exit(0);
}

// ---------- 4. bootstrap ----------
step(++n, total, 'CDK bootstrap (one-time per account/region)');
if (facts.bootstrapped) console.log(green('  ✔ already bootstrapped'));
else if (facts.account) run(npxBin, ['cdk', 'bootstrap', `aws://${facts.account}/${region}`, ...cdkApp, ...contextArgs]);
else run(npxBin, ['cdk', 'bootstrap', ...cdkApp, ...contextArgs]);

// ---------- 5. deploy ----------
step(++n, total, `cdk deploy ${stackName}  (first deploy ≈ 10–15 min: Docker image build + CloudFront)`);
run(npxBin, [
  'cdk', 'deploy', stackName, ...cdkApp, ...contextArgs,
  '--require-approval', 'never',
  '--outputs-file', OUTPUTS_FILE,
]);

// ---------- 6. outputs ----------
step(++n, total, 'Done — your FROSTLOCK on AWS');
let outputs = {};
try {
  outputs = JSON.parse(fs.readFileSync(OUTPUTS_FILE, 'utf8'))[stackName] ?? {};
} catch {
  /* ignore */
}
const show = (k, label) => outputs[k] && console.log(`  ${label.padEnd(28)} ${bold(outputs[k])}`);
show('AppUrl', 'App (open this)');
show('LoadBalancerUrl', 'ALB (direct, HTTP)');
show('AvpPolicyStoreId', 'Verified Permissions store');
show('StateMachineArn', 'Step Functions saga');
show('BreakGlassRoleArn', 'Break-glass role');
show('BreakGlassTargetTableName', 'Leased demo table');
show('HttpApiEndpoint', 'HTTP API (SigV4)');
console.log(`
${bold('Next steps')}
  1. Open the App URL ${dim('(CloudFront can take a few minutes to go live after the first deploy)')}
  2. Film the expiring credential:   ${cyan(`node scripts/watch-expiry.mjs --region ${region}`)}
     Kill-switch variant:            ${cyan(`node scripts/watch-expiry.mjs --region ${region} --ttl 90 --revoke-at 20`)}
  3. Console shots for the video: see docs/DEPLOY.md §6
  4. Tear down when finished:        ${cyan(`npm run deploy:aws -- --destroy --region ${region}`)}   ${dim('(~$1.5/day while running)')}
`);
