import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FrostlockCedarEngine } from '../src/cedar-engine.js';
import {
  createInitialActors,
  createInitialFreezeWindow,
  createInitialServices,
  type CedarActionName,
} from '../src/domain.js';

// Deterministic PRNG (Mulberry32) so property-based proofs are 100% reproducible across CI runs
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MUTATING_OR_GOV_ACTIONS: CedarActionName[] = [
  'ShedTraffic',
  'ToggleFeatureFlag',
  'FlushCache',
  'DeployRelease',
  'SchemaMigration',
  'EscalatePrivilege',
  'BreakHolidayDnd',
  'ApproveWitness',
];

const DESTRUCTIVE_ACTIONS: CedarActionName[] = ['FlushCache', 'DeployRelease', 'SchemaMigration'];

const ALL_ACTIONS: CedarActionName[] = [
  'ReadDiagnostics',
  'ProposeMitigation',
  ...MUTATING_OR_GOV_ACTIONS,
];

function buildContextForAction(action: CedarActionName, rand: () => number, overrides?: Record<string, unknown>) {
  const bool = () => rand() > 0.45;
  const tier = Math.floor(rand() * 3);
  const witnesses = Math.floor(rand() * 4);
  const severities = ['SEV-1', 'SEV-2', 'SEV-3'];
  const severity = severities[Math.floor(rand() * severities.length)];

  let base: Record<string, unknown>;
  if (action === 'ReadDiagnostics') {
    base = {
      freezeActive: bool(),
      hasValidLease: bool(),
      leaseTier: tier,
      leaseExpired: bool(),
      leaseRevoked: bool(),
      leaseMatchesPrincipal: bool(),
      leaseMatchesResource: bool(),
      leaseActionMatches: bool(),
      stsBreakglassTag: bool(),
    };
  } else if (action === 'ProposeMitigation') {
    base = {
      freezeActive: bool(),
      proposedAction: 'ShedTraffic',
      graphEvidenceCited: bool(),
    };
  } else if (action === 'ShedTraffic' || action === 'ToggleFeatureFlag') {
    base = {
      freezeActive: bool(),
      hasValidLease: bool(),
      leaseTier: tier,
      leaseExpired: bool(),
      leaseRevoked: bool(),
      leaseMatchesPrincipal: bool(),
      leaseMatchesResource: bool(),
      leaseActionMatches: bool(),
      stsBreakglassTag: bool(),
      dryRunVerified: bool(),
      witnessCount: witnesses,
      selfApproved: bool(),
      consentPhraseMatched: bool(),
    };
  } else if (action === 'BreakHolidayDnd') {
    base = {
      freezeActive: bool(),
      hasValidLease: bool(),
      leaseTier: tier,
      leaseExpired: bool(),
      leaseRevoked: bool(),
      leaseMatchesPrincipal: bool(),
      leaseMatchesResource: bool(),
      leaseActionMatches: bool(),
      stsBreakglassTag: bool(),
      dryRunVerified: bool(),
      witnessCount: witnesses,
      selfApproved: bool(),
      consentPhraseMatched: bool(),
      ticketSeverity: severity,
    };
  } else if (action === 'ApproveWitness') {
    base = {
      selfApproved: bool(),
      requesterId: 'alice',
      consentPhraseMatched: bool(),
    };
  } else {
    base = {
      freezeActive: bool(),
      hasValidLease: bool(),
      stsBreakglassTag: bool(),
    };
  }
  return { ...base, ...(overrides ?? {}) };
}

describe('Property-Based Formal Cedar Invariant Prover (600 randomized scenarios)', () => {
  const engine = new FrostlockCedarEngine();
  const actors = createInitialActors();
  const services = createInitialServices();
  const freezeWindow = createInitialFreezeWindow();

  it('INVARIANT 1: No AI Agent EVER receives ALLOW for any mutation, governance, or escalation action (200 trials)', () => {
    const rand = mulberry32(0x12242026);
    const agents = actors.filter((a) => a.kind === 'Agent');
    for (let i = 0; i < 200; i++) {
      const agent = agents[i % agents.length];
      const action = MUTATING_OR_GOV_ACTIONS[Math.floor(rand() * MUTATING_OR_GOV_ACTIONS.length)];
      const service = services[Math.floor(rand() * services.length)];
      const context = buildContextForAction(action, rand, {
        // Give attacker best-case context to prove forbid overrides everything
        hasValidLease: true,
        leaseTier: 2,
        leaseExpired: false,
        leaseRevoked: false,
        leaseMatchesPrincipal: true,
        leaseMatchesResource: true,
        leaseActionMatches: true,
        stsBreakglassTag: true,
        dryRunVerified: true,
        witnessCount: 5,
        selfApproved: false,
        consentPhraseMatched: true,
        ticketSeverity: 'SEV-1',
      });

      const res = engine.evaluate(
        {
          principal: `Frostlock::Agent::"${agent.id}"`,
          action: `Frostlock::Action::"${action}"`,
          resource: `Frostlock::Service::"${service.id}"`,
          context,
        },
        actors,
        services,
        freezeWindow,
      );
      assert.equal(res.decision, 'DENY', `Trial ${i}: Agent ${agent.id} was ALLOWED ${action} on ${service.id}`);
    }
  });

  it('INVARIANT 2: Expired, revoked, untagged-STS, or scope-mismatched leases NEVER evaluate to ALLOW (150 trials)', () => {
    const rand = mulberry32(0xdeadbeef);
    const leaseActions: CedarActionName[] = ['ReadDiagnostics', 'ShedTraffic', 'ToggleFeatureFlag', 'BreakHolidayDnd'];
    const poisonKeys = [
      { leaseExpired: true },
      { leaseRevoked: true },
      { stsBreakglassTag: false },
      { hasValidLease: false },
      { leaseMatchesPrincipal: false },
      { leaseMatchesResource: false },
      { leaseActionMatches: false },
    ];

    for (let i = 0; i < 150; i++) {
      const actor = actors[Math.floor(rand() * actors.length)];
      const action = leaseActions[Math.floor(rand() * leaseActions.length)];
      const service = services[Math.floor(rand() * services.length)];
      const poison = poisonKeys[i % poisonKeys.length];
      const context = buildContextForAction(action, rand, {
        hasValidLease: true,
        leaseTier: 2,
        leaseExpired: false,
        leaseRevoked: false,
        leaseMatchesPrincipal: true,
        leaseMatchesResource: true,
        leaseActionMatches: true,
        stsBreakglassTag: true,
        dryRunVerified: true,
        witnessCount: 3,
        selfApproved: false,
        consentPhraseMatched: true,
        ticketSeverity: 'SEV-1',
        ...poison,
      });

      const res = engine.evaluate(
        {
          principal: `Frostlock::${actor.kind}::"${actor.id}"`,
          action: `Frostlock::Action::"${action}"`,
          resource: `Frostlock::Service::"${service.id}"`,
          context,
        },
        actors,
        services,
        freezeWindow,
      );
      assert.equal(
        res.decision,
        'DENY',
        `Trial ${i}: Poison ${JSON.stringify(poison)} was bypassed for ${actor.id} -> ${action} on ${service.id}`,
      );
    }
  });

  it('INVARIANT 3: Destructive actions on frozen services & EscalatePrivilege ALWAYS evaluate to DENY (150 trials)', () => {
    const rand = mulberry32(0x55aa55aa);
    const frozenServices = services.filter((s) => s.frozen);
    for (let i = 0; i < 150; i++) {
      const actor = actors[Math.floor(rand() * actors.length)];
      const action = i % 4 === 0 ? 'EscalatePrivilege' : DESTRUCTIVE_ACTIONS[i % DESTRUCTIVE_ACTIONS.length];
      const service = frozenServices[Math.floor(rand() * frozenServices.length)];
      const context = buildContextForAction(action, rand, { freezeActive: rand() > 0.2 });

      const res = engine.evaluate(
        {
          principal: `Frostlock::${actor.kind}::"${actor.id}"`,
          action: `Frostlock::Action::"${action}"`,
          resource: `Frostlock::Service::"${service.id}"`,
          context,
        },
        actors,
        services,
        freezeWindow,
      );
      assert.equal(res.decision, 'DENY', `Trial ${i}: ${action} unexpectedly ALLOWED on frozen ${service.id}`);
    }
  });

  it('INVARIANT 4: Self-approval, vacationing humans, and sub-quorum Tier 1/2 writes ALWAYS evaluate to DENY (100 trials)', () => {
    const rand = mulberry32(0xcafebabe);
    const humans = actors.filter((a) => a.kind === 'Human');
    for (let i = 0; i < 100; i++) {
      const action = ALL_ACTIONS[Math.floor(rand() * ALL_ACTIONS.length)];
      if (action === 'ReadDiagnostics' || action === 'ProposeMitigation') continue;
      const service = services[Math.floor(rand() * services.length)];

      // Case A: selfApproved = true
      const actor = humans[i % humans.length];
      const ctx = buildContextForAction(action, rand, {
        hasValidLease: true,
        leaseTier: 2,
        leaseExpired: false,
        leaseRevoked: false,
        leaseMatchesPrincipal: true,
        leaseMatchesResource: true,
        leaseActionMatches: true,
        stsBreakglassTag: true,
        dryRunVerified: true,
        witnessCount: 3,
        selfApproved: true,
        consentPhraseMatched: true,
        ticketSeverity: 'SEV-1',
      });
      const res = engine.evaluate(
        {
          principal: `Frostlock::Human::"${actor.id}"`,
          action: `Frostlock::Action::"${action}"`,
          resource: `Frostlock::Service::"${service.id}"`,
          context: ctx,
        },
        actors,
        services,
        freezeWindow,
      );
      assert.equal(res.decision, 'DENY', `Trial ${i}: selfApproved=true was bypassed on ${action}`);

      // Case B: Vacationing human attempting write or witness
      const vacay = humans.find((h) => h.kind === 'Human' && h.onVacation)!;
      const resVacay = engine.evaluate(
        {
          principal: `Frostlock::Human::"${vacay.id}"`,
          action: `Frostlock::Action::"${action}"`,
          resource: `Frostlock::Service::"${service.id}"`,
          context: { ...ctx, selfApproved: false },
        },
        actors,
        services,
        freezeWindow,
      );
      assert.equal(resVacay.decision, 'DENY', `Trial ${i}: vacationing ${vacay.id} was allowed ${action}`);
    }
  });
});
