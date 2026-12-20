import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let cachedBundle = null;

function loadCedarBundle() {
  if (cachedBundle) return cachedBundle;
  const candidates = [
    process.env.FROSTLOCK_POLICIES_DIR,
    path.resolve(HERE, 'policies'),
    path.resolve(HERE, '..', '..', 'policies'),
  ].filter(Boolean);
  const policiesDir = candidates.find((p) => fs.existsSync(path.join(p, 'schema.cedarschema')));
  if (!policiesDir) {
    throw new Error('FAIL_CLOSED_POLICIES_DIR_NOT_FOUND');
  }
  const schemaText = fs.readFileSync(path.join(policiesDir, 'schema.cedarschema'), 'utf8');
  const staticPolicies = {};
  for (const file of fs.readdirSync(policiesDir).filter((f) => f.endsWith('.cedar')).sort()) {
    const content = fs.readFileSync(path.join(policiesDir, file), 'utf8');
    const parts = cedar.policySetTextToParts(content);
    if (parts.type === 'failure') {
      throw new Error(`Cedar parse failure in ${file}: ${parts.errors.map((e) => e.message).join('; ')}`);
    }
    for (const policyText of parts.policies) {
      const m = policyText.match(/@id\("([^"]+)"\)/);
      staticPolicies[m ? m[1] : `${file}-${Object.keys(staticPolicies).length}`] = policyText;
    }
  }
  const validation = cedar.validate({
    validationSettings: { mode: 'strict' },
    schema: schemaText,
    policies: { staticPolicies },
  });
  if (validation.type === 'failure' || validation.validationErrors.length > 0) {
    throw new Error('FAIL_CLOSED_CEDAR_SCHEMA_VALIDATION_FAILED');
  }
  cachedBundle = { schemaText, policies: { staticPolicies } };
  return cachedBundle;
}

function parseUid(str, defaultType) {
  const full = str.includes('::') ? str : `${defaultType}::"${str}"`;
  const m = full.match(/^(.+)::"([^"]+)"$/);
  return m ? { type: m[1], id: m[2] } : null;
}

/**
 * Production AWS Cedar WASM Evaluator Lambda.
 * Runs real `@cedar-policy/cedar-wasm/nodejs` strict evaluation and persists immutable audit digest to DynamoDB.
 */
export function createHandler(deps = {}) {
  const ddb = deps.ddb ?? new DynamoDBClient({});
  return async (event) => {
    const req = typeof event?.body === 'string' ? JSON.parse(event.body) : (event ?? {});
    const isHttp = typeof event?.requestContext?.http === 'object' || typeof event?.body === 'string';
    const respond = (statusCode, payload) =>
      isHttp
        ? { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }
        : payload;

    try {
      const bundle = loadCedarBundle();
      const principalRaw = String(req.principal ?? (req.requesterKind === 'Agent' ? `Frostlock::Agent::"${req.requesterId}"` : `Frostlock::Human::"${req.requesterId}"`));
      const actionRaw = String(req.action ?? '');
      const resourceRaw = String(req.resource ?? req.targetServiceId ?? '');
      const principal = parseUid(principalRaw, 'Frostlock::Human');
      const action = parseUid(actionRaw, 'Frostlock::Action');
      const resource = parseUid(resourceRaw, 'Frostlock::Service');

      if (!principal || !action || !resource) {
        return respond(403, { decision: 'DENY', determiningPolicies: [], errors: ['MALFORMED_ENTITY_UID'] });
      }

      const entities = Array.isArray(req.entities) ? req.entities : [];
      const context = (req.context && typeof req.context === 'object') ? req.context : {};

      const answer = cedar.isAuthorized({
        principal,
        action,
        resource,
        context,
        schema: bundle.schemaText,
        policies: bundle.policies,
        entities,
      });

      const decision = answer.type === 'success' && answer.response.decision === 'allow' ? 'ALLOW' : 'DENY';
      const determiningPolicies = answer.type === 'success' ? answer.response.diagnostics.reason : [];
      const errors =
        answer.type === 'failure'
          ? answer.errors.map((e) => e.message)
          : answer.response.diagnostics.errors.map((e) => `${e.policyId}: ${e.error.message}`);

      const evaluatedAtIso = new Date().toISOString();
      const auditDigest = crypto
        .createHash('sha256')
        .update(JSON.stringify({ principal, action, resource, decision, determiningPolicies, evaluatedAtIso }))
        .digest('hex');

      if (process.env.AUDIT_TABLE) {
        await ddb.send(
          new PutItemCommand({
            TableName: process.env.AUDIT_TABLE,
            Item: {
              ledgerPartition: { S: 'CEDAR' },
              seq: { N: String(Date.now()) },
              decision: { S: decision },
              principal: { S: `${principal.type}::"${principal.id}"` },
              action: { S: `${action.type}::"${action.id}"` },
              resource: { S: `${resource.type}::"${resource.id}"` },
              auditDigest: { S: auditDigest },
              evaluatedAtIso: { S: evaluatedAtIso },
            },
          }),
        );
      }

      return respond(decision === 'ALLOW' ? 200 : 403, {
        decision,
        determiningPolicies,
        errors,
        auditDigest,
        evaluatedAtIso,
        engine: 'cedar-wasm-lambda',
      });
    } catch (err) {
      return respond(403, {
        decision: 'DENY',
        determiningPolicies: [],
        errors: [err instanceof Error ? err.message : String(err)],
        engine: 'cedar-wasm-lambda',
      });
    }
  };
}

export const handler = createHandler();
