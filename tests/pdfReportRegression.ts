import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  computeSemanticQuantityChain,
  computeVerificationSummary,
} from '../server/quantitySemantics.ts';
import {
  buildEvidenceReportPdf,
  dedupeNoteSentences,
  finalizeSummaryNarrative,
  toPdfSafeText,
} from '../src/utils/pdfReport.ts';
import type {
  DocumentRecord,
  EvidenceRelationship,
  EvidenceReport,
  ProductionBatch,
  ReconciliationFinding,
  WorkspaceState,
} from '../server/types.ts';

function extractPdfPageTexts(pdfBuffer: Uint8Array): string[] {
  // jsPDF emits uncompressed content streams inside each page's stream...endstream block
  const raw = Buffer.from(pdfBuffer).toString('latin1');
  const pages: string[] = [];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;

  const decodePdfString = (s: string) =>
    s
      .replace(/\\\(/g, '(')
      .replace(/\\\)/g, ')')
      .replace(/\\\\/g, '\\')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t');

  while ((match = streamRegex.exec(raw)) !== null) {
    const content = match[1];
    if (!content.includes('BT') || !content.includes('Tj')) continue;
    const chunks: string[] = [];
    const tjRegex = /\(([^\\)]*(?:\\.[^\\)]*)*)\)\s*Tj/g;
    let tj: RegExpExecArray | null;
    while ((tj = tjRegex.exec(content)) !== null) {
      chunks.push(decodePdfString(tj[1]));
    }
    pages.push(chunks.join('\n'));
  }
  return pages;
}

function makeDoc(partial: Partial<DocumentRecord> & Pick<DocumentRecord, 'id' | 'category' | 'documentNumber' | 'fileName'>): DocumentRecord {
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
    ...partial,
  };
}

function buildEvr2026002Fixture(): {
  workspace: WorkspaceState;
  batch: ProductionBatch;
  report: EvidenceReport;
  uniqueFinalSentence: string;
} {
  const uniqueFinalSentence =
    'All six source documents remain intact pending supervisor resolution of the stores balance, process balance, missing PO reference, and dimensional rework disposition.';

  const longAiSummary = [
    'This executive evidence summary reviews live batch LOT-2026-014 (SS-304 Drive Shaft Assemblies, synthetic demonstration record) across all six verified source documents in upload session SES-BATCH-014-7390. Supplier Invoice INV/KMS/2026-418 records 100 kg of SS-304 Hex Bar billed by Kaveri Metal Strips Pvt. Ltd., matching Goods Receipt Note GRN-2026-089 (100 kg received; difference = 0 kg).',
    'Between Goods Receipt Note GRN-2026-089 (100 kg received) and Job-Work Slip JWS-2026-044 (95 kg issued for CNC rough turning), a 5 kg stores balance remains open for supervisor confirmation. On Production Register PR-2026-112, raw material input is 95 kg (matching JWS-2026-044 exactly), finished production output is 90 kg / 180 pcs at 0.5 kg nominal unit weight (95 kg input → 90 kg finished output), and a 5 kg internal process balance remains pending supervisor reconciliation.',
    'Quality Inspection Report QC-2026-063 confirms 180 pcs presented (90 kg nominal) matching Production Register finished output exactly (difference = 0), 176 pcs accepted (88 kg nominal), and 4 pcs held for dimensional rework (2 kg nominal). Delivery Challan DC-2026-091 records 88 kg / 176 pcs dispatched, which matches QC accepted quantity exactly (difference = 0). The 2 kg / 4 pcs difference between Production finished output and Delivery Challan (180 pcs finished → 176 pcs dispatched) is explained by the QC-held rework units and none of the held units are classified as unexplained loss, scrap, or defect by LotLink AI.',
    'Cross-document governance checks additionally identified a missing PO reference on INV/KMS/2026-418 and six historical duplicate-reference alerts comparing the live upload against isolated demonstration records. None of the historical records were auto-merged, deleted, or overwritten, preserving full audit provenance for buyer inspection and reviewer sign-off.',
    'Please review the unresolved 5 kg stores balance, the 5 kg production process balance, the disposition of the 4 QC-held pcs (2 kg nominal) awaiting dimensional rework, and the missing purchase order reference before closing this batch pack. ' +
      'For clarity, the supplier invoice financial total ₹18,500 is intentionally excluded from unauthorized buyer-facing exports. ' +
      'Every extracted field and proposed relationship remains traceable back to its source document, with human confirmation recorded on all six links and all six source files. ' +
      'Because this report draws strictly on deterministic quantity rules and verified records, reviewers should confirm physical stores balances and rework sign-off sheets prior to external audit submissions. ' +
      'The manufacturing evidence trail demonstrates exact alignment from raw material receipt through inspection presentation and accepted dispatch, while flagging every open exception neutrally without speculating on root causes. ' +
      'Continuous traceability requires documenting rework completion once the four held assemblies pass dimensional re-inspection so the final lot reconciliation reflects complete disposition. ' +
      'Additional context for reviewers: maintain clear separation between live production records and historical demonstration baselines during buyer walkthroughs, ensuring zero accidental mixing across sessions. ' +
      uniqueFinalSentence,
  ].join('\n\n');

  assert.ok(longAiSummary.length > 3200, `Expected >3200 char AI summary, got ${longAiSummary.length}`);
  assert.ok(longAiSummary.includes('and none of the'), 'Fixture must include exact cutoff phrase');

  const docs: DocumentRecord[] = [
    makeDoc({
      id: 'd1',
      category: 'supplier_invoice',
      documentNumber: 'INV/KMS/2026-418',
      fileName: 'INV_KMS_2026_418.pdf',
      documentDate: '2026-10-08',
      quantity: 100,
      unit: 'kg',
      totalValue: 18500, // MUST NOT leak into PDF!
    }),
    makeDoc({
      id: 'd2',
      category: 'goods_receipt_note',
      documentNumber: 'GRN-2026-089',
      fileName: 'GRN_2026_089.pdf',
      documentDate: '2026-10-09',
      quantity: 100,
      unit: 'kg',
    }),
    makeDoc({
      id: 'd3',
      category: 'job_work_slip',
      documentNumber: 'JWS-2026-044',
      fileName: 'JWS_2026_044.pdf',
      documentDate: '2026-10-10',
      quantity: 95,
      unit: 'kg',
      remarks: '5 kg retained in stores pending next job-work issue.',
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
      remarks: 'Process balance of 5 kg pending supervisor reconciliation.',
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
      documentNumber: 'DC-2026-091',
      fileName: 'DC_2026_091.pdf',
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
    // 1 unresolved discrepancy
    {
      id: 'f-disc-1',
      batchId: 'batch-014',
      severity: 'warning',
      type: 'quantity_difference',
      title: 'Stores Balance Review: GRN-2026-089 → JWS-2026-044',
      description:
        'Received quantity (100 kg) exceeds issued quantity (95 kg) by 5 kg. Unresolved stores balance pending supervisor confirmation.',
      sourceDocumentIds: ['d2', 'd3'],
      detectedBy: 'deterministic',
      scope: 'live',
    },
    // 5 informational / explanatory notes
    {
      id: 'f-info-1',
      batchId: 'batch-014',
      severity: 'info',
      type: 'process_balance',
      title: 'Production Process Balance: 5 kg (PR-2026-112)',
      description:
        'Internal process balance of 5 kg between 95 kg input and 90 kg finished output. Pending supervisor reconciliation.',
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
      description:
        'QC-2026-063 records 180 pcs presented (90 kg nominal), 176 pcs accepted (88 kg nominal), and 4 pcs held for dimensional rework (2 kg nominal). Not classified as unexplained loss, scrap, or defect.',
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
      description:
        '90 kg finished output → 88 kg dispatched (2 kg difference), explained by 4 pcs / 2 kg nominal held for dimensional rework on QC-2026-063.',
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
      description:
        '180 pcs finished → 176 pcs dispatched (4 pcs difference), explained by 4 pcs held for dimensional rework on QC-2026-063.',
      sourceDocumentIds: ['d4', 'd5', 'd6'],
      detectedBy: 'deterministic',
      scope: 'live',
    },
    {
      id: 'f-info-5',
      batchId: 'batch-014',
      severity: 'info',
      type: 'missing_reference',
      title: 'Missing PO Reference on Supplier Invoice',
      description:
        'Purchase order reference number is missing from live invoice header INV/KMS/2026-418. Confirm PO linkage manually.',
      sourceDocumentIds: ['d1'],
      detectedBy: 'deterministic',
      scope: 'live',
    },
    // 6 historical duplicate-reference alerts (MUST NOT be auto-merged!)
    ...docs.map((d, idx): ReconciliationFinding => ({
      id: `f-dup-${idx + 1}`,
      batchId: 'batch-014',
      severity: 'warning',
      type: 'duplicate_document_number',
      title: `Potential Duplicate Reference: ${d.documentNumber}`,
      description:
        `Live uploaded record ${d.documentNumber} shares its reference number with a historical demonstration record. Preserved separately — no automatic merge performed.`,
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

  // Deliberately pass a STALE verificationSummary (like an older IndexedDB EVR-2026-002!)
  const report: EvidenceReport = {
    id: 'rep-002',
    reportNumber: 'EVR-2026-002',
    batchId: batch.id,
    batchCode: batch.batchCode,
    generatedAt: '2026-10-19T12:00:00Z',
    generatedBy: 'A. Rajendra Kumar',
    aiSummary: longAiSummary,
    aiSummaryGeneratedAt: '2026-10-19T12:00:00Z',
    aiSummaryModel: 'Gemini Helium',
    verificationSummary: {
      verifiedCount: 6,
      pendingCount: 0,
      missingCount: 0,
      discrepancyCount: 1, // legacy saved record without breakdown fields
    },
    shareConfig: {
      enabled: false,
      shareToken: 'lot-test-token',
      includeSupplierNames: true,
      includeFinancialValues: false,
      includeAiNotes: true,
      includeUnresolvedDiscrepancies: true,
      includeSourceDocNames: false,
    },
    isDemo: true,
  };

  const workspace: WorkspaceState = {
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
    suppliers: [],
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

  return { workspace, batch, report, uniqueFinalSentence };
}

function run() {
  console.log('Running PDF & Verification Summary regression tests...');
  const { workspace, batch, report, uniqueFinalSentence } = buildEvr2026002Fixture();

  // 1. Unified Verification Summary Metrics
  const summary = computeVerificationSummary(workspace.relationships, workspace.findings);
  assert.equal(summary.verifiedCount, 6, 'Expected 6 verified links');
  assert.equal(summary.pendingCount, 0, 'Expected 0 pending links');
  assert.equal(summary.missingCount, 0, 'Expected 0 missing evidence items');
  assert.equal(summary.discrepancyCount, 1, 'Expected 1 unresolved discrepancy');
  assert.equal(summary.duplicateAlertCount, 6, 'Expected 6 duplicate-reference alerts');
  assert.equal(summary.openActionableCount, 7, 'Expected 7 open actionable findings (0+1+6)');
  assert.equal(summary.informationalCount, 5, 'Expected 5 informational notes');
  assert.equal(summary.totalFindingsCount, 12, 'Expected 12 total findings');
  assert.equal(
    summary.missingCount + summary.discrepancyCount + summary.duplicateAlertCount + summary.informationalCount,
    summary.totalFindingsCount,
    'Partition invariant must hold'
  );
  console.log('  [PASS] 1. Unified computeVerificationSummary counts & partition invariant (6/0/0/1/6/7/5/12)');

  // 2. Duplicate Delivery Challan explanation eliminated at source + in deduper
  const chain = computeSemanticQuantityChain(batch, workspace.documents, 'live');
  const dc = chain.find((s) => s.stage === 'Delivery Challan');
  assert.ok(dc, 'Delivery Challan step missing');
  assert.ok(dc.qcAcceptedToDeliveryNote, 'qcAcceptedToDeliveryNote must exist');
  assert.ok(
    !(dc.deltaNote || '').includes('matches Delivery Challan'),
    'deltaNote must NOT duplicate qcAcceptedToDeliveryNote'
  );
  const combinedNotes = dedupeNoteSentences([
    dc.deltaNote,
    dc.qcAcceptedToDeliveryNote,
    dc.qcAcceptedToDeliveryNote, // intentionally duplicated to test deduper
  ]);
  const matchOccurrences = (combinedNotes.match(/QC accepted quantity/gi) || []).length;
  assert.equal(matchOccurrences, 1, `Expected QC accepted note exactly once, got ${matchOccurrences}`);
  console.log('  [PASS] 2. Duplicate QC accepted vs Delivery Challan explanation removed');

  // 3. Unicode sanitization
  const dirty = '95 kg input → 90 kg finished output · 180 pcs → 176 pcs — ₹18,500 “quoted” • bullet';
  const clean = toPdfSafeText(dirty);
  assert.ok(clean.includes('95 kg input to 90 kg finished output'), `Arrow sanitize failed: ${clean}`);
  assert.ok(clean.includes('180 pcs to 176 pcs'), `Second arrow sanitize failed: ${clean}`);
  assert.ok(clean.includes('INR 18,500'), `Rupee sanitize failed: ${clean}`);
  assert.ok(/^[\x20-\x7E\n]*$/.test(clean), `Non-ASCII left in sanitized text: ${clean}`);
  console.log('  [PASS] 3. toPdfSafeText converts Unicode arrows/dashes/symbols to clean ASCII');

  // 4. Generate actual PDF & inspect extracted text + page structure
  const doc = buildEvidenceReportPdf(report, batch, workspace);
  const pageCount = doc.getNumberOfPages();
  const pdfBytes = new Uint8Array(doc.output('arraybuffer'));
  if (process.argv.includes('--emit')) {
    fs.writeFileSync('/tmp/evr_test.pdf', pdfBytes);
  }

  const pageTexts = extractPdfPageTexts(pdfBytes);
  assert.equal(pageTexts.length, pageCount, 'Extracted page count must match jsPDF page count');
  assert.equal(pageCount, 3, `Expected well-balanced 3-page report, got ${pageCount} pages`);
  const fullPdfText = pageTexts.join('\n---PAGE---\n');
  const normPdf = fullPdfText.replace(/\s+/g, ' ');

  // 4a. Complete AI summary (zero truncation!)
  assert.ok(normPdf.includes('and none of the'), 'PDF must contain phrase "and none of the"');
  assert.ok(
    normPdf.includes(uniqueFinalSentence),
    `PDF truncated AI summary — final sentence missing!`
  );
  console.log('  [PASS] 4. Complete >3200 char AI summary rendered with ZERO truncation');

  // 4b. Zero Unicode / malformed glyphs in PDF text streams
  for (let i = 0; i < pageTexts.length; i++) {
    assert.ok(
      /^[\x20-\x7E\n]*$/.test(pageTexts[i]),
      `Page ${i + 1} contains non-ASCII character(s)`
    );
  }
  assert.ok(normPdf.includes('95 kg input to 90 kg finished output'), 'Missing ASCII arrow wording in PDF');
  assert.ok(normPdf.includes('180 pcs finished to 176 pcs dispatched'), 'Missing ASCII pcs wording in PDF');
  console.log('  [PASS] 5. Zero non-ASCII / Unicode arrows or malformed glyphs across all 3 pages');

  // 4c. No duplicate QC-accepted explanation in PDF
  const pdfQcMatches = (normPdf.match(/QC accepted quantity \(88 kg nominal \/ 176 pcs\) matches Delivery Challan/gi) || []).length;
  assert.equal(pdfQcMatches, 1, `Expected QC-accepted match statement once in PDF, got ${pdfQcMatches}`);
  console.log('  [PASS] 6. QC-accepted vs Delivery Challan exact-match statement appears once in PDF');

  // 4d. No orphan Section 3 heading & balanced section placement
  const sec3PageIdx = pageTexts.findIndex((t) => t.includes('3. Evidence Summary'));
  assert.equal(sec3PageIdx, 0, 'Section 3 heading should sit cleanly on Page 1');
  assert.ok(
    pageTexts[0].includes('This executive evidence summary reviews live batch'),
    'Section 3 heading must stay with its first paragraph on Page 1 (no orphan heading)'
  );
  assert.equal(
    pageTexts.findIndex((t) => t.includes('4. Deterministic Quantity Reconciliation')),
    1,
    'Section 4 (all 6 stages) should sit cleanly together on Page 2'
  );
  assert.equal(
    pageTexts.findIndex((t) => t.includes('7. Missing Evidence, Findings')),
    2,
    'Section 7 (all 12 findings) should sit cleanly together on Page 3'
  );
  console.log('  [PASS] 7. No orphan Section 3 heading; cohesive 3-page layout verified');

  // 4e. Safeguards & buyer privacy
  assert.ok(normPdf.includes('SYNTHETIC DEMONSTRATION DATA'), 'Synthetic data disclaimer missing');
  assert.ok(normPdf.includes('5 kg'), '5 kg stores / process balance missing');
  assert.ok(normPdf.includes('dimensional rework'), 'QC-held rework disposition missing');
  assert.ok(normPdf.includes('Missing PO Reference'), 'Missing PO reference finding missing');
  const dupAlertsInPdf = (normPdf.match(/\[DUPLICATE ALERT\]/g) || []).length;
  assert.equal(dupAlertsInPdf, 6, `Expected all 6 duplicate-reference alerts in PDF, got ${dupAlertsInPdf}`);
  const verifiedRelRows = (normPdf.match(/Verified by user/g) || []).length;
  assert.equal(verifiedRelRows, 6, `Expected all 6 verified relationships in PDF, got ${verifiedRelRows}`);
  for (const d of workspace.documents) {
    assert.ok(normPdf.includes(d.documentNumber!), `Missing source doc ${d.documentNumber} in PDF`);
  }
  const docTableSlice = normPdf.slice(
    normPdf.indexOf('5. Associated Source Documents'),
    normPdf.indexOf('6. Cross-Document Relationships')
  );
  assert.ok(
    !docTableSlice.includes('18,500') && !docTableSlice.includes('18500'),
    'Source documents table must NOT disclose invoice financial totals'
  );
  assert.ok(normPdf.includes('GOVERNANCE, PRIVACY & RESPONSIBLE AI SAFEGUARDS'), 'Governance box missing');
  console.log('  [PASS] 8. All 6 docs, 6 verified links, 6 duplicate alerts, balances, rework, disclaimers, and privacy verified');

  // 9. Legacy EVR-2026-002 truncated narrative repair check
  const legacyTail = 'No subsequent rework outcome is recorded for the 4 held pieces, and none of the';
  const expectedCompletion =
    'No subsequent rework outcome is recorded for the 4 held pieces. The recorded quantity differences, process balances, and QC-held units are not classified as unexplained loss, scrap, or defect.';
  const legacySummary =
    'This executive evidence summary reviews live batch LOT-2026-014 (SS-304 Drive Shaft Assemblies, synthetic demonstration record) across all six verified source documents in upload session SES-BATCH-014-7390. ' +
    'Supplier Invoice INV/KMS/2026-418 records 100 kg matching GRN-2026-089 (100 kg received; difference = 0 kg). ' +
    'Between GRN-2026-089 (100 kg received) and Job-Work Slip JWS-2026-044 (95 kg issued), a 5 kg stores balance remains open for supervisor confirmation.\n\n' +
    'Production Register PR-2026-112 records 95 kg input to 90 kg finished output (180 pcs at 0.5 kg nominal unit weight) with a 5 kg internal process balance pending supervisor reconciliation. ' +
    'Quality Inspection Report QC-2026-063 records 180 pcs presented (90 kg nominal) matching Production finished output (difference = 0), 176 pcs accepted (88 kg nominal), and 4 pcs held for dimensional rework (2 kg nominal). ' +
    'Delivery Challan DC-2026-091 records 88 kg / 176 pcs dispatched, matching QC accepted quantity (difference = 0).\n\n' +
    'Cross-document checks also preserve six historical duplicate-reference alerts without auto-merging and flag a missing PO reference on INV/KMS/2026-418. ' +
    legacyTail;
  const repaired = finalizeSummaryNarrative(legacySummary);
  assert.ok(repaired.endsWith(expectedCompletion), 'Expected exact completion of legacy truncated sentence');
  assert.ok(!repaired.includes('and none of the'), 'Must not retain dangling "and none of the" cutoff');

  const legacyReport: EvidenceReport = { ...report, aiSummary: legacySummary };
  const legacyDoc = buildEvidenceReportPdf(legacyReport, batch, workspace);
  assert.equal(legacyDoc.getNumberOfPages(), 3, 'Legacy repaired PDF must still render cleanly on 3 pages');
  const legacyBytes = new Uint8Array(legacyDoc.output('arraybuffer'));
  if (process.argv.includes('--emit')) {
    fs.writeFileSync('/tmp/evr_final_check.pdf', legacyBytes);
  }
  const legacyNorm = extractPdfPageTexts(legacyBytes).join('\n').replace(/\s+/g, ' ');
  assert.ok(legacyNorm.includes(expectedCompletion), 'PDF must render completed sentence cleanly');
  assert.ok(!legacyNorm.includes('and none of the'), 'PDF must NOT contain truncated "and none of the"');
  assert.equal((legacyNorm.match(/Verified by user/g) || []).length, 6, 'All 6 verified links must remain intact');
  assert.equal((legacyNorm.match(/\[DUPLICATE ALERT\]/g) || []).length, 6, 'All 6 duplicate alerts must remain intact');
  console.log('  [PASS] 9. Legacy EVR-2026-002 truncated sentence repaired cleanly across 3 balanced pages');

  // Generic dangling mid-clause guard (does not touch complete text)
  const completeText = 'All six records are reconciled cleanly.';
  assert.equal(finalizeSummaryNarrative(completeText), completeText, 'Complete text must remain untouched');
  const genericCut = `${'Sentence one provides verified context. '.repeat(68)}Final partial clause ending with and`;
  const genericFixed = finalizeSummaryNarrative(genericCut);
  assert.ok(genericFixed.endsWith('verified context.'), 'Generic long mid-clause cutoff trims to last complete sentence');

  // Print per-page text density so balance is numerically visible
  pageTexts.forEach((pt, i) => {
    console.log(`  [INFO] Page ${i + 1}: ${pt.length} chars`);
  });

  console.log('\nALL PDF REPORT REGRESSION TESTS PASSED.');
}

run();
