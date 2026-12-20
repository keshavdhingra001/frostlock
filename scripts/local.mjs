import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const npmBin = isWin ? 'npm.cmd' : 'npm';

function ensureBuilt(relPath, buildArgs) {
  if (!fs.existsSync(path.join(ROOT, relPath))) {
    console.log(`Building missing artifact ${relPath}...`);
    const res = spawnSync(npmBin, buildArgs, {
      cwd: ROOT,
      stdio: 'inherit',
      shell: isWin && npmBin.endsWith('.cmd'),
    });
    if (res.status !== 0) process.exit(res.status ?? 1);
  }
}

ensureBuilt('control-plane/dist/src/server.js', ['--prefix', 'control-plane', 'run', 'build']);
ensureBuilt('web/dist/index.html', ['--prefix', 'web', 'run', 'build']);

const port = process.env.PORT ?? '4310';
const proxyPort = process.env.PROXY_PORT ?? '4311';
console.log(`\nStarting FROSTLOCK locally...`);
console.log(`  Control Plane UI & API : http://127.0.0.1:${port}`);
console.log(`  90s Guided Live Demo   : http://127.0.0.1:${port}/demo`);
console.log(`  Break-Glass Proxy      : http://127.0.0.1:${proxyPort}`);
console.log(`  Mode                   : ${process.env.TS_AUTHKEY ? 'REAL_TSNET' : 'LOCAL_SIM'}\n`);

const child = spawn(process.execPath, [path.join(ROOT, 'control-plane', 'dist', 'src', 'server.js')], {
  cwd: ROOT,
  stdio: 'inherit',
  env: { ...process.env, PORT: port, PROXY_PORT: proxyPort },
});

child.on('exit', (code) => process.exit(code ?? 0));
process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
