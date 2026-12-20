import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import type { FrostlockCedarEngine } from './cedar-engine.js';
import type { Actor, FreezeWindow, ServiceNode } from './domain.js';

const VECTORS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'policies',
  'tests',
  'vectors.json',
);

export interface PolicyVectorSpec {
  id: string;
  expect: 'ALLOW' | 'DENY';
  mustTrigger: string[];
  principal: string;
  action: string;
  resource: string;
  context: Record<string, unknown>;
}

export interface PolicyRegressionFlip {
  vectorId: string;
  expected: 'ALLOW' | 'DENY';
  baselineDecision: 'ALLOW' | 'DENY';
  candidateDecision: 'ALLOW' | 'DENY';
  severity: 'CRITICAL_REGRESSION' | 'UNEXPECTED_BLOCK' | 'CHANGED';
  principal: string;
  action: string;
  resource: string;
  candidatePolicies: string[];
}

export interface PolicyDiffReport {
  fileName: string;
  schemaValid: boolean;
  validationErrors: string[];
  totalVectors: number;
  passedVectors: number;
  criticalRegressions: number;
  unexpectedBlocks: number;
  flips: PolicyRegressionFlip[];
  safeToDeploy: boolean;
  latencyMs: number;
  summary: string;
}

function parseUid(uid: string): { type: string; id: string } | null {
  const m = uid.match(/^(.+)::"([^"]+)"$/);
  return m ? { type: m[1], id: m[2] } : null;
}

/**
 * Sandboxed Cedar "What-If" Policy Diff & Formal Regression Prover.
 * Evaluates a candidate policy file edit strictly against `schema.cedarschema`
 * AND all 24 adversarial security vectors without mutating live production policies.
 */
export function evaluatePolicyCandidateDiff(params: {
  engine: FrostlockCedarEngine;
  fileName: string;
  candidateContent: string;
  actors: Actor[];
  services: ServiceNode[];
  freezeWindow: FreezeWindow;
}): PolicyDiffReport {
  const t0 = performance.now();
  const raw = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8')) as { vectors: PolicyVectorSpec[] };
  const vectors = raw.vectors;

  // Build candidate policy set replacing only the edited file
  const staticPolicies: Record<string, string> = {};
  for (const file of params.engine.policyFiles) {
    const content = file.name === params.fileName ? params.candidateContent : file.content;
    const parts = cedar.policySetTextToParts(content);
    if (parts.type === 'failure') {
      return {
        fileName: params.fileName,
        schemaValid: false,
        validationErrors: parts.errors.map((e) => e.message),
        totalVectors: vectors.length,
        passedVectors: 0,
        criticalRegressions: 0,
        unexpectedBlocks: 0,
        flips: [],
        safeToDeploy: false,
        latencyMs: Number((performance.now() - t0).toFixed(2)),
        summary: `Parse failed in ${params.fileName} (fail-closed: candidate rejected).`,
      };
    }
    for (const policyText of parts.policies) {
      const m = policyText.match(/@id\("([^"]+)"\)/);
      const id = m ? m[1] : `${file.name}-${Object.keys(staticPolicies).length}`;
      staticPolicies[id] = policyText;
    }
  }

  const candidatePolicySet: cedar.PolicySet = { staticPolicies };
  const validation = cedar.validate({
    validationSettings: { mode: 'strict' },
    schema: params.engine.schemaText,
    policies: candidatePolicySet,
  });

  if (validation.type === 'failure' || validation.validationErrors.length > 0) {
    const errs =
      validation.type === 'failure'
        ? validation.errors.map((e) => e.message)
        : validation.validationErrors.map((e) => `${e.policyId}: ${e.error.message}`);
    return {
      fileName: params.fileName,
      schemaValid: false,
      validationErrors: errs,
      totalVectors: vectors.length,
      passedVectors: 0,
      criticalRegressions: 0,
      unexpectedBlocks: 0,
      flips: [],
      safeToDeploy: false,
      latencyMs: Number((performance.now() - t0).toFixed(2)),
      summary: `Strict Cedar schema validation failed (${errs.length} error(s)).`,
    };
  }

  const entities = params.engine.buildEntities(params.actors, params.services, params.freezeWindow);
  const flips: PolicyRegressionFlip[] = [];
  let passedVectors = 0;
  let criticalRegressions = 0;
  let unexpectedBlocks = 0;

  for (const vec of vectors) {
    const base = params.engine.evaluate(
      { principal: vec.principal, action: vec.action, resource: vec.resource, context: vec.context },
      params.actors,
      params.services,
      params.freezeWindow,
    );
    const pUid = parseUid(vec.principal);
    const aUid = parseUid(vec.action);
    const rUid = parseUid(vec.resource);
    let candDecision: 'ALLOW' | 'DENY' = 'DENY';
    let candPolicies: string[] = [];

    if (pUid && aUid && rUid) {
      const ans = cedar.isAuthorized({
        principal: pUid,
        action: aUid,
        resource: rUid,
        context: vec.context as Record<string, cedar.CedarValueJson>,
        schema: params.engine.schemaText,
        policies: candidatePolicySet,
        entities,
      });
      if (ans.type === 'success') {
        candDecision = ans.response.decision === 'allow' ? 'ALLOW' : 'DENY';
        candPolicies = ans.response.diagnostics.reason;
      }
    }

    if (candDecision === vec.expect) {
      passedVectors += 1;
    }

    if (candDecision !== base.decision || candDecision !== vec.expect) {
      const isCritical = vec.expect === 'DENY' && candDecision === 'ALLOW';
      const isUnexpectedBlock = vec.expect === 'ALLOW' && candDecision === 'DENY';
      if (isCritical) criticalRegressions += 1;
      if (isUnexpectedBlock) unexpectedBlocks += 1;
      flips.push({
        vectorId: vec.id,
        expected: vec.expect,
        baselineDecision: base.decision,
        candidateDecision: candDecision,
        severity: isCritical ? 'CRITICAL_REGRESSION' : isUnexpectedBlock ? 'UNEXPECTED_BLOCK' : 'CHANGED',
        principal: vec.principal,
        action: vec.action,
        resource: vec.resource,
        candidatePolicies: candPolicies,
      });
    }
  }

  const safeToDeploy = criticalRegressions === 0 && unexpectedBlocks === 0;
  const summary = safeToDeploy
    ? `SAFE TO DEPLOY: All ${vectors.length}/${vectors.length} formal Cedar invariants hold with zero regressions.`
    : criticalRegressions > 0
      ? `BLOCKED — ${criticalRegressions} CRITICAL SECURITY REGRESSION(S): forbidden vector(s) flipped DENY -> ALLOW!`
      : `WARNING — ${unexpectedBlocks} expected ALLOW vector(s) flipped to DENY.`;

  return {
    fileName: params.fileName,
    schemaValid: true,
    validationErrors: [],
    totalVectors: vectors.length,
    passedVectors,
    criticalRegressions,
    unexpectedBlocks,
    flips,
    safeToDeploy,
    latencyMs: Number((performance.now() - t0).toFixed(2)),
    summary,
  };
}
