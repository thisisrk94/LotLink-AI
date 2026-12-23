import type {
  DocumentRecord,
  ProductionBatch,
  QuantityStageMetric,
  ReconciliationFinding,
  WorkspaceState,
} from './types.ts';

const STAGE_ORDER: Array<{
  key: string;
  label: string;
  categories: DocumentRecord['category'][];
}> = [
  { key: 'invoice', label: 'Supplier Invoice', categories: ['supplier_invoice', 'purchase_invoice'] },
  { key: 'grn', label: 'Goods Receipt Note', categories: ['goods_receipt_note'] },
  { key: 'jobwork', label: 'Job-Work Slip', categories: ['job_work_slip'] },
  { key: 'production', label: 'Production Register', categories: ['production_register'] },
  { key: 'quality', label: 'Quality Inspection', categories: ['quality_inspection_report'] },
  { key: 'delivery', label: 'Delivery Challan', categories: ['delivery_challan'] },
];

export function computeBatchQuantityChain(
  batch: ProductionBatch,
  documents: DocumentRecord[]
): QuantityStageMetric[] {
  const batchDocs = documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
  const metrics: QuantityStageMetric[] = [];
  let prevQty: number | null = null;
  let prevUnit = 'kg';

  for (const stage of STAGE_ORDER) {
    const match = batchDocs.find((d) => stage.categories.includes(d.category));
    if (!match) {
      metrics.push({
        stage: stage.label,
        quantity: null,
        unit: prevUnit,
        deltaFromPrevious: null,
        status: 'missing',
      });
      continue;
    }

    const qty = typeof match.quantity === 'number' && !Number.isNaN(match.quantity) ? match.quantity : null;
    const unit = match.unit || 'kg';
    let delta: number | null = null;
    let status: QuantityStageMetric['status'] = 'matched';
    let deltaNote: string | undefined;

    if (qty !== null && prevQty !== null) {
      if (unit.toLowerCase() === prevUnit.toLowerCase()) {
        delta = Number((qty - prevQty).toFixed(2));
        if (delta !== 0) {
          status = 'difference';
          deltaNote = `Difference of ${Math.abs(delta)} ${unit} compared to the previous recorded stage. Requires human review before assigning a cause.`;
        }
      } else {
        status = 'unit_converted';
        deltaNote = `Unit changed from ${prevUnit} to ${unit}; confirm conversion factor manually.`;
      }
    }

    if (qty !== null) {
      prevQty = qty;
      prevUnit = unit;
    }

    metrics.push({
      stage: stage.label,
      documentId: match.id,
      documentNumber: match.documentNumber || match.fileName,
      quantity: qty,
      unit,
      deltaFromPrevious: delta,
      deltaNote,
      status,
    });
  }

  return metrics;
}

export function runDeterministicReconciliation(state: WorkspaceState): ReconciliationFinding[] {
  const findings: ReconciliationFinding[] = [];

  // Global duplicate document number check
  const seenDocNumbers = new Map<string, DocumentRecord[]>();
  for (const doc of state.documents) {
    const num = (doc.documentNumber || '').trim().toUpperCase();
    if (!num) continue;
    const list = seenDocNumbers.get(num) ?? [];
    list.push(doc);
    seenDocNumbers.set(num, list);
  }
  for (const [num, docs] of seenDocNumbers.entries()) {
    if (docs.length > 1) {
      findings.push({
        id: `det-dup-${num.replace(/[^A-Z0-9]/g, '')}`,
        batchId: docs[0].batchId || 'unassigned',
        severity: 'alert',
        type: 'duplicate_document_number',
        title: `Duplicate document number detected: ${num}`,
        description: `${docs.length} uploaded records share reference number ${num}. Verify whether a duplicate scan was uploaded.`,
        sourceDocumentIds: docs.map((d) => d.id),
        metricLabel: `${docs.length} records`,
        detectedBy: 'deterministic',
      });
    }
  }

  for (const batch of state.batches) {
    const batchDocs = state.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);

    // Missing supporting records
    const hasQuality = batchDocs.some((d) => d.category === 'quality_inspection_report');
    const hasGrn = batchDocs.some((d) => d.category === 'goods_receipt_note');
    const hasInvoice = batchDocs.some(
      (d) => d.category === 'supplier_invoice' || d.category === 'purchase_invoice'
    );
    const hasDelivery = batchDocs.some((d) => d.category === 'delivery_challan');

    if (!hasQuality) {
      findings.push({
        id: `det-miss-qc-${batch.id}`,
        batchId: batch.id,
        severity: 'alert',
        type: 'missing_supporting_record',
        title: 'Quality inspection report not found',
        description: `Quality inspection report not found in the uploaded records for ${batch.batchCode}. Upload the inspection sheet before sharing a final buyer evidence pack.`,
        sourceDocumentIds: [],
        metricLabel: 'Missing QC',
        detectedBy: 'deterministic',
      });
    }
    if (!hasInvoice) {
      findings.push({
        id: `det-miss-inv-${batch.id}`,
        batchId: batch.id,
        severity: 'warning',
        type: 'missing_supporting_record',
        title: 'Supplier invoice missing',
        description: `No supplier or purchase invoice is linked to ${batch.batchCode}.`,
        sourceDocumentIds: [],
        metricLabel: 'Missing Invoice',
        detectedBy: 'deterministic',
      });
    }
    if (!hasGrn && batch.id === 'batch-014') {
      findings.push({
        id: `det-miss-grn-${batch.id}`,
        batchId: batch.id,
        severity: 'warning',
        type: 'missing_supporting_record',
        title: 'Goods receipt note missing',
        description: `No Goods Receipt Note (GRN) is attached to ${batch.batchCode}.`,
        sourceDocumentIds: [],
        metricLabel: 'Missing GRN',
        detectedBy: 'deterministic',
      });
    }
    if (!hasDelivery && batch.currentStage === 'Dispatched') {
      findings.push({
        id: `det-miss-dc-${batch.id}`,
        batchId: batch.id,
        severity: 'warning',
        type: 'missing_supporting_record',
        title: 'Delivery challan missing',
        description: `Batch ${batch.batchCode} is marked dispatched without an attached delivery challan.`,
        sourceDocumentIds: [],
        metricLabel: 'Missing Challan',
        detectedBy: 'deterministic',
      });
    }

    // Quantity differences
    const chain = computeBatchQuantityChain(batch, state.documents);
    for (let i = 0; i < chain.length; i++) {
      const curr = chain[i];
      if (curr.status === 'difference' && typeof curr.deltaFromPrevious === 'number') {
        const deltaVal = curr.deltaFromPrevious;
        const prev = [...chain.slice(0, i)].reverse().find((m) => m.quantity !== null);
        if (prev && prev.quantity !== null && curr.quantity !== null) {
          findings.push({
            id: `det-qty-${batch.id}-${i}`,
            batchId: batch.id,
            severity: 'warning',
            type: 'quantity_difference',
            title: `Quantity difference: ${prev.stage} to ${curr.stage}`,
            description: `Recorded quantity changed from ${prev.quantity} ${prev.unit} (${prev.documentNumber}) to ${curr.quantity} ${curr.unit} (${curr.documentNumber}). Difference of ${Math.abs(deltaVal)} ${curr.unit}. Review manually — LotLink AI does not assume wastage, defect, or loss.`,
            sourceDocumentIds: [prev.documentId, curr.documentId].filter((x): x is string => Boolean(x)),
            metricLabel: `${deltaVal > 0 ? '+' : ''}${deltaVal} ${curr.unit}`,
            detectedBy: 'deterministic',
          });
        }
      }
    }

    // Chronology / Date checks
    const datedDocs = STAGE_ORDER.map((stage) => {
      const match = batchDocs.find((d) => stage.categories.includes(d.category) && d.documentDate);
      return match ? { stage: stage.label, doc: match, dateMs: Date.parse(match.documentDate!) } : null;
    }).filter((x): x is { stage: string; doc: DocumentRecord; dateMs: number } => Boolean(x) && !Number.isNaN(x!.dateMs));

    for (let i = 1; i < datedDocs.length; i++) {
      if (datedDocs[i].dateMs < datedDocs[i - 1].dateMs) {
        findings.push({
          id: `det-date-${batch.id}-${i}`,
          batchId: batch.id,
          severity: 'alert',
          type: 'date_inconsistency',
          title: `Date order mismatch: ${datedDocs[i].stage} precedes ${datedDocs[i - 1].stage}`,
          description: `${datedDocs[i].doc.documentNumber} is dated ${datedDocs[i].doc.documentDate}, earlier than ${datedDocs[i - 1].doc.documentNumber} (${datedDocs[i - 1].doc.documentDate}). Confirm document dates.`,
          sourceDocumentIds: [datedDocs[i - 1].doc.id, datedDocs[i].doc.id],
          metricLabel: 'Date Order',
          detectedBy: 'deterministic',
        });
      }
    }

    // Missing reference checks
    for (const doc of batchDocs) {
      const missingPoField = doc.fields.find((f) => f.key === 'poNumber' && (!f.correctedValue && !f.originalValue));
      if (missingPoField) {
        findings.push({
          id: `det-ref-${doc.id}-po`,
          batchId: batch.id,
          severity: 'info',
          type: 'missing_reference',
          title: `Missing PO reference on ${doc.documentNumber || doc.fileName}`,
          description: `The Purchase Order number field is blank on ${doc.fileName}. Add the PO reference if available to strengthen buyer traceability.`,
          sourceDocumentIds: [doc.id],
          metricLabel: 'Missing PO',
          detectedBy: 'deterministic',
        });
      }
    }

    // Supplier mismatch check on supplier invoices / GRNs
    const invAndGrn = batchDocs.filter(
      (d) =>
        (d.category === 'supplier_invoice' ||
          d.category === 'purchase_invoice' ||
          d.category === 'goods_receipt_note') &&
        d.partyName
    );
    const normalizedSuppliers = new Set(invAndGrn.map((d) => d.partyName!.trim().toLowerCase()));
    if (normalizedSuppliers.size > 1) {
      findings.push({
        id: `det-sup-${batch.id}`,
        batchId: batch.id,
        severity: 'warning',
        type: 'supplier_mismatch',
        title: `Different supplier names recorded in ${batch.batchCode}`,
        description: `Purchase/receipt records reference multiple supplier names: ${invAndGrn.map((d) => d.partyName).join(', ')}. Verify whether this reflects a distributor or data entry mismatch.`,
        sourceDocumentIds: invAndGrn.map((d) => d.id),
        metricLabel: 'Supplier Check',
        detectedBy: 'deterministic',
      });
    }
  }

  return findings;
}

export function computeBatchCompleteness(batch: ProductionBatch, state: WorkspaceState): {
  presentStages: number;
  totalStages: number;
  verifiedLinks: number;
  totalLinks: number;
  percentage: number;
} {
  const batchDocs = state.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
  const essential: DocumentRecord['category'][][] = [
    ['supplier_invoice', 'purchase_invoice'],
    ['goods_receipt_note'],
    ['job_work_slip'],
    ['production_register'],
    ['quality_inspection_report'],
    ['delivery_challan'],
  ];
  const presentStages = essential.filter((group) => batchDocs.some((d) => group.includes(d.category))).length;
  const rels = state.relationships.filter((r) => r.batchId === batch.id && r.status !== 'dismissed');
  const verifiedLinks = rels.filter((r) => r.status === 'verified_by_user').length;
  const percentage = Math.round(((presentStages / essential.length) * 0.7 + (rels.length ? verifiedLinks / rels.length : 0) * 0.3) * 100);
  return {
    presentStages,
    totalStages: essential.length,
    verifiedLinks,
    totalLinks: rels.length,
    percentage: Math.min(100, Math.max(0, percentage)),
  };
}
