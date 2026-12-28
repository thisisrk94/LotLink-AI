import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import { createServer as createViteServer } from 'vite';
import {
  appendAuditEvent,
  clearActiveUploadSession,
  generateId,
  getOrCreateActiveUploadSession,
  loadWorkspace,
  resetWorkspace,
  saveWorkspace,
} from './server/store.ts';
import {
  RECONCILIATION_LOGIC_VERSION,
  buildCanonicalChainRelationships,
  computeBatchQuantityChain,
  computeScopeFingerprint,
  isDemoDocument,
  isPendingReconciliation,
  isReconciliationCompleted,
  runScopedLiveReconciliation,
} from './server/reconcileEngine.ts';
import { computeVerificationSummary, resolveDocumentQuantities } from './server/quantitySemantics.ts';
import { buildPublicBuyerReportPayload, finalizeSummaryNarrative } from './server/buyerReport.ts';
import { classifyGeminiError, getGeminiClient, isGeminiConfigured } from './server/geminiClient.ts';
import type {
  DocumentCategory,
  DocumentRecord,
  EvidenceReport,
  ExtractedField,
  PublicBuyerReportPayload,
  ReconciliationRun,
} from './server/types.ts';

const PORT = Number(process.env.PORT || 3000);
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'text/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
]);
const ALLOWED_CATEGORIES: DocumentCategory[] = [
  'purchase_invoice',
  'goods_receipt_note',
  'job_work_slip',
  'production_register',
  'delivery_challan',
  'quality_inspection_report',
  'supplier_invoice',
  'other',
];

function sanitizeText(val: unknown, maxLen = 500): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function parseSpreadsheetToText(base64Data: string, mimeType: string): string {
  const buf = Buffer.from(base64Data, 'base64');
  if (mimeType === 'text/csv' || mimeType === 'text/plain') {
    return buf.toString('utf-8').slice(0, 12000);
  }
  const workbook = XLSX.read(buf, { type: 'buffer' });
  const parts: string[] = [];
  for (const name of workbook.SheetNames.slice(0, 3)) {
    const sheet = workbook.Sheets[name];
    const csv = XLSX.utils.sheet_to_csv(sheet);
    if (csv.trim()) {
      parts.push(`Sheet: ${name}\n${csv}`);
    }
  }
  return parts.join('\n\n').slice(0, 12000);
}

function extractBase64Payload(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1].toLowerCase(), base64: match[2] };
}

function extractGroundedSources(steps: unknown): Array<{ url: string; title?: string }> {
  const out: Array<{ url: string; title?: string }> = [];
  const seen = new Set<string>();
  if (!Array.isArray(steps)) return out;
  for (const step of steps) {
    if (step && typeof step === 'object' && (step as { type?: string }).type === 'model_output') {
      const content = (step as { content?: unknown[] }).content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block && typeof block === 'object' && (block as { type?: string }).type === 'text') {
          const anns = (block as { annotations?: unknown[] }).annotations;
          if (!Array.isArray(anns)) continue;
          for (const ann of anns) {
            if (
              ann &&
              typeof ann === 'object' &&
              (ann as { type?: string }).type === 'url_citation' &&
              typeof (ann as { url?: string }).url === 'string'
            ) {
              const url = (ann as { url: string }).url;
              if (!seen.has(url) && /^https?:\/\//i.test(url)) {
                seen.add(url);
                out.push({ url, title: (ann as { title?: string }).title });
              }
            }
          }
        }
      }
    }
  }
  return out;
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '24mb' }));

  // Basic health endpoint (never exposes secrets)
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      geminiConfigured: isGeminiConfigured(),
      app: 'LotLink AI',
    });
  });

  // Full workspace state
  app.get('/api/workspace', (_req, res) => {
    const state = loadWorkspace();
    res.json({
      workspace: state,
      geminiConfigured: isGeminiConfigured(),
    });
  });

  // Reset demo workspace
  app.post('/api/workspace/reset', (_req, res) => {
    const state = resetWorkspace();
    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: 'Workspace Reset',
      entityType: 'workspace',
      entityId: state.business.id,
      summary: 'Reset workspace to the default Apex Precision Components demonstration dataset.',
    });
    saveWorkspace(state);
    res.json({ workspace: state });
  });

  // Non-destructive workspace restore from browser-local IndexedDB (preserves existing server records)
  app.post('/api/workspace/restore', (req, res) => {
    const body = req.body ?? {};
    const incoming = body.workspace as Record<string, unknown> | undefined;
    if (!incoming || typeof incoming !== 'object' || !Array.isArray(incoming.documents) || !Array.isArray(incoming.batches)) {
      res.status(400).json({ error: 'Invalid workspace restore payload.' });
      return;
    }

    const state = loadWorkspace();

    // Merge documents by ID (incoming local-first live records win for user edits/extractions/verifications)
    const docMap = new Map(state.documents.map((d) => [d.id, d]));
    let restoredDocs = 0;
    for (const rawDoc of incoming.documents) {
      if (!rawDoc || typeof rawDoc !== 'object' || typeof (rawDoc as { id?: unknown }).id !== 'string') continue;
      const doc = rawDoc as DocumentRecord;
      const existing = docMap.get(doc.id);
      if (!existing) {
        docMap.set(doc.id, doc);
        restoredDocs++;
      } else {
        docMap.set(doc.id, {
          ...existing,
          ...doc,
          previewDataUrl: doc.previewDataUrl || existing.previewDataUrl,
          parsedText: doc.parsedText || existing.parsedText,
        });
      }
    }
    state.documents = Array.from(docMap.values()).sort(
      (a, b) => Date.parse(b.uploadedAt || '') - Date.parse(a.uploadedAt || '')
    );

    // Merge batches by ID
    const batchMap = new Map(state.batches.map((b) => [b.id, b]));
    for (const rawBatch of incoming.batches) {
      if (!rawBatch || typeof rawBatch !== 'object' || typeof (rawBatch as { id?: unknown }).id !== 'string') continue;
      const batch = rawBatch as typeof state.batches[number];
      const existing = batchMap.get(batch.id);
      if (!existing) {
        batchMap.set(batch.id, batch);
      } else {
        batchMap.set(batch.id, {
          ...existing,
          ...batch,
          documentIds: Array.from(new Set([...(existing.documentIds || []), ...(batch.documentIds || [])])),
        });
      }
    }
    state.batches = Array.from(batchMap.values());

    if (Array.isArray(incoming.relationships)) {
      const relMap = new Map(state.relationships.map((r) => [r.id, r]));
      for (const rel of incoming.relationships) {
        if (rel && typeof rel === 'object' && typeof (rel as { id?: unknown }).id === 'string') {
          relMap.set((rel as { id: string }).id, rel as typeof state.relationships[number]);
        }
      }
      state.relationships = Array.from(relMap.values());
    }

    if (Array.isArray(incoming.reconciliationRuns)) {
      const runMap = new Map((state.reconciliationRuns || []).map((r) => [r.id, r]));
      for (const run of incoming.reconciliationRuns) {
        if (run && typeof run === 'object' && typeof (run as { id?: unknown }).id === 'string') {
          runMap.set((run as { id: string }).id, run as ReconciliationRun);
        }
      }
      state.reconciliationRuns = Array.from(runMap.values()).sort(
        (a, b) => Date.parse(b.completedAt || '') - Date.parse(a.completedAt || '')
      );
    }

    if (Array.isArray(incoming.findings)) {
      const findingMap = new Map(state.findings.map((f) => [f.id, f]));
      for (const f of incoming.findings) {
        if (f && typeof f === 'object' && typeof (f as { id?: unknown }).id === 'string') {
          const rec = f as typeof state.findings[number];
          if (rec.scope === 'live') findingMap.set(rec.id, rec);
        }
      }
      state.findings = Array.from(findingMap.values());
    }

    if (Array.isArray(incoming.reports)) {
      const repMap = new Map(state.reports.map((r) => [r.id, r]));
      for (const rep of incoming.reports) {
        if (rep && typeof rep === 'object' && typeof (rep as { id?: unknown }).id === 'string') {
          repMap.set((rep as { id: string }).id, rep as EvidenceReport);
        }
      }
      state.reports = Array.from(repMap.values());
    }

    if (Array.isArray(incoming.auditTrail)) {
      const auditMap = new Map(state.auditTrail.map((a) => [a.id, a]));
      for (const evt of incoming.auditTrail) {
        if (evt && typeof evt === 'object' && typeof (evt as { id?: unknown }).id === 'string') {
          auditMap.set((evt as { id: string }).id, evt as typeof state.auditTrail[number]);
        }
      }
      state.auditTrail = Array.from(auditMap.values())
        .sort((a, b) => Date.parse(b.timestamp || '') - Date.parse(a.timestamp || ''))
        .slice(0, 300);
    }

    if (incoming.activeUploadSessions && typeof incoming.activeUploadSessions === 'object') {
      state.activeUploadSessions = {
        ...(state.activeUploadSessions || {}),
        ...(incoming.activeUploadSessions as Record<string, string>),
      };
    }

    if (incoming.business && typeof incoming.business === 'object') {
      state.business = { ...state.business, ...(incoming.business as typeof state.business) };
    }
    if (incoming.settings && typeof incoming.settings === 'object') {
      state.settings = { ...state.settings, ...(incoming.settings as typeof state.settings) };
    }

    saveWorkspace(state);
    res.json({ workspace: state, restoredDocuments: restoredDocs });
  });

  // Update business profile or settings
  app.patch('/api/workspace/business', (req, res) => {
    const state = loadWorkspace();
    const body = req.body ?? {};
    const fields = ['businessName', 'ownerName', 'role', 'location', 'state', 'industry', 'contactEmail', 'contactPhone', 'workspaceName'] as const;
    for (const key of fields) {
      if (typeof body[key] === 'string' && body[key].trim()) {
        state.business[key] = sanitizeText(body[key], 180);
      }
    }
    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: 'Business Profile Updated',
      entityType: 'workspace',
      entityId: state.business.id,
      summary: `Updated workspace details for ${state.business.businessName}.`,
    });
    saveWorkspace(state);
    res.json({ workspace: state });
  });

  app.patch('/api/workspace/settings', (req, res) => {
    const state = loadWorkspace();
    const body = req.body ?? {};
    if (body.language === 'en' || body.language === 'ta') {
      state.settings.language = body.language;
    }
    if (typeof body.defaultIncludeFinancialsInShare === 'boolean') {
      state.settings.defaultIncludeFinancialsInShare = body.defaultIncludeFinancialsInShare;
    }
    if (typeof body.defaultIncludeAiNotesInShare === 'boolean') {
      state.settings.defaultIncludeAiNotesInShare = body.defaultIncludeAiNotesInShare;
    }
    if (typeof body.requireConfirmBeforeVerify === 'boolean') {
      state.settings.requireConfirmBeforeVerify = body.requireConfirmBeforeVerify;
    }
    saveWorkspace(state);
    res.json({ workspace: state });
  });

  // Add supplier / buyer
  app.post('/api/workspace/parties', (req, res) => {
    const state = loadWorkspace();
    const body = req.body ?? {};
    const type = body.type === 'buyer' ? 'buyer' : body.type === 'subcontractor' ? 'subcontractor' : 'supplier';
    const name = sanitizeText(body.name, 140);
    if (!name) {
      res.status(400).json({ error: 'Party name is required.' });
      return;
    }
    const party = {
      id: generateId(type === 'buyer' ? 'buy' : 'sup'),
      name,
      type: type as 'supplier' | 'buyer' | 'subcontractor',
      location: sanitizeText(body.location, 120) || 'Tamil Nadu, India',
      category: sanitizeText(body.category, 140) || 'Manufacturing partner',
      gstinDemo: sanitizeText(body.gstinDemo, 40) || 'Pending entry',
      contactPerson: sanitizeText(body.contactPerson, 100) || '-',
      email: sanitizeText(body.email, 140) || '-',
      phone: sanitizeText(body.phone, 40) || '-',
      verifiedRecordCount: 0,
    };
    if (type === 'buyer') {
      state.buyers.unshift(party);
    } else {
      state.suppliers.unshift(party);
    }
    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: type === 'buyer' ? 'Buyer Added' : 'Supplier Added',
      entityType: 'workspace',
      entityId: party.id,
      summary: `Added ${party.name} (${party.type}) to directory.`,
    });
    saveWorkspace(state);
    res.status(201).json({ party, workspace: state });
  });

  // Upload document(s)
  app.post('/api/documents', (req, res) => {
    const state = loadWorkspace();
    const body = req.body ?? {};
    const fileName = sanitizeText(body.fileName, 180);
    const mimeType = sanitizeText(body.mimeType, 120).toLowerCase();
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : undefined;
    const batchId = typeof body.batchId === 'string' && body.batchId.trim() ? sanitizeText(body.batchId, 60) : undefined;

    if (!fileName) {
      res.status(400).json({ error: 'File name is required.' });
      return;
    }
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Unsupported file type. Upload PDF, JPG, PNG, XLSX, or CSV.' });
      return;
    }

    let parsedText: string | undefined;
    let fileSizeBytes = Number(body.fileSizeBytes || 0);
    if (dataUrl) {
      const payload = extractBase64Payload(dataUrl);
      if (!payload) {
        res.status(400).json({ error: 'Invalid uploaded file payload.' });
        return;
      }
      const approxBytes = Math.floor((payload.base64.length * 3) / 4);
      if (approxBytes > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'File exceeds the 10 MB upload limit.' });
        return;
      }
      fileSizeBytes = approxBytes;
      if (
        mimeType === 'text/csv' ||
        mimeType === 'text/plain' ||
        mimeType.includes('spreadsheet') ||
        mimeType === 'application/vnd.ms-excel'
      ) {
        try {
          parsedText = parseSpreadsheetToText(payload.base64, mimeType);
        } catch {
          parsedText = 'Unable to parse spreadsheet preview automatically.';
        }
      }
    }

    const uploadSource = sanitizeText(body.uploadSource, 80) || 'Web upload';
    const requestedCategory = sanitizeText(body.category, 60) as DocumentCategory;
    const category: DocumentCategory = ALLOWED_CATEGORIES.includes(requestedCategory)
      ? requestedCategory
      : 'other';

    if (batchId && !state.batches.some((b) => b.id === batchId)) {
      res.status(404).json({ error: 'Selected batch not found.' });
      return;
    }

    const requestedSessionId =
      typeof body.uploadSessionId === 'string' && body.uploadSessionId.trim()
        ? sanitizeText(body.uploadSessionId, 80)
        : undefined;
    const isExistingBatchSession = Boolean(
      batchId &&
        requestedSessionId &&
        ((state.reconciliationRuns || []).some(
          (r) => r.batchId === batchId && r.uploadSessionId === requestedSessionId
        ) ||
          state.documents.some(
            (d) =>
              !isDemoDocument(d) &&
              (d.batchId === batchId || state.batches.find((b) => b.id === batchId)?.documentIds.includes(d.id)) &&
              d.uploadSessionId === requestedSessionId
          ) ||
          state.activeUploadSessions?.[batchId] === requestedSessionId)
    );
    const uploadSessionId =
      requestedSessionId && isExistingBatchSession
        ? requestedSessionId
        : getOrCreateActiveUploadSession(state, batchId);

    const isSupplementary = Boolean(
      body.isSupplementary ||
        (requestedSessionId &&
          isExistingBatchSession &&
          (state.reconciliationRuns || []).some(
            (r) => r.batchId === batchId && r.uploadSessionId === requestedSessionId
          ))
    );
    const supplementaryNote = body.supplementaryNote ? sanitizeText(body.supplementaryNote, 300) : undefined;

    // Duplicate prevention within the exact same live batch + upload session
    if (batchId) {
      const requestedDocNum = sanitizeText(body.documentNumber, 80).trim().toUpperCase();
      const dupInSession = state.documents.find((existing) => {
        if (isDemoDocument(existing)) return false;
        if (existing.batchId !== batchId || existing.uploadSessionId !== uploadSessionId) return false;
        if (requestedDocNum && (existing.documentNumber || '').trim().toUpperCase() === requestedDocNum) {
          return true;
        }
        if (
          existing.fileName.trim().toLowerCase() === fileName.toLowerCase() &&
          fileSizeBytes > 0 &&
          existing.fileSizeBytes === fileSizeBytes
        ) {
          return true;
        }
        return false;
      });
      if (dupInSession) {
        res.status(409).json({
          error: `Duplicate document detected in session ${uploadSessionId}: ${dupInSession.fileName} (${dupInSession.id}) is already present.`,
          code: 'DUPLICATE_IN_SESSION',
          existingDocumentId: dupInSession.id,
        });
        return;
      }
    }

    const parseOptionalNum = (val: unknown): number | undefined => {
      if (typeof val === 'number' && !Number.isNaN(val)) return val;
      if (typeof val === 'string' && val.trim() !== '') {
        const parsed = Number.parseFloat(val);
        return Number.isNaN(parsed) ? undefined : parsed;
      }
      return undefined;
    };

    const parsedQuantity = parseOptionalNum(body.quantity);
    const parsedTotalValue = parseOptionalNum(body.totalValue);
    const parsedInspectedCount = parseOptionalNum(body.inspectedCount);
    const parsedAcceptedCount = parseOptionalNum(body.acceptedCount);
    const parsedHeldCount = parseOptionalNum(body.heldCount);
    const parsedInspectedWeight = parseOptionalNum(body.inspectedWeight);
    const parsedAcceptedWeight = parseOptionalNum(body.acceptedWeight);
    const parsedHeldWeight = parseOptionalNum(body.heldWeight);
    const parsedNominalUnitWeight = parseOptionalNum(body.nominalUnitWeight);

    const doc: DocumentRecord = {
      id: `DOC-${new Date().getFullYear()}-${String(state.documents.length + 1).padStart(3, '0')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      fileName,
      mimeType,
      fileSizeBytes,
      category,
      uploadedAt: new Date().toISOString(),
      uploadedBy: state.business.ownerName,
      isDemo: false,
      recordOrigin: 'live_upload',
      uploadSource,
      uploadSessionId,
      reconciliationStatus: 'pending_reconciliation',
      humanReviewStatus: 'pending',
      processingStatus: 'uploaded',
      aiProcessed: false,
      batchId,
      documentNumber: sanitizeText(body.documentNumber, 80) || undefined,
      documentDate: sanitizeText(body.documentDate, 30) || undefined,
      partyName: sanitizeText(body.partyName, 140) || undefined,
      poNumber: sanitizeText(body.poNumber, 80) || undefined,
      materialDescription: sanitizeText(body.materialDescription, 180) || undefined,
      quantity: parsedQuantity,
      unit: sanitizeText(body.unit, 30) || undefined,
      totalValue: parsedTotalValue,
      remarks: sanitizeText(body.remarks, 300) || undefined,
      nominalUnitWeight: parsedNominalUnitWeight,
      inspectedCount: parsedInspectedCount,
      acceptedCount: parsedAcceptedCount,
      heldCount: parsedHeldCount,
      qcCountUnit: body.qcCountUnit ? sanitizeText(body.qcCountUnit, 20) : undefined,
      inspectedWeight: parsedInspectedWeight,
      acceptedWeight: parsedAcceptedWeight,
      heldWeight: parsedHeldWeight,
      qcWeightUnit: body.qcWeightUnit ? sanitizeText(body.qcWeightUnit, 20) : undefined,
      qcWeightIsNominal: typeof body.qcWeightIsNominal === 'boolean' ? body.qcWeightIsNominal : undefined,
      qcDispositionNote: body.qcDispositionNote ? sanitizeText(body.qcDispositionNote, 180) : undefined,
      isSupplementary: isSupplementary || undefined,
      supplementaryNote,
      // Only persist preview data URL if within ~4 MB to keep JSON store snappy
      previewDataUrl: dataUrl && dataUrl.length < 5_500_000 ? dataUrl : undefined,
      parsedText,
      fields: [],
    };

    // Dynamically populate semantic production/dispatch/QC quantities from spreadsheet text or remarks if present
    if (
      doc.category === 'production_register' ||
      doc.category === 'delivery_challan' ||
      doc.category === 'quality_inspection_report'
    ) {
      const resolved = resolveDocumentQuantities(doc);
      if (doc.category === 'production_register') {
        if (resolved.inputQuantity !== null) {
          doc.inputQuantity = resolved.inputQuantity;
          doc.inputUnit = resolved.inputUnit;
        }
        if (resolved.finishedOutputQuantity !== null) {
          doc.finishedOutputQuantity = resolved.finishedOutputQuantity;
          doc.finishedOutputUnit = resolved.finishedOutputUnit;
        }
        if (resolved.finishedOutputCount !== null) {
          doc.finishedOutputCount = resolved.finishedOutputCount;
          doc.finishedOutputCountUnit = resolved.finishedOutputCountUnit;
        }
        if (resolved.nominalUnitWeight !== null) {
          doc.nominalUnitWeight = resolved.nominalUnitWeight;
        }
        if (resolved.processBalanceQuantity !== null) {
          doc.processBalanceQuantity = resolved.processBalanceQuantity;
          doc.processBalanceUnit = resolved.processBalanceUnit;
        }
        if (resolved.quantityMappingNeedsReview) {
          doc.quantityMappingNeedsReview = true;
          doc.quantityMappingNote = resolved.quantityMappingNote;
        }
      } else if (doc.category === 'delivery_challan' && resolved.dispatchedCount !== null) {
        doc.dispatchedCount = resolved.dispatchedCount;
        doc.dispatchedCountUnit = resolved.dispatchedCountUnit;
      } else if (doc.category === 'quality_inspection_report') {
        if (doc.inspectedCount === undefined && resolved.inspectedCount !== null) {
          doc.inspectedCount = resolved.inspectedCount;
          doc.qcCountUnit = resolved.qcCountUnit;
        }
        if (doc.acceptedCount === undefined && resolved.acceptedCount !== null) {
          doc.acceptedCount = resolved.acceptedCount;
          doc.qcCountUnit = resolved.qcCountUnit;
        }
        if (doc.heldCount === undefined && resolved.heldCount !== null) {
          doc.heldCount = resolved.heldCount;
          doc.qcCountUnit = resolved.qcCountUnit;
        }
        if (doc.inspectedWeight === undefined && resolved.inspectedWeight !== null) {
          doc.inspectedWeight = resolved.inspectedWeight;
          doc.qcWeightUnit = resolved.qcWeightUnit;
        }
        if (doc.acceptedWeight === undefined && resolved.acceptedWeight !== null) {
          doc.acceptedWeight = resolved.acceptedWeight;
          doc.qcWeightUnit = resolved.qcWeightUnit;
        }
        if (doc.heldWeight === undefined && resolved.heldWeight !== null) {
          doc.heldWeight = resolved.heldWeight;
          doc.qcWeightUnit = resolved.qcWeightUnit;
        }
        if (doc.qcWeightIsNominal === undefined && resolved.qcWeightIsNominal) {
          doc.qcWeightIsNominal = true;
        }
        if (doc.quantity === undefined && resolved.inspectedWeight !== null) {
          doc.quantity = resolved.inspectedWeight;
          doc.unit = resolved.qcWeightUnit || 'kg';
        }
        if (!doc.qcDispositionNote && resolved.qcDispositionNote) {
          doc.qcDispositionNote = resolved.qcDispositionNote;
        }
      }
    }

    state.documents.unshift(doc);
    if (batchId) {
      const batch = state.batches.find((b) => b.id === batchId);
      if (batch && !batch.documentIds.includes(doc.id)) {
        batch.documentIds.push(doc.id);
      }
    }

    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: isSupplementary ? 'Supplementary Evidence Added' : 'Document Uploaded',
      entityType: 'document',
      entityId: doc.id,
      summary: `${isSupplementary ? 'Added supplementary evidence' : 'Uploaded'} ${doc.fileName} (${uploadSource}, session ${uploadSessionId})${batchId ? ` linked to batch ${batchId}` : ''}. Placed in Pending Reconciliation.`,
    });
    saveWorkspace(state);
    res.status(201).json({ document: doc, workspace: state });
  });

  // Update document metadata or batch linkage
  app.patch('/api/documents/:id', (req, res) => {
    const state = loadWorkspace();
    const doc = state.documents.find((d) => d.id === req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const body = req.body ?? {};
    if (typeof body.category === 'string' && ALLOWED_CATEGORIES.includes(body.category as DocumentCategory)) {
      doc.category = body.category as DocumentCategory;
    }
    if (typeof body.batchId === 'string') {
      const prevBatch = state.batches.find((b) => b.id === doc.batchId);
      if (prevBatch) {
        prevBatch.documentIds = prevBatch.documentIds.filter((id) => id !== doc.id);
      }
      doc.batchId = body.batchId || undefined;
      if (doc.batchId) {
        const nextBatch = state.batches.find((b) => b.id === doc.batchId);
        if (nextBatch && !nextBatch.documentIds.includes(doc.id)) {
          nextBatch.documentIds.push(doc.id);
        }
      }
      // Keep live pending documents scoped to the target batch's active upload session
      if (!isDemoDocument(doc) && isPendingReconciliation(doc)) {
        doc.uploadSessionId = getOrCreateActiveUploadSession(state, doc.batchId);
      }
    }
    if (typeof body.documentNumber === 'string') {
      doc.documentNumber = sanitizeText(body.documentNumber, 80) || undefined;
    }
    if (typeof body.documentDate === 'string') {
      doc.documentDate = sanitizeText(body.documentDate, 30) || undefined;
    }
    if (typeof body.partyName === 'string') {
      doc.partyName = sanitizeText(body.partyName, 140) || undefined;
    }
    if (typeof body.poNumber === 'string') {
      doc.poNumber = sanitizeText(body.poNumber, 80) || undefined;
    }
    if (typeof body.quantity === 'number' && !Number.isNaN(body.quantity)) {
      doc.quantity = body.quantity;
    }
    if (typeof body.unit === 'string') {
      doc.unit = sanitizeText(body.unit, 30) || undefined;
    }
    if (typeof body.processingStatus === 'string') {
      const allowed = ['uploaded', 'processing', 'extracted', 'needs_review', 'verified', 'error'];
      if (allowed.includes(body.processingStatus)) {
        doc.processingStatus = body.processingStatus as DocumentRecord['processingStatus'];
      }
    }
    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: 'Document Updated',
      entityType: 'document',
      entityId: doc.id,
      summary: `Updated metadata on ${doc.fileName}.`,
    });
    saveWorkspace(state);
    res.json({ document: doc, workspace: state });
  });

  // Explicit human verification / rejection on a document (separate from reconciliation completion!)
  app.post('/api/documents/:id/verify', (req, res) => {
    const state = loadWorkspace();
    const doc = state.documents.find((d) => d.id === req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const { action, note } = req.body ?? {};
    const cleanNote = sanitizeText(note, 300);

    if (action === 'verify') {
      doc.humanReviewStatus = 'verified_by_user';
      doc.processingStatus = 'verified';
      if (!isDemoDocument(doc) && isReconciliationCompleted(doc)) {
        doc.reconciliationStatus = 'verified_by_user';
      }
    } else if (action === 'reject') {
      doc.humanReviewStatus = 'rejected_by_user';
      doc.processingStatus = 'needs_review';
      if (!isDemoDocument(doc) && isReconciliationCompleted(doc)) {
        doc.reconciliationStatus = 'rejected_by_user';
      }
    } else {
      res.status(400).json({ error: 'Invalid verification action. Use verify or reject.' });
      return;
    }

    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: action === 'verify' ? 'Document Verified' : 'Document Rejected',
      entityType: 'document',
      entityId: doc.id,
      summary: `${action === 'verify' ? 'Human-verified' : 'Rejected'} ${doc.fileName}.${cleanNote ? ` Note: ${cleanNote}` : ''}`,
    });
    saveWorkspace(state);
    res.json({ document: doc, workspace: state });
  });

  // Explicitly reopen a completed live document for a fresh reconciliation cycle
  app.post('/api/documents/:id/reopen-reconciliation', (req, res) => {
    const state = loadWorkspace();
    const doc = state.documents.find((d) => d.id === req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (isDemoDocument(doc)) {
      res.status(400).json({ error: 'Demonstration/historical records cannot be reopened into live reconciliation.' });
      return;
    }
    const nextSessionId = getOrCreateActiveUploadSession(state, doc.batchId);
    doc.reconciliationStatus = 'pending_reconciliation';
    doc.uploadSessionId = nextSessionId;
    doc.reconciliationRunId = undefined;
    doc.reconciliationCompletedAt = undefined;

    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: 'Document Reopened for Reconciliation',
      entityType: 'document',
      entityId: doc.id,
      summary: `Moved ${doc.fileName} back to Pending Reconciliation (session ${nextSessionId}).`,
    });
    saveWorkspace(state);
    res.json({ document: doc, workspace: state });
  });

  // Delete document
  app.delete('/api/documents/:id', (req, res) => {
    const state = loadWorkspace();
    const idx = state.documents.findIndex((d) => d.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const [removed] = state.documents.splice(idx, 1);
    for (const batch of state.batches) {
      batch.documentIds = batch.documentIds.filter((id) => id !== removed.id);
    }
    state.relationships = state.relationships.filter(
      (r) => r.sourceDocumentId !== removed.id && r.targetDocumentId !== removed.id
    );
    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: 'Document Removed',
      entityType: 'document',
      entityId: removed.id,
      summary: `Removed ${removed.fileName} from workspace.`,
    });
    saveWorkspace(state);
    res.json({ workspace: state });
  });

  // Human review action on extracted field (confirm / edit / reject)
  app.post('/api/documents/:id/fields/:fieldId', (req, res) => {
    const state = loadWorkspace();
    const doc = state.documents.find((d) => d.id === req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const field = doc.fields.find((f) => f.id === req.params.fieldId);
    if (!field) {
      res.status(404).json({ error: 'Field not found.' });
      return;
    }
    const { action, correctedValue } = req.body ?? {};
    const now = new Date().toISOString();

    if (action === 'confirm') {
      field.verificationStatus = 'confirmed';
      field.updatedAt = now;
    } else if (action === 'edit') {
      const nextVal = sanitizeText(correctedValue, 300);
      field.correctedValue = nextVal;
      field.verificationStatus = 'edited';
      field.updatedAt = now;
      // Sync top-level deterministic fields when edited by user
      if (field.key === 'documentNumber') doc.documentNumber = nextVal;
      if (field.key === 'documentDate') doc.documentDate = nextVal;
      if (field.key === 'supplierName' || field.key === 'buyerName' || field.key === 'partyName') doc.partyName = nextVal;
      if (field.key === 'poNumber') doc.poNumber = nextVal;
      if (field.key === 'materialDescription') doc.materialDescription = nextVal;
      if (field.key === 'unit') doc.unit = nextVal;
      if (field.key === 'quantity') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) doc.quantity = parsed;
      }
      if (field.key === 'inputQuantity') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          doc.inputQuantity = parsed;
          if (!doc.inputUnit) doc.inputUnit = doc.unit || 'kg';
        }
      }
      if (field.key === 'finishedOutputQuantity') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          doc.finishedOutputQuantity = parsed;
          doc.quantity = parsed;
          if (!doc.finishedOutputUnit) doc.finishedOutputUnit = doc.unit || 'kg';
          doc.quantityMappingNeedsReview = false;
          doc.quantityMappingNote = undefined;
        }
      }
      if (field.key === 'finishedOutputCount' || field.key === 'pieceCount') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          if (doc.category === 'delivery_challan') {
            doc.dispatchedCount = parsed;
            doc.dispatchedCountUnit = 'pcs';
          } else {
            doc.finishedOutputCount = parsed;
            doc.finishedOutputCountUnit = 'pcs';
          }
        }
      }
      if (field.key === 'dispatchedCount') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          doc.dispatchedCount = parsed;
          doc.dispatchedCountUnit = 'pcs';
        }
      }
      if (field.key === 'nominalUnitWeight') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) doc.nominalUnitWeight = parsed;
      }
      if (field.key === 'processBalanceQuantity') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          doc.processBalanceQuantity = parsed;
          if (!doc.processBalanceUnit) doc.processBalanceUnit = doc.finishedOutputUnit || doc.unit || 'kg';
        }
      }
      if (field.key === 'inspectedCount' || field.key === 'presentedCount') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          doc.inspectedCount = parsed;
          if (!doc.qcCountUnit) doc.qcCountUnit = 'pcs';
        }
      }
      if (field.key === 'acceptedCount') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          doc.acceptedCount = parsed;
          if (!doc.qcCountUnit) doc.qcCountUnit = 'pcs';
        }
      }
      if (field.key === 'heldCount') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          doc.heldCount = parsed;
          if (!doc.qcCountUnit) doc.qcCountUnit = 'pcs';
        }
      }
      if (field.key === 'inspectedWeight' || field.key === 'presentedWeight') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          doc.inspectedWeight = parsed;
          if (!doc.qcWeightUnit) doc.qcWeightUnit = 'kg';
          if (doc.category === 'quality_inspection_report') {
            doc.quantity = parsed;
            if (!doc.unit) doc.unit = doc.qcWeightUnit;
          }
        }
      }
      if (field.key === 'acceptedWeight') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          doc.acceptedWeight = parsed;
          if (!doc.qcWeightUnit) doc.qcWeightUnit = 'kg';
        }
      }
      if (field.key === 'heldWeight') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) {
          doc.heldWeight = parsed;
          if (!doc.qcWeightUnit) doc.qcWeightUnit = 'kg';
        }
      }
      if (field.key === 'qcDispositionNote') {
        doc.qcDispositionNote = nextVal;
      }
      if (field.key === 'totalValue') {
        const parsed = Number.parseFloat(nextVal.replace(/[^\d.-]/g, ''));
        if (!Number.isNaN(parsed)) doc.totalValue = parsed;
      }
    } else if (action === 'reject') {
      field.verificationStatus = 'rejected';
      field.updatedAt = now;
    } else {
      res.status(400).json({ error: 'Invalid review action. Use confirm, edit, or reject.' });
      return;
    }

    // Re-evaluate overall doc status (never auto-verify rejected or uncertain pending fields)
    const hasPending = doc.fields.some(
      (f) => f.verificationStatus === 'needs_review' || f.verificationStatus === 'ai_extracted'
    );
    const allConfirmedOrEdited =
      doc.fields.length > 0 &&
      doc.fields.every((f) => f.verificationStatus === 'confirmed' || f.verificationStatus === 'edited');
    if (allConfirmedOrEdited) {
      doc.processingStatus = 'verified';
      doc.humanReviewStatus = 'verified_by_user';
      if (!isDemoDocument(doc) && isReconciliationCompleted(doc)) {
        doc.reconciliationStatus = 'verified_by_user';
      }
    } else if (hasPending) {
      doc.processingStatus = 'needs_review';
      if (doc.humanReviewStatus === 'verified_by_user') {
        doc.humanReviewStatus = 'pending';
      }
    }

    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: action === 'confirm' ? 'Field Confirmed' : action === 'edit' ? 'Field Edited' : 'Field Rejected',
      entityType: 'field',
      entityId: field.id,
      summary: `${action.toUpperCase()} "${field.label}" on ${doc.fileName}${action === 'edit' ? ` → ${field.correctedValue}` : ''}.`,
    });
    saveWorkspace(state);
    res.json({ document: doc, workspace: state });
  });

  // Multimodal Gemini document extraction
  app.post('/api/ai/extract-document', async (req, res) => {
    const state = loadWorkspace();
    const { documentId, overrideDataUrl } = req.body ?? {};
    const doc = state.documents.find((d) => d.id === documentId);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    if (!isGeminiConfigured()) {
      const classified = classifyGeminiError(new Error('GEMINI_API_KEY_NOT_CONFIGURED'));
      res.status(classified.status).json({ error: classified.message, code: classified.code });
      return;
    }

    try {
      const ai = getGeminiClient();
      const inputBlocks: Array<Record<string, unknown>> = [];
      const dataUrl = typeof overrideDataUrl === 'string' && overrideDataUrl ? overrideDataUrl : doc.previewDataUrl;

      if (dataUrl) {
        const parsed = extractBase64Payload(dataUrl);
        if (parsed) {
          if (parsed.mimeType.startsWith('image/')) {
            inputBlocks.push({
              type: 'image',
              mime_type: parsed.mimeType === 'image/jpg' ? 'image/jpeg' : parsed.mimeType,
              data: parsed.base64,
            });
          } else if (parsed.mimeType === 'application/pdf') {
            inputBlocks.push({
              type: 'document',
              mime_type: 'application/pdf',
              data: parsed.base64,
            });
          }
        }
      }

      if (doc.parsedText) {
        inputBlocks.push({
          type: 'text',
          text: `Structured table content from ${doc.fileName}:\n${doc.parsedText}`,
        });
      }

      // If demo document without binary payload, construct transparent text context of its visible fields
      if (inputBlocks.length === 0) {
        const textDesc = [
          `File name: ${doc.fileName}`,
          `Document type: ${doc.category}`,
          `Document number: ${doc.documentNumber || 'Not specified'}`,
          `Date: ${doc.documentDate || 'Not specified'}`,
          `Party: ${doc.partyName || 'Not specified'}`,
          `PO Number: ${doc.poNumber || 'Not specified'}`,
          `Material: ${doc.materialDescription || 'Not specified'}`,
          `Quantity: ${doc.quantity ?? 'Not specified'} ${doc.unit || ''}`,
          `Total Value: ${doc.totalValue ?? 'Not specified'} ${doc.currency || ''}`,
          `Remarks: ${doc.remarks || 'None'}`,
        ].join('\n');
        inputBlocks.push({
          type: 'text',
          text: `Built-in synthetic record summary (re-evaluating extraction and flagging uncertainties):\n${textDesc}`,
        });
      }

      inputBlocks.push({
        type: 'text',
        text: `Analyze this manufacturing business document carefully. Classify it accurately and extract key fields. For Production Registers, ALWAYS distinguish raw material input issued (inputQuantity / inputUnit) from finished production output weight (finishedOutputQuantity / finishedOutputUnit), finished piece count (finishedOutputCount / finishedOutputCountUnit), nominal unit weight per piece (nominalUnitWeight), and process balance (processBalanceQuantity / processBalanceUnit). NEVER substitute input quantity for finished output quantity. For Delivery Challans, also extract dispatched piece count (dispatchedCount / dispatchedCountUnit) when present. For Quality Inspection Reports, keep PRESENTED, ACCEPTED, and HELD quantities strictly separate (both counts and weights): extract inspectedCount, acceptedCount, heldCount, qcCountUnit (usually "pcs"), inspectedWeight (presented weight), acceptedWeight, heldWeight, qcWeightUnit (usually "kg"), qcWeightIsNominal (true when weights are nominal/derived from unit weight), nominalUnitWeight if stated, and neutral disposition reason (qcDispositionNote, e.g. "dimensional rework"). Set scalar quantity to the PRESENTED weight (inspectedWeight), NEVER substitute accepted quantity/weight for presented quantity/weight. NEVER label held units as unexplained loss, scrap, or defect unless explicitly stated. NEVER fabricate or guess unreadable/missing values—leave missing values as empty strings and set confidence to "uncertain" or "missing" with a brief extractionNote explaining why a human should review it.`,
      });

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'You are an evidence extraction assistant for manufacturing MSMEs in Tamil Nadu, India. Extract only information visibly present in the document. On Production Registers, keep input material issued strictly separate from finished production output. Flag anything unclear, handwritten, or missing for human review. Never mark uncertain fields as verified.',
        input: inputBlocks as never,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              category: {
                type: 'string',
                enum: ALLOWED_CATEGORIES,
              },
              aiSummary: { type: 'string' },
              documentNumber: { type: 'string' },
              documentDate: { type: 'string' },
              partyName: { type: 'string' },
              poNumber: { type: 'string' },
              materialDescription: { type: 'string' },
              quantity: { type: 'number' },
              unit: { type: 'string' },
              inputQuantity: { type: 'number' },
              inputUnit: { type: 'string' },
              finishedOutputQuantity: { type: 'number' },
              finishedOutputUnit: { type: 'string' },
              finishedOutputCount: { type: 'number' },
              finishedOutputCountUnit: { type: 'string' },
              nominalUnitWeight: { type: 'number' },
              processBalanceQuantity: { type: 'number' },
              processBalanceUnit: { type: 'string' },
              dispatchedCount: { type: 'number' },
              dispatchedCountUnit: { type: 'string' },
              inspectedCount: { type: 'number' },
              acceptedCount: { type: 'number' },
              heldCount: { type: 'number' },
              qcCountUnit: { type: 'string' },
              inspectedWeight: { type: 'number' },
              acceptedWeight: { type: 'number' },
              heldWeight: { type: 'number' },
              qcWeightUnit: { type: 'string' },
              qcWeightIsNominal: { type: 'boolean' },
              qcDispositionNote: { type: 'string' },
              totalValue: { type: 'number' },
              remarks: { type: 'string' },
              fields: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    key: { type: 'string' },
                    label: { type: 'string' },
                    value: { type: 'string' },
                    sourceSnippet: { type: 'string' },
                    confidence: { type: 'string', enum: ['high', 'medium', 'uncertain', 'missing'] },
                    extractionNote: { type: 'string' },
                  },
                  required: ['key', 'label', 'value', 'confidence'],
                },
              },
            },
            required: ['category', 'aiSummary', 'fields'],
          },
        },
      });

      const rawJson = interaction.output_text?.trim();
      if (!rawJson) {
        throw new Error('Gemini returned an empty extraction response.');
      }
      const parsed = JSON.parse(rawJson) as {
        category: DocumentCategory;
        aiSummary: string;
        documentNumber?: string;
        documentDate?: string;
        partyName?: string;
        poNumber?: string;
        materialDescription?: string;
        quantity?: number;
        unit?: string;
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
        totalValue?: number;
        remarks?: string;
        fields: Array<{
          key: string;
          label: string;
          value: string;
          sourceSnippet?: string;
          confidence: 'high' | 'medium' | 'uncertain' | 'missing';
          extractionNote?: string;
        }>;
      };

      const now = new Date().toISOString();
      doc.category = ALLOWED_CATEGORIES.includes(parsed.category) ? parsed.category : 'other';
      doc.aiSummary = parsed.aiSummary;
      if (parsed.documentNumber) doc.documentNumber = parsed.documentNumber;
      if (parsed.documentDate) doc.documentDate = parsed.documentDate;
      if (parsed.partyName) doc.partyName = parsed.partyName;
      if (parsed.poNumber) doc.poNumber = parsed.poNumber;
      if (parsed.materialDescription) doc.materialDescription = parsed.materialDescription;
      if (typeof parsed.quantity === 'number' && !Number.isNaN(parsed.quantity)) doc.quantity = parsed.quantity;
      if (parsed.unit) doc.unit = parsed.unit;
      if (typeof parsed.inputQuantity === 'number' && !Number.isNaN(parsed.inputQuantity)) {
        doc.inputQuantity = parsed.inputQuantity;
        doc.inputUnit = parsed.inputUnit || parsed.unit || doc.unit || 'kg';
      }
      if (typeof parsed.finishedOutputQuantity === 'number' && !Number.isNaN(parsed.finishedOutputQuantity)) {
        doc.finishedOutputQuantity = parsed.finishedOutputQuantity;
        doc.finishedOutputUnit = parsed.finishedOutputUnit || parsed.unit || doc.unit || 'kg';
      }
      if (typeof parsed.finishedOutputCount === 'number' && !Number.isNaN(parsed.finishedOutputCount)) {
        doc.finishedOutputCount = parsed.finishedOutputCount;
        doc.finishedOutputCountUnit = parsed.finishedOutputCountUnit || 'pcs';
      }
      if (typeof parsed.nominalUnitWeight === 'number' && !Number.isNaN(parsed.nominalUnitWeight)) {
        doc.nominalUnitWeight = parsed.nominalUnitWeight;
      }
      if (typeof parsed.processBalanceQuantity === 'number' && !Number.isNaN(parsed.processBalanceQuantity)) {
        doc.processBalanceQuantity = parsed.processBalanceQuantity;
        doc.processBalanceUnit = parsed.processBalanceUnit || parsed.finishedOutputUnit || parsed.unit || 'kg';
      }
      if (typeof parsed.dispatchedCount === 'number' && !Number.isNaN(parsed.dispatchedCount)) {
        doc.dispatchedCount = parsed.dispatchedCount;
        doc.dispatchedCountUnit = parsed.dispatchedCountUnit || 'pcs';
      }
      if (typeof parsed.inspectedCount === 'number' && !Number.isNaN(parsed.inspectedCount)) {
        doc.inspectedCount = parsed.inspectedCount;
        doc.qcCountUnit = parsed.qcCountUnit || 'pcs';
      }
      if (typeof parsed.acceptedCount === 'number' && !Number.isNaN(parsed.acceptedCount)) {
        doc.acceptedCount = parsed.acceptedCount;
        doc.qcCountUnit = parsed.qcCountUnit || 'pcs';
      }
      if (typeof parsed.heldCount === 'number' && !Number.isNaN(parsed.heldCount)) {
        doc.heldCount = parsed.heldCount;
        doc.qcCountUnit = parsed.qcCountUnit || 'pcs';
      }
      if (typeof parsed.inspectedWeight === 'number' && !Number.isNaN(parsed.inspectedWeight)) {
        doc.inspectedWeight = parsed.inspectedWeight;
        doc.qcWeightUnit = parsed.qcWeightUnit || 'kg';
      }
      if (typeof parsed.acceptedWeight === 'number' && !Number.isNaN(parsed.acceptedWeight)) {
        doc.acceptedWeight = parsed.acceptedWeight;
        doc.qcWeightUnit = parsed.qcWeightUnit || 'kg';
      }
      if (typeof parsed.heldWeight === 'number' && !Number.isNaN(parsed.heldWeight)) {
        doc.heldWeight = parsed.heldWeight;
        doc.qcWeightUnit = parsed.qcWeightUnit || 'kg';
      }
      if (typeof parsed.qcWeightIsNominal === 'boolean') {
        doc.qcWeightIsNominal = parsed.qcWeightIsNominal;
      }
      if (parsed.qcDispositionNote) {
        doc.qcDispositionNote = sanitizeText(parsed.qcDispositionNote, 180);
      }
      if (typeof parsed.totalValue === 'number' && !Number.isNaN(parsed.totalValue)) doc.totalValue = parsed.totalValue;
      if (parsed.remarks) doc.remarks = parsed.remarks;

      const mappedFields: ExtractedField[] = (parsed.fields || []).map((f, idx) => ({
        id: `f-${doc.id}-${idx + 1}-${crypto.randomBytes(2).toString('hex')}`,
        key: sanitizeText(f.key, 60) || `field_${idx + 1}`,
        label: sanitizeText(f.label, 80) || `Field ${idx + 1}`,
        originalValue: sanitizeText(f.value, 300),
        sourceDocumentId: doc.id,
        sourceSnippet: f.sourceSnippet ? sanitizeText(f.sourceSnippet, 200) : undefined,
        confidence: f.confidence || 'medium',
        extractionNote: f.extractionNote ? sanitizeText(f.extractionNote, 240) : undefined,
        // Never auto-verify AI extracted values!
        verificationStatus: f.confidence === 'uncertain' || f.confidence === 'missing' ? 'needs_review' : 'ai_extracted',
        updatedAt: now,
      }));

      doc.fields = mappedFields;
      // Validate semantic production/dispatch/QC quantities deterministically (flag ambiguity for human review)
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
          }
          if (doc.finishedOutputQuantity === undefined && resolved.finishedOutputQuantity !== null) {
            doc.finishedOutputQuantity = resolved.finishedOutputQuantity;
            doc.finishedOutputUnit = resolved.finishedOutputUnit;
          }
          if (doc.finishedOutputCount === undefined && resolved.finishedOutputCount !== null) {
            doc.finishedOutputCount = resolved.finishedOutputCount;
            doc.finishedOutputCountUnit = resolved.finishedOutputCountUnit;
          }
          if (doc.nominalUnitWeight === undefined && resolved.nominalUnitWeight !== null) {
            doc.nominalUnitWeight = resolved.nominalUnitWeight;
          }
          if (doc.processBalanceQuantity === undefined && resolved.processBalanceQuantity !== null) {
            doc.processBalanceQuantity = resolved.processBalanceQuantity;
            doc.processBalanceUnit = resolved.processBalanceUnit;
          }
          doc.quantityMappingNeedsReview = resolved.quantityMappingNeedsReview;
          doc.quantityMappingNote = resolved.quantityMappingNote;
          // Keep doc.quantity aligned with finished output when known (never silently overwrite with input)
          if (resolved.finishedOutputQuantity !== null) {
            doc.quantity = resolved.finishedOutputQuantity;
            doc.unit = resolved.finishedOutputUnit;
          }
        } else if (doc.category === 'delivery_challan' && doc.dispatchedCount === undefined && resolved.dispatchedCount !== null) {
          doc.dispatchedCount = resolved.dispatchedCount;
          doc.dispatchedCountUnit = resolved.dispatchedCountUnit;
        } else if (doc.category === 'quality_inspection_report') {
          if (doc.inspectedCount === undefined && resolved.inspectedCount !== null) {
            doc.inspectedCount = resolved.inspectedCount;
            doc.qcCountUnit = resolved.qcCountUnit;
          }
          if (doc.acceptedCount === undefined && resolved.acceptedCount !== null) {
            doc.acceptedCount = resolved.acceptedCount;
            doc.qcCountUnit = resolved.qcCountUnit;
          }
          if (doc.heldCount === undefined && resolved.heldCount !== null) {
            doc.heldCount = resolved.heldCount;
            doc.qcCountUnit = resolved.qcCountUnit;
          }
          if (doc.inspectedWeight === undefined && resolved.inspectedWeight !== null) {
            doc.inspectedWeight = resolved.inspectedWeight;
            doc.qcWeightUnit = resolved.qcWeightUnit;
          }
          if (doc.acceptedWeight === undefined && resolved.acceptedWeight !== null) {
            doc.acceptedWeight = resolved.acceptedWeight;
            doc.qcWeightUnit = resolved.qcWeightUnit;
          }
          if (doc.heldWeight === undefined && resolved.heldWeight !== null) {
            doc.heldWeight = resolved.heldWeight;
            doc.qcWeightUnit = resolved.qcWeightUnit;
          }
          if (doc.qcWeightIsNominal === undefined && resolved.qcWeightIsNominal) {
            doc.qcWeightIsNominal = true;
          }
          // Align scalar quantity on QC reports with presented weight (never accepted weight)
          if (resolved.inspectedWeight !== null) {
            doc.quantity = resolved.inspectedWeight;
            doc.unit = resolved.qcWeightUnit || 'kg';
          }
          if (!doc.qcDispositionNote && resolved.qcDispositionNote) {
            doc.qcDispositionNote = resolved.qcDispositionNote;
          }
        }
      }

      doc.aiProcessed = true;
      doc.extractionError = undefined;
      doc.processingStatus =
        doc.quantityMappingNeedsReview || mappedFields.some((f) => f.verificationStatus === 'needs_review')
          ? 'needs_review'
          : 'extracted';

      appendAuditEvent(state, {
        actor: 'LotLink AI (Gemini)',
        action: 'Document Extracted',
        entityType: 'document',
        entityId: doc.id,
        summary: `Extracted ${mappedFields.length} structured fields from ${doc.fileName}. Awaiting human review.`,
      });
      saveWorkspace(state);
      res.json({ document: doc, workspace: state });
    } catch (err) {
      const classified = classifyGeminiError(err);
      doc.extractionError = classified.message;
      doc.processingStatus = 'error';
      saveWorkspace(state);
      res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });

  // Controlled scoped reconciliation for live upload sessions (supports supplementary evidence re-reconciliation)
  app.post('/api/reconciliation/run', async (req, res) => {
    const state = loadWorkspace();
    const { batchId, uploadSessionId, includeAiExplanation, includeCompletedInSession } = req.body ?? {};
    const targetBatch = state.batches.find((b) => b.id === batchId);
    if (!targetBatch) {
      res.status(404).json({ error: 'Selected batch not found.' });
      return;
    }

    const requestedSessionId =
      typeof uploadSessionId === 'string' && uploadSessionId.trim() ? uploadSessionId.trim() : undefined;

    // Determine session scope: when reconciling a specific session (e.g. after adding supplementary QC evidence),
    // include ALL non-demo live documents in that exact session (both previously reconciled and pending supplementary docs).
    const allLiveInBatch = state.documents.filter((d) => {
      if (isDemoDocument(d)) return false;
      return d.batchId === targetBatch.id || targetBatch.documentIds.includes(d.id);
    });

    const pendingInScope = allLiveInBatch.filter((d) => {
      if (!isPendingReconciliation(d)) return false;
      if (requestedSessionId) return d.uploadSessionId === requestedSessionId;
      return true;
    });

    const sessionId =
      requestedSessionId ||
      pendingInScope[0]?.uploadSessionId ||
      allLiveInBatch[0]?.uploadSessionId ||
      getOrCreateActiveUploadSession(state, targetBatch.id);

    const includeCompleted = includeCompletedInSession !== false;
    const eligibleDocs = includeCompleted
      ? allLiveInBatch.filter((d) => d.uploadSessionId === sessionId)
      : pendingInScope;

    if (eligibleDocs.length === 0) {
      res.json({
        skipped: true,
        reason: 'No newly uploaded documents are awaiting reconciliation for this batch.',
        workspace: state,
      });
      return;
    }

    const liveChain = computeBatchQuantityChain(targetBatch, eligibleDocs, 'live');
    const fingerprint = computeScopeFingerprint(targetBatch.id, eligibleDocs);
    const existingActiveRun = (state.reconciliationRuns || []).find(
      (r) =>
        !r.isSuperseded &&
        r.batchId === targetBatch.id &&
        r.uploadSessionId === sessionId &&
        r.fingerprint === fingerprint &&
        r.logicVersion === RECONCILIATION_LOGIC_VERSION
    );

    // Check if any unverified live relationship in this session has stale quantity deltas (e.g. old 95 -> 88 kg or pre-v3 QC semantics)
    const prodStage = liveChain.find((s) => s.stage === 'Production Register');
    const qcStage = liveChain.find((s) => s.stage === 'Quality Inspection');
    const deliveryStage = liveChain.find((s) => s.stage === 'Delivery Challan');
    const hasStaleRelationship = state.relationships.some((r) => {
      if (r.batchId !== targetBatch.id || r.scope !== 'live' || r.status === 'verified_by_user') return false;
      if (r.uploadSessionId && r.uploadSessionId !== sessionId) return false;
      if (r.kind === 'production_to_delivery' && prodStage?.finishedOutputQuantity !== null && prodStage?.finishedOutputQuantity !== undefined) {
        if (r.quantityDelta && r.quantityDelta.fromValue !== prodStage.finishedOutputQuantity) return true;
        if (/\b95\s*kg\s*(?:→|->|to)\s*88\s*kg|\b7\s*kg\b/i.test(r.rationale) && prodStage.finishedOutputQuantity === 90) return true;
        if (deliveryStage?.explainedByQcHeld && !/qc|rework|held/i.test(r.rationale)) return true;
      }
      if (r.kind === 'production_to_quality' && qcStage?.inspectedWeight !== null && qcStage?.inspectedWeight !== undefined && !r.quantityDelta) {
        return true;
      }
      if (r.kind === 'quality_to_delivery' && qcStage?.acceptedWeight !== null && qcStage?.acceptedWeight !== undefined) {
        if (!r.quantityDelta) return true;
        if (r.quantityDelta.fromValue !== qcStage.acceptedWeight) return true;
      }
      return false;
    });

    if (existingActiveRun && pendingInScope.length === 0 && !hasStaleRelationship) {
      res.json({
        skippedDuplicate: true,
        run: existingActiveRun,
        findings: state.findings.filter((f) => f.reconciliationRunId === existingActiveRun.id),
        workspace: state,
      });
      return;
    }

    const startedAt = new Date().toISOString();
    const runId = `REC-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const supplementaryDocumentIds = eligibleDocs
      .filter((d) => d.isSupplementary || isPendingReconciliation(d))
      .map((d) => d.id);

    // 1. Deterministic cross-document checks strictly within the live session (+ read-only duplicate check)
    const runFindings = runScopedLiveReconciliation(state, targetBatch, eligibleDocs, runId, sessionId);
    const hasDiscrepancies = runFindings.length > 0;

    // 2. Build fresh canonical relationships strictly from current run's structured values (never reuse stale descriptions!)
    const canonicalRelationships = buildCanonicalChainRelationships(
      targetBatch,
      eligibleDocs,
      liveChain,
      runId,
      sessionId
    );
    const canonicalPairKey = (a?: string, b?: string) => [a || '', b || ''].sort().join('::');
    const canonicalPairSet = new Set(
      canonicalRelationships.map((r) => canonicalPairKey(r.sourceDocumentId, r.targetDocumentId))
    );

    let addedRelationships = 0;
    let refreshedRelationships = 0;
    for (const cRel of canonicalRelationships) {
      const existing = state.relationships.find(
        (r) =>
          r.batchId === targetBatch.id &&
          r.scope === 'live' &&
          canonicalPairKey(r.sourceDocumentId, r.targetDocumentId) ===
            canonicalPairKey(cRel.sourceDocumentId, cRel.targetDocumentId)
      );
      if (existing) {
        if (existing.status === 'verified_by_user') {
          // Preserve human verification decisions and audit linkage intact
          continue;
        }
        // Replace stale title/rationale/deltas with canonical structured output from current run
        existing.kind = cRel.kind;
        existing.title = cRel.title;
        existing.rationale = cRel.rationale;
        existing.origin = cRel.origin;
        existing.uploadSessionId = sessionId;
        existing.reconciliationRunId = runId;
        existing.status = cRel.status;
        existing.quantityDelta = cRel.quantityDelta;
        existing.pieceCountDelta = cRel.pieceCountDelta;
        refreshedRelationships++;
      } else {
        state.relationships.push(cRel);
        addedRelationships++;
      }
    }

    // 3. Optional Gemini AI explanation & extra non-canonical semantic link suggestions strictly over the session docs
    let aiExplanation: string | undefined;
    let aiReviewQuestions: string[] | undefined;
    let aiModel: string | undefined;
    let aiStatusNote: string | undefined;

    if (includeAiExplanation !== false) {
      if (!isGeminiConfigured()) {
        aiStatusNote = 'Gemini API key not configured; deterministic validation completed without AI explanation.';
      } else {
        try {
          const ai = getGeminiClient();
          const promptPayload = {
            batch: {
              code: targetBatch.batchCode,
              finishedProduct: targetBatch.productName,
              rawMaterial: targetBatch.rawMaterial,
            },
            uploadSessionId: sessionId,
            documents: eligibleDocs.map((d) => ({
              id: d.id,
              fileName: d.fileName,
              category: d.category,
              number: d.documentNumber,
              date: d.documentDate,
              party: d.partyName,
              po: d.poNumber,
              material: d.materialDescription,
              quantity: d.quantity,
              unit: d.unit,
              inputQuantity: d.inputQuantity,
              inputUnit: d.inputUnit,
              finishedOutputQuantity: d.finishedOutputQuantity,
              finishedOutputUnit: d.finishedOutputUnit,
              finishedOutputCount: d.finishedOutputCount,
              finishedOutputCountUnit: d.finishedOutputCountUnit,
              nominalUnitWeight: d.nominalUnitWeight,
              processBalanceQuantity: d.processBalanceQuantity,
              processBalanceUnit: d.processBalanceUnit,
              dispatchedCount: d.dispatchedCount,
              dispatchedCountUnit: d.dispatchedCountUnit,
              inspectedCount: d.inspectedCount,
              acceptedCount: d.acceptedCount,
              heldCount: d.heldCount,
              qcCountUnit: d.qcCountUnit,
              inspectedWeight: d.inspectedWeight,
              acceptedWeight: d.acceptedWeight,
              heldWeight: d.heldWeight,
              qcWeightUnit: d.qcWeightUnit,
              qcWeightIsNominal: d.qcWeightIsNominal,
              qcDispositionNote: d.qcDispositionNote,
              isSupplementary: d.isSupplementary,
              quantityMappingNeedsReview: d.quantityMappingNeedsReview,
              remarks: d.remarks,
            })),
            deterministicFindings: runFindings.map((f) => ({
              type: f.type,
              severity: f.severity,
              title: f.title,
              description: f.description,
              metric: f.metricLabel,
            })),
            quantityChain: liveChain,
            canonicalRelationships: canonicalRelationships.map((r) => ({
              title: r.title,
              rationale: r.rationale,
              quantityDelta: r.quantityDelta,
              pieceCountDelta: r.pieceCountDelta,
            })),
          };

          const interaction = await ai.interactions.create({
            model: 'gemini-helium',
            system_instruction:
              'You are an evidence reconciliation assistant for manufacturing MSMEs. Explain ONLY the supplied uploaded session documents, deterministic findings, and canonicalRelationships in plain, neutral language. Explicitly distinguish raw material (batch.rawMaterial) from finished product (batch.finishedProduct). Strictly follow the supplied quantityChain and exact comparison endpoints: (1) Job-Work material issued vs Production Register inputQuantity; (2) Production Register finishedOutputQuantity & piece count vs Quality Inspection PRESENTED quantity & weight (never substitute accepted quantity/weight for presented quantity/weight); (3) Quality Inspection ACCEPTED quantity & weight vs Delivery Challan dispatched quantity & weight; (4) Production Register finishedOutputQuantity & piece count vs Delivery Challan dispatched quantity & weight (NEVER mislabel Production -> Delivery as QC -> Delivery). Keep QC presented, accepted, and held quantities (and nominal weights) separate. When a Production -> Delivery difference is explained by QC-held units (e.g. dimensional rework), describe it neutrally as explained by QC disposition — NEVER classify it as unexplained loss, scrap, or defect. Never mention or invent external/historical records.',
            input: `Provide neutral explanations and suggested links strictly for this uploaded batch session:\n${JSON.stringify(promptPayload, null, 2)}`,
            store: false,
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: {
                type: 'object',
                properties: {
                  overallExplanation: { type: 'string' },
                  suggestedLinks: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        sourceDocumentId: { type: 'string' },
                        targetDocumentId: { type: 'string' },
                        title: { type: 'string' },
                        rationale: { type: 'string' },
                      },
                      required: ['sourceDocumentId', 'targetDocumentId', 'title', 'rationale'],
                    },
                  },
                  reviewQuestions: {
                    type: 'array',
                    items: { type: 'string' },
                  },
                },
                required: ['overallExplanation', 'suggestedLinks', 'reviewQuestions'],
              },
            },
          });

          const parsed = JSON.parse(interaction.output_text?.trim() || '{}') as {
            overallExplanation?: string;
            suggestedLinks?: Array<{
              sourceDocumentId: string;
              targetDocumentId: string;
              title: string;
              rationale: string;
            }>;
            reviewQuestions?: string[];
          };
          aiExplanation = parsed.overallExplanation ? sanitizeText(parsed.overallExplanation, 1500) : undefined;
          aiReviewQuestions = Array.isArray(parsed.reviewQuestions)
            ? parsed.reviewQuestions.slice(0, 6).map((q) => sanitizeText(q, 240)).filter(Boolean)
            : undefined;
          aiModel = 'Gemini Helium';

          const eligibleIds = new Set(eligibleDocs.map((d) => d.id));
          for (const link of parsed.suggestedLinks || []) {
            if (!eligibleIds.has(link.sourceDocumentId) || !eligibleIds.has(link.targetDocumentId)) continue;
            if (link.sourceDocumentId === link.targetDocumentId) continue;
            const pairKey = canonicalPairKey(link.sourceDocumentId, link.targetDocumentId);
            // Never overwrite or duplicate canonical deterministic chain links with freeform AI prose
            if (canonicalPairSet.has(pairKey)) continue;
            const exists = state.relationships.find(
              (r) =>
                r.batchId === targetBatch.id &&
                r.scope === 'live' &&
                canonicalPairKey(r.sourceDocumentId, r.targetDocumentId) === pairKey
            );
            if (!exists) {
              state.relationships.push({
                id: generateId('rel'),
                batchId: targetBatch.id,
                sourceDocumentId: link.sourceDocumentId,
                targetDocumentId: link.targetDocumentId,
                kind: 'semantic_match',
                title: sanitizeText(link.title, 120),
                rationale: sanitizeText(link.rationale, 350),
                origin: 'ai',
                scope: 'live',
                uploadSessionId: sessionId,
                reconciliationRunId: runId,
                // Never auto-verified!
                status: 'ai_suggested',
              });
              addedRelationships++;
            } else if (exists.status !== 'verified_by_user' && exists.origin === 'ai') {
              exists.title = sanitizeText(link.title, 120);
              exists.rationale = sanitizeText(link.rationale, 350);
              exists.reconciliationRunId = runId;
              exists.uploadSessionId = sessionId;
              refreshedRelationships++;
            }
          }
        } catch (err) {
          const classified = classifyGeminiError(err);
          aiStatusNote = `Deterministic checks completed. AI explanation unavailable: ${classified.message}`;
        }
      }
    }

    const completedAt = new Date().toISOString();
    const runStatus: ReconciliationRun['status'] = hasDiscrepancies
      ? 'completed_discrepancies_detected'
      : 'completed_no_discrepancies';

    // Persist new live findings without duplicating existing finding IDs
    const existingFindingIds = new Set(state.findings.map((f) => f.id));
    for (const f of runFindings) {
      if (!existingFindingIds.has(f.id)) {
        state.findings.push(f);
      }
    }

    // Update reconciliation status on eligible docs while strictly PRESERVING humanReviewStatus and verified_by_user!
    for (const doc of eligibleDocs) {
      if (doc.humanReviewStatus === 'verified_by_user' && doc.reconciliationStatus === 'verified_by_user') {
        doc.reconciliationRunId = runId;
        doc.reconciliationCompletedAt = completedAt;
        continue;
      }
      doc.reconciliationStatus = runStatus;
      doc.reconciliationRunId = runId;
      doc.reconciliationCompletedAt = completedAt;
      if (!doc.humanReviewStatus) {
        doc.humanReviewStatus = 'pending';
      }
    }

    const run: ReconciliationRun = {
      id: runId,
      batchId: targetBatch.id,
      batchCode: targetBatch.batchCode,
      uploadSessionId: sessionId,
      documentIds: eligibleDocs.map((d) => d.id),
      startedAt,
      completedAt,
      status: runStatus,
      discrepancyCount: runFindings.length,
      hasDiscrepancies,
      aiExplanation,
      aiReviewQuestions,
      aiModel,
      aiStatusNote,
      fingerprint,
      triggeredBy: state.business.ownerName,
      logicVersion: RECONCILIATION_LOGIC_VERSION,
      supplementaryDocumentIds: supplementaryDocumentIds.length > 0 ? supplementaryDocumentIds : undefined,
    };

    if (!Array.isArray(state.reconciliationRuns)) state.reconciliationRuns = [];
    // Preserve prior runs as historical evidence; mark any prior overlapping non-superseded run for this batch/session as superseded
    const runDocSet = new Set(run.documentIds);
    for (const prevRun of state.reconciliationRuns) {
      if (
        !prevRun.isSuperseded &&
        prevRun.batchId === targetBatch.id &&
        (prevRun.uploadSessionId === sessionId || prevRun.documentIds.some((id) => runDocSet.has(id)))
      ) {
        prevRun.isSuperseded = true;
        prevRun.supersededByRunId = runId;
      }
    }
    state.reconciliationRuns.unshift(run);

    // Clear active upload session for this batch so future unrelated uploads start a fresh session
    clearActiveUploadSession(state, targetBatch.id);

    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: supplementaryDocumentIds.length > 0 ? 'Supplementary Reconciliation Completed' : 'Scoped Reconciliation Completed',
      entityType: 'batch',
      entityId: targetBatch.id,
      summary: `Reconciled ${eligibleDocs.length} document${eligibleDocs.length === 1 ? '' : 's'} in ${targetBatch.batchCode} (run ${runId}, session ${sessionId}): ${runFindings.length} finding${runFindings.length === 1 ? '' : 's'}, ${refreshedRelationships} link${refreshedRelationships === 1 ? '' : 's'} refreshed, ${addedRelationships} added. Human verification decisions preserved.`,
    });

    saveWorkspace(state);
    res.json({
      run,
      findings: runFindings,
      addedRelationships,
      refreshedRelationships,
      workspace: state,
    });
  });

  // Historical / Demo evidence reconciliation analysis with Gemini (kept isolated from pending live uploads)
  app.post('/api/ai/reconcile', async (req, res) => {
    const state = loadWorkspace();
    const { batchId } = req.body ?? {};
    const targetBatch = state.batches.find((b) => b.id === batchId) || state.batches[0];
    if (!targetBatch) {
      res.status(404).json({ error: 'No batch available to reconcile.' });
      return;
    }

    if (!isGeminiConfigured()) {
      const classified = classifyGeminiError(new Error('GEMINI_API_KEY_NOT_CONFIGURED'));
      res.status(classified.status).json({ error: classified.message, code: classified.code });
      return;
    }

    try {
      const ai = getGeminiClient();
      const batchDocs = state.documents.filter(
        (d) =>
          isDemoDocument(d) &&
          (targetBatch.documentIds.includes(d.id) || d.batchId === targetBatch.id)
      );
      const unassignedDocs = state.documents.filter((d) => isDemoDocument(d) && !d.batchId);
      const chain = computeBatchQuantityChain(targetBatch, state.documents, 'demo');

      const promptPayload = {
        batch: {
          code: targetBatch.batchCode,
          product: targetBatch.productName,
          rawMaterial: targetBatch.rawMaterial,
          supplier: targetBatch.supplierName,
          buyer: targetBatch.buyerName,
        },
        linkedDocuments: batchDocs.map((d) => ({
          id: d.id,
          fileName: d.fileName,
          category: d.category,
          number: d.documentNumber,
          date: d.documentDate,
          party: d.partyName,
          po: d.poNumber,
          material: d.materialDescription,
          quantity: d.quantity,
          unit: d.unit,
          inputQuantity: d.inputQuantity,
          inputUnit: d.inputUnit,
          finishedOutputQuantity: d.finishedOutputQuantity,
          finishedOutputUnit: d.finishedOutputUnit,
          finishedOutputCount: d.finishedOutputCount,
          finishedOutputCountUnit: d.finishedOutputCountUnit,
          nominalUnitWeight: d.nominalUnitWeight,
          processBalanceQuantity: d.processBalanceQuantity,
          processBalanceUnit: d.processBalanceUnit,
          dispatchedCount: d.dispatchedCount,
          dispatchedCountUnit: d.dispatchedCountUnit,
          inspectedCount: d.inspectedCount,
          acceptedCount: d.acceptedCount,
          heldCount: d.heldCount,
          qcCountUnit: d.qcCountUnit,
          inspectedWeight: d.inspectedWeight,
          acceptedWeight: d.acceptedWeight,
          heldWeight: d.heldWeight,
          qcWeightUnit: d.qcWeightUnit,
          qcWeightIsNominal: d.qcWeightIsNominal,
          qcDispositionNote: d.qcDispositionNote,
          quantityMappingNeedsReview: d.quantityMappingNeedsReview,
          remarks: d.remarks,
        })),
        unassignedDocuments: unassignedDocs.map((d) => ({
          id: d.id,
          fileName: d.fileName,
          category: d.category,
          number: d.documentNumber,
          date: d.documentDate,
          party: d.partyName,
          material: d.materialDescription,
          quantity: d.quantity,
          unit: d.unit,
        })),
        deterministicQuantityChain: chain,
      };

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'You are an evidence reconciliation assistant for manufacturing MSMEs. Suggest semantic links between documents and give neutral, plain-language explanations of quantity or date differences. Strictly follow deterministicQuantityChain: (1) Job-Work Slip material issued vs Production Register inputQuantity; (2) Production Register finished output vs QC presented (never substitute accepted for presented); (3) QC accepted vs Delivery Challan; (4) Production Register finished output vs Delivery Challan (never mislabel as QC -> Delivery). When a difference is explained by QC-held units for rework, state that neutrally. CRITICAL: Never accuse the business of fraud, wastage, unexplained loss, scrap, or defect—ask for human confirmation. Never fabricate missing documents.',
        input: `Analyze this batch record set and return structured JSON with neutral explanations and any suggested new links:\n${JSON.stringify(promptPayload, null, 2)}`,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              overallExplanation: { type: 'string' },
              suggestedLinks: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    sourceDocumentId: { type: 'string' },
                    targetDocumentId: { type: 'string' },
                    title: { type: 'string' },
                    rationale: { type: 'string' },
                  },
                  required: ['sourceDocumentId', 'targetDocumentId', 'title', 'rationale'],
                },
              },
              reviewQuestions: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['overallExplanation', 'suggestedLinks', 'reviewQuestions'],
          },
        },
      });

      const result = JSON.parse(interaction.output_text?.trim() || '{}') as {
        overallExplanation: string;
        suggestedLinks: Array<{
          sourceDocumentId: string;
          targetDocumentId: string;
          title: string;
          rationale: string;
        }>;
        reviewQuestions: string[];
      };

      let addedCount = 0;
      const validDocIds = new Set(state.documents.map((d) => d.id));
      for (const link of result.suggestedLinks || []) {
        if (!validDocIds.has(link.sourceDocumentId) || !validDocIds.has(link.targetDocumentId)) continue;
        if (link.sourceDocumentId === link.targetDocumentId) continue;
        const exists = state.relationships.some(
          (r) =>
            r.batchId === targetBatch.id &&
            ((r.sourceDocumentId === link.sourceDocumentId && r.targetDocumentId === link.targetDocumentId) ||
              (r.sourceDocumentId === link.targetDocumentId && r.targetDocumentId === link.sourceDocumentId))
        );
        if (!exists) {
          state.relationships.push({
            id: generateId('rel'),
            batchId: targetBatch.id,
            sourceDocumentId: link.sourceDocumentId,
            targetDocumentId: link.targetDocumentId,
            kind: 'semantic_match',
            title: sanitizeText(link.title, 120),
            rationale: sanitizeText(link.rationale, 350),
            origin: 'ai',
            scope: 'demo',
            status: 'ai_suggested',
          });
          addedCount++;
        }
      }

      appendAuditEvent(state, {
        actor: 'LotLink AI (Gemini)',
        action: 'Reconciliation Analysed',
        entityType: 'batch',
        entityId: targetBatch.id,
        summary: `Analysed ${targetBatch.batchCode} (${addedCount} new AI-suggested link${addedCount === 1 ? '' : 's'}). Human review required.`,
      });
      saveWorkspace(state);

      res.json({
        analysis: result,
        addedRelationships: addedCount,
        workspace: state,
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });

  // Explicit human confirmation / flag / dismiss on a relationship
  app.post('/api/relationships/:id/decision', (req, res) => {
    const state = loadWorkspace();
    const rel = state.relationships.find((r) => r.id === req.params.id);
    if (!rel) {
      res.status(404).json({ error: 'Relationship not found.' });
      return;
    }
    const { decision, note } = req.body ?? {};
    const now = new Date().toISOString();

    if (decision === 'verify') {
      rel.status = 'verified_by_user';
    } else if (decision === 'flag') {
      rel.status = 'inconsistent_info';
    } else if (decision === 'pending') {
      rel.status = 'pending_review';
    } else if (decision === 'dismiss') {
      rel.status = 'dismissed';
    } else {
      res.status(400).json({ error: 'Invalid decision. Use verify, flag, pending, or dismiss.' });
      return;
    }
    rel.reviewedBy = state.business.ownerName;
    rel.reviewedAt = now;
    if (typeof note === 'string') {
      rel.reviewerNote = sanitizeText(note, 300);
    }

    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action:
        decision === 'verify'
          ? 'Relationship Verified'
          : decision === 'flag'
            ? 'Relationship Flagged'
            : decision === 'dismiss'
              ? 'Relationship Dismissed'
              : 'Relationship Reopened',
      entityType: 'relationship',
      entityId: rel.id,
      summary: `${decision.toUpperCase()} link "${rel.title}".${rel.reviewerNote ? ` Note: ${rel.reviewerNote}` : ''}`,
    });
    saveWorkspace(state);
    res.json({ relationship: rel, workspace: state });
  });

  // Create batch
  app.post('/api/batches', (req, res) => {
    const state = loadWorkspace();
    const body = req.body ?? {};
    const batchCode = sanitizeText(body.batchCode, 60);
    const productName = sanitizeText(body.productName, 140);
    const rawMaterial = sanitizeText(body.rawMaterial, 140);
    const supplierName = sanitizeText(body.supplierName, 140);

    if (!batchCode || !productName || !rawMaterial) {
      res.status(400).json({ error: 'Batch code, product name, and raw material are required.' });
      return;
    }
    if (state.batches.some((b) => b.batchCode.toLowerCase() === batchCode.toLowerCase())) {
      res.status(400).json({ error: `Batch code ${batchCode} already exists.` });
      return;
    }

    const batch = {
      id: generateId('batch'),
      batchCode,
      productName,
      productCode: sanitizeText(body.productCode, 60) || batchCode,
      rawMaterial,
      materialGrade: sanitizeText(body.materialGrade, 80) || 'Standard Grade',
      supplierId: sanitizeText(body.supplierId, 60) || 'custom',
      supplierName: supplierName || 'Unassigned supplier',
      buyerName: sanitizeText(body.buyerName, 140) || undefined,
      currentStage: (body.currentStage as 'Raw Material Received') || 'Raw Material Received',
      startDate: sanitizeText(body.startDate, 20) || new Date().toISOString().slice(0, 10),
      targetDispatchDate: sanitizeText(body.targetDispatchDate, 20) || undefined,
      documentIds: Array.isArray(body.documentIds)
        ? body.documentIds.filter((x: unknown): x is string => typeof x === 'string')
        : [],
      isDemo: false,
      notes: sanitizeText(body.notes, 300) || undefined,
    };

    for (const docId of batch.documentIds) {
      const doc = state.documents.find((d) => d.id === docId);
      if (doc) doc.batchId = batch.id;
    }

    state.batches.unshift(batch);
    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: 'Batch Created',
      entityType: 'batch',
      entityId: batch.id,
      summary: `Created production batch ${batch.batchCode} (${batch.productName}).`,
    });
    saveWorkspace(state);
    res.status(201).json({ batch, workspace: state });
  });

  // Attach/detach document from batch
  app.post('/api/batches/:id/attach-document', (req, res) => {
    const state = loadWorkspace();
    const batch = state.batches.find((b) => b.id === req.params.id);
    if (!batch) {
      res.status(404).json({ error: 'Batch not found.' });
      return;
    }
    const { documentId, attach } = req.body ?? {};
    const doc = state.documents.find((d) => d.id === documentId);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (attach === false) {
      batch.documentIds = batch.documentIds.filter((id) => id !== doc.id);
      if (doc.batchId === batch.id) doc.batchId = undefined;
    } else {
      if (!batch.documentIds.includes(doc.id)) batch.documentIds.push(doc.id);
      doc.batchId = batch.id;
      if (!isDemoDocument(doc) && isPendingReconciliation(doc)) {
        doc.uploadSessionId = getOrCreateActiveUploadSession(state, batch.id);
      }
    }
    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: attach === false ? 'Document Unlinked' : 'Document Linked',
      entityType: 'batch',
      entityId: batch.id,
      summary: `${attach === false ? 'Unlinked' : 'Linked'} ${doc.fileName} ${attach === false ? 'from' : 'to'} ${batch.batchCode}.`,
    });
    saveWorkspace(state);
    res.json({ batch, workspace: state });
  });

  // Generate AI Evidence Report Summary
  app.post('/api/ai/report-summary', async (req, res) => {
    const state = loadWorkspace();
    const { batchId } = req.body ?? {};
    const batch = state.batches.find((b) => b.id === batchId);
    if (!batch) {
      res.status(404).json({ error: 'Batch not found.' });
      return;
    }

    if (!isGeminiConfigured()) {
      const classified = classifyGeminiError(new Error('GEMINI_API_KEY_NOT_CONFIGURED'));
      res.status(classified.status).json({ error: classified.message, code: classified.code });
      return;
    }

    try {
      const ai = getGeminiClient();
      const allBatchDocs = state.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
      const completedLiveDocs = allBatchDocs.filter((d) => !isDemoDocument(d) && isReconciliationCompleted(d));
      const reportScope: 'live' | 'demo' = completedLiveDocs.length > 0 ? 'live' : 'demo';
      const batchDocs =
        reportScope === 'live'
          ? completedLiveDocs
          : allBatchDocs.filter((d) => isDemoDocument(d));
      const latestActiveLiveRun =
        reportScope === 'live'
          ? (state.reconciliationRuns || []).find((r) => r.batchId === batch.id && !r.isSuperseded)
          : undefined;
      const batchRels = state.relationships.filter(
        (r) => r.batchId === batch.id && r.status !== 'dismissed' && (r.scope || 'demo') === reportScope
      );
      const batchFindings = state.findings.filter((f) => {
        if (f.batchId !== batch.id || (f.scope || 'demo') !== reportScope) return false;
        if (reportScope === 'live' && latestActiveLiveRun && f.reconciliationRunId) {
          return f.reconciliationRunId === latestActiveLiveRun.id;
        }
        return true;
      });
      const chain = computeBatchQuantityChain(batch, batchDocs, reportScope);

      const context = {
        business: state.business.businessName,
        location: state.business.location,
        batchCode: batch.batchCode,
        product: batch.productName,
        material: `${batch.rawMaterial} (${batch.materialGrade})`,
        supplier: batch.supplierName,
        buyer: batch.buyerName,
        currentStage: batch.currentStage,
        evidenceScope: reportScope,
        documents: batchDocs.map((d) => ({
          id: d.id,
          category: d.category,
          number: d.documentNumber,
          date: d.documentDate,
          quantity: d.quantity,
          unit: d.unit,
          inputQuantity: d.inputQuantity,
          inputUnit: d.inputUnit,
          finishedOutputQuantity: d.finishedOutputQuantity,
          finishedOutputUnit: d.finishedOutputUnit,
          finishedOutputCount: d.finishedOutputCount,
          finishedOutputCountUnit: d.finishedOutputCountUnit,
          nominalUnitWeight: d.nominalUnitWeight,
          processBalanceQuantity: d.processBalanceQuantity,
          processBalanceUnit: d.processBalanceUnit,
          dispatchedCount: d.dispatchedCount,
          dispatchedCountUnit: d.dispatchedCountUnit,
          inspectedCount: d.inspectedCount,
          acceptedCount: d.acceptedCount,
          heldCount: d.heldCount,
          qcCountUnit: d.qcCountUnit,
          inspectedWeight: d.inspectedWeight,
          acceptedWeight: d.acceptedWeight,
          heldWeight: d.heldWeight,
          qcWeightUnit: d.qcWeightUnit,
          qcWeightIsNominal: d.qcWeightIsNominal,
          qcDispositionNote: d.qcDispositionNote,
          status: d.processingStatus,
        })),
        relationships: batchRels.map((r) => ({
          title: r.title,
          status: r.status,
          delta: r.quantityDelta,
          pieceCountDelta: r.pieceCountDelta,
        })),
        quantityChain: chain,
        openFindings: batchFindings.map((f) => ({ type: f.type, severity: f.severity, title: f.title, metric: f.metricLabel })),
      };

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'Write a crisp, factual executive evidence summary (3-4 short paragraphs max, plain professional language, no markdown headings, use plain ASCII wording such as "to" instead of Unicode arrows) for a manufacturing batch report. Use ONLY the supplied facts and strictly follow quantityChain: (1) Job-Work Slip material issued vs Production Register inputQuantity; (2) Production Register finishedOutputQuantity and pieceCount vs Quality Inspection PRESENTED quantity and nominal weight (never substitute accepted for presented); (3) Quality Inspection ACCEPTED quantity and nominal weight vs Delivery Challan; (4) Production Register finished output vs Delivery Challan (never mislabel as QC to Delivery). Clearly note when any Production to Delivery difference is explained by QC-held units for rework. Clearly distinguish between user-verified evidence and pending/missing items, and finish every sentence cleanly. Never fabricate inspection results or label quantity differences or QC-held rework units as wastage, scrap, unexplained loss, or defect.',
        input: `Summarize the evidence status for this batch:\n${JSON.stringify(context, null, 2)}`,
        store: false,
      });

      const summary = interaction.output_text?.trim() || '';
      res.json({
        summary,
        model: 'Gemini Helium',
        generatedAt: new Date().toISOString(),
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });

  // Create/Save Evidence Report
  app.post('/api/reports', (req, res) => {
    const state = loadWorkspace();
    const { batchId, aiSummary, aiSummaryModel } = req.body ?? {};
    const batch = state.batches.find((b) => b.id === batchId);
    if (!batch) {
      res.status(404).json({ error: 'Batch not found.' });
      return;
    }

    const allBatchDocs = state.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
    const hasCompletedLive = allBatchDocs.some((d) => !isDemoDocument(d) && isReconciliationCompleted(d));
    const reportScope: 'live' | 'demo' = hasCompletedLive ? 'live' : 'demo';
    const latestActiveLiveRun =
      reportScope === 'live'
        ? (state.reconciliationRuns || []).find((r) => r.batchId === batch.id && !r.isSuperseded)
        : undefined;
    const rels = state.relationships.filter(
      (r) => r.batchId === batch.id && r.status !== 'dismissed' && (r.scope || 'demo') === reportScope
    );
    const findings = state.findings.filter((f) => {
      if (f.batchId !== batch.id || (f.scope || 'demo') !== reportScope) return false;
      if (reportScope === 'live' && latestActiveLiveRun && f.reconciliationRunId) {
        return f.reconciliationRunId === latestActiveLiveRun.id;
      }
      return true;
    });
    const verificationSummary = computeVerificationSummary(rels, findings);
    const cleanedAiSummary =
      typeof aiSummary === 'string' && aiSummary.trim() ? sanitizeText(aiSummary, 12000) : undefined;

    const existing = state.reports.find((r) => r.batchId === batch.id);
    const now = new Date().toISOString();
    const report: EvidenceReport = existing
      ? {
          ...existing,
          generatedAt: now,
          generatedBy: state.business.ownerName,
          aiSummary: finalizeSummaryNarrative(cleanedAiSummary ?? existing.aiSummary) || undefined,
          aiSummaryGeneratedAt: cleanedAiSummary ? now : existing.aiSummaryGeneratedAt,
          aiSummaryModel: aiSummaryModel ? sanitizeText(aiSummaryModel, 60) : existing.aiSummaryModel,
          verificationSummary,
        }
      : {
          id: generateId('rep'),
          reportNumber: `EVR-${new Date().getFullYear()}-${String(state.reports.length + 1).padStart(3, '0')}`,
          batchId: batch.id,
          batchCode: batch.batchCode,
          generatedAt: now,
          generatedBy: state.business.ownerName,
          aiSummary: cleanedAiSummary,
          aiSummaryGeneratedAt: cleanedAiSummary ? now : undefined,
          aiSummaryModel: aiSummaryModel ? sanitizeText(aiSummaryModel, 60) : undefined,
          verificationSummary,
          shareConfig: {
            enabled: false,
            shareToken: `lot-${batch.batchCode.toLowerCase().replace(/[^a-z0-9]/g, '')}-${crypto.randomBytes(3).toString('hex')}`,
            includeSupplierNames: true,
            includeFinancialValues: state.settings.defaultIncludeFinancialsInShare,
            includeAiNotes: state.settings.defaultIncludeAiNotesInShare,
            includeUnresolvedDiscrepancies: true,
            includeSourceDocNames: false,
          },
          isDemo: batch.isDemo,
        };

    if (!existing) {
      state.reports.unshift(report);
    }

    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: existing ? 'Evidence Report Updated' : 'Evidence Report Generated',
      entityType: 'report',
      entityId: report.id,
      summary: `${existing ? 'Regenerated' : 'Generated'} report ${report.reportNumber} for ${batch.batchCode}.`,
    });
    saveWorkspace(state);
    res.status(existing ? 200 : 201).json({ report, workspace: state });
  });

  // Update controlled buyer share settings
  app.patch('/api/reports/:id/share', (req, res) => {
    const state = loadWorkspace();
    const report = state.reports.find((r) => r.id === req.params.id);
    if (!report) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }
    const body = req.body ?? {};
    const keys = [
      'enabled',
      'includeSupplierNames',
      'includeFinancialValues',
      'includeAiNotes',
      'includeUnresolvedDiscrepancies',
      'includeSourceDocNames',
    ] as const;
    for (const k of keys) {
      if (typeof body[k] === 'boolean') {
        report.shareConfig[k] = body[k];
      }
    }
    if (body.regenerateToken === true) {
      report.shareConfig.shareToken = `lot-${crypto.randomBytes(6).toString('hex')}`;
    }

    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: report.shareConfig.enabled ? 'Buyer Sharing Updated' : 'Buyer Sharing Disabled',
      entityType: 'report',
      entityId: report.id,
      summary: `Controlled buyer view for ${report.reportNumber} is ${report.shareConfig.enabled ? 'ENABLED' : 'DISABLED'}.`,
    });
    saveWorkspace(state);
    res.json({ report, workspace: state });
  });

  // Controlled Public Buyer-Facing View (never exposes private files or unshared fields!)
  app.get('/api/public/buyer-report/:token', (req, res) => {
    const state = loadWorkspace();
    const token = sanitizeText(req.params.token, 80);
    const report = state.reports.find((r) => r.shareConfig.shareToken === token);
    if (!report || !report.shareConfig.enabled) {
      res.status(404).json({
        error: 'This buyer evidence link is disabled or invalid. Ask the supplier to enable sharing.',
      });
      return;
    }
    const batch = state.batches.find((b) => b.id === report.batchId);
    if (!batch) {
      res.status(404).json({ error: 'Associated batch not found.' });
      return;
    }
    const payload = buildPublicBuyerReportPayload(state, report, batch);
    res.json({ report: payload });
  });

  // AI Co-Founder conversational endpoint (English + Tamil + optional Document Context + Search Grounding)
  app.post('/api/ai/cofounder', async (req, res) => {
    const state = loadWorkspace();
    const { message, history, language, category, includeWorkspaceContext, enableWebSearch } = req.body ?? {};
    const promptText = sanitizeText(message, 2500);
    if (!promptText) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }

    if (!isGeminiConfigured()) {
      const classified = classifyGeminiError(new Error('GEMINI_API_KEY_NOT_CONFIGURED'));
      res.status(classified.status).json({ error: classified.message, code: classified.code });
      return;
    }

    try {
      const ai = getGeminiClient();
      const langInstruction =
        language === 'ta'
          ? 'Respond clearly in natural Tamil (தமிழ்), keeping technical terms, invoice codes, and GST acronyms easy to understand.'
          : 'Respond clearly in plain, practical English tailored for a small manufacturing business owner.';

      let docContext = '';
      const groundedWithDocs: string[] = [];
      if (includeWorkspaceContext !== false) {
        const docsSummary = state.documents.slice(0, 10).map((d) => {
          groundedWithDocs.push(d.documentNumber || d.fileName);
          return `- [${d.processingStatus}] ${d.category}: ${d.documentNumber || d.fileName} | Date: ${d.documentDate || 'N/A'} | Party: ${d.partyName || 'N/A'} | Qty: ${d.quantity ?? 'N/A'} ${d.unit || ''} | Value: ${d.totalValue ? `INR ${d.totalValue}` : 'N/A'} | Batch: ${d.batchId || 'Unassigned'}`;
        });
        const findingsSummary = state.findings.slice(0, 8).map((f) => `- (${f.severity}) ${f.title}: ${f.metricLabel || ''}`);
        docContext = `\n\nWORKSPACE RECORDS CONTEXT (${state.business.businessName}, ${state.business.location}, ${state.business.state}):\nBatches: ${state.batches.map((b) => `${b.batchCode} (${b.productName}, stage: ${b.currentStage})`).join('; ')}\nDocuments:\n${docsSummary.join('\n')}\nDeterministic Findings:\n${findingsSummary.join('\n')}\n\nNote: Clearly distinguish verified records from unverified/pending records. Never invent missing figures.`;
      }

      const systemInstruction = `You are the AI Co-Founder inside LotLink AI by NIVERA AI LABS, helping manufacturing MSMEs in Tamil Nadu, India.
Focus topic: ${sanitizeText(category, 60) || 'General Manufacturing Operations'}.
${langInstruction}
Rules:
1. Keep guidance grounded, practical, concise, and free of hype or jargon.
2. For cost/pricing/margin math, show each arithmetic step clearly.
3. For GST, Udyam, or government schemes, do NOT fabricate scheme names, deadlines, or rates—explicitly state uncertainty and encourage verifying on official government portals.
4. When answering about uploaded business records, reference the exact document numbers and status (verified vs pending review).${docContext}`;

      const turnLines: string[] = [];
      if (Array.isArray(history)) {
        for (const item of history.slice(-6)) {
          if (item && typeof item === 'object' && (item.role === 'user' || item.role === 'assistant')) {
            turnLines.push(`${item.role === 'user' ? 'Owner' : 'AI Co-Founder'}: ${sanitizeText(item.content, 1000)}`);
          }
        }
      }
      const inputText =
        turnLines.length > 0
          ? `Recent conversation:\n${turnLines.join('\n')}\n\nOwner: ${promptText}`
          : promptText;

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: inputText,
        tools: enableWebSearch ? [{ type: 'google_search' }] : undefined,
        store: false,
      });

      const reply = interaction.output_text?.trim() || 'No response generated. Please try rephrasing your question.';
      const sources = enableWebSearch ? extractGroundedSources(interaction.steps) : [];

      res.json({
        reply,
        sources,
        groundedWithDocs: includeWorkspaceContext !== false ? groundedWithDocs : [],
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });

  // Vite dev middleware vs production static files
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LotLink AI server listening on http://localhost:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start LotLink AI server:', err);
  process.exit(1);
});
