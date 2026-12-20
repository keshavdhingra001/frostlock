#!/usr/bin/env node
/**
 * FROSTLOCK AWS preflight: checks everything `npm run deploy:aws` needs and prints EXACTLY what to fix.
 *
 *   node scripts/aws-preflight.mjs            # full check (includes a ~$0.0001 Nova "ping" via Bedrock Converse)
 *   node scripts/aws-preflight.mjs --no-invoke  # skip the Bedrock test call
 *   node scripts/aws-preflight.mjs --json       # machine-readable result (used by deploy-aws.mjs)
 *
 * Region: AWS_REGION (default us-east-1). Model: FROSTLOCK_BEDROCK_MODEL_ID (default us.amazon.nova-pro-v1:0).
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INFRA = path.join(ROOT, 'infra');

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const green = c('32');
const red = c('31');
const yellow = c('33');
const bold = c('1');
const dim = c('2');
const cyan = c('36');

export const DEFAULT_REGION = 'us-east-1';
export const DEFAULT_MODEL_ID = 'us.amazon.nova-pro-v1:0';
const BASE_MODEL_ID = (id) => id.replace(/^(us|eu|apac|global)\./, '');

function sh(cmd, args) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' });
  return { ok: res.status === 0, out: `${res.stdout ?? ''}${res.stderr ?? ''}`.trim(), missing: res.error?.code === 'ENOENT' };
}

export async function runPreflight({ region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || DEFAULT_REGION, modelId = process.env.FROSTLOCK_BEDROCK_MODEL_ID || DEFAULT_MODEL_ID, invoke = true, stackName = 'FrostlockProdStack' } = {}) {
  const results = [];
  const add = (level, name, detail, fix) => results.push({ level, name, detail, fix });
  const facts = { region, modelId, account: undefined, bootstrapped: false, stackStatus: undefined };

  // 1. Node
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 20) add('ok', 'Node.js', `v${process.versions.node}`);
  else add('fail', 'Node.js', `v${process.versions.node} is too old`, 'Install Node.js 22 LTS from https://nodejs.org (then re-open your terminal).');

  // 2. Docker (CDK builds the control-plane container image locally, then pushes it to Amazon ECR)
  const docker = sh('docker', ['info', '--format', '{{.ServerVersion}} {{.Architecture}}']);
  if (docker.missing) add('fail', 'Docker', 'docker CLI not found', 'Install Docker Desktop (https://www.docker.com/products/docker-desktop/) and start it.');
  else if (!docker.ok) add('fail', 'Docker', 'Docker daemon not running', 'Start Docker Desktop and wait until it says "Engine running", then re-run.');
  else add('ok', 'Docker', `engine ${docker.out}`);

  // 3. infra deps
  const require = createRequire(path.join(INFRA, 'package.json'));
  let sdk;
  try {
    sdk = {
      sts: require('@aws-sdk/client-sts'),
      cfn: require('@aws-sdk/client-cloudformation'),
      bedrock: require('@aws-sdk/client-bedrock'),
      runtime: require('@aws-sdk/client-bedrock-runtime'),
    };
    add('ok', 'infra dependencies', 'AWS SDK v3 + CDK installed');
  } catch {
    add('fail', 'infra dependencies', 'infra/node_modules missing', 'Run: npm --prefix infra ci');
    return { ok: false, results, facts };
  }

  // 4. Credentials
  try {
    const id = await new sdk.sts.STSClient({ region }).send(new sdk.sts.GetCallerIdentityCommand({}));
    facts.account = id.Account;
    facts.arn = id.Arn;
    add('ok', 'AWS credentials', `${id.Arn} (account ${id.Account})`);
    if (/:root$/.test(id.Arn ?? '')) {
      add('warn', 'Root user', 'You are using the account ROOT user', 'Works, but safer: create an IAM user / IAM Identity Center user with AdministratorAccess (docs/DEPLOY.md step 2).');
    }
  } catch (err) {
    add('fail', 'AWS credentials', String(err?.name ?? err?.message ?? err), 'Run `aws configure` (access key) or `aws configure sso` then `export AWS_PROFILE=<profile>` — see docs/DEPLOY.md step 2.');
    return { ok: false, results, facts };
  }

  // 5. Region
  if (region === 'us-east-1' || region === 'us-west-2' || region === 'us-east-2') add('ok', 'Region', region);
  else add('warn', 'Region', `${region} (Amazon Nova US inference profiles are tested in us-east-1)`, 'Recommended: export AWS_REGION=us-east-1');

  // 6. CDK bootstrap
  const cfn = new sdk.cfn.CloudFormationClient({ region });
  try {
    const out = await cfn.send(new sdk.cfn.DescribeStacksCommand({ StackName: 'CDKToolkit' }));
    const st = out.Stacks?.[0]?.StackStatus ?? 'UNKNOWN';
    if (/COMPLETE$/.test(st) && !/ROLLBACK|DELETE/.test(st)) {
      facts.bootstrapped = true;
      add('ok', 'CDK bootstrap', `CDKToolkit ${st}`);
    } else {
      add('fail', 'CDK bootstrap', `CDKToolkit is ${st}`, `Delete the broken CDKToolkit stack in the CloudFormation console (${region}), then: npx --prefix infra cdk bootstrap aws://${facts.account}/${region}`);
    }
  } catch (err) {
    if (/does not exist/i.test(String(err?.message))) {
      add('warn', 'CDK bootstrap', 'not bootstrapped yet (deploy-aws.mjs will run `cdk bootstrap` for you)', `npx --prefix infra cdk bootstrap aws://${facts.account}/${region}`);
    } else {
      add('fail', 'CDK bootstrap', String(err?.message ?? err), 'Your IAM identity needs cloudformation:DescribeStacks (AdministratorAccess recommended for the deploy).');
    }
  }

  // 7. Existing stack state
  try {
    const out = await cfn.send(new sdk.cfn.DescribeStacksCommand({ StackName: stackName }));
    const st = out.Stacks?.[0]?.StackStatus;
    facts.stackStatus = st;
    if (st === 'ROLLBACK_COMPLETE' || st === 'ROLLBACK_FAILED' || st === 'DELETE_FAILED') {
      add('fail', 'Existing stack', `${stackName} is ${st}`, `Delete it first: node scripts/deploy-aws.mjs --destroy   (or CloudFormation console > ${stackName} > Delete)`);
    } else if (/_IN_PROGRESS$/.test(st)) {
      add('fail', 'Existing stack', `${stackName} is ${st}`, 'Wait for the current CloudFormation operation to finish, then re-run.');
    } else add('ok', 'Existing stack', `${stackName} ${st} (will be updated)`);
  } catch {
    add('ok', 'Existing stack', `${stackName} not deployed yet (fresh install)`);
  }

  // 8. Bedrock Nova availability
  const bedrock = new sdk.bedrock.BedrockClient({ region });
  const base = BASE_MODEL_ID(modelId);
  try {
    const list = await bedrock.send(new sdk.bedrock.ListFoundationModelsCommand({ byProvider: 'Amazon' }));
    const found = (list.modelSummaries ?? []).find((m) => m.modelId === base);
    if (found) add('ok', 'Bedrock model listed', `${base} (${found.modelLifecycle?.status ?? 'ACTIVE'})`);
    else add('fail', 'Bedrock model listed', `${base} not offered in ${region}`, 'Use AWS_REGION=us-east-1, or set FROSTLOCK_BEDROCK_MODEL_ID to a Nova model your region lists.');
  } catch (err) {
    add('warn', 'Bedrock model listed', String(err?.message ?? err), 'Your identity needs bedrock:ListFoundationModels (AdministratorAccess includes it).');
  }
  try {
    if (typeof sdk.bedrock.GetFoundationModelAvailabilityCommand === 'function') {
      const av = await bedrock.send(new sdk.bedrock.GetFoundationModelAvailabilityCommand({ modelId: base }));
      const auth = av.authorizationStatus;
      const ent = av.entitlementAvailability;
      const reg = av.regionAvailability;
      const okAll = auth === 'AUTHORIZED' && ent === 'AVAILABLE' && reg === 'AVAILABLE';
      add(okAll ? 'ok' : 'warn', 'Bedrock model access', `authorization=${auth} entitlement=${ent} region=${reg}`, okAll ? undefined : `Bedrock console (${region}) -> Model access -> enable Amazon Nova Pro / Lite / Micro (newer accounts: automatic on first call).`);
    }
  } catch (err) {
    add('warn', 'Bedrock model access', `availability API: ${err?.name ?? err}`, 'Not fatal; the live test call below is the real check.');
  }
  if (invoke) {
    try {
      const rt = new sdk.runtime.BedrockRuntimeClient({ region });
      const t0 = Date.now();
      const out = await rt.send(
        new sdk.runtime.ConverseCommand({
          modelId,
          messages: [{ role: 'user', content: [{ text: 'Reply with exactly: FROSTLOCK READY' }] }],
          inferenceConfig: { maxTokens: 10, temperature: 0 },
        }),
      );
      const text = out.output?.message?.content?.[0]?.text ?? '';
      add('ok', 'Bedrock Nova live call', `${modelId} answered "${text.trim()}" in ${Date.now() - t0}ms`);
    } catch (err) {
      const name = err?.name ?? 'Error';
      const fix =
        name === 'AccessDeniedException'
          ? `Bedrock console (${region}) -> "Model access" (if your account still has that page) -> enable Amazon Nova Pro/Lite/Micro. Newer accounts have Amazon models enabled automatically; then check your IAM identity allows bedrock:InvokeModel.`
          : name === 'ValidationException'
            ? `Model id "${modelId}" is not valid in ${region}. Try AWS_REGION=us-east-1 with FROSTLOCK_BEDROCK_MODEL_ID=us.amazon.nova-pro-v1:0`
            : 'Retry in a minute; if it persists check Service Quotas for Bedrock in this region.';
      add('fail', 'Bedrock Nova live call', `${name}: ${err?.message ?? ''}`.slice(0, 200), fix);
    }
  }

  return { ok: !results.some((r) => r.level === 'fail'), results, facts };
}

export function printPreflight({ ok, results, facts }) {
  console.log(bold(cyan('\n  ❄  FROSTLOCK AWS preflight')) + dim(`   region=${facts.region}  model=${facts.modelId}\n`));
  for (const r of results) {
    const icon = r.level === 'ok' ? green('✔') : r.level === 'warn' ? yellow('!') : red('✘');
    console.log(`  ${icon} ${bold(r.name.padEnd(24))} ${r.detail ?? ''}`);
    if (r.fix && r.level !== 'ok') console.log(`      ${r.level === 'fail' ? red('FIX →') : yellow('TIP →')} ${r.fix}`);
  }
  console.log(ok ? green(bold('\n  All required checks passed.\n')) : red(bold('\n  Fix the ✘ items above, then re-run.\n')));
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const args = process.argv.slice(2);
  const res = await runPreflight({ invoke: !args.includes('--no-invoke') });
  if (args.includes('--json')) console.log(JSON.stringify(res, null, 2));
  else printPreflight(res);
  process.exitCode = res.ok ? 0 : 1;
}
