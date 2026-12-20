import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const INFRA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_DIR = path.resolve(INFRA_DIR, '..');
const SRC_LAMBDA_DIR = path.join(INFRA_DIR, 'lambda');
const POLICIES_DIR = path.join(ROOT_DIR, 'policies');
const CEDAR_WASM_SRC = path.join(INFRA_DIR, 'node_modules', '@cedar-policy', 'cedar-wasm');
const OUT_DIR = path.join(INFRA_DIR, 'lambda-bundle');

if (!fs.existsSync(CEDAR_WASM_SRC)) {
  throw new Error(`Missing @cedar-policy/cedar-wasm at ${CEDAR_WASM_SRC}. Run npm --prefix infra install first.`);
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

// 1. Copy all Lambda handler modules
for (const file of fs.readdirSync(SRC_LAMBDA_DIR)) {
  if (!file.endsWith('.mjs') && !file.endsWith('.js')) continue;
  fs.copyFileSync(path.join(SRC_LAMBDA_DIR, file), path.join(OUT_DIR, file));
}

// 2. Copy formal AWS Cedar schema & policies
const outPolicies = path.join(OUT_DIR, 'policies');
fs.mkdirSync(outPolicies, { recursive: true });
for (const file of fs.readdirSync(POLICIES_DIR)) {
  if (file.endsWith('.cedar') || file.endsWith('.cedarschema')) {
    fs.copyFileSync(path.join(POLICIES_DIR, file), path.join(outPolicies, file));
  }
}

// 3. Copy @cedar-policy/cedar-wasm (required at runtime on AWS Lambda; AWS SDK v3 is built into nodejs22.x runtime)
const outCedarWasm = path.join(OUT_DIR, 'node_modules', '@cedar-policy', 'cedar-wasm');
fs.mkdirSync(path.dirname(outCedarWasm), { recursive: true });
fs.cpSync(CEDAR_WASM_SRC, outCedarWasm, { recursive: true });

// 4. Write minimal ESM package.json
fs.writeFileSync(
  path.join(OUT_DIR, 'package.json'),
  JSON.stringify(
    {
      name: 'frostlock-lambda-bundle',
      version: '1.0.0',
      private: true,
      type: 'module',
    },
    null,
    2,
  ),
  'utf8',
);

console.log(`[bundle-lambdas] Assembled self-contained Lambda asset at ${OUT_DIR}`);
