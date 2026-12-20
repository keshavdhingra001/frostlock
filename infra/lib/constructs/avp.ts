import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as verifiedpermissions from 'aws-cdk-lib/aws-verifiedpermissions';
import { Construct } from 'constructs';

// cedar-wasm ships a CommonJS build for Node; we use it at synth time so the
// Amazon Verified Permissions policy store is generated from the exact same
// .cedar / .cedarschema files the local engine, the Lambdas and the fuzzer use.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cedar = require('@cedar-policy/cedar-wasm/nodejs');

export interface CompiledAvpPolicy {
  /** Frostlock policy id (from the @id annotation) */
  frostlockId: string;
  /** Source .cedar file */
  file: string;
  /** Policy statement with annotations stripped (AVP static policies take one bare statement) */
  statement: string;
}

export interface CompiledAvpPolicySet {
  /** Cedar JSON schema (resolved types) for AVP's `cedarJson` */
  schemaJson: Record<string, unknown>;
  policies: CompiledAvpPolicy[];
}

export function resolvePoliciesDir(): string {
  const candidates = [
    path.resolve(__dirname, '..', '..', '..', 'policies'), // infra/lib/constructs -> repo/policies
    path.resolve(__dirname, '..', '..', '..', '..', 'policies'), // infra/dist/lib/constructs -> repo/policies
    path.resolve(process.cwd(), '..', 'policies'),
    path.resolve(process.cwd(), 'policies'),
  ];
  const found = candidates.find((p) => fs.existsSync(path.join(p, 'schema.cedarschema')));
  if (!found) throw new Error(`Unable to locate policies/schema.cedarschema from ${__dirname}`);
  return found;
}

/** Remove leading `@annotation(...)` lines and comment lines that precede the effect keyword. */
export function stripAnnotations(policyText: string): string {
  const lines = policyText.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const t = lines[i].trim();
    if (t === '' || t.startsWith('//') || /^@[A-Za-z_][A-Za-z0-9_]*(\(\s*"(?:[^"\\]|\\.)*"\s*\))?$/.test(t)) {
      i += 1;
      continue;
    }
    break;
  }
  return lines.slice(i).join('\n').trim();
}

/**
 * Compile policies/ into an AVP-ready policy set:
 *  - schema.cedarschema (human format) -> Cedar JSON schema via cedar-wasm schemaToJsonWithResolvedTypes
 *  - each *.cedar file split into individual statements via cedar-wasm policySetTextToParts
 *  - @id annotations become the AVP policy description (AVP static policies do not carry our @id; we strip them)
 */
export function compileAvpPolicySet(policiesDir = resolvePoliciesDir()): CompiledAvpPolicySet {
  const schemaText = fs.readFileSync(path.join(policiesDir, 'schema.cedarschema'), 'utf8');
  const schemaRes = cedar.schemaToJsonWithResolvedTypes(schemaText);
  if (schemaRes.type !== 'success') {
    throw new Error(`Cedar schema conversion failed: ${JSON.stringify(schemaRes.errors ?? schemaRes)}`);
  }

  const policies: CompiledAvpPolicy[] = [];
  const seen = new Set<string>();
  for (const file of fs.readdirSync(policiesDir).filter((f) => f.endsWith('.cedar')).sort()) {
    const text = fs.readFileSync(path.join(policiesDir, file), 'utf8');
    const parts = cedar.policySetTextToParts(text);
    if (parts.type !== 'success') {
      throw new Error(`Cedar parse error in ${file}: ${JSON.stringify(parts.errors)}`);
    }
    parts.policies.forEach((raw: string, idx: number) => {
      const idMatch = raw.match(/@id\("([^"]+)"\)/);
      const frostlockId = idMatch ? idMatch[1] : `${file.replace(/\.cedar$/, '')}-${idx}`;
      if (seen.has(frostlockId)) throw new Error(`Duplicate Cedar @id "${frostlockId}"`);
      seen.add(frostlockId);
      const statement = stripAnnotations(raw);
      const check = cedar.checkParsePolicySet({ staticPolicies: statement });
      if (check.type !== 'success') {
        throw new Error(`Stripped policy ${frostlockId} no longer parses: ${JSON.stringify(check.errors)}`);
      }
      policies.push({ frostlockId, file, statement });
    });
  }

  // Fail synth if the split set does not validate STRICTLY against the schema (AVP would reject it at deploy).
  const staticPolicies: Record<string, string> = {};
  for (const p of policies) staticPolicies[p.frostlockId] = p.statement;
  const validation = cedar.validate({
    schema: schemaText,
    policies: { staticPolicies },
    validationSettings: { mode: 'strict' },
  });
  if (validation.type !== 'success' || validation.validationErrors.length > 0) {
    throw new Error(`Cedar strict validation failed: ${JSON.stringify(validation)}`);
  }

  return { schemaJson: schemaRes.json, policies };
}

function logicalIdFor(frostlockId: string): string {
  return (
    'Policy' +
    frostlockId
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .map((s) => s[0].toUpperCase() + s.slice(1))
      .join('')
  ).slice(0, 200);
}

export class FrostlockVerifiedPermissionsConstruct extends Construct {
  readonly policyStore: verifiedpermissions.CfnPolicyStore;
  readonly policies: Record<string, verifiedpermissions.CfnPolicy> = {};
  readonly compiled: CompiledAvpPolicySet;

  constructor(scope: Construct, id: string) {
    super(scope, id);
    this.compiled = compileAvpPolicySet();

    this.policyStore = new verifiedpermissions.CfnPolicyStore(this, 'PolicyStore', {
      description: 'FROSTLOCK holiday code-freeze & break-glass Cedar policies (generated from policies/*.cedar)',
      validationSettings: { mode: 'STRICT' },
      schema: { cedarJson: JSON.stringify(this.compiled.schemaJson) },
    });

    for (const p of this.compiled.policies) {
      const cfn = new verifiedpermissions.CfnPolicy(this, logicalIdFor(p.frostlockId), {
        policyStoreId: this.policyStore.attrPolicyStoreId,
        definition: {
          static: {
            statement: p.statement,
            description: `frostlock:${p.frostlockId}`.slice(0, 150),
          },
        },
      });
      this.policies[p.frostlockId] = cfn;
    }
  }

  get policyStoreArn(): string {
    return this.policyStore.attrArn;
  }

  /** JSON map { frostlockId: avpPolicyId } so the control plane can translate AVP determiningPolicies back to @ids. */
  policyIdMapJson(): string {
    const map: Record<string, string> = {};
    for (const [frostlockId, cfn] of Object.entries(this.policies)) {
      map[frostlockId] = cfn.attrPolicyId;
    }
    return cdk.Stack.of(this).toJsonString(map);
  }
}
