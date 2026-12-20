import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const npmBin = isWin ? 'npm.cmd' : 'npm';
const pythonBin = process.env.FROSTLOCK_PYTHON ?? (isWin ? 'python' : 'python3');

const results = [];

function runStep(name, cmd, args, opts = {}) {
  console.log(`\n=== [PROVE] ${name} ===`);
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? ROOT,
    stdio: 'inherit',
    shell: isWin && cmd.endsWith('.cmd'),
    env: { ...process.env, ...(opts.env ?? {}) },
  });
  const ok = res.status === 0;
  results.push({ name, status: ok ? 'PASS' : 'FAIL', exitCode: res.status ?? 1 });
  if (!ok && !opts.optional) {
    console.error(`[FAIL] ${name} exited with code ${res.status}`);
  }
  return ok;
}

function hasBinary(bin) {
  const probe = spawnSync(isWin ? 'where.exe' : 'which', [bin], { stdio: 'ignore' });
  return probe.status === 0;
}

// 1. Python 3.12 Strands Twin & Handoff Parser
runStep(
  'Python Strands Twin + Handoff + Read-Only Bounds',
  pythonBin,
  ['-m', 'unittest', 'discover', '-s', 'tests', '-v'],
  { cwd: path.join(ROOT, 'agent'), env: { PYTHONPATH: path.join(ROOT, 'agent') } },
);

// 2. Control Plane: TypeScript build + Cedar WASM (26 tests + 600 fuzz trials) + Crypto/Ledger + Socket Severance + Concurrency/Persistence + Saga + E2E
runStep(
  'Control Plane + Cedar 600-Trial Fuzzer + Severance + Persistence + E2E',
  npmBin,
  ['--prefix', 'control-plane', 'test'],
);

// 3. FROSTLOCK MCP Guardrail Server + CI/CD Freeze Gate CLI
runStep(
  'MCP Guardrail Server (JSON-RPC stdio) + CI/CD Freeze Gate CLI',
  process.execPath,
  ['--test', 'mcp-server/test/mcp-and-cli.test.mjs', 'mcp-server/test/agent-freeze.test.mjs'],
);

// 4. AWS CDK Infrastructure Build + Least-Privilege IAM & Fail-Closed Assertions
runStep(
  'AWS CDK Stack Build + Security Assertion Tests',
  npmBin,
  ['--prefix', 'infra', 'test'],
);

// 4. Web UI Typecheck + Production Vite Build
runStep(
  'Control Plane UI Typecheck + Vite Production Build',
  npmBin,
  ['--prefix', 'web', 'run', 'build'],
);

// 5. Go Tailscale tsnet Proxy (if Go toolchain is installed on host; otherwise explicitly recorded as SKIPPED)
if (hasBinary('go')) {
  runStep('Go tsnet Proxy Race Tests', 'go', ['test', '-race', '-v', './...'], {
    cwd: path.join(ROOT, 'proxy'),
  });
} else {
  console.log('\n=== [PROVE] Go tsnet Proxy Race Tests ===');
  console.log('SKIPPED: `go` toolchain not installed on this host (verified in CI via .github/workflows/ci.yml or via Docker golang:1.23-alpine).');
  results.push({ name: 'Go tsnet Proxy Race Tests', status: 'SKIPPED (no host go)', exitCode: 0 });
}

console.log('\n================ FROSTLOCK PROVE SUMMARY ================');
let hardFail = false;
for (const r of results) {
  console.log(`  [${r.status}] ${r.name}`);
  if (r.status === 'FAIL') hardFail = true;
}
console.log('=========================================================\n');

process.exit(hardFail ? 1 : 0);
