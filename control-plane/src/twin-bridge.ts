import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CloudTrailEvent, DependencyEdge, ServiceNode, VacationHandoff } from './domain.js';

const AGENT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'agent',
);

export interface TwinSnapshotPayload {
  services: ServiceNode[];
  edges: DependencyEdge[];
  cloudTrailEvents: CloudTrailEvent[];
  handoffs: VacationHandoff[];
}

function resolvePythonBin(): string {
  if (process.env.FROSTLOCK_PYTHON) return process.env.FROSTLOCK_PYTHON;
  return process.platform === 'win32' ? 'python' : 'python3';
}

export async function invokePythonTwin<T = Record<string, unknown>>(
  request: Record<string, unknown>,
  timeoutMs = 8000,
): Promise<{ result: T; runtime: 'python-strands-cli' }> {
  const pythonBin = resolvePythonBin();
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin, ['-m', 'frostlock_agent.cli'], {
      cwd: AGENT_DIR,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONPATH: AGENT_DIR },
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Python twin CLI timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`Python twin exited with code ${code}: ${stderr.trim()}`));
        return;
      }
      try {
        resolve({ result: JSON.parse(stdout) as T, runtime: 'python-strands-cli' });
      } catch (err) {
        reject(new Error(`Invalid JSON from Python twin: ${err instanceof Error ? err.message : String(err)}`));
      }
    });

    child.stdin.write(JSON.stringify(request));
    child.stdin.end();
  });
}

export async function analyzeBlastRadiusWithTwin(params: {
  snapshot: TwinSnapshotPayload;
  serviceId: string;
  action: string;
}): Promise<Record<string, unknown>> {
  const { result, runtime } = await invokePythonTwin<Record<string, unknown>>({
    command: 'blast_radius',
    snapshot: params.snapshot,
    serviceId: params.serviceId,
    action: params.action,
  });
  return { ...result, runtime };
}

export async function investigateWithTwin(params: {
  snapshot: TwinSnapshotPayload;
  incidentSummary: string;
  serviceId: string;
}): Promise<Record<string, unknown>> {
  const { result, runtime } = await invokePythonTwin<Record<string, unknown>>({
    command: 'investigate',
    snapshot: params.snapshot,
    incidentSummary: params.incidentSummary,
    serviceId: params.serviceId,
  });
  return { ...result, runtime };
}

export async function parseHandoffWithTwin(params: {
  snapshot: TwinSnapshotPayload;
  ownerId: string;
  rawNote: string;
  dndMode?: string;
}): Promise<Record<string, unknown>> {
  const { result, runtime } = await invokePythonTwin<Record<string, unknown>>({
    command: 'parse_handoff',
    snapshot: params.snapshot,
    ownerId: params.ownerId,
    rawNote: params.rawNote,
    dndMode: params.dndMode ?? 'STRICT_DND',
  });
  return { ...result, runtime };
}
