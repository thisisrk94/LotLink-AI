import { computeSemanticQuantityChain, computeVerificationSummary } from './quantitySemantics.ts';
import type {
  DocumentCategory,
  DocumentRecord,
  EvidenceReport,
  ProductionBatch,
  PublicBuyerReportPayload,
  QuantityStageMetric,
  WorkspaceState,
} from './types.ts';

function isDemoDoc(doc: DocumentRecord): boolean {
  return doc.recordOrigin === 'demo' || (doc.recordOrigin === undefined && doc.isDemo === true);
}

function isCompletedLiveDoc(doc: DocumentRecord): boolean {
  if (isDemoDoc(doc)) return false;
  return Boolean(
    doc.reconciliationStatus &&
      doc.reconciliationStatus !== 'demo_historical' &&
      doc.reconciliationStatus !== 'pending_reconciliation'
  );
}

function getCategoryLabel(category: DocumentCategory): string {
  const map: Record<DocumentCategory, string> = {
    purchase_invoice: 'Purchase Invoice',
    supplier_invoice: 'Supplier Invoice',
    goods_receipt_note: 'Goods Receipt Note',
    job_work_slip: 'Job-Work Slip',
    production_register: 'Production Register',
    delivery_challan: 'Delivery Challan',
    quality_inspection_report: 'Quality Inspection Report',
    other: 'Supporting Record',
  };
  return map[category] || 'Supporting Record';
}

/**
 * Single shared source of truth for finalizing AI summary narratives across
 * PDF generation, ReportsView preview, POST /api/reports, and QR Buyer View.
 * Repairs legacy truncated text saved under the old 2,500-char limit without
 * altering complete narratives or verified records.
 */
export function finalizeSummaryNarrative(input: string | undefined | null): string {
  if (!input) return '';
  const trimmed = String(input).trim();
  if (!trimmed) return '';

  const knownHeldReworkCutoff =
    /(No subsequent rework outcome is recorded for the \d+ held (?:pieces|pcs))\s*,\s*and\s+none\s+of\s+the\s*$/i;
  if (knownHeldReworkCutoff.test(trimmed)) {
    return trimmed.replace(
      knownHeldReworkCutoff,
      '$1. The recorded quantity differences, process balances, and QC-held units are not classified as unexplained loss, scrap, or defect.'
    );
  }

  const endsWithPunctuation = /[.!?"')\]]$/.test(trimmed);
  const looksTruncatedTail =
    /,\s*and\s+none\s+of\s+the\s*$/i.test(trimmed) ||
    (trimmed.length >= 2400 &&
      /(?:,\s*|\s+)(?:and|or|but|nor|the|a|an|of|to|for|with|in|on|at|by|from|that|which|who|are|is|was|were|as|into|no|none)\s*$/i.test(
        trimmed
      ));

  if (!endsWithPunctuation && looksTruncatedTail) {
    const lastBoundary = Math.max(
      trimmed.lastIndexOf('. '),
      trimmed.lastIndexOf('! '),
      trimmed.lastIndexOf('? '),
      trimmed.lastIndexOf('.\n'),
      trimmed.lastIndexOf('!\n'),
      trimmed.lastIndexOf('?\n')
    );
    if (lastBoundary > 0) {
      return trimmed.slice(0, lastBoundary + 1).trim();
    }
  }

  return trimmed;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface BuyerPrivacyDictionary {
  supplierTerms: string[];
  docRefReplacements: Array<{ term: string; stageLabel: string }>;
  financialNumbers: string[];
}

function buildPrivacyDictionary(
  state: WorkspaceState,
  batch: ProductionBatch,
  allBatchDocs: DocumentRecord[]
): BuyerPrivacyDictionary {
  const businessLower = state.business.businessName.trim().toLowerCase();
  const supplierSet = new Set<string>();

  const addSupplierTerm = (raw?: string) => {
    if (!raw) return;
    const cleaned = raw.trim();
    if (!cleaned || cleaned.length < 3) return;
    if (cleaned.toLowerCase() === businessLower) return;
    supplierSet.add(cleaned);
    // Also match common Pvt. Ltd. / Pvt Ltd / trailing-period variants
    const noDot = cleaned.replace(/\./g, '').replace(/\s+/g, ' ').trim();
    if (noDot.length >= 3 && noDot.toLowerCase() !== businessLower) {
      supplierSet.add(noDot);
    }
    const noSuffix = cleaned
      .replace(/,?\s*(?:pvt\.?\s*ltd\.?|private\s+limited|ltd\.?|limited|llp|inc\.?)\s*$/i, '')
      .trim();
    if (noSuffix.length >= 6 && noSuffix.toLowerCase() !== businessLower) {
      supplierSet.add(noSuffix);
    }
  };

  addSupplierTerm(batch.supplierName);
  for (const sup of state.suppliers) {
    if (sup.type === 'supplier' || sup.type === 'subcontractor') {
      addSupplierTerm(sup.name);
    }
  }
  for (const doc of allBatchDocs) {
    if (
      doc.category === 'supplier_invoice' ||
      doc.category === 'purchase_invoice' ||
      doc.category === 'goods_receipt_note' ||
      doc.category === 'job_work_slip'
    ) {
      addSupplierTerm(doc.partyName);
    }
  }

  const refMap = new Map<string, string>();
  const addRef = (raw: string | undefined, stageLabel: string) => {
    if (!raw) return;
    const cleaned = raw.trim();
    if (!cleaned || cleaned.length < 4) return;
    // Never accidentally redact batchCode or reportNumber
    if (cleaned.toLowerCase() === batch.batchCode.toLowerCase()) return;
    if (!refMap.has(cleaned.toLowerCase())) {
      refMap.set(cleaned.toLowerCase(), stageLabel);
    }
  };

  for (const doc of allBatchDocs) {
    const label = getCategoryLabel(doc.category);
    addRef(doc.documentNumber, label);
    addRef(doc.fileName, label);
    if (doc.fileName) {
      const noExt = doc.fileName.replace(/\.[a-z0-9]{2,5}$/i, '');
      addRef(noExt, label);
    }
  }

  const financialNumbers = new Set<string>();
  for (const doc of allBatchDocs) {
    if (typeof doc.totalValue === 'number' && Number.isFinite(doc.totalValue) && doc.totalValue > 0) {
      financialNumbers.add(String(doc.totalValue));
      financialNumbers.add(Math.round(doc.totalValue).toLocaleString('en-IN'));
      financialNumbers.add(Math.round(doc.totalValue).toLocaleString('en-US'));
    }
  }

  const docRefReplacements = Array.from(refMap.entries())
    .map(([term, stageLabel]) => ({ term, stageLabel }))
    .sort((a, b) => b.term.length - a.term.length);

  const supplierTerms = Array.from(supplierSet).sort((a, b) => b.length - a.length);

  return {
    supplierTerms,
    docRefReplacements,
    financialNumbers: Array.from(financialNumbers).sort((a, b) => b.length - a.length),
  };
}

// Generic internal manufacturing document reference codes (excludes LOT-, EVR-, SS-, ASTM, etc.)
const INTERNAL_DOC_REF_PATTERN =
  /\b(?:INV|GRN|JW|JWS|PR|QC|DC|PO)[-/][A-Z0-9]+(?:[-/][A-Z0-9]+)*\d\b/gi;

// Currency / invoice total patterns (e.g. ₹18,500, INR 18,500.00, Rs. 18500)
const CURRENCY_VALUE_PATTERN =
  /(?:\u20B9|INR|Rs\.?)\s*\d[\d,]*(?:\.\d{1,2})?/gi;

export function applyBuyerPrivacyFilter(
  input: string | undefined | null,
  options: {
    includeSupplierNames: boolean;
    includeFinancialValues: boolean;
    includeSourceDocNames: boolean;
  },
  dict: BuyerPrivacyDictionary,
  fallbackStageLabel?: string
): string {
  if (!input) return '';
  let text = String(input);

  // 1. Redact raw material supplier names when disabled
  if (!options.includeSupplierNames && dict.supplierTerms.length > 0) {
    for (const term of dict.supplierTerms) {
      // Allow optional trailing period on abbreviations like "Pvt. Ltd."
      const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(term)}\\.?`, 'gi');
      text = text.replace(pattern, 'raw material supplier');
    }
    text = text.replace(/\bthe raw material supplier\b/gi, 'the raw material supplier');
    text = text.replace(/\braw material supplier\s+raw material supplier\b/gi, 'raw material supplier');
  }

  // 2. Redact internal document reference numbers & filenames when disabled
  if (!options.includeSourceDocNames) {
    for (const { term, stageLabel } of dict.docRefReplacements) {
      const replacement = `${stageLabel} (ref withheld)`;
      const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(term)}(?![A-Za-z0-9])`, 'gi');
      text = text.replace(pattern, replacement);
    }
    // Fallback regex catches alternate spellings like JW-2026-044 / DC-2026-207 / PO-2026-184
    text = text.replace(INTERNAL_DOC_REF_PATTERN, (match) => {
      const prefix = match.split(/[-/]/)[0].toUpperCase();
      if (prefix === 'INV') return fallbackStageLabel ? `${fallbackStageLabel} (ref withheld)` : 'Supplier Invoice (ref withheld)';
      if (prefix === 'GRN') return 'Goods Receipt Note (ref withheld)';
      if (prefix === 'JW' || prefix === 'JWS') return 'Job-Work Slip (ref withheld)';
      if (prefix === 'PR') return 'Production Register (ref withheld)';
      if (prefix === 'QC') return 'Quality Inspection Report (ref withheld)';
      if (prefix === 'DC') return 'Delivery Challan (ref withheld)';
      if (prefix === 'PO') return 'Purchase Order (ref withheld)';
      return '(ref withheld)';
    });
    // Tidy repeated adjacent phrases like "Supplier Invoice Supplier Invoice (ref withheld)"
    text = text.replace(
      /\b(Supplier Invoice|Purchase Invoice|Goods Receipt Note|Job-Work Slip|Production Register|Quality Inspection Report|Quality Inspection|Delivery Challan|Purchase Order)\s+\1\s*\(ref withheld\)/gi,
      '$1 (ref withheld)'
    );
    text = text.replace(
      /\b(Quality Inspection Report)\s*\(ref withheld\)\s+report\b/gi,
      '$1 (ref withheld)'
    );
    text = text.replace(/\binvoice\s+(Supplier Invoice|Purchase Invoice)\b/gi, '$1');
    text = text.replace(/\breport\s+(Quality Inspection Report)\b/gi, '$1');
    text = text.replace(/\bchallan\s+(Delivery Challan)\b/gi, '$1');
    text = text.replace(/\bregister\s+(Production Register)\b/gi, '$1');
    text = text.replace(/\bslip\s+(Job-Work Slip)\b/gi, '$1');
  }

  // 3. Redact invoice financial totals when disabled
  if (!options.includeFinancialValues) {
    text = text.replace(CURRENCY_VALUE_PATTERN, '[amount withheld]');
    for (const numStr of dict.financialNumbers) {
      if (numStr.length < 3) continue;
      // Scrub bare invoice total if directly labeled as total/value/amount/price/cost
      const labeledPattern = new RegExp(
        `((?:invoice\\s+)?(?:total|value|amount|price|cost|billing|taxable)\\s*(?:of|:)?\\s*)${escapeRegex(numStr)}(?![\\d.])`,
        'gi'
      );
      text = text.replace(labeledPattern, '$1[amount withheld]');
    }
  }

  return text.replace(/[ \t]{2,}/g, ' ').trim();
}

function sanitizeQuantityMetric(
  metric: QuantityStageMetric,
  options: {
    includeSupplierNames: boolean;
    includeFinancialValues: boolean;
    includeSourceDocNames: boolean;
  },
  dict: BuyerPrivacyDictionary
): QuantityStageMetric {
  const f = (val?: string) =>
    val !== undefined ? applyBuyerPrivacyFilter(val, options, dict, metric.stage) : undefined;

  return {
    ...metric,
    documentId: undefined, // Never leak internal IDs
    documentNumber: options.includeSourceDocNames ? metric.documentNumber : undefined,
    deltaNote: f(metric.deltaNote),
    inputDeltaNote: f(metric.inputDeltaNote),
    processBalanceNote: f(metric.processBalanceNote),
    pieceCountDeltaNote: f(metric.pieceCountDeltaNote),
    mappingNote: f(metric.mappingNote),
    qcDispositionNote: f(metric.qcDispositionNote),
    qcAcceptedToDeliveryNote: f(metric.qcAcceptedToDeliveryNote),
  };
}

export function buildPublicBuyerReportPayload(
  state: WorkspaceState,
  report: EvidenceReport,
  batch: ProductionBatch
): PublicBuyerReportPayload {
  const allBatchDocs = state.documents.filter(
    (d) => batch.documentIds.includes(d.id) || d.batchId === batch.id
  );
  const completedLiveDocs = allBatchDocs.filter(isCompletedLiveDoc);
  const reportScope: 'live' | 'demo' = completedLiveDocs.length > 0 ? 'live' : 'demo';
  const batchDocs =
    reportScope === 'live' ? completedLiveDocs : allBatchDocs.filter(isDemoDoc);
  const latestActiveLiveRun =
    reportScope === 'live'
      ? (state.reconciliationRuns || []).find((r) => r.batchId === batch.id && !r.isSuperseded)
      : undefined;

  const chain = computeSemanticQuantityChain(batch, batchDocs, reportScope);
  const findings = state.findings.filter((f) => {
    if (f.batchId !== batch.id || (f.scope || 'demo') !== reportScope) return false;
    if (reportScope === 'live' && latestActiveLiveRun && f.reconciliationRunId) {
      return f.reconciliationRunId === latestActiveLiveRun.id;
    }
    return true;
  });
  const batchRels = state.relationships.filter(
    (r) => r.batchId === batch.id && r.status !== 'dismissed' && (r.scope || 'demo') === reportScope
  );

  const shareOpts = {
    includeSupplierNames: Boolean(report.shareConfig.includeSupplierNames),
    includeFinancialValues: Boolean(report.shareConfig.includeFinancialValues),
    includeSourceDocNames: Boolean(report.shareConfig.includeSourceDocNames),
  };
  const dict = buildPrivacyDictionary(state, batch, allBatchDocs);
  const filterText = (raw?: string, stageLabel?: string) =>
    applyBuyerPrivacyFilter(raw, shareOpts, dict, stageLabel);

  const publicVerificationSummary = computeVerificationSummary(batchRels, findings);

  const timeline: PublicBuyerReportPayload['timeline'] = chain.map((m) => {
    const doc = m.documentId ? batchDocs.find((d) => d.id === m.documentId) : undefined;
    const qcWeightSuffix = m.qcWeightIsNominal ? ' nominal' : '';
    const qcUnit = m.qcCountUnit || m.pieceCountUnit || 'pcs';
    const qcWUnit = m.qcWeightUnit || m.unit || 'kg';
    const quantityLabel =
      m.stage === 'Production Register'
        ? m.finishedOutputQuantity !== null && m.finishedOutputQuantity !== undefined
          ? `${m.finishedOutputQuantity} ${m.finishedOutputUnit || m.unit} output${m.pieceCount !== null && m.pieceCount !== undefined ? ` (${m.pieceCount} ${m.pieceCountUnit || 'pcs'})` : ''}`
          : m.mappingNeedsReview
            ? 'Output review required'
            : undefined
        : m.stage === 'Quality Inspection'
          ? m.inspectedCount !== null && m.inspectedCount !== undefined
            ? `${m.inspectedCount} ${qcUnit} presented${m.inspectedWeight !== null && m.inspectedWeight !== undefined ? ` (${m.inspectedWeight} ${qcWUnit}${qcWeightSuffix})` : ''}` +
              `${m.acceptedCount !== null && m.acceptedCount !== undefined ? ` · ${m.acceptedCount} ${qcUnit} accepted${m.acceptedWeight !== null && m.acceptedWeight !== undefined ? ` (${m.acceptedWeight} ${qcWUnit}${qcWeightSuffix})` : ''}` : ''}` +
              `${m.heldCount !== null && m.heldCount !== undefined ? ` · ${m.heldCount} ${qcUnit} held${m.heldWeight !== null && m.heldWeight !== undefined ? ` (${m.heldWeight} ${qcWUnit}${qcWeightSuffix})` : ''}` : ''}`
            : m.quantity !== null
              ? `${m.quantity} ${m.unit}`
              : undefined
          : m.quantity !== null
            ? `${m.quantity} ${m.unit}${m.pieceCount !== null && m.pieceCount !== undefined ? ` (${m.pieceCount} ${m.pieceCountUnit || 'pcs'})` : ''}`
            : undefined;

    const rawNote = !doc
      ? 'Supporting record not provided in this shared pack.'
      : m.explainedByQcHeld
        ? m.deltaNote || 'Difference between production output and delivery challan is explained by QC-held quantity.'
        : m.status === 'difference' && report.shareConfig.includeUnresolvedDiscrepancies
          ? m.deltaNote || 'Quantity difference under review.'
          : doc.processingStatus === 'verified'
            ? 'Human-verified evidence.'
            : 'Pending final internal review.';

    return {
      stage: m.stage,
      date: doc?.documentDate,
      reference: shareOpts.includeSourceDocNames
        ? doc?.documentNumber || doc?.fileName
        : undefined,
      quantityLabel,
      status: !doc
        ? 'missing'
        : doc.processingStatus === 'verified'
          ? 'verified'
          : 'pending_review',
      note: filterText(rawNote, m.stage),
    };
  });

  const relationships: NonNullable<PublicBuyerReportPayload['relationships']> = batchRels.map((r) => ({
    title: filterText(r.title),
    status: r.status,
    note:
      r.status === 'verified_by_user'
        ? 'Human-verified'
        : r.status === 'missing_evidence'
          ? 'Missing evidence'
          : r.status === 'inconsistent_info'
            ? 'Needs review'
            : 'Pending review',
  }));

  const formatFindingForBuyer = (f: (typeof findings)[number]): string => {
    const linkedDoc = f.sourceDocumentIds
      .map((id) => allBatchDocs.find((d) => d.id === id))
      .find(Boolean);
    const stageLabel = linkedDoc ? getCategoryLabel(linkedDoc.category) : undefined;
    return filterText(f.title, stageLabel);
  };

  const finalizedAiSummary =
    report.shareConfig.includeAiNotes && report.aiSummary
      ? filterText(finalizeSummaryNarrative(report.aiSummary))
      : undefined;

  const hiddenCategories: string[] = ['private internal files'];
  if (!shareOpts.includeSupplierNames) hiddenCategories.push('raw material supplier names');
  if (!shareOpts.includeFinancialValues) hiddenCategories.push('invoice financial totals');
  if (!shareOpts.includeSourceDocNames) hiddenCategories.push('internal document reference numbers');

  return {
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
    supplierName: shareOpts.includeSupplierNames ? batch.supplierName : undefined,
    timeline,
    relationships,
    quantityReconciliation: chain.map((c) => sanitizeQuantityMetric(c, shareOpts, dict)),
    missingEvidence: findings
      .filter((f) => f.type === 'missing_supporting_record')
      .map(formatFindingForBuyer),
    unresolvedDiscrepancies: report.shareConfig.includeUnresolvedDiscrepancies
      ? findings
          .filter((f) => f.type !== 'missing_supporting_record' && f.severity !== 'info')
          .map(formatFindingForBuyer)
      : [],
    aiSummary: finalizedAiSummary,
    verificationSummary: report.shareConfig.includeUnresolvedDiscrepancies
      ? publicVerificationSummary
      : {
          verifiedCount: publicVerificationSummary.verifiedCount,
          pendingCount: publicVerificationSummary.pendingCount,
          missingCount: publicVerificationSummary.missingCount,
          discrepancyCount: 0,
          duplicateAlertCount: 0,
          openActionableCount: publicVerificationSummary.missingCount,
          informationalCount: publicVerificationSummary.informationalCount,
          totalFindingsCount: publicVerificationSummary.missingCount + publicVerificationSummary.informationalCount,
        },
    shareNotice: `Controlled buyer-facing view generated by LotLink AI. Excluded per current sharing controls: ${hiddenCategories.join(', ')}.`,
    isDemo: Boolean(report.isDemo || batch.isDemo || state.business.isDemoData),
  };
}
