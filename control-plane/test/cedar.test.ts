import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FrostlockCedarEngine } from '../src/cedar-engine.js';
import { createInitialActors, createInitialFreezeWindow, createInitialServices } from '../src/domain.js';

const VECTORS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'policies',
  'tests',
  'vectors.json',
);

describe('Formal AWS Cedar Policy Engine (cedar-wasm)', () => {
  const engine = new FrostlockCedarEngine();
  const actors = createInitialActors();
  const services = createInitialServices();
  const freezeWindow = createInitialFreezeWindow();
  const raw = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8')) as {
    vectors: Array<{
      id: string;
      expect: 'ALLOW' | 'DENY';
      mustTrigger: string[];
      principal: string;
      action: string;
      resource: string;
      context: Record<string, unknown>;
    }>;
  };

  it('passes strict Cedar schema validation with zero errors', () => {
    assert.equal(engine.validated, true);
    assert.equal(engine.validationErrors.length, 0);
    assert.ok(engine.policyFiles.length >= 3);
  });

  for (const vec of raw.vectors) {
    it(`vector ${vec.id} -> ${vec.expect}`, () => {
      const result = engine.evaluate(
        {
          principal: vec.principal,
          action: vec.action,
          resource: vec.resource,
          context: vec.context,
        },
        actors,
        services,
        freezeWindow,
      );
      assert.equal(
        result.decision,
        vec.expect,
        `Vector ${vec.id} expected ${vec.expect} but got ${result.decision} (reasons=${result.determiningPolicies.join(',')}, errors=${result.errors.join(';')})`,
      );
      for (const expectedPolicy of vec.mustTrigger) {
        assert.ok(
          result.determiningPolicies.includes(expectedPolicy),
          `Vector ${vec.id} expected policy '${expectedPolicy}' in [${result.determiningPolicies.join(', ')}]`,
        );
      }
    });
  }

  it('fails closed (DENY) on malformed entity UIDs or missing context fields', () => {
    const badUid = engine.evaluate(
      {
        principal: 'not-a-valid-uid::broken',
        action: 'Frostlock::Action::"ReadDiagnostics"',
        resource: 'Frostlock::Service::"promo-engine"',
        context: {},
      },
      actors,
      services,
      freezeWindow,
    );
    assert.equal(badUid.decision, 'DENY');
    assert.ok(badUid.errors.length > 0);

    const missingCtx = engine.evaluate(
      {
        principal: 'Frostlock::Human::"alice"',
        action: 'Frostlock::Action::"ShedTraffic"',
        resource: 'Frostlock::Service::"promo-engine"',
        context: {},
      },
      actors,
      services,
      freezeWindow,
    );
    assert.equal(missingCtx.decision, 'DENY');
  });
});
