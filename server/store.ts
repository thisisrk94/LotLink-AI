import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createSeedWorkspace } from './seedData.ts';
import { runDeterministicReconciliation } from './reconcileEngine.ts';
import type { AuditEvent, WorkspaceState } from './types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'store.json');

function assertConfinedStorePath(targetPath: string): void {
  const resolved = path.resolve(targetPath);
  if (!resolved.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid store path');
  }
}

let cachedState: WorkspaceState | null = null;

function ensureDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadWorkspace(): WorkspaceState {
  if (cachedState) {
    cachedState.findings = runDeterministicReconciliation(cachedState);
    return cachedState;
  }
  assertConfinedStorePath(STORE_PATH);
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as WorkspaceState;
      if (parsed && parsed.business && Array.isArray(parsed.documents)) {
        parsed.findings = runDeterministicReconciliation(parsed);
        cachedState = parsed;
        return cachedState;
      }
    }
  } catch {
    // Fall back to fresh seed if store file is unreadable
  }
  const seeded = createSeedWorkspace();
  seeded.findings = runDeterministicReconciliation(seeded);
  saveWorkspace(seeded);
  return seeded;
}

export function saveWorkspace(state: WorkspaceState): WorkspaceState {
  ensureDir();
  assertConfinedStorePath(STORE_PATH);
  state.findings = runDeterministicReconciliation(state);
  const tmpPath = path.resolve(DATA_DIR, `store.${crypto.randomBytes(4).toString('hex')}.tmp`);
  assertConfinedStorePath(tmpPath);
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmpPath, STORE_PATH);
  cachedState = state;
  return state;
}

export function resetWorkspace(): WorkspaceState {
  const seeded = createSeedWorkspace();
  seeded.findings = runDeterministicReconciliation(seeded);
  return saveWorkspace(seeded);
}

export function appendAuditEvent(
  state: WorkspaceState,
  event: Omit<AuditEvent, 'id' | 'timestamp'>
): void {
  state.auditTrail.unshift({
    id: `aud-${crypto.randomBytes(4).toString('hex')}`,
    timestamp: new Date().toISOString(),
    ...event,
  });
  if (state.auditTrail.length > 200) {
    state.auditTrail = state.auditTrail.slice(0, 200);
  }
}

export function generateId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}
