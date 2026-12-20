#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import { FrostlockCedarEngine } from '../control-plane/dist/src/cedar-engine.js';
import { canonicalJson, sha256Hex, verifyCanonical } from '../control-plane/dist/src/crypto.js';
import {
  createInitialActors,
  createInitialFreezeWindow,
  createInitialServices,
} from '../control-plane/dist/src/domain.js';
import { ImmutableAuditLedger } from '../control-plane/dist/src/ledger.js';
import { installedIn, runInstall, statusReport } from './agent-freeze.mjs';

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = 'true';
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function usage() {
  console.log(`FROSTLOCK CLI — Holiday Code-Freeze & Ephemeral Break-Glass Gate

Agent freeze (one line, no cloud account needed):
  install claude-code|cursor [--dir <project>] [--dry-run]
      Freeze an AI coding agent: merges a Cedar-backed PreToolUse hook (.claude/settings.json) + MCP server
      (.mcp.json) for Claude Code, or beforeShellExecution hook + .cursor/mcp.json for Cursor. Never clobbers.

  uninstall [claude-code|cursor|all] [--dir <project>] [--dry-run]
      Remove only FROSTLOCK's entries, leaving the rest of your settings intact.

  status [--dir <project>] [--json]          Freeze window, frozen services, who is on holiday (local config).
  status --url http://127.0.0.1:4310         Query a live FROSTLOCK Control Plane instead.
      Config: frostlock.freeze.json (override FROSTLOCK_FREEZE_CONFIG). Fake the clock: FROSTLOCK_NOW=2026-12-24T18:00:00Z

Commands:
  ci-gate --service <id> --action <Action> [--actor <id>] [--kind Human|Agent] [--lease-tier <0|1|2>] [--witnesses <n>] [--dry-run] [--sts-tag]
      Evaluate a CI/CD or agent action against formal AWS Cedar policies.
      Exits 0 on ALLOW, exits 2 on fail-closed DENY.

  verify-ledger --ledger <audit-ledger.jsonl> --key <signer-ed25519.json>
      Offline cryptographic verification of an exported SHA-256 + Ed25519 audit ledger.

  verify-bundle <frostlock-audit-bundle.json>
      Offline cryptographic verification of a self-contained Compliance Audit Bundle
      (verifies Ed25519 bundle signature, bundle SHA-256 hash, AND full embedded ledger chain).

  replay <ownerId> [--url http://127.0.0.1:4310]
      Print Return-from-Vacation Replay Diff for a vacationing owner (e.g. maya, tomas, all).
`);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];

  if (!cmd || cmd === 'help' || cmd === '--help') {
    usage();
    process.exit(0);
  }

  if (cmd === 'ci-gate') {
    const serviceId = flags.service ?? 'checkout-ledger';
    const action = flags.action ?? 'DeployRelease';
    const actorId = flags.actor ?? 'alice';
    const kind = flags.kind === 'Agent' ? 'Agent' : 'Human';
    const hasLease = flags['has-lease'] === 'true' || flags['lease-tier'] !== undefined;
    const leaseTier = Number(flags['lease-tier'] ?? 0);
    const witnesses = Number(flags.witnesses ?? 0);
    const dryRun = flags['dry-run'] === 'true';
    const stsTag = flags['sts-tag'] === 'true';
    const severity = flags.severity ?? 'SEV-2';

    const cedar = new FrostlockCedarEngine();
    const actors = createInitialActors();
    const services = createInitialServices();
    const freezeWindow = createInitialFreezeWindow();

    let context;
    if (action === 'ReadDiagnostics') {
      context = {
        freezeActive: freezeWindow.active,
        hasValidLease: hasLease,
        leaseTier,
        leaseExpired: false,
        leaseRevoked: false,
        leaseMatchesPrincipal: true,
        leaseMatchesResource: true,
        leaseActionMatches: true,
        stsBreakglassTag: stsTag,
      };
    } else if (action === 'ShedTraffic' || action === 'ToggleFeatureFlag') {
      context = {
        freezeActive: freezeWindow.active,
        hasValidLease: hasLease,
        leaseTier,
        leaseExpired: false,
        leaseRevoked: false,
        leaseMatchesPrincipal: true,
        leaseMatchesResource: true,
        leaseActionMatches: true,
        stsBreakglassTag: stsTag,
        dryRunVerified: dryRun,
        witnessCount: witnesses,
        selfApproved: false,
        consentPhraseMatched: witnesses >= 1,
      };
    } else if (action === 'BreakHolidayDnd') {
      context = {
        freezeActive: freezeWindow.active,
        hasValidLease: hasLease,
        leaseTier,
        leaseExpired: false,
        leaseRevoked: false,
        leaseMatchesPrincipal: true,
        leaseMatchesResource: true,
        leaseActionMatches: true,
        stsBreakglassTag: stsTag,
        dryRunVerified: dryRun,
        witnessCount: witnesses,
        selfApproved: false,
        consentPhraseMatched: witnesses >= 2,
        ticketSeverity: severity,
      };
    } else {
      context = {
        freezeActive: freezeWindow.active,
        hasValidLease: hasLease,
        stsBreakglassTag: stsTag,
      };
    }

    const result = cedar.evaluate(
      {
        principal: `Frostlock::${kind}::"${actorId}"`,
        action: `Frostlock::Action::"${action}"`,
        resource: `Frostlock::Service::"${serviceId}"`,
        context,
      },
      actors,
      services,
      freezeWindow,
    );

    console.log(JSON.stringify({ gate: 'frostlock-ci-gate', freezeWindow: freezeWindow.id, ...result }, null, 2));
    process.exit(result.decision === 'ALLOW' ? 0 : 2);
  }

  if (cmd === 'verify-bundle') {
    const bundlePath = positional[1] ?? flags.file;
    if (!bundlePath) {
      console.error('Usage: frostlock verify-bundle <frostlock-audit-bundle.json>');
      process.exit(1);
    }
    const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    const pubKey = crypto.createPublicKey(bundle.publicKeyPem);
    const unsigned = {
      schemaVersion: bundle.schemaVersion,
      exportedAtIso: bundle.exportedAtIso,
      signerKeyId: bundle.signerKeyId,
      publicKeyPem: bundle.publicKeyPem,
      ownerId: bundle.ownerId,
      replayDiff: bundle.replayDiff,
      ledgerEntries: bundle.ledgerEntries,
    };
    const recomputedHash = sha256Hex(JSON.stringify(unsigned));
    const hashMatches = recomputedHash === bundle.bundleHash;
    const sigValid = verifyCanonical(
      pubKey,
      {
        bundleHash: bundle.bundleHash,
        headHash: bundle.replayDiff?.ledgerIntegrity?.headHash,
        count: Array.isArray(bundle.ledgerEntries) ? bundle.ledgerEntries.length : 0,
      },
      bundle.bundleSignatureHex,
    );

    // Verify full embedded SHA-256 + Ed25519 hash chain
    let expectedPrev = '0'.repeat(64);
    let chainValid = true;
    let chainError = null;
    for (const entry of bundle.ledgerEntries ?? []) {
      if (entry.prevHash !== expectedPrev) {
        chainValid = false;
        chainError = `prevHash mismatch at seq ${entry.seq}`;
        break;
      }
      const entryUnsigned = {
        seq: entry.seq,
        id: entry.id,
        timestampIso: entry.timestampIso,
        eventType: entry.eventType,
        actor: entry.actor,
        serviceId: entry.serviceId ?? null,
        leaseId: entry.leaseId ?? null,
        summary: entry.summary,
        payload: entry.payload,
        prevHash: entry.prevHash,
      };
      const entryHash = sha256Hex(`${entry.prevHash}|${canonicalJson(entryUnsigned)}`);
      if (entryHash !== entry.entryHash) {
        chainValid = false;
        chainError = `entryHash tampered at seq ${entry.seq}`;
        break;
      }
      const entrySigOk = verifyCanonical(pubKey, { entryHash: entry.entryHash, seq: entry.seq, prevHash: entry.prevHash }, entry.signatureHex);
      if (!entrySigOk) {
        chainValid = false;
        chainError = `Ed25519 signature invalid at seq ${entry.seq}`;
        break;
      }
      expectedPrev = entry.entryHash;
    }

    const ok = hashMatches && sigValid && chainValid;
    console.log(
      JSON.stringify(
        {
          valid: ok,
          hashMatches,
          bundleSignatureValid: sigValid,
          chainValid,
          chainError,
          entriesVerified: bundle.ledgerEntries?.length ?? 0,
          headHash: expectedPrev,
        },
        null,
        2,
      ),
    );
    process.exit(ok ? 0 : 2);
  }

  if (cmd === 'verify-ledger') {
    const ledgerPath = flags.ledger;
    const keyPath = flags.key;
    if (!ledgerPath || !keyPath) {
      console.error('Usage: frostlock verify-ledger --ledger <path> --key <signer-ed25519.json>');
      process.exit(1);
    }
    const saved = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
    const keyring = {
      keyId: saved.keyId,
      publicKeyPem: saved.publicKeyPem,
      publicKey: crypto.createPublicKey(saved.publicKeyPem),
      privateKey: crypto.createPrivateKey(saved.privateKeyPem),
    };
    try {
      const ledger = new ImmutableAuditLedger(keyring, ledgerPath);
      const verdict = ledger.verify();
      console.log(JSON.stringify(verdict, null, 2));
      process.exit(verdict.valid ? 0 : 2);
    } catch (err) {
      console.error(JSON.stringify({ valid: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
      process.exit(2);
    }
  }

  if (cmd === 'install' || cmd === 'uninstall') {
    const target = positional[1] ?? (cmd === 'uninstall' ? 'all' : undefined);
    if (cmd === 'install' && !['claude-code', 'cursor'].includes(target)) {
      console.error('Usage: frostlock install claude-code|cursor [--dir <project>] [--dry-run]');
      process.exit(1);
    }
    const dir = flags.dir ?? process.cwd();
    const dryRun = flags['dry-run'] === 'true';
    console.log(`❄️  FROSTLOCK ${cmd} ${target} → ${dir}${dryRun ? ' (dry run)' : ''}`);
    runInstall({ target, dir, dryRun, uninstall: cmd === 'uninstall' });
    if (!dryRun) {
      if (cmd === 'install') {
        const { text } = statusReport(dir);
        console.log(`\n${text}`);
        console.log(`\n✅ ${target === 'cursor' ? 'Cursor' : 'Claude Code'} is now frozen for production changes during the window. Restart the agent session to load the hook.`);
      } else {
        console.log('✅ FROSTLOCK entries removed. Your other settings were left untouched.');
      }
    }
    process.exit(0);
  }

  if (cmd === 'status' && !flags.url && !flags.live) {
    const dir = flags.dir ?? process.cwd();
    const report = statusReport(dir);
    if (flags.json === 'true') {
      console.log(JSON.stringify({ ...report.state, name: report.config.freezeWindow.name, config: report.config.__path, frozenServices: report.config.frozenServices.map((s) => s.id), ownersOnHoliday: report.config.owners.filter((o) => o.onHoliday), installed: installedIn(dir) }, null, 2));
    } else {
      console.log(report.text);
      const inst = installedIn(dir);
      console.log(`   installed  ${inst.length ? inst.join(', ') : 'nothing in this directory (run: frostlock install claude-code)'}`);
    }
    process.exit(0);
  }

  const baseUrl = (flags.url ?? process.env.FROSTLOCK_URL ?? 'http://127.0.0.1:4310').replace(/\/+$/, '');

  if (cmd === 'status') {
    const res = await fetch(`${baseUrl}/api/state`);
    const data = await res.json();
    console.log(JSON.stringify({
      mode: data.mode,
      freezeWindow: data.freezeWindow,
      metrics: data.metrics,
      ledgerIntegrity: data.ledgerIntegrity,
    }, null, 2));
    process.exit(0);
  }

  if (cmd === 'replay') {
    const ownerId = positional[1] ?? 'maya';
    const res = await fetch(`${baseUrl}/api/replay-diff/${encodeURIComponent(ownerId)}`);
    const data = await res.json();
    console.log(JSON.stringify(data, null, 2));
    process.exit(0);
  }

  console.error(`Unknown command: ${cmd}`);
  usage();
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
