import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INFRA = path.join(ROOT, 'infra');
const isWin = process.platform === 'win32';
const npmBin = isWin ? 'npm.cmd' : 'npm';
const npxBin = isWin ? 'npx.cmd' : 'npx';

function run(cmd, args, cwd = INFRA) {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: isWin && cmd.endsWith('.cmd'),
    env: process.env,
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

console.log('=== FROSTLOCK Turnkey AWS CDK v2 Deploy ===');
console.log('1. Bundling self-contained Cedar WASM + AWS SDK v3 Lambda asset (infra/lambda-bundle)...');
run(npmBin, ['run', 'build']);

console.log('2. Running all 13 AWS CDK security & cold-start Lambda bundle assertions...');
run(npmBin, ['test']);

console.log('3. Synthesizing CloudFormation stack...');
run(npmBin, ['run', 'synth']);

if (process.argv.includes('--synth-only')) {
  console.log('\nSynth-only complete! CloudFormation template written to infra/cdk.out/.');
  process.exit(0);
}

console.log('4. Deploying FrostlockProdStack to AWS...');
run(npxBin, ['cdk', 'deploy', '--app', 'node dist/bin/frostlock.js', '--require-approval', 'broadening']);
