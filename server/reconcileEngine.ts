import crypto from 'node:crypto';
import type {
  DocumentRecord,
  EvidenceRelationship,
  ProductionBatch,
  QuantityStageMetric,
  ReconciliationFinding,
  WorkspaceState,
} from './types.ts';
import {
  RECONCILIATION_LOGIC_VERSION,
  STAGE_ORDER,
  computeSemanticQuantityChain,
} from './quantitySemantics.ts';

export { RECONCILIATION_LOGIC_VERSION };

export function isDemoDocument(doc: DocumentRecord): boolean {
  return doc.recordOrigin === 'demo' || (doc.recordOrigin === undefined && doc.isDemo === true);
}

export function isPendingReconciliation(doc: DocumentRecord): boolean {
  if (isDemoDocument(doc)) return false;
  return !doc.reconciliationStatus || doc.reconciliationStatus === 'pending_reconciliation';
}

export function isReconciliationCompleted(doc: DocumentRecord): boolean {
  if (isDemoDocument(doc)) return false;
  return Boolean(
    doc.reconciliationStatus &&
      doc.reconciliationStatus !== 'demo_historical' &&
      doc.reconciliationStatus !== 'pending_reconciliation'
  );
}

export function computeBatchQuantityChain(
  batch: ProductionBatch,
  documents: DocumentRecord[],
  scope: 'all' | 'demo' | 'live' = 'all'
): QuantityStageMetric[] {
  return computeSemanticQuantityChain(batch, documents, scope);
}

export function computeScopeFingerprint(batchId: string, docs: DocumentRecord[]): string {
  const canonical = docs
    .map((d) => ({
      id: d.id,
      cat: d.category,
      num: (d.documentNumber || '').trim().toUpperCase(),
      date: d.documentDate || '',
      party: (d.partyName || '').trim().toLowerCase(),
      po: (d.poNumber || '').trim().toUpperCase(),
      qty: typeof d.quantity === 'number' ? d.quantity : null,
      unit: (d.unit || '').trim().toLowerCase(),
      inputQty: typeof d.inputQuantity === 'number' ? d.inputQuantity : null,
      inputUnit: (d.inputUnit || '').trim().toLowerCase(),
      finishedOutQty: typeof d.finishedOutputQuantity === 'number' ? d.finishedOutputQuantity : null,
      finishedOutUnit: (d.finishedOutputUnit || '').trim().toLowerCase(),
      finishedOutCount: typeof d.finishedOutputCount === 'number' ? d.finishedOutputCount : null,
      nominalUnitWt: typeof d.nominalUnitWeight === 'number' ? d.nominalUnitWeight : null,
      processBalQty: typeof d.processBalanceQuantity === 'number' ? d.processBalanceQuantity : null,
      dispatchedCount: typeof d.dispatchedCount === 'number' ? d.dispatchedCount : null,
      inspectedCount: typeof d.inspectedCount === 'number' ? d.inspectedCount : null,
      acceptedCount: typeof d.acceptedCount === 'number' ? d.acceptedCount : null,
      heldCount: typeof d.heldCount === 'number' ? d.heldCount : null,
      inspectedWeight: typeof d.inspectedWeight === 'number' ? d.inspectedWeight : null,
      acceptedWeight: typeof d.acceptedWeight === 'number' ? d.acceptedWeight : null,
      heldWeight: typeof d.heldWeight === 'number' ? d.heldWeight : null,
      qcWeightUnit: (d.qcWeightUnit || '').trim().toLowerCase(),
      qcDispositionNote: (d.qcDispositionNote || '').trim().toLowerCase(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ logicVersion: RECONCILIATION_LOGIC_VERSION, batchId, canonical }))
    .digest('hex')
    .slice(0, 16);
}

function buildQuantityChainFindings(
  batch: ProductionBatch,
  chain: QuantityStageMetric[],
  scope: 'demo' | 'live',
  idPrefix: string,
  uploadSessionId?: string,
  reconciliationRunId?: string
): ReconciliationFinding[] {
  const out: ReconciliationFinding[] = [];
  const prodStage = chain.find((m) => m.stage === 'Production Register');
  const qcStage = chain.find((m) => m.stage === 'Quality Inspection');

  for (let i = 0; i < chain.length; i++) {
    const curr = chain[i];
    const prev = [...chain.slice(0, i)].reverse().find((m) => m.quantity !== null);
    const meta = {
      batchId: batch.id,
      detectedBy: 'deterministic' as const,
      scope,
      ...(uploadSessionId ? { uploadSessionId } : {}),
      ...(reconciliationRunId ? { reconciliationRunId } : {}),
    };

    if (curr.mappingNeedsReview) {
      out.push({
        id: `${idPrefix}-qtymap-${i}`,
        severity: 'alert',
        type: 'quantity_mapping_review',
        title: `Human review required: ${curr.stage} quantity mapping`,
        description:
          curr.mappingNote ||
          `Finished production output could not be confidently identified on ${curr.documentNumber || curr.stage}. Input quantity is never substituted for dispatch comparison.`,
        sourceDocumentIds: curr.documentId ? [curr.documentId] : [],
        metricLabel: 'Review Qty Map',
        ...meta,
      });
    }

    if (curr.stage === 'Production Register') {
      if (curr.inputStatus === 'difference' && typeof curr.inputDeltaFromPrevious === 'number' && prev) {
        const dVal = curr.inputDeltaFromPrevious;
        out.push({
          id: `${idPrefix}-qty-in-${i}`,
          severity: 'warning',
          type: 'quantity_difference',
          title: `Quantity difference: ${prev.stage} to ${curr.stage} (Input)`,
          description:
            curr.inputDeltaNote ||
            `Material issued changed from ${prev.quantity} ${prev.unit} (${prev.documentNumber}) to ${curr.inputQuantity} ${curr.inputUnit} (${curr.documentNumber}). Difference of ${Math.abs(dVal)} ${curr.inputUnit}. Review manually.`,
          sourceDocumentIds: [prev.documentId, curr.documentId].filter((x): x is string => Boolean(x)),
          metricLabel: `${dVal > 0 ? '+' : ''}${dVal} ${curr.inputUnit || curr.unit}`,
          ...meta,
        });
      }
      if (typeof curr.processBalanceQuantity === 'number' && curr.processBalanceQuantity !== 0) {
        out.push({
          id: `${idPrefix}-procbal-${i}`,
          severity: 'info',
          type: 'process_balance',
          title: `Production process balance: ${curr.documentNumber || curr.stage}`,
          description:
            curr.processBalanceNote ||
            `Process balance of ${Math.abs(curr.processBalanceQuantity)} ${curr.processBalanceUnit || curr.unit} between input (${curr.inputQuantity ?? '—'} ${curr.inputUnit || curr.unit}) and finished output (${curr.finishedOutputQuantity ?? '—'} ${curr.finishedOutputUnit || curr.unit}). Pending supervisor reconciliation.`,
          sourceDocumentIds: curr.documentId ? [curr.documentId] : [],
          metricLabel: `${Math.abs(curr.processBalanceQuantity)} ${curr.processBalanceUnit || curr.unit} balance`,
          ...meta,
        });
      }
      continue;
    }

    if (curr.stage === 'Quality Inspection') {
      const qcUnit = curr.pieceCountUnit || 'pcs';
      const wtUnit = curr.qcWeightUnit || 'kg';
      const nomTag = curr.qcWeightIsNominal ? ' nominal' : '';
      const hasCounts =
        typeof curr.pieceCount === 'number' ||
        typeof curr.acceptedCount === 'number' ||
        typeof curr.heldCount === 'number';
      if (hasCounts) {
        const parts: string[] = [];
        if (typeof curr.pieceCount === 'number') {
          parts.push(
            `${curr.pieceCount} ${qcUnit} presented${typeof curr.inspectedWeight === 'number' ? ` (${curr.inspectedWeight} ${wtUnit}${nomTag})` : ''}`
          );
        }
        if (typeof curr.acceptedCount === 'number') {
          parts.push(
            `${curr.acceptedCount} ${qcUnit} accepted${typeof curr.acceptedWeight === 'number' ? ` (${curr.acceptedWeight} ${wtUnit}${nomTag})` : ''}`
          );
        }
        if (typeof curr.heldCount === 'number' && curr.heldCount > 0) {
          parts.push(
            `${curr.heldCount} ${qcUnit} held${curr.qcDispositionNote ? ` for ${curr.qcDispositionNote}` : ''}${typeof curr.heldWeight === 'number' ? ` (${curr.heldWeight} ${wtUnit}${nomTag})` : ''}`
          );
        }
        const heldSummary =
          typeof curr.heldCount === 'number' && curr.heldCount > 0
            ? `${curr.acceptedCount ?? '—'} accepted / ${curr.heldCount} held`
            : `${curr.acceptedCount ?? curr.pieceCount ?? '—'} accepted`;
        out.push({
          id: `${idPrefix}-qcdisp-${i}`,
          severity: 'info',
          type: 'qc_disposition',
          title: `QC inspection summary: ${curr.documentNumber || curr.stage}`,
          description: `${parts.join(', ')}. ${
            typeof curr.heldCount === 'number' && curr.heldCount > 0
              ? 'Held pieces remain pending rework disposition — LotLink AI does not classify them as unexplained loss, scrap, or defect.'
              : 'All inspected pieces cleared.'
          }`,
          sourceDocumentIds: curr.documentId ? [curr.documentId] : [],
          metricLabel: heldSummary,
          ...meta,
        });
      }
      // Comparison 1: Production Register finished output -> QC quantity presented (ONLY flag if they actually differ)
      const prodRef = prodStage?.documentId ? prodStage : prev;
      if (typeof curr.pieceCountDeltaFromPrevious === 'number' && curr.pieceCountDeltaFromPrevious !== 0) {
        const pDelta = curr.pieceCountDeltaFromPrevious;
        out.push({
          id: `${idPrefix}-qcpcs-${i}`,
          severity: 'warning',
          type: 'piece_count_difference',
          title: `Piece count difference: Production Register to Quality Inspection (Presented)`,
          description:
            curr.pieceCountDeltaNote ||
            `QC presented count differs from Production Register finished units by ${pDelta > 0 ? '+' : ''}${pDelta} ${qcUnit}. Review manually.`,
          sourceDocumentIds: [prodRef?.documentId, curr.documentId].filter((x): x is string => Boolean(x)),
          metricLabel: `${pDelta > 0 ? '+' : ''}${pDelta} ${qcUnit}`,
          ...meta,
        });
      }
      if (typeof curr.deltaFromPrevious === 'number' && curr.deltaFromPrevious !== 0 && prodRef && curr.inspectedWeight !== null && curr.inspectedWeight !== undefined) {
        const deltaVal = curr.deltaFromPrevious;
        out.push({
          id: `${idPrefix}-qcwt-${i}`,
          severity: 'warning',
          type: 'quantity_difference',
          title: `Quantity difference: Production Register to Quality Inspection (Presented)`,
          description:
            curr.deltaNote ||
            `Weight changed from ${prodRef.finishedOutputQuantity ?? prodRef.quantity} ${prodRef.finishedOutputUnit || prodRef.unit} to ${curr.inspectedWeight} ${wtUnit}. Review manually.`,
          sourceDocumentIds: [prodRef.documentId, curr.documentId].filter((x): x is string => Boolean(x)),
          metricLabel: `${deltaVal > 0 ? '+' : ''}${deltaVal} ${wtUnit}`,
          ...meta,
        });
      }
      continue;
    }

    // Delivery Challan: ALWAYS anchor Production -> Delivery comparisons to Production Register (NEVER mislabel as QC -> Delivery!)
    if (curr.stage === 'Delivery Challan') {
      const prodBase = prodStage?.documentId ? prodStage : prev;
      const baseIds = [prodBase?.documentId, curr.documentId].filter((x): x is string => Boolean(x));
      if (curr.explainedByQcHeld && qcStage?.documentId && !baseIds.includes(qcStage.documentId)) {
        baseIds.push(qcStage.documentId);
      }

      if (curr.status === 'needs_review') {
        out.push({
          id: `${idPrefix}-qtyrev-${i}`,
          severity: 'warning',
          type: 'quantity_mapping_review',
          title: `Quantity comparison paused: Production Register to Delivery Challan`,
          description:
            curr.deltaNote ||
            `Cannot compare dispatched quantity against an unconfirmed Production Register output. Confirm finished output quantity before reconciling.`,
          sourceDocumentIds: baseIds,
          metricLabel: 'Needs Review',
          ...meta,
        });
      } else if (typeof curr.deltaFromPrevious === 'number' && curr.deltaFromPrevious !== 0 && prodBase && curr.quantity !== null) {
        const deltaVal = curr.deltaFromPrevious;
        const fromWt = prodBase.finishedOutputQuantity ?? prodBase.quantity;
        const fromUnit = prodBase.finishedOutputUnit || prodBase.unit;
        if (curr.explainedByQcHeld) {
          out.push({
            id: `${idPrefix}-qty-${i}`,
            severity: 'info',
            type: 'quantity_difference',
            title: `Production Register to Delivery Challan (explained by QC held)`,
            description:
              curr.deltaNote ||
              `Finished output (${fromWt} ${fromUnit}) vs Delivery Challan (${curr.quantity} ${curr.unit}): difference of ${Math.abs(deltaVal)} ${curr.unit}, explained by QC-held quantity. Not classified as unexplained loss, scrap, or defect.`,
            sourceDocumentIds: baseIds,
            metricLabel: `${deltaVal > 0 ? '+' : ''}${deltaVal} ${curr.unit} (QC held)`,
            ...meta,
          });
        } else {
          out.push({
            id: `${idPrefix}-qty-${i}`,
            severity: 'warning',
            type: 'quantity_difference',
            title: `Quantity difference: Production Register to Delivery Challan`,
            description:
              curr.deltaNote ||
              `Finished output changed from ${fromWt} ${fromUnit} (${prodBase.documentNumber}) to ${curr.quantity} ${curr.unit} (${curr.documentNumber}). Difference of ${Math.abs(deltaVal)} ${curr.unit}. Review manually — LotLink AI does not assume wastage, scrap, loss, or defect.`,
            sourceDocumentIds: baseIds,
            metricLabel: `${deltaVal > 0 ? '+' : ''}${deltaVal} ${curr.unit}`,
            ...meta,
          });
        }
      }

      if (typeof curr.pieceCountDeltaFromPrevious === 'number' && curr.pieceCountDeltaFromPrevious !== 0) {
        const pDelta = curr.pieceCountDeltaFromPrevious;
        const pUnit = curr.pieceCountUnit || 'pcs';
        out.push({
          id: `${idPrefix}-pcs-${i}`,
          severity: curr.explainedByQcHeld ? 'info' : 'warning',
          type: 'piece_count_difference',
          title: curr.explainedByQcHeld
            ? `Piece count variance: Production Register to Delivery Challan (explained by QC held)`
            : `Piece count difference: Production Register to Delivery Challan`,
          description:
            curr.pieceCountDeltaNote ||
            `Finished unit count changed by ${Math.abs(pDelta)} ${pUnit} between Production Register and Delivery Challan (${curr.documentNumber}). Review manually — LotLink AI does not assume defect or loss.`,
          sourceDocumentIds: baseIds,
          metricLabel: curr.explainedByQcHeld
            ? `${pDelta > 0 ? '+' : ''}${pDelta} ${pUnit} (QC held)`
            : `${pDelta > 0 ? '+' : ''}${pDelta} ${pUnit}`,
          ...meta,
        });
      }

      // Separate Comparison 2: ONLY flag QC Accepted -> Delivery Challan if they actually differ
      if (qcStage?.documentId) {
        if (typeof curr.qcAcceptedToDeliveryWeightDelta === 'number' && curr.qcAcceptedToDeliveryWeightDelta !== 0) {
          const d = curr.qcAcceptedToDeliveryWeightDelta;
          out.push({
            id: `${idPrefix}-qcdc-wt-${i}`,
            severity: 'warning',
            type: 'quantity_difference',
            title: `Quantity difference: Quality Inspection (Accepted) to Delivery Challan`,
            description: curr.qcAcceptedToDeliveryNote || `QC accepted weight differs from Delivery Challan by ${Math.abs(d)} ${curr.unit}.`,
            sourceDocumentIds: [qcStage.documentId, curr.documentId].filter((x): x is string => Boolean(x)),
            metricLabel: `${d > 0 ? '+' : ''}${d} ${curr.unit}`,
            ...meta,
          });
        }
        if (typeof curr.qcAcceptedToDeliveryPieceDelta === 'number' && curr.qcAcceptedToDeliveryPieceDelta !== 0) {
          const pd = curr.qcAcceptedToDeliveryPieceDelta;
          const pUnit = curr.pieceCountUnit || 'pcs';
          out.push({
            id: `${idPrefix}-qcdc-pcs-${i}`,
            severity: 'warning',
            type: 'piece_count_difference',
            title: `Piece count difference: Quality Inspection (Accepted) to Delivery Challan`,
            description: curr.qcAcceptedToDeliveryNote || `QC accepted pieces differ from Delivery Challan by ${Math.abs(pd)} ${pUnit}.`,
            sourceDocumentIds: [qcStage.documentId, curr.documentId].filter((x): x is string => Boolean(x)),
            metricLabel: `${pd > 0 ? '+' : ''}${pd} ${pUnit}`,
            ...meta,
          });
        }
      }
      continue;
    }

    if (curr.status === 'needs_review') {
      out.push({
        id: `${idPrefix}-qtyrev-${i}`,
        severity: 'warning',
        type: 'quantity_mapping_review',
        title: `Quantity comparison paused: ${prev?.stage || 'Previous stage'} to ${curr.stage}`,
        description:
          curr.deltaNote ||
          `Cannot compare quantity without confirmed reference values. Review manually.`,
        sourceDocumentIds: [prev?.documentId, curr.documentId].filter((x): x is string => Boolean(x)),
        metricLabel: 'Needs Review',
        ...meta,
      });
    } else if (curr.status === 'difference' && typeof curr.deltaFromPrevious === 'number' && prev && prev.quantity !== null && curr.quantity !== null) {
      const deltaVal = curr.deltaFromPrevious;
      out.push({
        id: `${idPrefix}-qty-${i}`,
        severity: 'warning',
        type: 'quantity_difference',
        title: `Quantity difference: ${prev.stage} to ${curr.stage}`,
        description:
          curr.deltaNote ||
          `Recorded quantity changed from ${prev.quantity} ${prev.unit} (${prev.documentNumber}) to ${curr.quantity} ${curr.unit} (${curr.documentNumber}). Difference of ${Math.abs(deltaVal)} ${curr.unit}. Review manually — LotLink AI does not assume wastage, scrap, loss, or defect.`,
        sourceDocumentIds: [prev.documentId, curr.documentId].filter((x): x is string => Boolean(x)),
        metricLabel: `${deltaVal > 0 ? '+' : ''}${deltaVal} ${curr.unit}`,
        ...meta,
      });
    }

    if (typeof curr.pieceCountDeltaFromPrevious === 'number' && curr.pieceCountDeltaFromPrevious !== 0) {
      const pDelta = curr.pieceCountDeltaFromPrevious;
      const pUnit = curr.pieceCountUnit || 'pcs';
      out.push({
        id: `${idPrefix}-pcs-${i}`,
        severity: 'warning',
        type: 'piece_count_difference',
        title: `Piece count difference: ${prev?.stage || 'Previous stage'} to ${curr.stage}`,
        description:
          curr.pieceCountDeltaNote ||
          `Unit count changed by ${Math.abs(pDelta)} ${pUnit} at ${curr.stage} (${curr.documentNumber}). Review manually — LotLink AI does not assume defect or loss.`,
        sourceDocumentIds: [prev?.documentId, curr.documentId].filter((x): x is string => Boolean(x)),
        metricLabel: `${pDelta > 0 ? '+' : ''}${pDelta} ${pUnit}`,
        ...meta,
      });
    }
  }
  return out;
}

/**
 * Deterministically builds canonical relationship records and explanations strictly from the current
 * reconciliation run's structured quantities. Guarantees explanations NEVER go stale (e.g. never reuse
 * 95 -> 88 kg / 7 kg when finished output is 90 kg -> 88 kg / 2 kg) and explicitly distinguishes raw
 * material from finished product.
 */
export function buildCanonicalChainRelationships(
  batch: ProductionBatch,
  docs: DocumentRecord[],
  chain: QuantityStageMetric[],
  runId: string,
  uploadSessionId: string
): EvidenceRelationship[] {
  const byStage = new Map<string, QuantityStageMetric>();
  for (const s of chain) {
    if (s.documentId) byStage.set(s.stage, s);
  }
  const byId = new Map<string, DocumentRecord>();
  for (const d of docs) byId.set(d.id, d);

  const rawLabel = batch.rawMaterial || 'raw material';
  const finishedLabel = batch.productName || 'finished product';
  const rels: EvidenceRelationship[] = [];

  const inv = byStage.get('Supplier Invoice');
  const grn = byStage.get('Goods Receipt Note');
  const jw = byStage.get('Job-Work Slip');
  const prod = byStage.get('Production Register');
  const qc = byStage.get('Quality Inspection');
  const dc = byStage.get('Delivery Challan');

  if (inv?.documentId && grn?.documentId) {
    const invDoc = byId.get(inv.documentId);
    const grnDoc = byId.get(grn.documentId);
    const hasDelta = inv.quantity !== null && grn.quantity !== null;
    const diff = hasDelta ? Number((grn.quantity! - inv.quantity!).toFixed(2)) : 0;
    const mat = invDoc?.materialDescription || rawLabel;
    rels.push({
      id: `rel-live-${runId}-inv-grn`,
      batchId: batch.id,
      sourceDocumentId: inv.documentId,
      targetDocumentId: grn.documentId,
      kind: 'invoice_to_grn',
      title: 'Supplier Invoice → Goods Receipt Note',
      rationale: `Raw material (${mat}) from ${inv.documentNumber || invDoc?.fileName} compared against store receipt ${grn.documentNumber || grnDoc?.fileName}: ${inv.quantity ?? '—'} ${inv.unit} invoiced → ${grn.quantity ?? '—'} ${grn.unit} received${diff === 0 ? ' (exact match).' : ` (difference of ${Math.abs(diff)} ${grn.unit}).`}`,
      origin: 'deterministic',
      scope: 'live',
      uploadSessionId,
      reconciliationRunId: runId,
      status: diff === 0 ? 'ai_suggested' : 'inconsistent_info',
      quantityDelta: hasDelta
        ? {
            fromValue: inv.quantity!,
            toValue: grn.quantity!,
            unit: grn.unit,
            difference: diff,
            note: diff === 0 ? 'Invoice quantity matches received quantity.' : `Difference of ${Math.abs(diff)} ${grn.unit} between invoice and GRN.`,
          }
        : undefined,
    });
  }

  if (grn?.documentId && jw?.documentId) {
    const grnDoc = byId.get(grn.documentId);
    const jwDoc = byId.get(jw.documentId);
    const hasDelta = grn.quantity !== null && jw.quantity !== null;
    const diff = hasDelta ? Number((jw.quantity! - grn.quantity!).toFixed(2)) : 0;
    const mat = jwDoc?.materialDescription || grnDoc?.materialDescription || rawLabel;
    rels.push({
      id: `rel-live-${runId}-grn-jw`,
      batchId: batch.id,
      sourceDocumentId: grn.documentId,
      targetDocumentId: jw.documentId,
      kind: 'grn_to_job_work',
      title: 'Goods Receipt Note → Job-Work Slip',
      rationale: `Raw material (${mat}) received (${grn.quantity ?? '—'} ${grn.unit}) vs issued for processing on ${jw.documentNumber || jwDoc?.fileName} (${jw.quantity ?? '—'} ${jw.unit})${diff === 0 ? ' (exact match).' : ` — difference of ${Math.abs(diff)} ${jw.unit}. ${jw.deltaNote || 'Review manually (may be retained in stores).'}`}`,
      origin: 'deterministic',
      scope: 'live',
      uploadSessionId,
      reconciliationRunId: runId,
      status: diff === 0 ? 'ai_suggested' : 'inconsistent_info',
      quantityDelta: hasDelta
        ? {
            fromValue: grn.quantity!,
            toValue: jw.quantity!,
            unit: jw.unit,
            difference: diff,
            note: jw.deltaNote || (diff === 0 ? 'Received quantity matches material issued.' : `Difference of ${Math.abs(diff)} ${jw.unit}.`),
          }
        : undefined,
    });
  }

  if (jw?.documentId && prod?.documentId) {
    const jwDoc = byId.get(jw.documentId);
    const prodDoc = byId.get(prod.documentId);
    const inQty = prod.inputQuantity ?? null;
    const inUnit = prod.inputUnit || prod.unit;
    const hasDelta = jw.quantity !== null && inQty !== null;
    const diff = hasDelta ? Number((inQty! - jw.quantity!).toFixed(2)) : 0;
    const balNote =
      typeof prod.processBalanceQuantity === 'number' && prod.processBalanceQuantity !== 0
        ? ` Internal process balance of ${Math.abs(prod.processBalanceQuantity)} ${prod.processBalanceUnit || inUnit} (${inQty ?? '—'} ${inUnit} raw material input → ${prod.finishedOutputQuantity ?? '—'} ${prod.finishedOutputUnit || inUnit} finished ${finishedLabel}) is tracked separately pending supervisor reconciliation.`
        : '';
    rels.push({
      id: `rel-live-${runId}-jw-prod`,
      batchId: batch.id,
      sourceDocumentId: jw.documentId,
      targetDocumentId: prod.documentId,
      kind: 'job_work_to_production',
      title: 'Job-Work Slip → Production Register',
      rationale: `Raw material (${rawLabel}) issued on ${jw.documentNumber || jwDoc?.fileName} (${jw.quantity ?? '—'} ${jw.unit}) compared against production input on ${prod.documentNumber || prodDoc?.fileName} (${inQty ?? '—'} ${inUnit})${diff === 0 ? ' — exact match.' : ` — difference of ${Math.abs(diff)} ${inUnit}.`}${balNote}`,
      origin: 'deterministic',
      scope: 'live',
      uploadSessionId,
      reconciliationRunId: runId,
      status: prod.mappingNeedsReview ? 'pending_review' : diff === 0 ? 'ai_suggested' : 'inconsistent_info',
      quantityDelta: hasDelta
        ? {
            fromValue: jw.quantity!,
            toValue: inQty!,
            unit: inUnit,
            difference: diff,
            note: diff === 0 ? 'Material issued matches raw material input on Production Register.' : prod.inputDeltaNote || `Difference of ${Math.abs(diff)} ${inUnit}.`,
          }
        : undefined,
    });
  }

  if (prod?.documentId && qc?.documentId) {
    const prodDoc = byId.get(prod.documentId);
    const qcDoc = byId.get(qc.documentId);
    const finishedPcs = prod.pieceCount ?? null;
    const presentedPcs = qc.pieceCount ?? null;
    const finishedWt = prod.finishedOutputQuantity ?? null;
    const presentedWt = qc.inspectedWeight ?? qc.quantity ?? null;
    const wtUnit = qc.qcWeightUnit || prod.finishedOutputUnit || prod.unit || 'kg';
    const nomTag = qc.qcWeightIsNominal ? ' nominal' : '';
    const qcUnit = qc.pieceCountUnit || prod.pieceCountUnit || 'pcs';
    const acceptedPcs = qc.acceptedCount ?? null;
    const acceptedWt = qc.acceptedWeight ?? null;
    const heldPcs = qc.heldCount ?? null;
    const heldWt = qc.heldWeight ?? null;
    const disp = qc.qcDispositionNote;
    const hasPieceDelta = finishedPcs !== null && presentedPcs !== null;
    const pcDiff = hasPieceDelta ? Number((presentedPcs! - finishedPcs!).toFixed(2)) : 0;
    const hasWeightDelta = finishedWt !== null && presentedWt !== null && (prod.finishedOutputUnit || prod.unit).toLowerCase() === wtUnit.toLowerCase();
    const wtDiff = hasWeightDelta ? Number((presentedWt! - finishedWt!).toFixed(2)) : 0;

    const dispText =
      acceptedPcs !== null || heldPcs !== null
        ? ` Separate QC disposition: ${acceptedPcs ?? '—'} ${qcUnit} accepted${acceptedWt !== null ? ` (${acceptedWt} ${wtUnit}${nomTag})` : ''}${typeof heldPcs === 'number' && heldPcs > 0 ? `, ${heldPcs} ${qcUnit} held${disp ? ` for ${disp}` : ''}${heldWt !== null ? ` (${heldWt} ${wtUnit}${nomTag})` : ''}` : ''}.`
        : '';

    rels.push({
      id: `rel-live-${runId}-prod-qc`,
      batchId: batch.id,
      sourceDocumentId: prod.documentId,
      targetDocumentId: qc.documentId,
      kind: 'production_to_quality',
      title: 'Production Register → Quality Inspection (Presented)',
      rationale: `Finished product (${finishedLabel}) output on ${prod.documentNumber || prodDoc?.fileName} (${finishedWt !== null ? `${finishedWt} ${wtUnit} / ` : ''}${finishedPcs ?? '—'} ${qcUnit}) vs QC quantity presented on ${qc.documentNumber || qcDoc?.fileName} (${presentedWt !== null ? `${presentedWt} ${wtUnit}${nomTag} / ` : ''}${presentedPcs ?? '—'} ${qcUnit})${(!hasWeightDelta || wtDiff === 0) && (!hasPieceDelta || pcDiff === 0) ? ' — difference = 0 (exact match).' : ' — difference detected.'}${dispText}`,
      origin: 'deterministic',
      scope: 'live',
      uploadSessionId,
      reconciliationRunId: runId,
      status: pcDiff !== 0 || wtDiff !== 0 ? 'pending_review' : 'ai_suggested',
      quantityDelta: hasWeightDelta
        ? {
            fromValue: finishedWt!,
            toValue: presentedWt!,
            unit: wtUnit,
            difference: wtDiff,
            note: wtDiff === 0 ? `Finished output matches QC presented weight (${presentedWt} ${wtUnit}${nomTag}; difference = 0).` : `Weight difference of ${Math.abs(wtDiff)} ${wtUnit} between finished output and QC presented weight.`,
          }
        : undefined,
      pieceCountDelta: hasPieceDelta
        ? {
            fromValue: finishedPcs!,
            toValue: presentedPcs!,
            unit: qcUnit,
            difference: pcDiff,
            note: pcDiff === 0 ? `Presented count matches finished units (${finishedPcs} ${qcUnit}; difference = 0).${dispText}` : qc.pieceCountDeltaNote || `Difference of ${Math.abs(pcDiff)} ${qcUnit}.`,
          }
        : undefined,
    });
  }

  if (qc?.documentId && dc?.documentId) {
    const qcDoc = byId.get(qc.documentId);
    const dcDoc = byId.get(dc.documentId);
    const qcAccepted = qc.acceptedCount ?? null;
    const qcAcceptedWt = qc.acceptedWeight ?? null;
    const wtUnit = qc.qcWeightUnit || dc.unit || 'kg';
    const nomTag = qc.qcWeightIsNominal ? ' nominal' : '';
    const dcPcs = dc.pieceCount ?? null;
    const dcWt = dc.quantity ?? null;
    const qcUnit = dc.pieceCountUnit || qc.pieceCountUnit || 'pcs';
    const hasPieceDelta = qcAccepted !== null && dcPcs !== null;
    const pcDiff = hasPieceDelta ? Number((dcPcs! - qcAccepted!).toFixed(2)) : 0;
    const hasWeightDelta = qcAcceptedWt !== null && dcWt !== null && wtUnit.toLowerCase() === dc.unit.toLowerCase();
    const wtDiff = hasWeightDelta ? Number((dcWt! - qcAcceptedWt!).toFixed(2)) : 0;
    const heldText =
      typeof qc.heldCount === 'number' && qc.heldCount > 0
        ? ` (${qc.heldCount} ${qcUnit}${qc.heldWeight !== null && qc.heldWeight !== undefined ? ` / ${qc.heldWeight} ${wtUnit}${nomTag}` : ''} held${qc.qcDispositionNote ? ` for ${qc.qcDispositionNote}` : ''}).`
        : '.';
    rels.push({
      id: `rel-live-${runId}-qc-dc`,
      batchId: batch.id,
      sourceDocumentId: qc.documentId,
      targetDocumentId: dc.documentId,
      kind: 'quality_to_delivery',
      title: 'Quality Inspection (Accepted) → Delivery Challan',
      rationale: `QC accepted quantity of finished product (${finishedLabel}) on ${qc.documentNumber || qcDoc?.fileName} (${qcAcceptedWt !== null ? `${qcAcceptedWt} ${wtUnit}${nomTag} / ` : ''}${qcAccepted ?? '—'} ${qcUnit}) vs Delivery Challan ${dc.documentNumber || dcDoc?.fileName} (${dcWt !== null ? `${dcWt} ${dc.unit} / ` : ''}${dcPcs ?? '—'} ${qcUnit})${(!hasWeightDelta || wtDiff === 0) && (!hasPieceDelta || pcDiff === 0) ? ` — difference = 0 (exact match)${heldText}` : ` — difference detected${heldText}`}`,
      origin: 'deterministic',
      scope: 'live',
      uploadSessionId,
      reconciliationRunId: runId,
      status: pcDiff === 0 && wtDiff === 0 ? 'ai_suggested' : 'inconsistent_info',
      quantityDelta: hasWeightDelta
        ? {
            fromValue: qcAcceptedWt!,
            toValue: dcWt!,
            unit: dc.unit,
            difference: wtDiff,
            note: wtDiff === 0 ? `Dispatched weight matches QC-accepted weight (${dcWt} ${dc.unit}; difference = 0).` : `Difference of ${Math.abs(wtDiff)} ${dc.unit} between QC-accepted weight and dispatched weight.`,
          }
        : undefined,
      pieceCountDelta: hasPieceDelta
        ? {
            fromValue: qcAccepted!,
            toValue: dcPcs!,
            unit: qcUnit,
            difference: pcDiff,
            note: pcDiff === 0 ? `Dispatched pieces match QC-accepted count (${qcAccepted} ${qcUnit}; difference = 0).` : `Difference of ${Math.abs(pcDiff)} ${qcUnit} between QC-accepted and dispatched pieces.`,
          }
        : undefined,
    });
  }

  if (prod?.documentId && dc?.documentId) {
    const prodDoc = byId.get(prod.documentId);
    const dcDoc = byId.get(dc.documentId);
    const outQty = prod.finishedOutputQuantity ?? null;
    const outUnit = prod.finishedOutputUnit || prod.unit;
    const dcQty = dc.quantity ?? null;
    const hasQtyDelta = outQty !== null && dcQty !== null && outUnit.toLowerCase() === dc.unit.toLowerCase();
    const diff = hasQtyDelta ? Number((dcQty! - outQty!).toFixed(2)) : 0;

    const prodPcs = prod.pieceCount ?? null;
    const dcPcs = dc.pieceCount ?? null;
    const pcUnit = dc.pieceCountUnit || prod.pieceCountUnit || 'pcs';
    const hasPieceDelta = prodPcs !== null && dcPcs !== null;
    const pcDiff = hasPieceDelta ? Number((dcPcs! - prodPcs!).toFixed(2)) : 0;

    const nomTag = qc?.qcWeightIsNominal ? ' nominal' : '';
    const qcExplains = Boolean(dc.explainedByQcHeld);
    const qcContext =
      qc?.documentNumber && qc.acceptedCount !== null && qc.acceptedCount !== undefined
        ? qcExplains
          ? ` Explained by ${qc.heldCount ?? 0} ${pcUnit}${qc.heldWeight !== null && qc.heldWeight !== undefined ? ` (${qc.heldWeight} ${qc.qcWeightUnit || dc.unit}${nomTag})` : ''} held${qc.qcDispositionNote ? ` for ${qc.qcDispositionNote}` : ''} on QC report ${qc.documentNumber} (${qc.pieceCount ?? prodPcs ?? '—'} ${pcUnit} presented / ${qc.acceptedCount} ${pcUnit} accepted). Not classified as unexplained loss, scrap, or defect.`
          : ` QC report ${qc.documentNumber} records ${qc.pieceCount ?? prodPcs ?? '—'} ${pcUnit} presented, ${qc.acceptedCount} ${pcUnit} accepted, and ${qc.heldCount ?? 0} ${pcUnit} held${qc.qcDispositionNote ? ` for ${qc.qcDispositionNote}` : ''}.`
        : '';

    const weightPhrase = prod.mappingNeedsReview
      ? `Finished output weight on ${prod.documentNumber || prodDoc?.fileName} requires human review (raw material input ${prod.inputQuantity ?? '—'} ${prod.inputUnit || outUnit} is NOT substituted).`
      : `Finished product (${finishedLabel}) output on ${prod.documentNumber || prodDoc?.fileName} (${outQty ?? '—'} ${outUnit}${prodPcs !== null ? ` / ${prodPcs} ${pcUnit}` : ''}) compared against Delivery Challan ${dc.documentNumber || dcDoc?.fileName} (${dcQty ?? '—'} ${dc.unit}${dcPcs !== null ? ` / ${dcPcs} ${pcUnit}` : ''})${hasQtyDelta ? (diff === 0 ? ' — exact weight match.' : ` — weight difference of ${Math.abs(diff)} ${dc.unit}.`) : '.'}`;

    rels.push({
      id: `rel-live-${runId}-prod-dc`,
      batchId: batch.id,
      sourceDocumentId: prod.documentId,
      targetDocumentId: dc.documentId,
      kind: 'production_to_delivery',
      title: 'Production Register → Delivery Challan',
      rationale: `${weightPhrase}${hasPieceDelta && pcDiff !== 0 ? ` Piece count difference: ${Math.abs(pcDiff)} ${pcUnit} (${prodPcs} → ${dcPcs} ${pcUnit}).` : ''}${qcContext} (Raw material input ${rawLabel} is tracked separately.)`,
      origin: 'deterministic',
      scope: 'live',
      uploadSessionId,
      reconciliationRunId: runId,
      status: prod.mappingNeedsReview
        ? 'pending_review'
        : (diff === 0 && pcDiff === 0) || qcExplains
          ? 'ai_suggested'
          : 'pending_review',
      quantityDelta: hasQtyDelta
        ? {
            fromValue: outQty!,
            toValue: dcQty!,
            unit: dc.unit,
            difference: diff,
            note:
              diff === 0
                ? 'Finished production output matches dispatched weight.'
                : `Difference of ${Math.abs(diff)} ${dc.unit} between finished production output (${outQty} ${outUnit}) and Delivery Challan (${dcQty} ${dc.unit}).${qcContext || ' Review manually — LotLink AI does not assume defect or loss.'}`,
          }
        : undefined,
      pieceCountDelta: hasPieceDelta
        ? {
            fromValue: prodPcs!,
            toValue: dcPcs!,
            unit: pcUnit,
            difference: pcDiff,
            note:
              pcDiff === 0
                ? `Finished piece count matches dispatched units (${prodPcs} ${pcUnit}).`
                : `Difference of ${Math.abs(pcDiff)} ${pcUnit} between finished units (${prodPcs} ${pcUnit}) and dispatched units (${dcPcs} ${pcUnit}).${qcContext}`,
          }
        : undefined,
    });
  }

  return rels;
}

/**
 * Deterministic reconciliation strictly over DEMO / HISTORICAL records.
 * Keeps preloaded demonstration findings completely isolated from new live uploads.
 */
export function runDeterministicReconciliation(state: WorkspaceState): ReconciliationFinding[] {
  const findings: ReconciliationFinding[] = [];
  const demoDocs = state.documents.filter((d) => isDemoDocument(d));

  // Duplicate check strictly within demo records
  const seenDocNumbers = new Map<string, DocumentRecord[]>();
  for (const doc of demoDocs) {
    const num = (doc.documentNumber || '').trim().toUpperCase();
    if (!num) continue;
    const list = seenDocNumbers.get(num) ?? [];
    list.push(doc);
    seenDocNumbers.set(num, list);
  }
  for (const [num, docs] of seenDocNumbers.entries()) {
    if (docs.length > 1) {
      findings.push({
        id: `det-demo-dup-${num.replace(/[^A-Z0-9]/g, '')}`,
        batchId: docs[0].batchId || 'unassigned',
        severity: 'alert',
        type: 'duplicate_document_number',
        title: `Duplicate document number detected: ${num}`,
        description: `${docs.length} demonstration records share reference number ${num}.`,
        sourceDocumentIds: docs.map((d) => d.id),
        metricLabel: `${docs.length} records`,
        detectedBy: 'deterministic',
        scope: 'demo',
      });
    }
  }

  for (const batch of state.batches) {
    const batchDemoDocs = demoDocs.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
    if (batchDemoDocs.length === 0) continue;

    // Missing supporting records (demo scope only)
    const hasQuality = batchDemoDocs.some((d) => d.category === 'quality_inspection_report');
    const hasGrn = batchDemoDocs.some((d) => d.category === 'goods_receipt_note');
    const hasInvoice = batchDemoDocs.some(
      (d) => d.category === 'supplier_invoice' || d.category === 'purchase_invoice'
    );
    const hasDelivery = batchDemoDocs.some((d) => d.category === 'delivery_challan');

    if (!hasQuality) {
      findings.push({
        id: `det-miss-qc-${batch.id}`,
        batchId: batch.id,
        severity: 'alert',
        type: 'missing_supporting_record',
        title: 'Quality inspection report not found',
        description: `Quality inspection report not found in the historical demonstration records for ${batch.batchCode}. Upload the inspection sheet to close this gap.`,
        sourceDocumentIds: [],
        metricLabel: 'Missing QC',
        detectedBy: 'deterministic',
        scope: 'demo',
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
        scope: 'demo',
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
        scope: 'demo',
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
        scope: 'demo',
      });
    }

    // Semantic quantity reconciliation findings (demo scope only)
    const chain = computeBatchQuantityChain(batch, demoDocs, 'demo');
    findings.push(...buildQuantityChainFindings(batch, chain, 'demo', `det-${batch.id}`));

    // Chronology / Date checks (demo scope only)
    const datedDocs = STAGE_ORDER.map((stage) => {
      const match = batchDemoDocs.find((d) => stage.categories.includes(d.category) && d.documentDate);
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
          scope: 'demo',
        });
      }
    }

    // Missing reference checks (demo scope only)
    for (const doc of batchDemoDocs) {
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
          scope: 'demo',
        });
      }
    }

    // Supplier mismatch check (demo scope only)
    const invAndGrn = batchDemoDocs.filter(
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
        scope: 'demo',
      });
    }
  }

  // Preserve persisted live findings generated by explicit reconciliation runs
  const persistedLiveFindings = (state.findings || []).filter((f) => f.scope === 'live');
  return [...findings, ...persistedLiveFindings];
}

/**
 * Deterministic reconciliation strictly scoped to eligible newly uploaded documents
 * for a single batch and upload session. Never mixes demo documents into live runs,
 * except for read-only potential-duplicate reference warnings.
 */
export function runScopedLiveReconciliation(
  state: WorkspaceState,
  batch: ProductionBatch,
  eligibleDocs: DocumentRecord[],
  runId: string,
  uploadSessionId: string
): ReconciliationFinding[] {
  const findings: ReconciliationFinding[] = [];
  const docIdSet = new Set(eligibleDocs.map((d) => d.id));

  // 1. Potential duplicate document numbers (checked within upload session AND read-only against existing records)
  for (const doc of eligibleDocs) {
    const num = (doc.documentNumber || '').trim().toUpperCase();
    if (!num) continue;
    const matches = state.documents.filter(
      (other) => other.id !== doc.id && (other.documentNumber || '').trim().toUpperCase() === num
    );
    if (matches.length > 0) {
      const hasDemoMatch = matches.some((m) => isDemoDocument(m));
      findings.push({
        id: `live-${runId}-dup-${doc.id}`,
        batchId: batch.id,
        severity: 'alert',
        type: 'duplicate_document_number',
        title: `Potential duplicate document number: ${num}`,
        description: `${doc.fileName} shares reference number ${num} with ${matches.length} existing record${matches.length === 1 ? '' : 's'}${hasDemoMatch ? ' (including a historical demo record)' : ''}. Flagged for human review without auto-merging or rejecting.`,
        sourceDocumentIds: [doc.id, ...matches.map((m) => m.id)],
        metricLabel: 'Duplicate Ref',
        detectedBy: 'deterministic',
        scope: 'live',
        uploadSessionId,
        reconciliationRunId: runId,
      });
    }
  }

  // 2. Semantic quantity differences strictly across eligible live docs
  const chain = computeBatchQuantityChain(batch, eligibleDocs, 'live');
  findings.push(
    ...buildQuantityChainFindings(batch, chain, 'live', `live-${runId}`, uploadSessionId, runId)
  );

  // 3. Date chronology inconsistencies strictly across eligible live docs
  const datedDocs = STAGE_ORDER.map((stage) => {
    const match = eligibleDocs.find((d) => stage.categories.includes(d.category) && d.documentDate);
    return match ? { stage: stage.label, doc: match, dateMs: Date.parse(match.documentDate!) } : null;
  }).filter((x): x is { stage: string; doc: DocumentRecord; dateMs: number } => Boolean(x) && !Number.isNaN(x!.dateMs));

  for (let i = 1; i < datedDocs.length; i++) {
    if (datedDocs[i].dateMs < datedDocs[i - 1].dateMs) {
      findings.push({
        id: `live-${runId}-date-${i}`,
        batchId: batch.id,
        severity: 'alert',
        type: 'date_inconsistency',
        title: `Date order mismatch: ${datedDocs[i].stage} precedes ${datedDocs[i - 1].stage}`,
        description: `${datedDocs[i].doc.documentNumber || datedDocs[i].doc.fileName} is dated ${datedDocs[i].doc.documentDate}, earlier than ${datedDocs[i - 1].doc.documentNumber || datedDocs[i - 1].doc.fileName} (${datedDocs[i - 1].doc.documentDate}). Confirm document dates.`,
        sourceDocumentIds: [datedDocs[i - 1].doc.id, datedDocs[i].doc.id],
        metricLabel: 'Date Order',
        detectedBy: 'deterministic',
        scope: 'live',
        uploadSessionId,
        reconciliationRunId: runId,
      });
    }
  }

  // 4. Missing PO reference check across eligible live docs
  for (const doc of eligibleDocs) {
    const poBlank =
      !doc.poNumber &&
      (doc.category === 'supplier_invoice' ||
        doc.category === 'purchase_invoice' ||
        doc.category === 'goods_receipt_note' ||
        doc.category === 'production_register');
    if (poBlank) {
      findings.push({
        id: `live-${runId}-po-${doc.id}`,
        batchId: batch.id,
        severity: 'info',
        type: 'missing_reference',
        title: `Missing PO reference on ${doc.documentNumber || doc.fileName}`,
        description: `No Purchase Order reference was found on ${doc.fileName}. Add the PO number if available to strengthen buyer traceability.`,
        sourceDocumentIds: [doc.id],
        metricLabel: 'Missing PO',
        detectedBy: 'deterministic',
        scope: 'live',
        uploadSessionId,
        reconciliationRunId: runId,
      });
    }
  }

  // 5. Supplier mismatch check across eligible live docs
  const invAndGrn = eligibleDocs.filter(
    (d) =>
      (d.category === 'supplier_invoice' ||
        d.category === 'purchase_invoice' ||
        d.category === 'goods_receipt_note') &&
      d.partyName
  );
  const normalizedSuppliers = new Set(invAndGrn.map((d) => d.partyName!.trim().toLowerCase()));
  if (normalizedSuppliers.size > 1) {
    findings.push({
      id: `live-${runId}-sup`,
      batchId: batch.id,
      severity: 'warning',
      type: 'supplier_mismatch',
      title: `Different supplier names recorded in uploaded session`,
      description: `Uploaded purchase/receipt documents reference multiple supplier names: ${invAndGrn.map((d) => d.partyName).join(', ')}. Verify whether this reflects a distributor or data entry mismatch.`,
      sourceDocumentIds: invAndGrn.map((d) => d.id),
      metricLabel: 'Supplier Check',
      detectedBy: 'deterministic',
      scope: 'live',
      uploadSessionId,
      reconciliationRunId: runId,
    });
  }

  // 6. Missing supporting records check when reconciling a multi-doc live packet (skip single-doc QC gap filler alert)
  const hasQuality = eligibleDocs.some((d) => d.category === 'quality_inspection_report');
  const hasInvoice = eligibleDocs.some(
    (d) => d.category === 'supplier_invoice' || d.category === 'purchase_invoice'
  );
  const isSingleQcUpload = eligibleDocs.length === 1 && hasQuality;

  if (!hasQuality && eligibleDocs.length >= 2) {
    findings.push({
      id: `live-${runId}-miss-qc`,
      batchId: batch.id,
      severity: 'alert',
      type: 'missing_supporting_record',
      title: 'Quality inspection report not found in uploaded session',
      description: `No Quality Inspection Report was included in upload session ${uploadSessionId} for ${batch.batchCode}. Upload the inspection sheet to complete buyer readiness.`,
      sourceDocumentIds: Array.from(docIdSet),
      metricLabel: 'Missing QC',
      detectedBy: 'deterministic',
      scope: 'live',
      uploadSessionId,
      reconciliationRunId: runId,
    });
  }
  if (!hasInvoice && !isSingleQcUpload && eligibleDocs.length >= 2) {
    findings.push({
      id: `live-${runId}-miss-inv`,
      batchId: batch.id,
      severity: 'warning',
      type: 'missing_supporting_record',
      title: 'Supplier invoice missing in uploaded session',
      description: `No supplier or purchase invoice was included in upload session ${uploadSessionId} for ${batch.batchCode}.`,
      sourceDocumentIds: Array.from(docIdSet),
      metricLabel: 'Missing Invoice',
      detectedBy: 'deterministic',
      scope: 'live',
      uploadSessionId,
      reconciliationRunId: runId,
    });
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
