import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createSeedWorkspace } from './seedData.ts';
import { runDeterministicReconciliation } from './reconcileEngine.ts';
import { resolveDocumentQuantities } from './quantitySemantics.ts';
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

/**
 * Non-destructive, idempotent schema backfill for existing persisted records.
 * Preserves every existing document ID, extraction result, relationship, report, and audit event.
 */
function migrateWorkspaceState(state: WorkspaceState): boolean {
  let changed = false;

  if (!Array.isArray(state.reconciliationRuns)) {
    state.reconciliationRuns = [];
    changed = true;
  }
  if (!state.activeUploadSessions || typeof state.activeUploadSessions !== 'object') {
    state.activeUploadSessions = {};
    changed = true;
  }

  let seedRef: WorkspaceState | null = null;
  const getSeed = (): WorkspaceState => {
    if (!seedRef) seedRef = createSeedWorkspace();
    return seedRef;
  };

  for (const doc of state.documents) {
    if (!doc.recordOrigin) {
      doc.recordOrigin = doc.isDemo ? 'demo' : 'live_upload';
      changed = true;
    }
    if (!doc.uploadSource) {
      doc.uploadSource = doc.isDemo ? 'Preloaded demonstration dataset' : 'Web upload';
      changed = true;
    }
    if (!doc.uploadSessionId) {
      doc.uploadSessionId = doc.isDemo ? 'DEMO-SEED-2026' : `LEGACY-${doc.batchId || 'UNASSIGNED'}`;
      changed = true;
    }
    if (!doc.reconciliationStatus) {
      doc.reconciliationStatus = doc.isDemo ? 'demo_historical' : 'pending_reconciliation';
      changed = true;
    }
    if (!doc.humanReviewStatus) {
      doc.humanReviewStatus = doc.processingStatus === 'verified' ? 'verified_by_user' : 'pending';
      changed = true;
    }

    // Backfill preloaded demo document semantic metadata ONLY when absent (never touches live uploads or user verifications)
    if (
      doc.isDemo &&
      doc.recordOrigin === 'demo' &&
      (doc.category === 'production_register' || doc.category === 'delivery_challan')
    ) {
      const seedDoc = getSeed().documents.find((sd) => sd.id === doc.id);
      if (seedDoc) {
        const missingDemoProdFields =
          doc.category === 'production_register' && doc.inputQuantity === undefined && seedDoc.inputQuantity !== undefined;
        const missingDemoDispatchCount =
          doc.category === 'delivery_challan' && doc.dispatchedCount === undefined && seedDoc.dispatchedCount !== undefined;

        if (missingDemoProdFields) {
          doc.inputQuantity = seedDoc.inputQuantity;
          doc.inputUnit = seedDoc.inputUnit;
          if (doc.finishedOutputQuantity === undefined) {
            doc.finishedOutputQuantity = seedDoc.finishedOutputQuantity;
            doc.finishedOutputUnit = seedDoc.finishedOutputUnit;
          }
          if (doc.finishedOutputCount === undefined) {
            doc.finishedOutputCount = seedDoc.finishedOutputCount;
            doc.finishedOutputCountUnit = seedDoc.finishedOutputCountUnit;
          }
          if (doc.nominalUnitWeight === undefined) {
            doc.nominalUnitWeight = seedDoc.nominalUnitWeight;
          }
          if (doc.processBalanceQuantity === undefined) {
            doc.processBalanceQuantity = seedDoc.processBalanceQuantity;
            doc.processBalanceUnit = seedDoc.processBalanceUnit;
          }
          if (doc.processingStatus !== 'verified' && seedDoc.parsedText && !/input\s+material/i.test(doc.parsedText || '')) {
            doc.parsedText = seedDoc.parsedText;
          }
          if (doc.processingStatus !== 'verified' && seedDoc.aiSummary) {
            doc.aiSummary = seedDoc.aiSummary;
          }
          if (doc.processingStatus !== 'verified' && seedDoc.remarks) {
            doc.remarks = seedDoc.remarks;
          }
          const existingKeys = new Set(doc.fields.map((f) => f.key));
          for (const sf of seedDoc.fields) {
            if (!existingKeys.has(sf.key)) {
              doc.fields.push({ ...sf });
            }
          }
          changed = true;
        }
        if (missingDemoDispatchCount) {
          doc.dispatchedCount = seedDoc.dispatchedCount;
          doc.dispatchedCountUnit = seedDoc.dispatchedCountUnit;
          if (doc.processingStatus !== 'verified' && seedDoc.aiSummary) {
            doc.aiSummary = seedDoc.aiSummary;
          }
          if (doc.processingStatus !== 'verified' && seedDoc.remarks) {
            doc.remarks = seedDoc.remarks;
          }
          changed = true;
        }
      }
    }

    // Non-destructively populate semantic production, dispatch & QC quantity fields if absent
    if (
      doc.category === 'production_register' ||
      doc.category === 'delivery_challan' ||
      doc.category === 'quality_inspection_report'
    ) {
      const resolved = resolveDocumentQuantities(doc);
      if (doc.category === 'production_register') {
        if (doc.inputQuantity === undefined && resolved.inputQuantity !== null) {
          doc.inputQuantity = resolved.inputQuantity;
          doc.inputUnit = resolved.inputUnit;
          changed = true;
        }
        if (doc.finishedOutputQuantity === undefined && resolved.finishedOutputQuantity !== null) {
          doc.finishedOutputQuantity = resolved.finishedOutputQuantity;
          doc.finishedOutputUnit = resolved.finishedOutputUnit;
          changed = true;
        }
        if (doc.finishedOutputCount === undefined && resolved.finishedOutputCount !== null) {
          doc.finishedOutputCount = resolved.finishedOutputCount;
          doc.finishedOutputCountUnit = resolved.finishedOutputCountUnit;
          changed = true;
        }
        if (doc.nominalUnitWeight === undefined && resolved.nominalUnitWeight !== null) {
          doc.nominalUnitWeight = resolved.nominalUnitWeight;
          changed = true;
        }
        if (doc.processBalanceQuantity === undefined && resolved.processBalanceQuantity !== null) {
          doc.processBalanceQuantity = resolved.processBalanceQuantity;
          doc.processBalanceUnit = resolved.processBalanceUnit;
          changed = true;
        }
        if (doc.quantityMappingNeedsReview === undefined && resolved.quantityMappingNeedsReview) {
          doc.quantityMappingNeedsReview = true;
          doc.quantityMappingNote = resolved.quantityMappingNote;
          changed = true;
        }
      } else if (doc.category === 'delivery_challan') {
        if (doc.dispatchedCount === undefined && resolved.dispatchedCount !== null) {
          doc.dispatchedCount = resolved.dispatchedCount;
          doc.dispatchedCountUnit = resolved.dispatchedCountUnit;
          changed = true;
        }
      } else if (doc.category === 'quality_inspection_report') {
        if (doc.inspectedCount === undefined && resolved.inspectedCount !== null) {
          doc.inspectedCount = resolved.inspectedCount;
          doc.qcCountUnit = resolved.qcCountUnit;
          changed = true;
        }
        if (doc.acceptedCount === undefined && resolved.acceptedCount !== null) {
          doc.acceptedCount = resolved.acceptedCount;
          doc.qcCountUnit = resolved.qcCountUnit;
          changed = true;
        }
        if (doc.heldCount === undefined && resolved.heldCount !== null) {
          doc.heldCount = resolved.heldCount;
          doc.qcCountUnit = resolved.qcCountUnit;
          changed = true;
        }
        if (doc.inspectedWeight === undefined && resolved.inspectedWeight !== null) {
          doc.inspectedWeight = resolved.inspectedWeight;
          doc.qcWeightUnit = resolved.qcWeightUnit;
          changed = true;
        }
        if (doc.acceptedWeight === undefined && resolved.acceptedWeight !== null) {
          doc.acceptedWeight = resolved.acceptedWeight;
          doc.qcWeightUnit = resolved.qcWeightUnit;
          changed = true;
        }
        if (doc.heldWeight === undefined && resolved.heldWeight !== null) {
          doc.heldWeight = resolved.heldWeight;
          doc.qcWeightUnit = resolved.qcWeightUnit;
          changed = true;
        }
        if (doc.qcWeightIsNominal === undefined && resolved.qcWeightIsNominal) {
          doc.qcWeightIsNominal = true;
          changed = true;
        }
        if (
          resolved.inspectedWeight !== null &&
          doc.processingStatus !== 'verified' &&
          (doc.quantity === undefined ||
            (doc.acceptedWeight !== undefined &&
              doc.quantity === doc.acceptedWeight &&
              doc.inspectedWeight !== doc.acceptedWeight))
        ) {
          doc.quantity = resolved.inspectedWeight;
          doc.unit = resolved.qcWeightUnit || 'kg';
          changed = true;
        }
        if (!doc.qcDispositionNote && resolved.qcDispositionNote) {
          doc.qcDispositionNote = resolved.qcDispositionNote;
          changed = true;
        }
      }
    }
  }

  for (const rel of state.relationships) {
    if (!rel.scope) {
      const source = state.documents.find((d) => d.id === rel.sourceDocumentId);
      rel.scope = source?.recordOrigin === 'live_upload' ? 'live' : 'demo';
      changed = true;
    }

    // Dynamically sync unverified demo relationship deltas against semantic target fields
    if (rel.scope === 'demo' && rel.status !== 'verified_by_user' && rel.targetDocumentId) {
      const source = state.documents.find((d) => d.id === rel.sourceDocumentId);
      const target = state.documents.find((d) => d.id === rel.targetDocumentId);
      if (source && target && source.isDemo && target.isDemo) {
        if (
          rel.kind === 'job_work_to_production' &&
          target.category === 'production_register' &&
          typeof source.quantity === 'number' &&
          typeof target.inputQuantity === 'number' &&
          rel.quantityDelta?.toValue !== target.inputQuantity
        ) {
          const seedRel = getSeed().relationships.find((sr) => sr.id === rel.id);
          rel.quantityDelta = {
            fromValue: source.quantity,
            toValue: target.inputQuantity,
            unit: target.inputUnit || target.unit || source.unit || 'kg',
            difference: Number((target.inputQuantity - source.quantity).toFixed(2)),
            note:
              seedRel?.quantityDelta?.note ||
              `Material issued (${source.quantity} ${source.unit}) compared against production input (${target.inputQuantity} ${target.inputUnit || target.unit}).`,
          };
          if (seedRel?.rationale) rel.rationale = seedRel.rationale;
          changed = true;
        }
        if (
          rel.kind === 'production_to_delivery' &&
          source.category === 'production_register' &&
          target.category === 'delivery_challan' &&
          typeof source.finishedOutputCount === 'number' &&
          typeof target.dispatchedCount === 'number' &&
          !rel.pieceCountDelta
        ) {
          const seedRel = getSeed().relationships.find((sr) => sr.id === rel.id);
          rel.pieceCountDelta = {
            fromValue: source.finishedOutputCount,
            toValue: target.dispatchedCount,
            unit: target.dispatchedCountUnit || source.finishedOutputCountUnit || 'pcs',
            difference: Number((target.dispatchedCount - source.finishedOutputCount).toFixed(2)),
            note:
              seedRel?.pieceCountDelta?.note ||
              `Finished units (${source.finishedOutputCount}) compared against dispatched units (${target.dispatchedCount}).`,
          };
          if (seedRel?.quantityDelta && rel.quantityDelta?.toValue === seedRel.quantityDelta.toValue) {
            rel.quantityDelta.note = seedRel.quantityDelta.note;
          }
          if (seedRel?.rationale) rel.rationale = seedRel.rationale;
          changed = true;
        }
      }
    }
  }

  for (const f of state.findings) {
    if (!f.scope) {
      f.scope = 'demo';
      changed = true;
    }
  }

  return changed;
}

export function loadWorkspace(): WorkspaceState {
  if (cachedState) {
    migrateWorkspaceState(cachedState);
    cachedState.findings = runDeterministicReconciliation(cachedState);
    return cachedState;
  }
  assertConfinedStorePath(STORE_PATH);
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as WorkspaceState;
      if (parsed && parsed.business && Array.isArray(parsed.documents)) {
        const migrated = migrateWorkspaceState(parsed);
        parsed.findings = runDeterministicReconciliation(parsed);
        cachedState = parsed;
        if (migrated) {
          // Persist non-destructive metadata backfill safely without resetting any data
          saveWorkspace(parsed);
        }
        return cachedState;
      }
    }
  } catch {
    // Fall back to fresh seed if store file is unreadable
  }
  const seeded = createSeedWorkspace();
  migrateWorkspaceState(seeded);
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
  migrateWorkspaceState(seeded);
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
  if (state.auditTrail.length > 300) {
    state.auditTrail = state.auditTrail.slice(0, 300);
  }
}

export function generateId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

export function getOrCreateActiveUploadSession(state: WorkspaceState, batchId?: string): string {
  if (!state.activeUploadSessions) state.activeUploadSessions = {};
  const scopeKey = batchId || 'unassigned';
  const existing = state.activeUploadSessions[scopeKey];
  if (existing) return existing;
  const created = `SES-${scopeKey.replace(/[^a-zA-Z0-9-]/g, '').toUpperCase().slice(0, 14)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  state.activeUploadSessions[scopeKey] = created;
  return created;
}

export function clearActiveUploadSession(state: WorkspaceState, batchId?: string): void {
  if (!state.activeUploadSessions) return;
  const scopeKey = batchId || 'unassigned';
  delete state.activeUploadSessions[scopeKey];
}
