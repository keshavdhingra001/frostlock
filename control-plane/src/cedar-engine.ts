import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import type { Actor, CedarActionName, CedarEvaluationResult, FreezeWindow, ServiceNode } from './domain.js';

export interface PolicySourceFile {
  name: string;
  content: string;
}

export interface CedarEvaluateInput {
  principal: string;
  action: CedarActionName | string;
  resource: string;
  context: Record<string, unknown>;
}

const DEFAULT_POLICIES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'policies',
);

function normalizeEntityUid(uid: string, defaultType: string): string {
  if (uid.includes('::')) return uid;
  return `${defaultType}::"${uid}"`;
}

export class FrostlockCedarEngine {
  readonly policiesDir: string;
  readonly schemaText: string;
  readonly policyFiles: PolicySourceFile[];
  readonly combinedPolicyText: string;
  readonly policySetJson: cedar.PolicySet;
  readonly validated: boolean;
  readonly validationErrors: string[];

  constructor(policiesDir = DEFAULT_POLICIES_DIR) {
    this.policiesDir = policiesDir;
    const schemaPath = path.join(policiesDir, 'schema.cedarschema');
    this.schemaText = fs.readFileSync(schemaPath, 'utf8');

    const files = fs
      .readdirSync(policiesDir)
      .filter((f) => f.endsWith('.cedar'))
      .sort();

    if (files.length === 0) {
      throw new Error(`No .cedar policy files found in ${policiesDir}`);
    }

    this.policyFiles = files.map((name) => ({
      name,
      content: fs.readFileSync(path.join(policiesDir, name), 'utf8'),
    }));

    this.combinedPolicyText = this.policyFiles.map((f) => `// === ${f.name} ===\n${f.content}`).join('\n\n');

    // Parse static policies strictly by @id annotation via official Cedar WASM validator
    const staticPolicies: Record<string, string> = {};
    for (const file of this.policyFiles) {
      const parts = cedar.policySetTextToParts(file.content);
      if (parts.type === 'failure') {
        throw new Error(`Cedar parse error in ${file.name}: ${parts.errors.map((e) => e.message).join('; ')}`);
      }
      for (const policyText of parts.policies) {
        const idMatch = policyText.match(/@id\("([^"]+)"\)/);
        const policyId = idMatch ? idMatch[1] : `${file.name}-${Object.keys(staticPolicies).length}`;
        staticPolicies[policyId] = policyText;
      }
    }

    this.policySetJson = { staticPolicies };

    // Strict schema validation (fail-closed if policies violate formal schema)
    const validation = cedar.validate({
      validationSettings: { mode: 'strict' },
      schema: this.schemaText,
      policies: this.policySetJson,
    });

    if (validation.type === 'failure') {
      this.validated = false;
      this.validationErrors = validation.errors.map((e) => e.message);
      throw new Error(`Cedar schema validation failed: ${this.validationErrors.join('; ')}`);
    }
    if (validation.validationErrors.length > 0) {
      this.validated = false;
      this.validationErrors = validation.validationErrors.map(
        (e) => `${e.policyId}: ${e.error.message}`,
      );
      throw new Error(`Cedar strict validation errors: ${this.validationErrors.join('; ')}`);
    }

    this.validated = true;
    this.validationErrors = [];
  }

  buildEntities(actors: Actor[], services: ServiceNode[], freezeWindow: FreezeWindow): cedar.EntityJson[] {
    const entities: cedar.EntityJson[] = [];

    for (const actor of actors) {
      if (actor.kind === 'Human') {
        entities.push({
          uid: { type: 'Frostlock::Human', id: actor.id },
          attrs: {
            onDuty: actor.onDuty,
            onVacation: actor.onVacation,
            dndActive: actor.dndActive,
            team: actor.team,
            displayName: actor.displayName,
          },
          parents: [],
        });
      } else {
        entities.push({
          uid: { type: 'Frostlock::Agent', id: actor.id },
          attrs: {
            model: actor.model,
            readOnlyAttested: actor.readOnlyAttested,
            maxTier: actor.maxTier,
          },
          parents: [],
        });
      }
    }

    for (const svc of services) {
      entities.push({
        uid: { type: 'Frostlock::Service', id: svc.id },
        attrs: {
          tier: svc.tier,
          frozen: svc.frozen,
          ownerId: svc.ownerId,
          ownerOnVacation: svc.ownerOnVacation,
          ownerDndActive: svc.ownerDndActive,
          blastRadius: svc.blastRadius,
          sharedWithFrozen: svc.sharedWithFrozen,
          allowlistedMitigations: svc.allowlistedMitigations,
        },
        parents: [],
      });
    }

    entities.push({
      uid: { type: 'Frostlock::FreezeWindow', id: freezeWindow.id },
      attrs: {
        active: freezeWindow.active,
        name: freezeWindow.name,
        minWitnessesWrite: freezeWindow.minWitnessesWrite,
        minWitnessesDndBreak: freezeWindow.minWitnessesDndBreak,
      },
      parents: [],
    });

    return entities;
  }

  evaluate(
    input: CedarEvaluateInput,
    actors: Actor[],
    services: ServiceNode[],
    freezeWindow: FreezeWindow,
  ): CedarEvaluationResult {
    const t0 = performance.now();
    const principalStr = normalizeEntityUid(input.principal, 'Frostlock::Human');
    const actionStr = normalizeEntityUid(input.action, 'Frostlock::Action');
    const resourceStr = normalizeEntityUid(input.resource, 'Frostlock::Service');

    const parseUid = (uid: string): { type: string; id: string } | null => {
      const m = uid.match(/^(.+)::"([^"]+)"$/);
      if (!m) return null;
      return { type: m[1], id: m[2] };
    };

    const pUid = parseUid(principalStr);
    const aUid = parseUid(actionStr);
    const rUid = parseUid(resourceStr);

    // Fail-closed on malformed entity identifiers
    if (!pUid || !aUid || !rUid) {
      return {
        decision: 'DENY',
        determiningPolicies: [],
        errors: ['Malformed principal, action, or resource UID (fail-closed DENY).'],
        latencyMs: Number((performance.now() - t0).toFixed(3)),
        principal: principalStr,
        action: actionStr,
        resource: resourceStr,
        evaluatedAtIso: new Date().toISOString(),
        engine: 'cedar-wasm-4.x',
      };
    }

    try {
      const res = cedar.isAuthorized({
        principal: pUid,
        action: aUid,
        resource: rUid,
        context: input.context as Record<string, cedar.CedarValueJson>,
        schema: this.schemaText,
        policies: this.policySetJson,
        entities: this.buildEntities(actors, services, freezeWindow),
      });

      const latencyMs = Number((performance.now() - t0).toFixed(3));
      if (res.type === 'failure') {
        return {
          decision: 'DENY',
          determiningPolicies: [],
          errors: res.errors.map((e) => e.message),
          latencyMs,
          principal: principalStr,
          action: actionStr,
          resource: resourceStr,
          evaluatedAtIso: new Date().toISOString(),
          engine: 'cedar-wasm-4.x',
        };
      }

      const decision = res.response.decision === 'allow' ? 'ALLOW' : 'DENY';
      return {
        decision,
        determiningPolicies: res.response.diagnostics.reason,
        errors: res.response.diagnostics.errors.map((e) => `${e.policyId}: ${e.error.message}`),
        latencyMs,
        principal: principalStr,
        action: actionStr,
        resource: resourceStr,
        evaluatedAtIso: new Date().toISOString(),
        engine: 'cedar-wasm-4.x',
      };
    } catch (err) {
      // Fail-closed on any unexpected evaluator exception
      return {
        decision: 'DENY',
        determiningPolicies: [],
        errors: [err instanceof Error ? err.message : String(err)],
        latencyMs: Number((performance.now() - t0).toFixed(3)),
        principal: principalStr,
        action: actionStr,
        resource: resourceStr,
        evaluatedAtIso: new Date().toISOString(),
        engine: 'cedar-wasm-4.x',
      };
    }
  }
}
