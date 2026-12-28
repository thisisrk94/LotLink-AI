import type {
  AuditEvent,
  BusinessProfile,
  DocumentRecord,
  EvidenceRelationship,
  EvidenceReport,
  PartyRecord,
  ProductionBatch,
  ReconciliationFinding,
  ReconciliationRun,
  WorkspaceState,
} from '../../server/types.ts';

export const DB_NAME = 'LotLinkAI_LocalDB';
export const DB_VERSION = 1;
export const BACKUP_FORMAT = 'LotLinkAI_LocalBackup';
export const BACKUP_VERSION = 1;

export const STORES = {
  documents: 'documents',
  documentFiles: 'documentFiles',
  extractionResults: 'extractionResults',
  batches: 'batches',
  relationships: 'relationships',
  reconciliationRuns: 'reconciliationRuns',
  reconciliationFindings: 'reconciliationFindings',
  evidenceReports: 'evidenceReports',
  auditEvents: 'auditEvents',
  uploadSessions: 'uploadSessions',
  applicationSettings: 'applicationSettings',
} as const;

export type StorageIndicatorStatus =
  | 'initializing'
  | 'saving'
  | 'saved'
  | 'unavailable'
  | 'error';

export interface StoredDocumentFile {
  documentId: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  blob: Blob;
  savedAt: string;
}

export interface StoredExtractionResult {
  documentId: string;
  aiProcessed: boolean;
  aiSummary?: string;
  extractionError?: string;
  fields: DocumentRecord['fields'];
  documentNumber?: string;
  documentDate?: string;
  partyName?: string;
  poNumber?: string;
  materialDescription?: string;
  quantity?: number;
  unit?: string;
  totalValue?: number;
  currency?: string;
  remarks?: string;
  inputQuantity?: number;
  inputUnit?: string;
  finishedOutputQuantity?: number;
  finishedOutputUnit?: string;
  finishedOutputCount?: number;
  finishedOutputCountUnit?: string;
  nominalUnitWeight?: number;
  processBalanceQuantity?: number;
  processBalanceUnit?: string;
  dispatchedCount?: number;
  dispatchedCountUnit?: string;
  quantityMappingNeedsReview?: boolean;
  quantityMappingNote?: string;
  inspectedCount?: number;
  acceptedCount?: number;
  heldCount?: number;
  qcCountUnit?: string;
  inspectedWeight?: number;
  acceptedWeight?: number;
  heldWeight?: number;
  qcWeightUnit?: string;
  qcWeightIsNominal?: boolean;
  qcDispositionNote?: string;
  updatedAt: string;
}

export interface StoredUploadSession {
  sessionId: string;
  batchId: string;
  documentIds: string[];
  status: 'active' | 'completed' | 'historical';
  updatedAt: string;
}

export interface StoredWorkspaceMeta {
  key: 'workspace_meta';
  business: BusinessProfile;
  suppliers: PartyRecord[];
  buyers: PartyRecord[];
  settings: WorkspaceState['settings'];
  activeUploadSessions: Record<string, string>;
  lastSavedAt: string;
  schemaVersion: number;
}

export interface StorageUsageReport {
  available: boolean;
  persistentGranted: boolean | null;
  lastSavedAt: string | null;
  estimatedUsageBytes: number | null;
  estimatedQuotaBytes: number | null;
  storedFileCount: number;
  storedFileBytes: number;
  counts: {
    documents: number;
    documentFiles: number;
    extractionResults: number;
    batches: number;
    relationships: number;
    reconciliationRuns: number;
    reconciliationFindings: number;
    evidenceReports: number;
    auditEvents: number;
    uploadSessions: number;
  };
}

export interface LotLinkBackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  app: 'LotLink AI';
  workspace: WorkspaceState;
  documentFiles: Array<{
    documentId: string;
    fileName: string;
    mimeType: string;
    fileSizeBytes: number;
    savedAt: string;
    dataBase64: string;
  }>;
}

let dbInstance: IDBDatabase | null = null;
let openPromise: Promise<IDBDatabase> | null = null;

export function isIndexedDbAvailable(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined' && window.indexedDB !== null;
  } catch {
    return false;
  }
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
    if (!match) return null;
    const mimeType = match[1] || 'application/octet-stream';
    const binary = atob(match[2]);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  } catch {
    return null;
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read stored document file.'));
    reader.readAsDataURL(blob);
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return blobToDataUrl(blob).then((url) => {
    const idx = url.indexOf(',');
    return idx >= 0 ? url.slice(idx + 1) : '';
  });
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
  });
}

function waitTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
  });
}

export function classifyStorageError(err: unknown): string {
  if (!isIndexedDbAvailable()) {
    return 'Browser local storage (IndexedDB) is unavailable in this browser mode.';
  }
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  if (name === 'QuotaExceededError' || /quota/i.test(msg)) {
    return 'Browser storage quota exceeded. Export a backup and remove unused large files to free space.';
  }
  if (name === 'SecurityError' || /blocked|denied|private/i.test(msg)) {
    return 'Browser storage access was blocked by privacy settings. Enable site storage in Opera.';
  }
  return msg || 'Unable to save data to browser storage.';
}

export async function openLocalDb(): Promise<IDBDatabase> {
  if (dbInstance) return dbInstance;
  if (openPromise) return openPromise;
  if (!isIndexedDbAvailable()) {
    throw new Error('IndexedDB is unavailable in this browser context.');
  }

  openPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;

      if (!db.objectStoreNames.contains(STORES.documents)) {
        const s = db.createObjectStore(STORES.documents, { keyPath: 'id' });
        s.createIndex('batchId', 'batchId', { unique: false });
        s.createIndex('uploadSessionId', 'uploadSessionId', { unique: false });
        s.createIndex('reconciliationStatus', 'reconciliationStatus', { unique: false });
        s.createIndex('recordOrigin', 'recordOrigin', { unique: false });
        s.createIndex('uploadedAt', 'uploadedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.documentFiles)) {
        const s = db.createObjectStore(STORES.documentFiles, { keyPath: 'documentId' });
        s.createIndex('savedAt', 'savedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.extractionResults)) {
        const s = db.createObjectStore(STORES.extractionResults, { keyPath: 'documentId' });
        s.createIndex('updatedAt', 'updatedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.batches)) {
        const s = db.createObjectStore(STORES.batches, { keyPath: 'id' });
        s.createIndex('batchCode', 'batchCode', { unique: false });
        s.createIndex('isDemo', 'isDemo', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.relationships)) {
        const s = db.createObjectStore(STORES.relationships, { keyPath: 'id' });
        s.createIndex('batchId', 'batchId', { unique: false });
        s.createIndex('scope', 'scope', { unique: false });
        s.createIndex('status', 'status', { unique: false });
        s.createIndex('uploadSessionId', 'uploadSessionId', { unique: false });
        s.createIndex('reconciliationRunId', 'reconciliationRunId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.reconciliationRuns)) {
        const s = db.createObjectStore(STORES.reconciliationRuns, { keyPath: 'id' });
        s.createIndex('batchId', 'batchId', { unique: false });
        s.createIndex('uploadSessionId', 'uploadSessionId', { unique: false });
        s.createIndex('status', 'status', { unique: false });
        s.createIndex('completedAt', 'completedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.reconciliationFindings)) {
        const s = db.createObjectStore(STORES.reconciliationFindings, { keyPath: 'id' });
        s.createIndex('batchId', 'batchId', { unique: false });
        s.createIndex('scope', 'scope', { unique: false });
        s.createIndex('type', 'type', { unique: false });
        s.createIndex('uploadSessionId', 'uploadSessionId', { unique: false });
        s.createIndex('reconciliationRunId', 'reconciliationRunId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.evidenceReports)) {
        const s = db.createObjectStore(STORES.evidenceReports, { keyPath: 'id' });
        s.createIndex('batchId', 'batchId', { unique: false });
        s.createIndex('reportNumber', 'reportNumber', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.auditEvents)) {
        const s = db.createObjectStore(STORES.auditEvents, { keyPath: 'id' });
        s.createIndex('entityId', 'entityId', { unique: false });
        s.createIndex('entityType', 'entityType', { unique: false });
        s.createIndex('timestamp', 'timestamp', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.uploadSessions)) {
        const s = db.createObjectStore(STORES.uploadSessions, { keyPath: 'sessionId' });
        s.createIndex('batchId', 'batchId', { unique: false });
        s.createIndex('status', 'status', { unique: false });
        s.createIndex('updatedAt', 'updatedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.applicationSettings)) {
        db.createObjectStore(STORES.applicationSettings, { keyPath: 'key' });
      }
    };

    req.onsuccess = () => {
      dbInstance = req.result;
      dbInstance.onversionchange = () => {
        dbInstance?.close();
        dbInstance = null;
        openPromise = null;
      };
      // Request durable persistent storage (supported in Opera / Chromium / Firefox)
      if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
        navigator.storage.persist().catch(() => {
          // Non-fatal if browser declines
        });
      }
      resolve(dbInstance);
    };

    req.onerror = () => {
      openPromise = null;
      reject(req.error || new Error('Failed to open LotLinkAI_LocalDB.'));
    };

    req.onblocked = () => {
      openPromise = null;
      reject(new Error('Database upgrade blocked by another open tab. Close duplicate tabs and reload.'));
    };
  });

  return openPromise;
}

function buildUploadSessions(state: WorkspaceState, now: string): StoredUploadSession[] {
  const map = new Map<string, StoredUploadSession>();
  const activeSet = new Set(Object.values(state.activeUploadSessions || {}));

  for (const doc of state.documents) {
    const sid = doc.uploadSessionId;
    if (!sid) continue;
    const isDemo = doc.recordOrigin === 'demo' || (doc.recordOrigin === undefined && doc.isDemo);
    const existing = map.get(sid);
    if (existing) {
      if (!existing.documentIds.includes(doc.id)) existing.documentIds.push(doc.id);
    } else {
      map.set(sid, {
        sessionId: sid,
        batchId: doc.batchId || 'unassigned',
        documentIds: [doc.id],
        status: isDemo ? 'historical' : activeSet.has(sid) ? 'active' : 'completed',
        updatedAt: now,
      });
    }
  }

  for (const run of state.reconciliationRuns || []) {
    const existing = map.get(run.uploadSessionId);
    if (existing && existing.status === 'active') {
      existing.status = 'completed';
    } else if (!existing) {
      map.set(run.uploadSessionId, {
        sessionId: run.uploadSessionId,
        batchId: run.batchId,
        documentIds: [...run.documentIds],
        status: 'completed',
        updatedAt: run.completedAt || now,
      });
    }
  }

  return Array.from(map.values());
}

/**
 * Save a raw binary uploaded file (PDF, JPG, PNG, XLSX, CSV) as a Blob in documentFiles.
 */
export async function saveDocumentFileBlob(
  documentId: string,
  file: Blob,
  meta: { fileName: string; mimeType: string; fileSizeBytes: number }
): Promise<void> {
  const db = await openLocalDb();
  const tx = db.transaction([STORES.documentFiles], 'readwrite');
  const record: StoredDocumentFile = {
    documentId,
    fileName: meta.fileName,
    mimeType: meta.mimeType || file.type || 'application/octet-stream',
    fileSizeBytes: meta.fileSizeBytes || file.size,
    blob: file,
    savedAt: new Date().toISOString(),
  };
  tx.objectStore(STORES.documentFiles).put(record);
  await waitTx(tx);
}

/**
 * Atomically persist the entire workspace state across all structured IndexedDB object stores.
 * Binary Blobs in documentFiles are preserved untouched unless a document is removed or supplies a previewDataUrl.
 */
export async function saveWorkspaceToLocalDb(
  state: WorkspaceState,
  options?: { pruneRemoved?: boolean }
): Promise<string> {
  const db = await openLocalDb();
  const now = new Date().toISOString();
  const pruneRemoved = options?.pruneRemoved !== false;

  const storeNames = [
    STORES.documents,
    STORES.documentFiles,
    STORES.extractionResults,
    STORES.batches,
    STORES.relationships,
    STORES.reconciliationRuns,
    STORES.reconciliationFindings,
    STORES.evidenceReports,
    STORES.auditEvents,
    STORES.uploadSessions,
    STORES.applicationSettings,
  ];

  // Prepare any new binary Blobs BEFORE opening the transaction (no async gaps inside IDB tx!)
  const blobsToWrite: StoredDocumentFile[] = [];
  for (const doc of state.documents) {
    if (doc.previewDataUrl) {
      const blob = dataUrlToBlob(doc.previewDataUrl);
      if (blob) {
        blobsToWrite.push({
          documentId: doc.id,
          fileName: doc.fileName,
          mimeType: doc.mimeType || blob.type,
          fileSizeBytes: doc.fileSizeBytes || blob.size,
          blob,
          savedAt: now,
        });
      }
    }
  }

  const tx = db.transaction(storeNames, 'readwrite');
  const txDone = waitTx(tx);

  const docStore = tx.objectStore(STORES.documents);
  const fileStore = tx.objectStore(STORES.documentFiles);
  const extractStore = tx.objectStore(STORES.extractionResults);
  const batchStore = tx.objectStore(STORES.batches);
  const relStore = tx.objectStore(STORES.relationships);
  const runStore = tx.objectStore(STORES.reconciliationRuns);
  const findingStore = tx.objectStore(STORES.reconciliationFindings);
  const reportStore = tx.objectStore(STORES.evidenceReports);
  const auditStore = tx.objectStore(STORES.auditEvents);
  const sessionStore = tx.objectStore(STORES.uploadSessions);
  const settingsStore = tx.objectStore(STORES.applicationSettings);

  if (pruneRemoved) {
    const keepDocIds = new Set(state.documents.map((d) => d.id));
    const existingDocKeysReq = docStore.getAllKeys();
    existingDocKeysReq.onsuccess = () => {
      for (const k of existingDocKeysReq.result) {
        if (!keepDocIds.has(String(k))) {
          docStore.delete(k);
          fileStore.delete(k);
          extractStore.delete(k);
        }
      }
    };

    const keepRelIds = new Set(state.relationships.map((r) => r.id));
    const existingRelKeysReq = relStore.getAllKeys();
    existingRelKeysReq.onsuccess = () => {
      for (const k of existingRelKeysReq.result) {
        if (!keepRelIds.has(String(k))) relStore.delete(k);
      }
    };

    const keepFindingIds = new Set(state.findings.map((f) => f.id));
    const existingFindingKeysReq = findingStore.getAllKeys();
    existingFindingKeysReq.onsuccess = () => {
      for (const k of existingFindingKeysReq.result) {
        if (!keepFindingIds.has(String(k))) findingStore.delete(k);
      }
    };

    const keepBatchIds = new Set(state.batches.map((b) => b.id));
    const existingBatchKeysReq = batchStore.getAllKeys();
    existingBatchKeysReq.onsuccess = () => {
      for (const k of existingBatchKeysReq.result) {
        if (!keepBatchIds.has(String(k))) batchStore.delete(k);
      }
    };
  }

  // Write structured documents WITHOUT duplicating heavy base64 previewDataUrl inside documents store
  for (const doc of state.documents) {
    const { previewDataUrl: _omitPreview, ...metaOnly } = doc;
    docStore.put(metaOnly);

    const extraction: StoredExtractionResult = {
      documentId: doc.id,
      aiProcessed: doc.aiProcessed,
      aiSummary: doc.aiSummary,
      extractionError: doc.extractionError,
      fields: doc.fields || [],
      documentNumber: doc.documentNumber,
      documentDate: doc.documentDate,
      partyName: doc.partyName,
      poNumber: doc.poNumber,
      materialDescription: doc.materialDescription,
      quantity: doc.quantity,
      unit: doc.unit,
      totalValue: doc.totalValue,
      currency: doc.currency,
      remarks: doc.remarks,
      inputQuantity: doc.inputQuantity,
      inputUnit: doc.inputUnit,
      finishedOutputQuantity: doc.finishedOutputQuantity,
      finishedOutputUnit: doc.finishedOutputUnit,
      finishedOutputCount: doc.finishedOutputCount,
      finishedOutputCountUnit: doc.finishedOutputCountUnit,
      nominalUnitWeight: doc.nominalUnitWeight,
      processBalanceQuantity: doc.processBalanceQuantity,
      processBalanceUnit: doc.processBalanceUnit,
      dispatchedCount: doc.dispatchedCount,
      dispatchedCountUnit: doc.dispatchedCountUnit,
      quantityMappingNeedsReview: doc.quantityMappingNeedsReview,
      quantityMappingNote: doc.quantityMappingNote,
      inspectedCount: doc.inspectedCount,
      acceptedCount: doc.acceptedCount,
      heldCount: doc.heldCount,
      qcCountUnit: doc.qcCountUnit,
      inspectedWeight: doc.inspectedWeight,
      acceptedWeight: doc.acceptedWeight,
      heldWeight: doc.heldWeight,
      qcWeightUnit: doc.qcWeightUnit,
      qcWeightIsNominal: doc.qcWeightIsNominal,
      qcDispositionNote: doc.qcDispositionNote,
      updatedAt: now,
    };
    extractStore.put(extraction);
  }

  for (const fileRec of blobsToWrite) {
    fileStore.put(fileRec);
  }

  for (const b of state.batches) {
    batchStore.put(b);
  }

  for (const r of state.relationships) {
    relStore.put(r);
  }

  for (const run of state.reconciliationRuns || []) {
    runStore.put(run);
  }

  for (const f of state.findings) {
    findingStore.put(f);
  }

  for (const rep of state.reports) {
    reportStore.put(rep);
  }

  for (const evt of state.auditTrail) {
    auditStore.put(evt);
  }

  for (const ses of buildUploadSessions(state, now)) {
    sessionStore.put(ses);
  }

  const meta: StoredWorkspaceMeta = {
    key: 'workspace_meta',
    business: state.business,
    suppliers: state.suppliers,
    buyers: state.buyers,
    settings: state.settings,
    activeUploadSessions: state.activeUploadSessions || {},
    lastSavedAt: now,
    schemaVersion: DB_VERSION,
  };
  settingsStore.put(meta);

  await txDone;
  return now;
}

/**
 * Load full workspace state + reconstructed file previews from LotLinkAI_LocalDB.
 * Returns null if no local data has been saved yet.
 */
export async function loadWorkspaceFromLocalDb(): Promise<{
  workspace: WorkspaceState;
  lastSavedAt: string | null;
} | null> {
  const db = await openLocalDb();
  const tx = db.transaction(
    [
      STORES.documents,
      STORES.documentFiles,
      STORES.extractionResults,
      STORES.batches,
      STORES.relationships,
      STORES.reconciliationRuns,
      STORES.reconciliationFindings,
      STORES.evidenceReports,
      STORES.auditEvents,
      STORES.applicationSettings,
    ],
    'readonly'
  );

  const [
    meta,
    docs,
    files,
    extractions,
    batches,
    relationships,
    runs,
    findings,
    reports,
    auditTrail,
  ] = await Promise.all([
    idbReq<StoredWorkspaceMeta | undefined>(
      tx.objectStore(STORES.applicationSettings).get('workspace_meta')
    ),
    idbReq<Array<Omit<DocumentRecord, 'previewDataUrl'>>>(tx.objectStore(STORES.documents).getAll()),
    idbReq<StoredDocumentFile[]>(tx.objectStore(STORES.documentFiles).getAll()),
    idbReq<StoredExtractionResult[]>(tx.objectStore(STORES.extractionResults).getAll()),
    idbReq<ProductionBatch[]>(tx.objectStore(STORES.batches).getAll()),
    idbReq<EvidenceRelationship[]>(tx.objectStore(STORES.relationships).getAll()),
    idbReq<ReconciliationRun[]>(tx.objectStore(STORES.reconciliationRuns).getAll()),
    idbReq<ReconciliationFinding[]>(tx.objectStore(STORES.reconciliationFindings).getAll()),
    idbReq<EvidenceReport[]>(tx.objectStore(STORES.evidenceReports).getAll()),
    idbReq<AuditEvent[]>(tx.objectStore(STORES.auditEvents).getAll()),
  ]);

  if (!meta && docs.length === 0) {
    return null;
  }

  const fileMap = new Map<string, StoredDocumentFile>();
  for (const f of files) fileMap.set(f.documentId, f);

  const extractMap = new Map<string, StoredExtractionResult>();
  for (const e of extractions) extractMap.set(e.documentId, e);

  // Reconstruct full DocumentRecord[] including original preview DataURL from stored Blobs
  const reconstructedDocs: DocumentRecord[] = await Promise.all(
    docs.map(async (d) => {
      const ext = extractMap.get(d.id);
      const fileRec = fileMap.get(d.id);
      let previewDataUrl: string | undefined;
      if (fileRec?.blob) {
        try {
          previewDataUrl = await blobToDataUrl(fileRec.blob);
        } catch {
          previewDataUrl = undefined;
        }
      }
      return {
        ...d,
        aiProcessed: ext?.aiProcessed ?? d.aiProcessed,
        aiSummary: ext?.aiSummary ?? d.aiSummary,
        extractionError: ext?.extractionError ?? d.extractionError,
        fields: ext?.fields ?? d.fields ?? [],
        documentNumber: ext?.documentNumber ?? d.documentNumber,
        documentDate: ext?.documentDate ?? d.documentDate,
        partyName: ext?.partyName ?? d.partyName,
        poNumber: ext?.poNumber ?? d.poNumber,
        materialDescription: ext?.materialDescription ?? d.materialDescription,
        quantity: typeof ext?.quantity === 'number' ? ext.quantity : d.quantity,
        unit: ext?.unit ?? d.unit,
        totalValue: typeof ext?.totalValue === 'number' ? ext.totalValue : d.totalValue,
        currency: ext?.currency ?? d.currency,
        remarks: ext?.remarks ?? d.remarks,
        inputQuantity: typeof ext?.inputQuantity === 'number' ? ext.inputQuantity : d.inputQuantity,
        inputUnit: ext?.inputUnit ?? d.inputUnit,
        finishedOutputQuantity:
          typeof ext?.finishedOutputQuantity === 'number' ? ext.finishedOutputQuantity : d.finishedOutputQuantity,
        finishedOutputUnit: ext?.finishedOutputUnit ?? d.finishedOutputUnit,
        finishedOutputCount:
          typeof ext?.finishedOutputCount === 'number' ? ext.finishedOutputCount : d.finishedOutputCount,
        finishedOutputCountUnit: ext?.finishedOutputCountUnit ?? d.finishedOutputCountUnit,
        nominalUnitWeight:
          typeof ext?.nominalUnitWeight === 'number' ? ext.nominalUnitWeight : d.nominalUnitWeight,
        processBalanceQuantity:
          typeof ext?.processBalanceQuantity === 'number' ? ext.processBalanceQuantity : d.processBalanceQuantity,
        processBalanceUnit: ext?.processBalanceUnit ?? d.processBalanceUnit,
        dispatchedCount: typeof ext?.dispatchedCount === 'number' ? ext.dispatchedCount : d.dispatchedCount,
        dispatchedCountUnit: ext?.dispatchedCountUnit ?? d.dispatchedCountUnit,
        quantityMappingNeedsReview:
          ext?.quantityMappingNeedsReview ?? d.quantityMappingNeedsReview,
        quantityMappingNote: ext?.quantityMappingNote ?? d.quantityMappingNote,
        inspectedCount: typeof ext?.inspectedCount === 'number' ? ext.inspectedCount : d.inspectedCount,
        acceptedCount: typeof ext?.acceptedCount === 'number' ? ext.acceptedCount : d.acceptedCount,
        heldCount: typeof ext?.heldCount === 'number' ? ext.heldCount : d.heldCount,
        qcCountUnit: ext?.qcCountUnit ?? d.qcCountUnit,
        inspectedWeight: typeof ext?.inspectedWeight === 'number' ? ext.inspectedWeight : d.inspectedWeight,
        acceptedWeight: typeof ext?.acceptedWeight === 'number' ? ext.acceptedWeight : d.acceptedWeight,
        heldWeight: typeof ext?.heldWeight === 'number' ? ext.heldWeight : d.heldWeight,
        qcWeightUnit: ext?.qcWeightUnit ?? d.qcWeightUnit,
        qcWeightIsNominal: ext?.qcWeightIsNominal ?? d.qcWeightIsNominal,
        qcDispositionNote: ext?.qcDispositionNote ?? d.qcDispositionNote,
        previewDataUrl,
      };
    })
  );

  // Sort newest uploads first, runs newest first, audit newest first
  reconstructedDocs.sort((a, b) => Date.parse(b.uploadedAt || '') - Date.parse(a.uploadedAt || ''));
  runs.sort((a, b) => Date.parse(b.completedAt || '') - Date.parse(a.completedAt || ''));
  auditTrail.sort((a, b) => Date.parse(b.timestamp || '') - Date.parse(a.timestamp || ''));

  const workspace: WorkspaceState = {
    business: meta!.business,
    suppliers: meta!.suppliers || [],
    buyers: meta!.buyers || [],
    documents: reconstructedDocs,
    batches,
    relationships,
    findings,
    reconciliationRuns: runs,
    activeUploadSessions: meta!.activeUploadSessions || {},
    reports,
    auditTrail,
    settings: meta!.settings,
  };

  return {
    workspace,
    lastSavedAt: meta?.lastSavedAt || null,
  };
}

/**
 * Non-destructively merge local IndexedDB workspace with server workspace.
 * Local IndexedDB records ALWAYS win for live uploads, extractions, verifications, runs, and reports
 * so a server container reset overnight NEVER discards user work.
 */
export function mergeWorkspacesNonDestructive(
  local: WorkspaceState,
  server: WorkspaceState
): WorkspaceState {
  // Documents: start with all local docs, add any server docs not already in local
  const docMap = new Map<string, DocumentRecord>();
  for (const d of server.documents) docMap.set(d.id, d);
  for (const d of local.documents) {
    const srv = docMap.get(d.id);
    if (!srv) {
      docMap.set(d.id, d);
    } else {
      // Preserve local previewDataUrl / Blob-restored file and local human edits/verifications
      const isBackfillDemoProd =
        d.isDemo &&
        d.recordOrigin === 'demo' &&
        d.category === 'production_register' &&
        d.inputQuantity === undefined &&
        srv.inputQuantity !== undefined;
      const mergedFields = isBackfillDemoProd
        ? (() => {
            const keys = new Set(d.fields.map((f) => f.key));
            return [...d.fields, ...srv.fields.filter((sf) => !keys.has(sf.key))];
          })()
        : d.fields;
      docMap.set(d.id, {
        ...srv,
        ...d,
        fields: mergedFields,
        inputQuantity: d.inputQuantity ?? srv.inputQuantity,
        inputUnit: d.inputUnit ?? srv.inputUnit,
        finishedOutputQuantity: d.finishedOutputQuantity ?? srv.finishedOutputQuantity,
        finishedOutputUnit: d.finishedOutputUnit ?? srv.finishedOutputUnit,
        finishedOutputCount: d.finishedOutputCount ?? srv.finishedOutputCount,
        finishedOutputCountUnit: d.finishedOutputCountUnit ?? srv.finishedOutputCountUnit,
        nominalUnitWeight: d.nominalUnitWeight ?? srv.nominalUnitWeight,
        processBalanceQuantity: d.processBalanceQuantity ?? srv.processBalanceQuantity,
        processBalanceUnit: d.processBalanceUnit ?? srv.processBalanceUnit,
        dispatchedCount: d.dispatchedCount ?? srv.dispatchedCount,
        dispatchedCountUnit: d.dispatchedCountUnit ?? srv.dispatchedCountUnit,
        inspectedCount: d.inspectedCount ?? srv.inspectedCount,
        acceptedCount: d.acceptedCount ?? srv.acceptedCount,
        heldCount: d.heldCount ?? srv.heldCount,
        qcCountUnit: d.qcCountUnit ?? srv.qcCountUnit,
        inspectedWeight: d.inspectedWeight ?? srv.inspectedWeight,
        acceptedWeight: d.acceptedWeight ?? srv.acceptedWeight,
        heldWeight: d.heldWeight ?? srv.heldWeight,
        qcWeightUnit: d.qcWeightUnit ?? srv.qcWeightUnit,
        qcWeightIsNominal: d.qcWeightIsNominal ?? srv.qcWeightIsNominal,
        qcDispositionNote: d.qcDispositionNote ?? srv.qcDispositionNote,
        isSupplementary: d.isSupplementary ?? srv.isSupplementary,
        supplementaryNote: d.supplementaryNote ?? srv.supplementaryNote,
        previewDataUrl: d.previewDataUrl || srv.previewDataUrl,
        parsedText: isBackfillDemoProd && srv.parsedText && d.processingStatus !== 'verified' ? srv.parsedText : d.parsedText || srv.parsedText,
      });
    }
  }

  const batchMap = new Map<string, ProductionBatch>();
  for (const b of server.batches) batchMap.set(b.id, b);
  for (const b of local.batches) {
    const existing = batchMap.get(b.id);
    if (!existing) {
      batchMap.set(b.id, b);
    } else {
      const mergedDocIds = Array.from(new Set([...(existing.documentIds || []), ...(b.documentIds || [])]));
      batchMap.set(b.id, { ...existing, ...b, documentIds: mergedDocIds });
    }
  }

  const relMap = new Map<string, EvidenceRelationship>();
  for (const r of server.relationships) relMap.set(r.id, r);
  for (const r of local.relationships) {
    const srvRel = relMap.get(r.id);
    if (srvRel && srvRel.scope === 'demo' && r.status !== 'verified_by_user') {
      const targetDoc = docMap.get(r.targetDocumentId || '');
      const needsInputDeltaFix =
        r.kind === 'job_work_to_production' &&
        targetDoc?.category === 'production_register' &&
        typeof targetDoc.inputQuantity === 'number' &&
        r.quantityDelta?.toValue !== targetDoc.inputQuantity &&
        srvRel.quantityDelta?.toValue === targetDoc.inputQuantity;
      relMap.set(r.id, {
        ...r,
        quantityDelta: needsInputDeltaFix ? srvRel.quantityDelta : r.quantityDelta,
        rationale: needsInputDeltaFix ? srvRel.rationale : r.rationale,
        pieceCountDelta: r.pieceCountDelta ?? srvRel.pieceCountDelta,
      });
    } else if (
      srvRel &&
      srvRel.scope === 'live' &&
      r.status !== 'verified_by_user' &&
      srvRel.origin === 'deterministic' &&
      srvRel.reconciliationRunId &&
      srvRel.reconciliationRunId !== r.reconciliationRunId
    ) {
      // Never retain stale unverified AI relationship prose after a newer canonical run refreshed it
      relMap.set(r.id, {
        ...srvRel,
        reviewerNote: r.reviewerNote || srvRel.reviewerNote,
      });
    } else {
      relMap.set(r.id, r);
    }
  }

  const runMap = new Map<string, ReconciliationRun>();
  for (const r of server.reconciliationRuns || []) runMap.set(r.id, r);
  for (const r of local.reconciliationRuns || []) {
    const srvRun = runMap.get(r.id);
    // Preserve superseded markers from server without losing any historical local run
    if (srvRun && srvRun.isSuperseded && !r.isSuperseded) {
      runMap.set(r.id, { ...r, isSuperseded: true, supersededByRunId: srvRun.supersededByRunId });
    } else {
      runMap.set(r.id, r);
    }
  }

  const findingMap = new Map<string, ReconciliationFinding>();
  for (const f of server.findings) findingMap.set(f.id, f);
  for (const f of local.findings) findingMap.set(f.id, f);

  const reportMap = new Map<string, EvidenceReport>();
  for (const rep of server.reports) reportMap.set(rep.id, rep);
  for (const rep of local.reports) reportMap.set(rep.id, rep);

  const auditMap = new Map<string, AuditEvent>();
  for (const evt of server.auditTrail) auditMap.set(evt.id, evt);
  for (const evt of local.auditTrail) auditMap.set(evt.id, evt);

  const supMap = new Map<string, PartyRecord>();
  for (const s of server.suppliers) supMap.set(s.id, s);
  for (const s of local.suppliers) supMap.set(s.id, s);

  const buyMap = new Map<string, PartyRecord>();
  for (const b of server.buyers) buyMap.set(b.id, b);
  for (const b of local.buyers) buyMap.set(b.id, b);

  const documents = Array.from(docMap.values()).sort(
    (a, b) => Date.parse(b.uploadedAt || '') - Date.parse(a.uploadedAt || '')
  );
  const runs = Array.from(runMap.values()).sort(
    (a, b) => Date.parse(b.completedAt || '') - Date.parse(a.completedAt || '')
  );
  const auditTrail = Array.from(auditMap.values()).sort(
    (a, b) => Date.parse(b.timestamp || '') - Date.parse(a.timestamp || '')
  );

  return {
    business: local.business || server.business,
    suppliers: Array.from(supMap.values()),
    buyers: Array.from(buyMap.values()),
    documents,
    batches: Array.from(batchMap.values()),
    relationships: Array.from(relMap.values()),
    findings: Array.from(findingMap.values()),
    reconciliationRuns: runs,
    activeUploadSessions: {
      ...(server.activeUploadSessions || {}),
      ...(local.activeUploadSessions || {}),
    },
    reports: Array.from(reportMap.values()),
    auditTrail: auditTrail.slice(0, 300),
    settings: local.settings || server.settings,
  };
}

export async function getStorageUsageReport(): Promise<StorageUsageReport> {
  if (!isIndexedDbAvailable()) {
    return {
      available: false,
      persistentGranted: null,
      lastSavedAt: null,
      estimatedUsageBytes: null,
      estimatedQuotaBytes: null,
      storedFileCount: 0,
      storedFileBytes: 0,
      counts: {
        documents: 0,
        documentFiles: 0,
        extractionResults: 0,
        batches: 0,
        relationships: 0,
        reconciliationRuns: 0,
        reconciliationFindings: 0,
        evidenceReports: 0,
        auditEvents: 0,
        uploadSessions: 0,
      },
    };
  }

  const db = await openLocalDb();
  const tx = db.transaction(Object.values(STORES), 'readonly');

  const [
    meta,
    files,
    docsCount,
    filesCount,
    extractCount,
    batchesCount,
    relsCount,
    runsCount,
    findingsCount,
    reportsCount,
    auditCount,
    sessionsCount,
  ] = await Promise.all([
    idbReq<StoredWorkspaceMeta | undefined>(
      tx.objectStore(STORES.applicationSettings).get('workspace_meta')
    ),
    idbReq<StoredDocumentFile[]>(tx.objectStore(STORES.documentFiles).getAll()),
    idbReq<number>(tx.objectStore(STORES.documents).count()),
    idbReq<number>(tx.objectStore(STORES.documentFiles).count()),
    idbReq<number>(tx.objectStore(STORES.extractionResults).count()),
    idbReq<number>(tx.objectStore(STORES.batches).count()),
    idbReq<number>(tx.objectStore(STORES.relationships).count()),
    idbReq<number>(tx.objectStore(STORES.reconciliationRuns).count()),
    idbReq<number>(tx.objectStore(STORES.reconciliationFindings).count()),
    idbReq<number>(tx.objectStore(STORES.evidenceReports).count()),
    idbReq<number>(tx.objectStore(STORES.auditEvents).count()),
    idbReq<number>(tx.objectStore(STORES.uploadSessions).count()),
  ]);

  let estimatedUsageBytes: number | null = null;
  let estimatedQuotaBytes: number | null = null;
  let persistentGranted: boolean | null = null;
  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      if (navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        estimatedUsageBytes = typeof est.usage === 'number' ? est.usage : null;
        estimatedQuotaBytes = typeof est.quota === 'number' ? est.quota : null;
      }
      if (navigator.storage.persisted) {
        persistentGranted = await navigator.storage.persisted();
      }
    } catch {
      // Optional browser API
    }
  }

  const storedFileBytes = files.reduce((acc, f) => acc + (f.blob?.size || f.fileSizeBytes || 0), 0);

  return {
    available: true,
    persistentGranted,
    lastSavedAt: meta?.lastSavedAt || null,
    estimatedUsageBytes,
    estimatedQuotaBytes,
    storedFileCount: files.length,
    storedFileBytes,
    counts: {
      documents: docsCount,
      documentFiles: filesCount,
      extractionResults: extractCount,
      batches: batchesCount,
      relationships: relsCount,
      reconciliationRuns: runsCount,
      reconciliationFindings: findingsCount,
      evidenceReports: reportsCount,
      auditEvents: auditCount,
      uploadSessions: sessionsCount,
    },
  };
}

/**
 * Export a complete versioned JSON backup containing all structured stores and binary Blobs.
 */
export async function exportCompleteBackup(): Promise<LotLinkBackupFile> {
  const loaded = await loadWorkspaceFromLocalDb();
  if (!loaded) {
    throw new Error('No local browser data found to export yet.');
  }
  const db = await openLocalDb();
  const tx = db.transaction([STORES.documentFiles], 'readonly');
  const files = await idbReq<StoredDocumentFile[]>(tx.objectStore(STORES.documentFiles).getAll());

  const serializedFiles = await Promise.all(
    files.map(async (f) => ({
      documentId: f.documentId,
      fileName: f.fileName,
      mimeType: f.mimeType,
      fileSizeBytes: f.fileSizeBytes || f.blob.size,
      savedAt: f.savedAt,
      dataBase64: await blobToBase64(f.blob),
    }))
  );

  // Strip duplicate inline base64 previews from workspace.documents since documentFiles carries exact binary Blobs
  const cleanWorkspace: WorkspaceState = {
    ...loaded.workspace,
    documents: loaded.workspace.documents.map(({ previewDataUrl: _omit, ...rest }) => rest),
  };

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'LotLink AI',
    workspace: cleanWorkspace,
    documentFiles: serializedFiles,
  };
}

/**
 * Strictly validate an imported backup file before touching any existing records.
 */
export function validateBackupPayload(raw: unknown): {
  valid: boolean;
  error?: string;
  backup?: LotLinkBackupFile;
} {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, error: 'Backup file is not a valid JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== BACKUP_FORMAT) {
    return {
      valid: false,
      error: `Invalid backup format. Expected "${BACKUP_FORMAT}".`,
    };
  }
  if (obj.version !== BACKUP_VERSION) {
    return {
      valid: false,
      error: `Unsupported backup version (${String(obj.version)}). Expected version ${BACKUP_VERSION}.`,
    };
  }
  const ws = obj.workspace as Record<string, unknown> | undefined;
  if (!ws || typeof ws !== 'object') {
    return { valid: false, error: 'Backup is missing the workspace data section.' };
  }
  if (!ws.business || !Array.isArray(ws.documents) || !Array.isArray(ws.batches)) {
    return { valid: false, error: 'Backup workspace is missing required business, documents, or batches records.' };
  }
  const seenIds = new Set<string>();
  for (const doc of ws.documents) {
    if (!doc || typeof doc !== 'object' || typeof (doc as { id?: unknown }).id !== 'string') {
      return { valid: false, error: 'Backup contains a document record with a missing ID.' };
    }
    const id = (doc as { id: string }).id;
    if (seenIds.has(id)) {
      return { valid: false, error: `Backup contains duplicate document ID "${id}". Import cancelled.` };
    }
    seenIds.add(id);
  }
  if (obj.documentFiles !== undefined && !Array.isArray(obj.documentFiles)) {
    return { valid: false, error: 'Backup documentFiles section is corrupted.' };
  }
  return { valid: true, backup: obj as unknown as LotLinkBackupFile };
}

/**
 * Non-destructively import a validated backup into LotLinkAI_LocalDB.
 * Never deletes existing local records; merges new records and preserves existing ones.
 */
export async function importBackupNonDestructive(
  backup: LotLinkBackupFile,
  currentWorkspace: WorkspaceState
): Promise<{
  workspace: WorkspaceState;
  addedDocuments: number;
  skippedDuplicates: number;
  restoredFiles: number;
}> {
  const existingIds = new Set(currentWorkspace.documents.map((d) => d.id));
  let addedDocuments = 0;
  let skippedDuplicates = 0;
  for (const doc of backup.workspace.documents) {
    if (existingIds.has(doc.id)) {
      skippedDuplicates++;
    } else {
      addedDocuments++;
    }
  }

  // Merge non-destructively (current local stays authoritative for duplicates; missing records are imported)
  const merged = mergeWorkspacesNonDestructive(currentWorkspace, backup.workspace);

  const db = await openLocalDb();
  let restoredFiles = 0;
  const now = new Date().toISOString();

  // Save binary Blobs from backup for any document missing a local file Blob
  if (Array.isArray(backup.documentFiles) && backup.documentFiles.length > 0) {
    const readTx = db.transaction([STORES.documentFiles], 'readonly');
    const existingFileKeys = new Set(
      (await idbReq<IDBValidKey[]>(readTx.objectStore(STORES.documentFiles).getAllKeys())).map(String)
    );
    const writeBlobs: StoredDocumentFile[] = [];
    for (const f of backup.documentFiles) {
      if (!f || !f.documentId || !f.dataBase64) continue;
      if (existingFileKeys.has(f.documentId)) continue;
      try {
        const blob = base64ToBlob(f.dataBase64, f.mimeType);
        writeBlobs.push({
          documentId: f.documentId,
          fileName: f.fileName,
          mimeType: f.mimeType,
          fileSizeBytes: f.fileSizeBytes || blob.size,
          blob,
          savedAt: f.savedAt || now,
        });
        restoredFiles++;
      } catch {
        // Skip unreadable individual file chunk without aborting entire valid backup
      }
    }
    if (writeBlobs.length > 0) {
      const tx = db.transaction([STORES.documentFiles], 'readwrite');
      const s = tx.objectStore(STORES.documentFiles);
      for (const b of writeBlobs) s.put(b);
      await waitTx(tx);
    }
  }

  await saveWorkspaceToLocalDb(merged, { pruneRemoved: false });
  const reloaded = await loadWorkspaceFromLocalDb();

  return {
    workspace: reloaded?.workspace || merged,
    addedDocuments,
    skippedDuplicates,
    restoredFiles,
  };
}

/**
 * Explicitly clear all records from LotLinkAI_LocalDB (called only after user confirmation).
 */
export async function clearLocalDb(): Promise<void> {
  const db = await openLocalDb();
  const tx = db.transaction(Object.values(STORES), 'readwrite');
  for (const name of Object.values(STORES)) {
    tx.objectStore(name).clear();
  }
  await waitTx(tx);
}
