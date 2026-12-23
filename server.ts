import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import { createServer as createViteServer } from 'vite';
import {
  appendAuditEvent,
  generateId,
  loadWorkspace,
  resetWorkspace,
  saveWorkspace,
} from './server/store.ts';
import { computeBatchQuantityChain } from './server/reconcileEngine.ts';
import { classifyGeminiError, getGeminiClient, isGeminiConfigured } from './server/geminiClient.ts';
import type {
  DocumentCategory,
  DocumentRecord,
  EvidenceReport,
  ExtractedField,
  PublicBuyerReportPayload,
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
  app.use(express.json({ limit: '16mb' }));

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

    const doc: DocumentRecord = {
      id: `DOC-${new Date().getFullYear()}-${String(state.documents.length + 1).padStart(3, '0')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      fileName,
      mimeType,
      fileSizeBytes,
      category: 'other',
      uploadedAt: new Date().toISOString(),
      uploadedBy: state.business.ownerName,
      isDemo: false,
      processingStatus: 'uploaded',
      aiProcessed: false,
      batchId,
      // Only persist preview data URL if within ~4 MB to keep JSON store snappy
      previewDataUrl: dataUrl && dataUrl.length < 5_500_000 ? dataUrl : undefined,
      parsedText,
      fields: [],
    };

    state.documents.unshift(doc);
    if (batchId) {
      const batch = state.batches.find((b) => b.id === batchId);
      if (batch && !batch.documentIds.includes(doc.id)) {
        batch.documentIds.push(doc.id);
      }
    }

    appendAuditEvent(state, {
      actor: state.business.ownerName,
      action: 'Document Uploaded',
      entityType: 'document',
      entityId: doc.id,
      summary: `Uploaded ${doc.fileName}${batchId ? ` linked to batch ${batchId}` : ''}.`,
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
    } else if (hasPending) {
      doc.processingStatus = 'needs_review';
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
        text: `Analyze this manufacturing business document carefully. Classify it accurately and extract key fields. NEVER fabricate or guess unreadable/missing values—leave missing values as empty strings and set confidence to "uncertain" or "missing" with a brief extractionNote explaining why a human should review it.`,
      });

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'You are an evidence extraction assistant for manufacturing MSMEs in Tamil Nadu, India. Extract only information visibly present in the document. Flag anything unclear, handwritten, or missing for human review. Never mark uncertain fields as verified.',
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
      doc.aiProcessed = true;
      doc.extractionError = undefined;
      doc.processingStatus = mappedFields.some((f) => f.verificationStatus === 'needs_review')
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

  // Evidence reconciliation with Gemini semantic matching + deterministic checks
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
        (d) => targetBatch.documentIds.includes(d.id) || d.batchId === targetBatch.id
      );
      const unassignedDocs = state.documents.filter((d) => !d.batchId);
      const chain = computeBatchQuantityChain(targetBatch, state.documents);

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
          'You are an evidence reconciliation assistant for manufacturing MSMEs. Suggest semantic links between documents and give neutral, plain-language explanations of quantity or date differences. CRITICAL: Never accuse the business of fraud, wastage, or defect—state differences neutrally and ask for human confirmation. Never fabricate missing documents.',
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
      const batchDocs = state.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
      const batchRels = state.relationships.filter((r) => r.batchId === batch.id && r.status !== 'dismissed');
      const batchFindings = state.findings.filter((f) => f.batchId === batch.id);
      const chain = computeBatchQuantityChain(batch, state.documents);

      const context = {
        business: state.business.businessName,
        location: state.business.location,
        batchCode: batch.batchCode,
        product: batch.productName,
        material: `${batch.rawMaterial} (${batch.materialGrade})`,
        supplier: batch.supplierName,
        buyer: batch.buyerName,
        currentStage: batch.currentStage,
        documents: batchDocs.map((d) => ({
          id: d.id,
          category: d.category,
          number: d.documentNumber,
          date: d.documentDate,
          quantity: d.quantity,
          unit: d.unit,
          status: d.processingStatus,
        })),
        relationships: batchRels.map((r) => ({
          title: r.title,
          status: r.status,
          delta: r.quantityDelta,
        })),
        quantityChain: chain,
        openFindings: batchFindings.map((f) => ({ type: f.type, title: f.title, metric: f.metricLabel })),
      };

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'Write a crisp, factual executive evidence summary (3-4 short paragraphs max, plain professional language, no markdown headings) for a manufacturing batch report. Use ONLY the supplied facts. Clearly distinguish between user-verified evidence and pending/missing items. Never fabricate inspection results or assume causes for quantity differences.',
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

    const rels = state.relationships.filter((r) => r.batchId === batch.id && r.status !== 'dismissed');
    const findings = state.findings.filter((f) => f.batchId === batch.id);
    const verifiedCount = rels.filter((r) => r.status === 'verified_by_user').length;
    const pendingCount = rels.filter((r) => r.status === 'ai_suggested' || r.status === 'pending_review').length;
    const missingCount = findings.filter((f) => f.type === 'missing_supporting_record').length;
    const discrepancyCount = findings.filter(
      (f) => f.type === 'quantity_difference' || f.type === 'date_inconsistency' || f.type === 'supplier_mismatch'
    ).length;

    const existing = state.reports.find((r) => r.batchId === batch.id);
    const now = new Date().toISOString();
    const report: EvidenceReport = existing
      ? {
          ...existing,
          generatedAt: now,
          generatedBy: state.business.ownerName,
          aiSummary: typeof aiSummary === 'string' && aiSummary.trim() ? sanitizeText(aiSummary, 2500) : existing.aiSummary,
          aiSummaryGeneratedAt: aiSummary ? now : existing.aiSummaryGeneratedAt,
          aiSummaryModel: aiSummaryModel ? sanitizeText(aiSummaryModel, 60) : existing.aiSummaryModel,
          verificationSummary: { verifiedCount, pendingCount, missingCount, discrepancyCount },
        }
      : {
          id: generateId('rep'),
          reportNumber: `EVR-${new Date().getFullYear()}-${String(state.reports.length + 1).padStart(3, '0')}`,
          batchId: batch.id,
          batchCode: batch.batchCode,
          generatedAt: now,
          generatedBy: state.business.ownerName,
          aiSummary: typeof aiSummary === 'string' && aiSummary.trim() ? sanitizeText(aiSummary, 2500) : undefined,
          aiSummaryGeneratedAt: aiSummary ? now : undefined,
          aiSummaryModel: aiSummaryModel ? sanitizeText(aiSummaryModel, 60) : undefined,
          verificationSummary: { verifiedCount, pendingCount, missingCount, discrepancyCount },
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
    const chain = computeBatchQuantityChain(batch, state.documents);
    const findings = state.findings.filter((f) => f.batchId === batch.id);
    const batchDocs = state.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);

    const timeline: PublicBuyerReportPayload['timeline'] = chain.map((m) => {
      const doc = m.documentId ? batchDocs.find((d) => d.id === m.documentId) : undefined;
      return {
        stage: m.stage,
        date: doc?.documentDate,
        reference: report.shareConfig.includeSourceDocNames
          ? doc?.documentNumber || doc?.fileName
          : doc?.documentNumber || undefined,
        quantityLabel: m.quantity !== null ? `${m.quantity} ${m.unit}` : undefined,
        status: !doc
          ? 'missing'
          : doc.processingStatus === 'verified'
            ? 'verified'
            : 'pending_review',
        note: !doc
          ? 'Supporting record not provided in this shared pack.'
          : m.status === 'difference' && report.shareConfig.includeUnresolvedDiscrepancies
            ? m.deltaNote || 'Quantity difference under review.'
            : doc.processingStatus === 'verified'
              ? 'Confirmed by supplier business owner.'
              : 'Pending final internal review.',
      };
    });

    const payload: PublicBuyerReportPayload = {
      reportNumber: report.reportNumber,
      generatedAt: report.generatedAt,
      businessName: state.business.businessName,
      location: `${state.business.location}, ${state.business.state}`,
      industry: state.business.industry,
      batchCode: batch.batchCode,
      productName: batch.productName,
      productCode: batch.productCode,
      rawMaterial: batch.rawMaterial,
      materialGrade: batch.materialGrade,
      currentStage: batch.currentStage,
      supplierName: report.shareConfig.includeSupplierNames ? batch.supplierName : undefined,
      timeline,
      quantityReconciliation: chain.map((c) => ({
        ...c,
        documentId: undefined, // Never leak internal IDs
        documentNumber: report.shareConfig.includeSourceDocNames ? c.documentNumber : undefined,
      })),
      missingEvidence: findings
        .filter((f) => f.type === 'missing_supporting_record')
        .map((f) => f.title),
      unresolvedDiscrepancies: report.shareConfig.includeUnresolvedDiscrepancies
        ? findings
            .filter((f) => f.type !== 'missing_supporting_record')
            .map((f) => f.title)
        : [],
      aiSummary: report.shareConfig.includeAiNotes ? report.aiSummary : undefined,
      verificationSummary: report.verificationSummary,
      shareNotice:
        'Controlled buyer-facing view generated by LotLink AI. Private internal files, pricing, and unverified internal notes are excluded unless explicitly authorised by the supplier.',
      isDemo: report.isDemo,
    };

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
