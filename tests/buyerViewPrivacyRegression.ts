import assert from 'node:assert/strict';
import { buildPublicBuyerReportPayload } from '../server/buyerReport.ts';
import type {
  DocumentRecord,
  EvidenceRelationship,
  EvidenceReport,
  ProductionBatch,
  ReconciliationFinding,
  WorkspaceState,
} from '../server/types.ts';

function makeDoc(
  partial: Partial<DocumentRecord> & Pick<DocumentRecord, 'id' | 'category' | 'documentNumber' | 'fileName'>
): DocumentRecord {
  return {
    batchId: 'batch-014',
    fileSizeBytes: 12000,
    mimeType: 'application/pdf',
    uploadedAt: '2026-10-18T10:00:00Z',
    uploadedBy: 'Owner',
    documentDate: '2026-10-18',
    processingStatus: 'verified',
    aiProcessed: true,
    isDemo: false,
    recordOrigin: 'live_upload',
    reconciliationStatus: 'completed_discrepancies_detected',
    uploadSessionId: 'SES-BATCH-014-7390',
    fields: [],
    previewDataUrl: 'data:application/pdf;base64,SECRETRAWFILE',
    ...partial,
  };
}

function buildFixture(shareOverrides: Partial<EvidenceReport['shareConfig']> = {}) {
  const docs: DocumentRecord[] = [
    makeDoc({
      id: 'd1',
      category: 'supplier_invoice',
      documentNumber: 'INV/KMS/2026-418',
      fileName: 'INV_KMS_2026_418_raw.pdf',
      documentDate: '2026-10-08',
      partyName: 'Kaveri Metal Strips Pvt. Ltd.',
      quantity: 100,
      unit: 'kg',
      totalValue: 18500,
    }),
    makeDoc({
      id: 'd2',
      category: 'goods_receipt_note',
      documentNumber: 'GRN-2026-089',
      fileName: 'GRN_2026_089.pdf',
      documentDate: '2026-10-09',
      partyName: 'Kaveri Metal Strips Pvt. Ltd.',
      quantity: 100,
      unit: 'kg',
    }),
    makeDoc({
      id: 'd3',
      category: 'job_work_slip',
      documentNumber: 'JW-2026-044',
      fileName: 'JW_2026_044.pdf',
      documentDate: '2026-10-10',
      quantity: 95,
      unit: 'kg',
      remarks: '5 kg retained in stores pending next issue.',
    }),
    makeDoc({
      id: 'd4',
      category: 'production_register',
      documentNumber: 'PR-2026-112',
      fileName: 'PR_2026_112.pdf',
      documentDate: '2026-10-12',
      inputQuantity: 95,
      inputUnit: 'kg',
      finishedOutputQuantity: 90,
      finishedOutputUnit: 'kg',
      finishedOutputCount: 180,
      finishedOutputCountUnit: 'pcs',
      nominalUnitWeight: 0.5,
      processBalanceQuantity: 5,
      processBalanceUnit: 'kg',
    }),
    makeDoc({
      id: 'd5',
      category: 'quality_inspection_report',
      documentNumber: 'QC-2026-063',
      fileName: 'QC_2026_063.pdf',
      documentDate: '2026-10-13',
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
    }),
    makeDoc({
      id: 'd6',
      category: 'delivery_challan',
      documentNumber: 'DC-2026-207',
      fileName: 'DC_2026_207.pdf',
      documentDate: '2026-10-14',
      quantity: 88,
      unit: 'kg',
      dispatchedCount: 176,
      dispatchedCountUnit: 'pcs',
    }),
  ];

  const rels: EvidenceRelationship[] = (
    [
      ['r1', 'd1', 'd2', 'invoice_to_grn', 'Supplier Invoice → Goods Receipt Note'],
      ['r2', 'd2', 'd3', 'grn_to_job_work', 'Goods Receipt Note → Job-Work Slip'],
      ['r3', 'd3', 'd4', 'job_work_to_production', 'Job-Work Slip → Production Register'],
      ['r4', 'd4', 'd5', 'production_to_quality', 'Production Register → Quality Inspection (Presented)'],
      ['r5', 'd5', 'd6', 'quality_to_delivery', 'Quality Inspection (Accepted) → Delivery Challan'],
      ['r6', 'd4', 'd6', 'production_to_delivery', 'Production Register → Delivery Challan'],
    ] as const
  ).map(([id, sourceDocumentId, targetDocumentId, kind, title]) => ({
    id,
    batchId: 'batch-014',
    sourceDocumentId,
    targetDocumentId,
    kind,
    title,
    rationale: 'Verified cross-document link.',
    origin: 'deterministic',
    status: 'verified_by_user',
    scope: 'live',
  }));

  const findings: ReconciliationFinding[] = [
    {
      id: 'f-disc-1',
      batchId: 'batch-014',
      severity: 'warning',
      type: 'quantity_difference',
      title: 'Stores Balance Review: GRN-2026-089 → JW-2026-044',
      description: '100 kg received vs 95 kg issued (5 kg balance pending review).',
      sourceDocumentIds: ['d2', 'd3'],
      detectedBy: 'deterministic',
      scope: 'live',
    },
    {
      id: 'f-info-1',
      batchId: 'batch-014',
      severity: 'info',
      type: 'process_balance',
      title: 'Production Process Balance: 5 kg (PR-2026-112)',
      description: '95 kg input to 90 kg finished output.',
      sourceDocumentIds: ['d4'],
      detectedBy: 'deterministic',
      scope: 'live',
    },
    {
      id: 'f-info-2',
      batchId: 'batch-014',
      severity: 'info',
      type: 'qc_disposition',
      title: 'QC Held for Dimensional Rework: 4 pcs / 2 kg nominal',
      description: '4 pcs held on QC-2026-063.',
      sourceDocumentIds: ['d5'],
      detectedBy: 'deterministic',
      scope: 'live',
    },
    {
      id: 'f-info-3',
      batchId: 'batch-014',
      severity: 'info',
      type: 'quantity_difference',
      title: 'Production Output vs Delivery Challan Weight (QC-Held Explained)',
      description: '90 kg to 88 kg explained by 2 kg nominal held on QC-2026-063.',
      sourceDocumentIds: ['d4', 'd5', 'd6'],
      detectedBy: 'deterministic',
      scope: 'live',
    },
    {
      id: 'f-info-4',
      batchId: 'batch-014',
      severity: 'info',
      type: 'piece_count_difference',
      title: 'Production Output vs Delivery Challan Pieces (QC-Held Explained)',
      description: '180 pcs to 176 pcs explained by 4 pcs held on QC-2026-063.',
      sourceDocumentIds: ['d4', 'd5', 'd6'],
      detectedBy: 'deterministic',
      scope: 'live',
    },
    {
      id: 'f-info-5',
      batchId: 'batch-014',
      severity: 'info',
      type: 'missing_reference',
      title: 'Missing PO Reference on Supplier Invoice INV/KMS/2026-418',
      description: 'PO reference absent from invoice header.',
      sourceDocumentIds: ['d1'],
      detectedBy: 'deterministic',
      scope: 'live',
    },
    ...docs.map((d, idx): ReconciliationFinding => ({
      id: `f-dup-${idx + 1}`,
      batchId: 'batch-014',
      severity: 'warning',
      type: 'duplicate_document_number',
      title: `Potential Duplicate Reference: ${d.documentNumber}`,
      description: `Shares reference with historical record ${d.documentNumber}.`,
      sourceDocumentIds: [d.id],
      detectedBy: 'deterministic',
      scope: 'live',
    })),
  ];

  const batch: ProductionBatch = {
    id: 'batch-014',
    batchCode: 'LOT-2026-014',
    productName: 'SS-304 Drive Shaft Assemblies',
    productCode: 'DSA-304-22',
    rawMaterial: 'SS-304 Hex Bar (22mm)',
    materialGrade: 'ASTM A276 / SS-304',
    supplierId: 'sup-1',
    supplierName: 'Kaveri Metal Strips Pvt. Ltd.',
    buyerId: 'buy-1',
    buyerName: 'Southern Automotive Systems, Hosur',
    currentStage: 'Dispatched',
    startDate: '2026-10-08',
    documentIds: docs.map((d) => d.id),
    isDemo: true,
  };

  const legacyTruncatedSummary =
    'This summary covers batch LOT-2026-014 using synthetic records. ' +
    'Supplier invoice INV/KMS/2026-418 from Kaveri Metal Strips Pvt. Ltd. (invoice total ₹18,500) matches GRN-2026-089 at 100 kg. ' +
    'Job-work slip JW-2026-044 issues 95 kg, leaving a 5 kg stores balance. ' +
    'Production register PR-2026-112 records 95 kg input to 90 kg finished output (180 pcs). ' +
    'QC report QC-2026-063 records 180 pcs presented (90 kg nominal), 176 pcs accepted (88 kg nominal), and 4 pcs held (2 kg nominal). ' +
    'Delivery challan DC-2026-207 dispatches 88 kg (176 pcs), matching QC accepted quantity. ' +
    'No subsequent rework outcome is recorded for the 4 held pieces, and none of the';

  const report: EvidenceReport = {
    id: 'rep-002',
    reportNumber: 'EVR-2026-002',
    batchId: batch.id,
    batchCode: batch.batchCode,
    generatedAt: '2026-10-19T12:00:00Z',
    generatedBy: 'A. Rajendra Kumar',
    aiSummary: legacyTruncatedSummary,
    aiSummaryGeneratedAt: '2026-10-19T12:00:00Z',
    aiSummaryModel: 'Gemini Helium',
    verificationSummary: { verifiedCount: 6, pendingCount: 0, missingCount: 0, discrepancyCount: 1 },
    shareConfig: {
      enabled: true,
      shareToken: 'lot-evr002-privacy-test',
      includeSupplierNames: false,
      includeFinancialValues: false,
      includeAiNotes: true,
      includeUnresolvedDiscrepancies: true,
      includeSourceDocNames: false,
      ...shareOverrides,
    },
    isDemo: true,
  };

  const state: WorkspaceState = {
    business: {
      id: 'biz-1',
      businessName: 'Apex Precision Components',
      ownerName: 'A. Rajendra Kumar',
      role: 'Proprietor',
      location: 'Coimbatore',
      state: 'Tamil Nadu',
      country: 'India',
      industry: 'CNC Turned Auto Components',
      gstinDemo: '33AAACA0000A1Z5',
      udyamDemo: 'UDYAM-TN-03-0000001',
      contactEmail: 'ops@apex-demo.example',
      contactPhone: '+91 98000 00000',
      workspaceName: 'Apex Precision Demo',
      isDemoData: true,
    },
    suppliers: [
      {
        id: 'sup-1',
        name: 'Kaveri Metal Strips Pvt. Ltd.',
        type: 'supplier',
        location: 'Chennai',
        category: 'Raw Material',
        gstinDemo: '33BBBB0000B1Z5',
        contactPerson: 'Suresh',
        email: 'sales@kaveri.example',
        phone: '+91 98000 11111',
        verifiedRecordCount: 2,
      },
    ],
    buyers: [],
    documents: docs,
    batches: [batch],
    relationships: rels,
    findings,
    reports: [report],
    auditTrail: [],
    settings: {
      language: 'en',
      defaultIncludeFinancialsInShare: false,
      defaultIncludeAiNotesInShare: true,
      requireConfirmBeforeVerify: true,
    },
  };

  return { state, report, batch };
}

function run() {
  console.log('Running QR Buyer View Privacy & Summary regression tests...');

  // 1. Strict privacy settings: supplier OFF, financials OFF, doc numbers OFF, AI ON, discrepancies ON
  const { state, report, batch } = buildFixture();
  const payload = buildPublicBuyerReportPayload(state, report, batch);
  const serialized = JSON.stringify(payload);

  // Zero supplier name leaks
  assert.equal(payload.supplierName, undefined, 'supplierName field must be undefined when OFF');
  assert.ok(!/Kaveri Metal Strips/i.test(serialized), 'Supplier name leaked in buyer payload!');
  console.log('  [PASS] 1. Supplier name strictly withheld from all buyer fields & narrative');

  // Zero internal document reference number or filename leaks
  const forbiddenRefs = [
    'INV/KMS/2026-418',
    'GRN-2026-089',
    'JW-2026-044',
    'PR-2026-112',
    'QC-2026-063',
    'DC-2026-207',
    'INV_KMS_2026_418_raw.pdf',
    'SECRETRAWFILE',
    'previewDataUrl',
  ];
  for (const ref of forbiddenRefs) {
    assert.ok(!serialized.includes(ref), `Forbidden internal reference/file leaked: ${ref}`);
  }
  for (const step of payload.timeline) {
    assert.equal(step.reference, undefined, `timeline reference leaked on ${step.stage}`);
  }
  for (const q of payload.quantityReconciliation) {
    assert.equal(q.documentNumber, undefined, `quantityReconciliation documentNumber leaked on ${q.stage}`);
    assert.equal(q.documentId, undefined, `quantityReconciliation documentId leaked on ${q.stage}`);
  }
  console.log('  [PASS] 2. All internal document numbers, IDs, filenames, and raw files strictly withheld');

  // Zero financial total leaks
  assert.ok(!serialized.includes('18,500') && !serialized.includes('18500'), 'Invoice financial total leaked!');
  assert.ok(!serialized.includes('totalValue'), 'totalValue key leaked!');
  console.log('  [PASS] 3. Invoice financial totals strictly withheld');

  // Neutral verification wording (no "Confirmed by supplier business owner")
  assert.ok(
    !/Confirmed by supplier business owner/i.test(serialized),
    'Legacy wording "Confirmed by supplier business owner" must be replaced'
  );
  assert.ok(serialized.includes('Human-verified evidence.'), 'Neutral "Human-verified evidence." wording missing');
  console.log('  [PASS] 4. Neutral verification wording applied');

  // Complete AI summary with zero truncation
  assert.ok(payload.aiSummary, 'AI summary should be included when includeAiNotes is ON');
  assert.ok(!payload.aiSummary.includes('and none of the'), 'AI summary must NOT be truncated');
  assert.ok(
    payload.aiSummary.includes(
      'No subsequent rework outcome is recorded for the 4 held pieces. The recorded quantity differences, process balances, and QC-held units are not classified as unexplained loss, scrap, or defect.'
    ),
    'AI summary must contain finalized complete ending'
  );
  console.log('  [PASS] 5. Complete finalized AI summary rendered without truncation');

  // All 6 verified relationships, quantities, unresolved findings, and synthetic disclaimer preserved
  assert.equal(payload.relationships?.length, 6, 'All 6 verified relationships must be represented');
  assert.ok(
    payload.relationships?.every((r) => r.status === 'verified_by_user'),
    'All 6 relationships must remain verified'
  );
  assert.equal(payload.verificationSummary.verifiedCount, 6);
  assert.equal(payload.verificationSummary.discrepancyCount, 1);
  assert.equal(payload.verificationSummary.duplicateAlertCount, 6);
  assert.equal(payload.verificationSummary.informationalCount, 5);
  assert.equal(payload.verificationSummary.totalFindingsCount, 12);
  assert.equal(payload.unresolvedDiscrepancies.length, 7, '1 discrepancy + 6 distinct duplicate alerts');
  assert.ok(new Set(payload.unresolvedDiscrepancies).size === 7, 'All 7 open alerts should remain distinct');
  assert.ok(serialized.includes('100 kg') && serialized.includes('95 kg') && serialized.includes('90 kg') && serialized.includes('88 kg'));
  assert.ok(serialized.includes('180 pcs') && serialized.includes('176 pcs') && serialized.includes('4 pcs'));
  assert.equal(payload.isDemo, true, 'Synthetic-data disclaimer flag must remain visible');
  console.log('  [PASS] 6. All 6 verified relationships, quantities, 7 distinct open alerts, and synthetic disclaimer preserved');

  // 2. Verify toggles work strictly when explicitly enabled
  const openFix = buildFixture({
    includeSupplierNames: true,
    includeSourceDocNames: true,
    includeFinancialValues: true,
  });
  const openPayload = buildPublicBuyerReportPayload(openFix.state, openFix.report, openFix.batch);
  assert.equal(openPayload.supplierName, 'Kaveri Metal Strips Pvt. Ltd.');
  assert.equal(openPayload.timeline[0].reference, 'INV/KMS/2026-418');
  assert.ok(openPayload.aiSummary?.includes('18,500'));
  console.log('  [PASS] 7. Explicit sharing toggles permit authorized fields when enabled');

  // 3. Verify AI notes OFF & discrepancies OFF
  const minimalFix = buildFixture({ includeAiNotes: false, includeUnresolvedDiscrepancies: false });
  const minPayload = buildPublicBuyerReportPayload(minimalFix.state, minimalFix.report, minimalFix.batch);
  assert.equal(minPayload.aiSummary, undefined, 'AI summary must be omitted when OFF');
  assert.equal(minPayload.unresolvedDiscrepancies.length, 0, 'Discrepancies must be omitted when OFF');
  console.log('  [PASS] 8. AI notes OFF and discrepancies OFF strictly enforced');

  console.log('\nALL QR BUYER VIEW PRIVACY REGRESSION TESTS PASSED.');
}

run();
