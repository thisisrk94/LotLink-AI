import assert from 'node:assert/strict';
import type { DocumentRecord, ProductionBatch, ReconciliationRun, WorkspaceState } from '../server/types.ts';
import {
  RECONCILIATION_LOGIC_VERSION,
  computeSemanticQuantityChain,
  resolveDocumentQuantities,
} from '../server/quantitySemantics.ts';
import {
  buildCanonicalChainRelationships,
  runScopedLiveReconciliation,
} from '../server/reconcileEngine.ts';
import { mergeWorkspacesNonDestructive } from '../src/storage/localDb.ts';

function makeBatch(): ProductionBatch {
  return {
    id: 'batch-014',
    batchCode: 'LOT-2026-014',
    productName: 'SS-304 Drive Shaft',
    productCode: 'DS-304-014',
    rawMaterial: 'SS-304 Round Bar',
    materialGrade: 'ASTM A276',
    supplierId: 'sup-1',
    supplierName: 'Kovai Alloys',
    buyerId: 'buy-1',
    buyerName: 'Southern Auto Components',
    currentStage: 'Dispatched',
    startDate: '2026-10-01',
    documentIds: [],
    isDemo: false,
  };
}

function makeSixDocs(qcOverride?: Partial<DocumentRecord>, dcOverride?: Partial<DocumentRecord>): DocumentRecord[] {
  const base = {
    mimeType: 'text/csv',
    fileSizeBytes: 512,
    uploadedAt: '2026-10-10T10:00:00.000Z',
    uploadedBy: 'Owner',
    isDemo: false,
    recordOrigin: 'live_upload' as const,
    uploadSessionId: 'SES-BATCH-014-7390',
    reconciliationStatus: 'pending_reconciliation' as const,
    humanReviewStatus: 'pending' as const,
    processingStatus: 'extracted' as const,
    aiProcessed: true,
    batchId: 'batch-014',
    fields: [],
  };

  return [
    {
      ...base,
      id: 'DOC-INV',
      fileName: 'INV-2026-001.csv',
      category: 'supplier_invoice',
      documentNumber: 'INV-2026-001',
      documentDate: '2026-10-01',
      quantity: 100,
      unit: 'kg',
    },
    {
      ...base,
      id: 'DOC-GRN',
      fileName: 'GRN-2026-001.csv',
      category: 'goods_receipt_note',
      documentNumber: 'GRN-2026-001',
      documentDate: '2026-10-02',
      quantity: 100,
      unit: 'kg',
    },
    {
      ...base,
      id: 'DOC-JWS',
      fileName: 'JWS-2026-001.csv',
      category: 'job_work_slip',
      documentNumber: 'JWS-2026-001',
      documentDate: '2026-10-03',
      quantity: 95,
      unit: 'kg',
    },
    {
      ...base,
      id: 'DOC-PR',
      fileName: 'PR-2026-112.csv',
      category: 'production_register',
      documentNumber: 'PR-2026-112',
      documentDate: '2026-10-05',
      inputQuantity: 95,
      inputUnit: 'kg',
      finishedOutputQuantity: 90,
      finishedOutputUnit: 'kg',
      finishedOutputCount: 180,
      finishedOutputCountUnit: 'pcs',
      nominalUnitWeight: 0.5,
      processBalanceQuantity: 5,
      processBalanceUnit: 'kg',
      quantity: 90,
      unit: 'kg',
    },
    {
      ...base,
      id: 'DOC-QC',
      fileName: 'QC-2026-063.csv',
      category: 'quality_inspection_report',
      documentNumber: 'QC-2026-063',
      documentDate: '2026-10-06',
      inspectedCount: 180,
      acceptedCount: 176,
      heldCount: 4,
      qcCountUnit: 'pcs',
      inspectedWeight: 90,
      acceptedWeight: 88,
      heldWeight: 2,
      qcWeightUnit: 'kg',
      qcWeightIsNominal: true,
      qcDispositionNote: 'dimensional rework',
      quantity: 90,
      unit: 'kg',
      ...qcOverride,
    },
    {
      ...base,
      id: 'DOC-DC',
      fileName: 'DC-2026-044.csv',
      category: 'delivery_challan',
      documentNumber: 'DC-2026-044',
      documentDate: '2026-10-07',
      quantity: 88,
      unit: 'kg',
      dispatchedCount: 176,
      dispatchedCountUnit: 'pcs',
      ...dcOverride,
    },
  ];
}

function makeWorkspace(batch: ProductionBatch, docs: DocumentRecord[]): WorkspaceState {
  batch.documentIds = docs.map((d) => d.id);
  return {
    business: {
      id: 'biz-1',
      businessName: 'Test Precision Works',
      ownerName: 'Owner',
      role: 'Managing Partner',
      location: 'Coimbatore',
      state: 'Tamil Nadu',
      country: 'India',
      industry: 'Machining',
      gstinDemo: '33AAAAA0000A1Z5',
      udyamDemo: 'UDYAM-TN-00-0000000',
      contactEmail: 'owner@example.com',
      contactPhone: '+91-0000000000',
      workspaceName: 'Test',
      isDemoData: false,
    },
    suppliers: [],
    buyers: [],
    documents: docs,
    batches: [batch],
    relationships: [],
    findings: [],
    reconciliationRuns: [],
    activeUploadSessions: {},
    reports: [],
    auditTrail: [],
    settings: {
      language: 'en',
      defaultIncludeFinancialsInShare: false,
      defaultIncludeAiNotesInShare: true,
      requireConfirmBeforeVerify: true,
    },
  };
}

function assertNotMisclassifiedAsDefect(text: string, label: string) {
  const lowered = text.toLowerCase();
  const neutralDisclaimerRemoved = lowered
    .replace(/not classified as[^.;]*/g, '')
    .replace(/does not classify[^.;]*/g, '')
    .replace(/never classify[^.;]*/g, '')
    .replace(/do not classify[^.;]*/g, '')
    .replace(/without classifying[^.;]*/g, '');
  assert.doesNotMatch(
    neutralDisclaimerRemoved,
    /\b(unexplained loss|scrap|defect|wastage)\b/i,
    `${label} improperly classified rework-held units as defect/scrap/loss: "${text}"`
  );
}

// TEST 1: Exact 6-document LOT-2026-014 chain comparisons
{
  assert.equal(RECONCILIATION_LOGIC_VERSION, 'prod-qty-v3');
  const batch = makeBatch();
  const docs = makeSixDocs();
  const chain = computeSemanticQuantityChain(batch, docs, 'live');

  const prod = chain.find((s) => s.stage === 'Production Register')!;
  const qc = chain.find((s) => s.stage === 'Quality Inspection')!;
  const dc = chain.find((s) => s.stage === 'Delivery Challan')!;

  // Production finished output -> QC quantity presented: 90 kg / 180 pcs vs 90 kg / 180 pcs = 0
  assert.equal(prod.finishedOutputQuantity, 90);
  assert.equal(prod.pieceCount, 180);
  assert.equal(qc.inspectedCount, 180);
  assert.equal(qc.inspectedWeight, 90);
  assert.equal(qc.acceptedCount, 176);
  assert.equal(qc.acceptedWeight, 88);
  assert.equal(qc.heldCount, 4);
  assert.equal(qc.heldWeight, 2);
  assert.equal(qc.quantity, 90, 'QC scalar quantity must remain presented weight (90), never accepted (88)');
  assert.equal(qc.deltaFromPrevious, 0);
  assert.equal(qc.pieceCountDeltaFromPrevious, 0);
  assert.equal(qc.status, 'matched');
  assert.equal(qc.comparisonLabel, 'Production finished output vs QC presented');

  // QC accepted -> Delivery Challan: 88 kg / 176 pcs vs 88 kg / 176 pcs = 0
  assert.equal(dc.qcAcceptedToDeliveryWeightDelta, 0);
  assert.equal(dc.qcAcceptedToDeliveryPieceDelta, 0);

  // Production finished output -> Delivery Challan: 90 kg / 180 pcs vs 88 kg / 176 pcs = -2 kg / -4 pcs explained by QC held
  assert.equal(dc.deltaFromPrevious, -2);
  assert.equal(dc.pieceCountDeltaFromPrevious, -4);
  assert.equal(dc.explainedByQcHeld, true);
  assert.equal(dc.status, 'matched');
  assertNotMisclassifiedAsDefect(dc.deltaNote || '', 'DC deltaNote');

  console.log('PASS 1: Exact 6-doc LOT-2026-014 semantic chain comparisons');
}

// TEST 2: Deterministic findings & canonical relationships (no QC->Delivery mislabelling, no auto-verify)
{
  const batch = makeBatch();
  const docs = makeSixDocs();
  const ws = makeWorkspace(batch, docs);
  const runId = 'REC-2026-TESTV3';
  const findings = runScopedLiveReconciliation(ws, batch, docs, runId, 'SES-BATCH-014-7390');
  const rels = buildCanonicalChainRelationships(
    batch,
    docs,
    computeSemanticQuantityChain(batch, docs, 'live'),
    runId,
    'SES-BATCH-014-7390'
  );

  // Must NEVER emit a misleading "Quality Inspection to Delivery Challan" discrepancy finding
  const qcToDcFindings = findings.filter((f) => /quality inspection.*to delivery/i.test(f.title));
  assert.equal(qcToDcFindings.length, 0, 'Unexpected QC->Delivery finding when QC accepted matches DC');

  // Production -> Delivery finding must be titled accurately with info severity and anchored to PR + DC
  const prodToDcFinding = findings.find((f) =>
    /production register to delivery challan/i.test(f.title)
  );
  assert.ok(prodToDcFinding, 'Expected Production Register to Delivery Challan finding');
  assert.equal(prodToDcFinding.severity, 'info');
  assert.match(prodToDcFinding.title, /explained by qc held/i);
  assert.ok(prodToDcFinding.sourceDocumentIds.includes('DOC-PR'));
  assert.ok(prodToDcFinding.sourceDocumentIds.includes('DOC-DC'));
  assertNotMisclassifiedAsDefect(prodToDcFinding.description, 'Prod->DC finding description');

  // QC disposition finding must be neutral info with counts + nominal weights
  const qcDispFinding = findings.find((f) => f.type === 'qc_disposition');
  assert.ok(qcDispFinding);
  assert.equal(qcDispFinding.severity, 'info');
  assert.match(qcDispFinding.description, /90 kg/i);
  assert.match(qcDispFinding.description, /88 kg/i);
  assert.match(qcDispFinding.description, /2 kg/i);
  assertNotMisclassifiedAsDefect(qcDispFinding.description, 'QC disposition finding');

  // Canonical relationships: all 3 comparisons accurate & none auto-verified
  const relProdQc = rels.find((r) => r.kind === 'production_to_quality')!;
  const relQcDc = rels.find((r) => r.kind === 'quality_to_delivery')!;
  const relProdDc = rels.find((r) => r.kind === 'production_to_delivery')!;

  assert.equal(relProdQc.quantityDelta?.fromValue, 90);
  assert.equal(relProdQc.quantityDelta?.toValue, 90);
  assert.equal(relProdQc.quantityDelta?.difference, 0);
  assert.equal(relProdQc.pieceCountDelta?.fromValue, 180);
  assert.equal(relProdQc.pieceCountDelta?.toValue, 180);
  assert.equal(relProdQc.pieceCountDelta?.difference, 0);

  assert.equal(relQcDc.quantityDelta?.fromValue, 88);
  assert.equal(relQcDc.quantityDelta?.toValue, 88);
  assert.equal(relQcDc.quantityDelta?.difference, 0);
  assert.equal(relQcDc.pieceCountDelta?.fromValue, 176);
  assert.equal(relQcDc.pieceCountDelta?.toValue, 176);
  assert.equal(relQcDc.pieceCountDelta?.difference, 0);

  assert.equal(relProdDc.quantityDelta?.fromValue, 90);
  assert.equal(relProdDc.quantityDelta?.toValue, 88);
  assert.equal(relProdDc.quantityDelta?.difference, -2);
  assert.equal(relProdDc.pieceCountDelta?.fromValue, 180);
  assert.equal(relProdDc.pieceCountDelta?.toValue, 176);
  assert.equal(relProdDc.pieceCountDelta?.difference, -4);
  assertNotMisclassifiedAsDefect(relProdDc.rationale, 'Prod->DC relationship rationale');

  for (const r of rels) {
    assert.notEqual(r.status, 'verified_by_user', `Relationship ${r.kind} must not be auto-verified`);
  }

  console.log('PASS 2: Deterministic findings & canonical relationships');
}

// TEST 3: Legacy QC safeguard — scalar quantity erroneously set to accepted weight (88 kg)
{
  const batch = makeBatch();
  const legacyDocs = makeSixDocs({
    inspectedWeight: undefined,
    acceptedWeight: undefined,
    heldWeight: undefined,
    quantity: 88, // Legacy mistake: accepted weight stored as scalar quantity
    unit: 'kg',
  });
  const qcResolved = resolveDocumentQuantities(legacyDocs.find((d) => d.id === 'DOC-QC')!);
  assert.notEqual(
    qcResolved.inspectedWeight,
    88,
    'resolveDocumentQuantities must not assign accepted weight (88) as presented weight'
  );

  const chain = computeSemanticQuantityChain(batch, legacyDocs, 'live');
  const qc = chain.find((s) => s.stage === 'Quality Inspection')!;
  assert.equal(qc.inspectedWeight, 90, 'Legacy QC guard must derive 90 kg presented weight from 180 pcs * 0.5 kg');
  assert.equal(qc.quantity, 90);
  assert.equal(qc.acceptedWeight, 88);
  assert.equal(qc.heldWeight, 2);
  assert.equal(qc.deltaFromPrevious, 0);
  assert.equal(qc.pieceCountDeltaFromPrevious, 0);
  console.log('PASS 3: Legacy QC safeguard prevents accepted->presented substitution');
}

// TEST 4: Genuine mismatch between QC accepted (88 kg / 176 pcs) and Delivery Challan (87 kg / 174 pcs)
{
  const batch = makeBatch();
  const mismatchDocs = makeSixDocs(undefined, { quantity: 87, dispatchedCount: 174 });
  const ws = makeWorkspace(batch, mismatchDocs);
  const findings = runScopedLiveReconciliation(ws, batch, mismatchDocs, 'REC-MISMATCH', 'SES-BATCH-014-7390');
  const chain = computeSemanticQuantityChain(batch, mismatchDocs, 'live');
  const dc = chain.find((s) => s.stage === 'Delivery Challan')!;

  assert.equal(dc.qcAcceptedToDeliveryWeightDelta, -1);
  assert.equal(dc.qcAcceptedToDeliveryPieceDelta, -2);
  assert.equal(dc.explainedByQcHeld, false);

  const qcToDcFinding = findings.find((f) =>
    /quality inspection \(accepted\) to delivery challan/i.test(f.title)
  );
  assert.ok(qcToDcFinding, 'Expected separate QC (Accepted) -> Delivery Challan finding on real mismatch');
  console.log('PASS 4: Separate QC (Accepted) -> Delivery Challan finding fires on genuine mismatch');
}

// TEST 5: Non-destructive merge preserves historical REC-2026-DBD6C4 while marking superseded & preserving user verifications
{
  const batch = makeBatch();
  const docs = makeSixDocs();
  docs[0].humanReviewStatus = 'verified_by_user';
  docs[0].reconciliationStatus = 'verified_by_user';

  const oldRun: ReconciliationRun = {
    id: 'REC-2026-DBD6C4',
    batchId: batch.id,
    batchCode: batch.batchCode,
    uploadSessionId: 'SES-BATCH-014-7390',
    documentIds: docs.map((d) => d.id),
    startedAt: '2026-10-10T10:00:00.000Z',
    completedAt: '2026-10-10T10:00:05.000Z',
    status: 'completed_discrepancies_detected',
    discrepancyCount: 2,
    hasDiscrepancies: true,
    fingerprint: 'old-fp',
    triggeredBy: 'Owner',
    logicVersion: 'prod-qty-v2',
  };
  const newRun: ReconciliationRun = {
    ...oldRun,
    id: 'REC-2026-NEWV3',
    completedAt: '2026-10-10T11:00:00.000Z',
    logicVersion: 'prod-qty-v3',
    fingerprint: 'new-fp',
  };

  const localWs = makeWorkspace(batch, docs);
  localWs.reconciliationRuns = [oldRun];
  localWs.relationships = [
    {
      id: 'rel-1',
      batchId: batch.id,
      sourceDocumentId: 'DOC-PR',
      targetDocumentId: 'DOC-DC',
      kind: 'production_to_delivery',
      title: 'Old stale title',
      rationale: 'Old stale rationale 95 -> 88',
      origin: 'deterministic',
      scope: 'live',
      uploadSessionId: 'SES-BATCH-014-7390',
      reconciliationRunId: 'REC-2026-DBD6C4',
      status: 'ai_suggested',
    },
    {
      id: 'rel-verified',
      batchId: batch.id,
      sourceDocumentId: 'DOC-INV',
      targetDocumentId: 'DOC-GRN',
      kind: 'invoice_to_grn',
      title: 'User verified link',
      rationale: 'Confirmed by owner',
      origin: 'deterministic',
      scope: 'live',
      reconciliationRunId: 'REC-2026-DBD6C4',
      status: 'verified_by_user',
    },
  ];

  const serverWs = makeWorkspace(batch, docs);
  serverWs.reconciliationRuns = [newRun, { ...oldRun, isSuperseded: true, supersededByRunId: 'REC-2026-NEWV3' }];
  serverWs.relationships = [
    {
      ...localWs.relationships[0],
      title: 'Production Register → Delivery Challan',
      rationale: '90 kg → 88 kg (-2 kg), explained by 4 pcs (2 kg nominal) held for dimensional rework.',
      reconciliationRunId: 'REC-2026-NEWV3',
    },
    {
      ...localWs.relationships[1],
      status: 'ai_suggested', // Should NOT override local verified_by_user!
      reconciliationRunId: 'REC-2026-NEWV3',
    },
  ];

  const merged = mergeWorkspacesNonDestructive(localWs, serverWs);
  const runs = merged.reconciliationRuns || [];
  const mergedOld = runs.find((r) => r.id === 'REC-2026-DBD6C4')!;
  const mergedNew = runs.find((r) => r.id === 'REC-2026-NEWV3')!;
  assert.ok(mergedOld, 'Historical run REC-2026-DBD6C4 must be preserved');
  assert.equal(mergedOld.isSuperseded, true);
  assert.equal(mergedOld.supersededByRunId, 'REC-2026-NEWV3');
  assert.ok(mergedNew, 'New prod-qty-v3 run must be present');

  const mergedStaleRel = merged.relationships.find((r) => r.id === 'rel-1')!;
  assert.equal(mergedStaleRel.reconciliationRunId, 'REC-2026-NEWV3');
  assert.match(mergedStaleRel.rationale, /explained by/i);

  const mergedVerifiedRel = merged.relationships.find((r) => r.id === 'rel-verified')!;
  assert.equal(mergedVerifiedRel.status, 'verified_by_user', 'Human verified relationship must stay verified');

  const mergedInv = merged.documents.find((d) => d.id === 'DOC-INV')!;
  assert.equal(mergedInv.humanReviewStatus, 'verified_by_user', 'Human verified document must stay verified');

  console.log('PASS 5: Non-destructive merge preserves history & human verifications while refreshing stale unverified links');
}

console.log('ALL REGRESSION TESTS PASSED');
