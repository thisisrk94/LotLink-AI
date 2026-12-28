import { jsPDF } from 'jspdf';
import type { EvidenceReport, ProductionBatch, WorkspaceState } from '../../server/types.ts';
import {
  computeClientQuantityChain,
  computeVerificationSummary,
  formatDate,
  getDocumentCategoryLabel,
  isCompletedDoc,
  isDemoDoc,
} from './reconcileClient.ts';
import { finalizeSummaryNarrative } from '../../server/buyerReport.ts';
export { finalizeSummaryNarrative };

/**
 * Convert Unicode arrows, dashes, quotes, bullets, currency symbols, and any
 * non-WinAnsi glyphs to crisp ASCII-safe wording suitable for built-in PDF fonts.
 */
export function toPdfSafeText(input: string | undefined | null): string {
  if (!input) return '';
  let text = String(input);

  text = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, ' ')
    .replace(/\s*(?:\u2192|\u21D2|\u279C|\u2794|\u27A1|->)\s*/g, ' to ')
    .replace(/\s*(?:\u2190|\u21D0|<-)\s*/g, ' from ')
    .replace(/\s*(?:\u2194|\u21D4|<->)\s*/g, ' and ')
    .replace(/\s*[\u2014\u2013]\s*/g, ' - ')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\u20B9/g, 'INR ')
    .replace(/\u2022/g, '- ')
    .replace(/\u00B7/g, ' | ')
    .replace(/\u2026/g, '...')
    .replace(/\u00D7/g, 'x')
    .replace(/\u00B1/g, '+/-')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u2260/g, '!=')
    // Strip any remaining non-ASCII bytes so Helvetica never emits garbled glyphs
    .replace(/[^\x20-\x7E\n]/g, '');

  // Collapse extra horizontal whitespace per line while preserving paragraph breaks
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text;
}

function normalizeForDedup(sentence: string): string {
  return sentence.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Join multiple reconciliation detail notes while eliminating duplicate sentences
 * (e.g., if a cached deltaNote already contains the QC accepted vs Delivery Challan text).
 */
export function dedupeNoteSentences(parts: Array<string | undefined | null>): string {
  const seen = new Set<string>();
  const kept: string[] = [];

  for (const raw of parts) {
    const clean = toPdfSafeText(raw);
    if (!clean) continue;

    // Split on sentence boundaries carefully (do not split decimals like 0.5 kg)
    const sentences = clean
      .split(/(?<=[.!?])\s+(?=[A-Z0-9([])/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const sentence of sentences) {
      const key = normalizeForDedup(sentence);
      if (!key) continue;
      let duplicate = seen.has(key);
      if (!duplicate) {
        for (const existing of seen) {
          if (existing === key || (key.length > 24 && existing.includes(key))) {
            duplicate = true;
            break;
          }
        }
      }
      if (!duplicate) {
        seen.add(key);
        kept.push(sentence);
      }
    }
  }

  return kept.join(' ');
}

function getSafeDate(dateStr?: string): string {
  return toPdfSafeText(formatDate(dateStr)).replace(/^$/, '-');
}

function formatRelationshipStatus(status: string): string {
  switch (status) {
    case 'verified_by_user':
      return 'Verified by user';
    case 'ai_suggested':
      return 'AI suggested';
    case 'pending_review':
      return 'Pending review';
    case 'missing_evidence':
      return 'Missing evidence';
    case 'inconsistent_info':
      return 'Inconsistent';
    default:
      return status.replace(/_/g, ' ');
  }
}

export function buildEvidenceReportPdf(
  report: EvidenceReport,
  batch: ProductionBatch,
  workspace: WorkspaceState
): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 595.28
  const pageHeight = doc.internal.pageSize.getHeight(); // 841.89
  const margin = 38;
  const maxWidth = pageWidth - margin * 2;
  const footerTopY = pageHeight - 34;
  const bottomLimit = pageHeight - 48;
  const continuationTopY = 50;

  // Scope resolution (identical to ReportsView and server POST /api/reports)
  const allBatchDocs = workspace.documents.filter(
    (d) => batch.documentIds.includes(d.id) || d.batchId === batch.id
  );
  const completedLiveDocs = allBatchDocs.filter(isCompletedDoc);
  const reportScope: 'live' | 'demo' = completedLiveDocs.length > 0 ? 'live' : 'demo';
  const batchDocs = reportScope === 'live' ? completedLiveDocs : allBatchDocs.filter(isDemoDoc);
  const latestActiveLiveRun =
    reportScope === 'live'
      ? (workspace.reconciliationRuns || []).find((r) => r.batchId === batch.id && !r.isSuperseded)
      : undefined;
  const batchRels = workspace.relationships.filter(
    (r) => r.batchId === batch.id && r.status !== 'dismissed' && (r.scope || 'demo') === reportScope
  );
  const batchFindings = workspace.findings.filter((f) => {
    if (f.batchId !== batch.id || (f.scope || 'demo') !== reportScope) return false;
    if (reportScope === 'live' && latestActiveLiveRun && f.reconciliationRunId) {
      return f.reconciliationRunId === latestActiveLiveRun.id;
    }
    return true;
  });

  // Always recompute metrics deterministically from actual relationships & findings
  const summaryCounts = computeVerificationSummary(batchRels, batchFindings);
  const isSynthetic = batch.isDemo || report.isDemo || workspace.business.isDemoData;

  let y = 0;

  const drawContinuationHeader = () => {
    doc.setFillColor(15, 27, 45);
    doc.rect(0, 0, pageWidth, 30, 'F');
    doc.setFillColor(13, 148, 136);
    doc.rect(0, 28, pageWidth, 2, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(255, 255, 255);
    doc.text(
      toPdfSafeText(`LOTLINK AI  |  ${report.reportNumber}  |  Batch ${batch.batchCode}`),
      margin,
      18
    );

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(203, 213, 225);
    const rightText = toPdfSafeText(
      `${workspace.business.businessName} (${reportScope === 'live' ? 'Live Batch Evidence' : 'Demo Data'})`
    );
    doc.text(rightText, pageWidth - margin - doc.getTextWidth(rightText), 18);
  };

  const startNewPage = () => {
    doc.addPage();
    drawContinuationHeader();
    y = continuationTopY;
  };

  const ensureSpace = (needed: number) => {
    if (y + needed > bottomLimit) {
      startNewPage();
    }
  };

  const drawSectionHeading = (title: string, x: number, width: number, topY: number): number => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 27, 45);
    doc.text(toPdfSafeText(title), x, topY);
    const ruleY = topY + 4.5;
    doc.setDrawColor(13, 148, 136);
    doc.setLineWidth(1.1);
    doc.line(x, ruleY, x + 30, ruleY);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.5);
    doc.line(x + 30, ruleY, x + width, ruleY);
    return ruleY + 13;
  };

  /**
   * Orphan-proof section heading: guarantees heading + divider + minBodyHeight
   * fit on the current page before emitting the heading.
   */
  const addSectionTitle = (title: string, minBodyHeight = 46) => {
    const headingHeight = 22;
    ensureSpace(headingHeight + minBodyHeight);
    y = drawSectionHeading(title, margin, maxWidth, y);
  };

  // --- PAGE 1 HEADER BAND ---
  doc.setFillColor(15, 27, 45);
  doc.rect(0, 0, pageWidth, 76, 'F');
  doc.setFillColor(13, 148, 136);
  doc.rect(0, 72.5, pageWidth, 3.5, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16.5);
  doc.text('LOTLINK AI - EVIDENCE REPORT', margin, 32);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(203, 213, 225);
  doc.text(
    toPdfSafeText(`NIVERA AI LABS  |  ${workspace.business.businessName} (${workspace.business.state}, India)`),
    margin,
    49
  );
  doc.text(
    toPdfSafeText(`Product: ${batch.productName} (${batch.productCode})`),
    margin,
    62
  );

  // Right-aligned report meta inside header
  const meta1 = toPdfSafeText(report.reportNumber);
  const meta2 = toPdfSafeText(`Batch: ${batch.batchCode}`);
  const meta3 = toPdfSafeText(`Generated: ${getSafeDate(report.generatedAt)}`);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(94, 234, 212);
  doc.text(meta1, pageWidth - margin - doc.getTextWidth(meta1), 32);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(255, 255, 255);
  doc.text(meta2, pageWidth - margin - doc.getTextWidth(meta2), 48);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(203, 213, 225);
  doc.text(meta3, pageWidth - margin - doc.getTextWidth(meta3), 62);

  // Classification & privacy notice strip
  doc.setFillColor(241, 245, 249);
  doc.rect(0, 76, pageWidth, 21, 'F');
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.5);
  doc.line(0, 97, pageWidth, 97);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  doc.setTextColor(71, 85, 105);
  const classText = isSynthetic
    ? `SYNTHETIC DEMONSTRATION DATA (GHCI 27)  |  Scope: ${reportScope.toUpperCase()}  |  Invoice totals and raw files omitted unless authorized.`
    : `WORKSPACE BUSINESS RECORD  |  Scope: ${reportScope.toUpperCase()}  |  Internal evidence report; invoice totals excluded by default.`;
  doc.text(toPdfSafeText(classText), margin, 89.5);

  y = 120;

  // --- 2-COLUMN BALANCED TOP GRID: Section 1 (Left) + Section 2 (Right) ---
  const colGap = 18;
  const leftWidth = 280;
  const rightX = margin + leftWidth + colGap;
  const rightWidth = maxWidth - leftWidth - colGap;
  const gridTopY = y;

  // Section 1: Business & Batch Identification (Left)
  let ly = drawSectionHeading('1. Business & Batch Identification', margin, leftWidth, gridTopY);
  const kvItems: Array<[string, string]> = [
    ['Business', workspace.business.businessName],
    ['Location', `${workspace.business.location}, ${workspace.business.state}, ${workspace.business.country}`],
    ['Industry', workspace.business.industry],
    ['Batch Code', batch.batchCode],
    ['Product', `${batch.productName} (${batch.productCode})`],
    ['Raw Material', `${batch.rawMaterial} - ${batch.materialGrade}`],
    ['Supplier', batch.supplierName],
    ['Buyer', batch.buyerName || 'Not assigned'],
    ['Current Stage', batch.currentStage],
    ['Classification', isSynthetic ? 'Synthetic demonstration record' : 'Workspace business record'],
  ];

  const labelColW = 74;
  for (const [label, value] of kvItems) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.3);
    doc.setTextColor(71, 85, 105);
    doc.text(toPdfSafeText(label), margin, ly);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.3);
    doc.setTextColor(15, 23, 42);
    const valLines: string[] = doc.splitTextToSize(toPdfSafeText(value) || '-', leftWidth - labelColW);
    doc.text(valLines, margin + labelColW, ly);
    ly += Math.max(13.5, valLines.length * 10.8 + 2.5);
  }

  // Section 2: Verification Summary (Right — compact 2x4 metric cards)
  let ry = drawSectionHeading('2. Verification Summary', rightX, rightWidth, gridTopY);
  const metricGap = 6.5;
  const cardW = (rightWidth - metricGap) / 2;
  const cardH = 31;
  const metricCards: Array<{
    label: string;
    value: number;
    accent: [number, number, number];
    bg: [number, number, number];
  }> = [
    { label: 'User-Verified Links', value: summaryCounts.verifiedCount, accent: [13, 148, 136], bg: [240, 253, 250] },
    { label: 'Pending Link Review', value: summaryCounts.pendingCount, accent: [3, 105, 161], bg: [240, 249, 255] },
    { label: 'Missing Evidence', value: summaryCounts.missingCount, accent: [190, 18, 60], bg: [255, 241, 242] },
    { label: 'Unresolved Discrepancies', value: summaryCounts.discrepancyCount, accent: [180, 83, 9], bg: [255, 251, 235] },
    { label: 'Duplicate-Ref Alerts', value: summaryCounts.duplicateAlertCount, accent: [146, 64, 14], bg: [254, 243, 199] },
    { label: 'Open Actionable Items', value: summaryCounts.openActionableCount, accent: [15, 23, 42], bg: [241, 245, 249] },
    { label: 'Informational Notes', value: summaryCounts.informationalCount, accent: [12, 74, 110], bg: [240, 249, 255] },
    { label: 'Total Findings Listed', value: summaryCounts.totalFindingsCount, accent: [51, 65, 85], bg: [248, 250, 252] },
  ];

  metricCards.forEach((m, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const cx = rightX + col * (cardW + metricGap);
    const cy = ry + row * (cardH + 5.5);

    doc.setFillColor(m.bg[0], m.bg[1], m.bg[2]);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.4);
    doc.roundedRect(cx, cy, cardW, cardH, 2.5, 2.5, 'FD');

    doc.setFillColor(m.accent[0], m.accent[1], m.accent[2]);
    doc.rect(cx, cy, 2.4, cardH, 'F');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.7);
    doc.setTextColor(71, 85, 105);
    doc.text(toPdfSafeText(m.label), cx + 6.5, cy + 10.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.8);
    doc.setTextColor(m.accent[0], m.accent[1], m.accent[2]);
    doc.text(String(m.value), cx + 6.5, cy + 24.5);
  });

  ry += Math.ceil(metricCards.length / 2) * (cardH + 5.5);

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(6.6);
  doc.setTextColor(100, 116, 139);
  const footNote: string[] = doc.splitTextToSize(
    'Open actionable = Missing + Discrepancies + Duplicate alerts. Total = Open actionable + Informational notes.',
    rightWidth
  );
  doc.text(footNote, rightX, ry + 4);
  ry += footNote.length * 8.2 + 4;

  y = Math.max(ly, ry) + 18;

  // --- SECTION 3: EVIDENCE SUMMARY (Full, zero truncation, orphan-proof heading) ---
  const summaryTitle = report.aiSummary
    ? `3. Evidence Summary (AI-Assisted Draft - ${report.aiSummaryModel || 'Gemini'})`
    : '3. Evidence Summary';
  const rawSummaryText = report.aiSummary
    ? finalizeSummaryNarrative(report.aiSummary)
    : 'No AI narrative summary has been generated yet. Deterministic document linkages, quantity checks, and missing evidence flags are listed below.';
  const safeSummaryText = toPdfSafeText(rawSummaryText);
  const summaryParagraphs = safeSummaryText
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean);

  const summaryFontSize = 9;
  const summaryLineHeight = 13.1;
  const firstParaLines: string[] = summaryParagraphs[0]
    ? doc.splitTextToSize(summaryParagraphs[0], maxWidth - 20)
    : [];
  // Keep heading + divider + at least the first 3 lines of paragraph 1 together
  const minSummaryLines = Math.min(3, Math.max(1, firstParaLines.length));
  addSectionTitle(summaryTitle, minSummaryLines * summaryLineHeight + 18);

  if (report.aiSummaryGeneratedAt) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.4);
    doc.setTextColor(100, 116, 139);
    doc.text(
      toPdfSafeText(
        `Generated ${getSafeDate(report.aiSummaryGeneratedAt)} from supplied batch records. AI drafts never replace human sign-off.`
      ),
      margin,
      y - 2
    );
    y += 12;
  }

  // Render paragraph-by-paragraph and line-by-line so nothing ever clips or overflows
  for (let pIdx = 0; pIdx < summaryParagraphs.length; pIdx++) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(summaryFontSize);
    const pLines: string[] = doc.splitTextToSize(summaryParagraphs[pIdx], maxWidth - 20);
    if (pIdx > 0) {
      const linesNeeded = Math.min(2, pLines.length);
      if (y + linesNeeded * summaryLineHeight > bottomLimit) {
        startNewPage();
      }
    }

    let lineIdx = 0;
    while (lineIdx < pLines.length) {
      if (y + summaryLineHeight > bottomLimit) {
        startNewPage();
      }

      const chunkStartY = y;
      const chunkLines: string[] = [];
      while (lineIdx < pLines.length && y + summaryLineHeight <= bottomLimit) {
        chunkLines.push(pLines[lineIdx]);
        y += summaryLineHeight;
        lineIdx++;
      }

      const boxTop = chunkStartY - 9.5;
      const boxH = chunkLines.length * summaryLineHeight + 4;
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, boxTop, maxWidth, boxH, 'F');
      doc.setFillColor(13, 148, 136);
      doc.rect(margin, boxTop, 2.2, boxH, 'F');

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(summaryFontSize);
      doc.setTextColor(30, 41, 59);
      for (let i = 0; i < chunkLines.length; i++) {
        doc.text(chunkLines[i], margin + 10, chunkStartY + i * summaryLineHeight);
      }
    }

    y += 8.5;
  }

  // --- SECTION 4: DETERMINISTIC QUANTITY RECONCILIATION ---
  const chain = computeClientQuantityChain(batch, batchDocs, reportScope);
  // Pre-measure Section 4 so all 6 stages stay together cleanly when starting on Page 2
  const stageCards = chain.map((step) => {
    let qtyLabel = 'Missing record';
    if (step.status !== 'missing') {
      if (step.stage === 'Production Register') {
        const outTxt =
          step.finishedOutputQuantity !== null && step.finishedOutputQuantity !== undefined
            ? `${step.finishedOutputQuantity} ${step.finishedOutputUnit || step.unit} finished output`
            : 'Finished output requires review';
        const pcsTxt =
          step.pieceCount !== null && step.pieceCount !== undefined
            ? ` (${step.pieceCount} ${step.pieceCountUnit || 'pcs'})`
            : '';
        const inTxt =
          step.inputQuantity !== null && step.inputQuantity !== undefined
            ? ` | Input: ${step.inputQuantity} ${step.inputUnit || step.unit}`
            : '';
        const balTxt =
          typeof step.processBalanceQuantity === 'number' && step.processBalanceQuantity !== 0
            ? ` | Process balance: ${step.processBalanceQuantity} ${step.processBalanceUnit || step.unit}`
            : '';
        qtyLabel = `${outTxt}${pcsTxt}${inTxt}${balTxt}`;
      } else if (step.stage === 'Quality Inspection') {
        const u = step.qcCountUnit || 'pcs';
        const wu = step.qcWeightUnit || step.unit;
        const nom = step.qcWeightIsNominal ? ' nominal' : '';
        const pres = `${step.inspectedCount ?? step.pieceCount ?? '-'} ${u} presented${typeof step.inspectedWeight === 'number' ? ` (${step.inspectedWeight} ${wu}${nom})` : ''}`;
        const acc =
          typeof step.acceptedCount === 'number'
            ? ` | ${step.acceptedCount} ${u} accepted${typeof step.acceptedWeight === 'number' ? ` (${step.acceptedWeight} ${wu}${nom})` : ''}`
            : '';
        const held =
          typeof step.heldCount === 'number'
            ? ` | ${step.heldCount} ${u} held${typeof step.heldWeight === 'number' ? ` (${step.heldWeight} ${wu}${nom})` : ''}`
            : '';
        qtyLabel = `${pres}${acc}${held}`;
      } else {
        const pcsTxt =
          step.pieceCount !== null && step.pieceCount !== undefined
            ? ` (${step.pieceCount} ${step.pieceCountUnit || 'pcs'})`
            : '';
        qtyLabel = step.quantity !== null ? `${step.quantity} ${step.unit}${pcsTxt}` : 'Requires review';
      }
    }

    const deltaParts: string[] = [];
    if (typeof step.deltaFromPrevious === 'number' && step.deltaFromPrevious !== 0) {
      deltaParts.push(
        `${step.stage === 'Delivery Challan' ? 'Prod to DC' : 'Delta'}: ${step.deltaFromPrevious > 0 ? '+' : ''}${step.deltaFromPrevious} ${step.unit}${step.explainedByQcHeld ? ', explained by QC held' : ''}`
      );
    }
    if (typeof step.pieceCountDeltaFromPrevious === 'number' && step.pieceCountDeltaFromPrevious !== 0) {
      deltaParts.push(
        `${step.pieceCountDeltaFromPrevious > 0 ? '+' : ''}${step.pieceCountDeltaFromPrevious} ${step.pieceCountUnit || 'pcs'}${step.stage === 'Delivery Challan' ? ' Prod to DC' : ''}`
      );
    }
    const deltaSuffix = deltaParts.length ? `  [${deltaParts.join('; ')}]` : '';

    const notes = dedupeNoteSentences([
      step.deltaNote,
      step.qcAcceptedToDeliveryNote,
      step.processBalanceNote,
      step.mappingNote,
    ]);
    const detail = step.documentNumber
      ? toPdfSafeText(`Source: ${step.documentNumber}${notes ? ` - ${notes}` : ''}`)
      : 'Supporting document not found in uploaded records.';

    const titleText = toPdfSafeText(`${step.stage}: ${qtyLabel}${deltaSuffix}`);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.4);
    const titleLines: string[] = doc.splitTextToSize(titleText, maxWidth - 20);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    const detailLines: string[] = doc.splitTextToSize(detail, maxWidth - 20);
    const cardHeight = titleLines.length * 10.6 + detailLines.length * 10 + 12;

    let accent: [number, number, number] = [13, 148, 136]; // matched
    let cardBg: [number, number, number] = [248, 250, 252];
    if (step.status === 'missing') {
      accent = [190, 18, 60];
      cardBg = [255, 241, 242];
    } else if (step.explainedByQcHeld) {
      accent = [3, 105, 161];
      cardBg = [240, 249, 255];
    } else if (step.status === 'difference' || step.status === 'needs_review') {
      accent = [180, 83, 9];
      cardBg = [255, 251, 235];
    }

    return { titleLines, detailLines, cardHeight, accent, cardBg };
  });

  const totalSection4Height = 28 + stageCards.reduce((sum, c) => sum + c.cardHeight + 6, 0);
  if (y > continuationTopY + 10 && totalSection4Height <= bottomLimit - continuationTopY && y + totalSection4Height > bottomLimit) {
    startNewPage();
  }

  y += 4;
  addSectionTitle('4. Deterministic Quantity Reconciliation', 64);

  for (const card of stageCards) {
    ensureSpace(card.cardHeight + 5);

    doc.setFillColor(card.cardBg[0], card.cardBg[1], card.cardBg[2]);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.4);
    doc.roundedRect(margin, y, maxWidth, card.cardHeight, 2.2, 2.2, 'FD');
    doc.setFillColor(card.accent[0], card.accent[1], card.accent[2]);
    doc.rect(margin, y, 2.6, card.cardHeight, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.4);
    doc.setTextColor(15, 23, 42);
    doc.text(card.titleLines, margin + 10, y + 11.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(71, 85, 105);
    doc.text(card.detailLines, margin + 10, y + 11.5 + card.titleLines.length * 10.6 + 2);

    y += card.cardHeight + 6;
  }

  y += 14;

  // --- SECTION 5: ASSOCIATED SOURCE DOCUMENTS (No unauthorized invoice totals!) ---
  const colRefX = margin + 7;
  const colCatX = margin + 150;
  const colDateX = margin + 322;
  const colStatusX = margin + 408;

  const drawDocsTableHeader = () => {
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y, maxWidth, 18, 'F');
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.5);
    doc.line(margin, y + 18, margin + maxWidth, y + 18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(51, 65, 85);
    doc.text('Reference Number', colRefX, y + 12);
    doc.text('Document Category', colCatX, y + 12);
    doc.text('Date', colDateX, y + 12);
    doc.text('Review Status', colStatusX, y + 12);
    y += 18;
  };

  addSectionTitle(`5. Associated Source Documents (${batchDocs.length})`, 54);
  drawDocsTableHeader();

  batchDocs.forEach((d, idx) => {
    const refText = toPdfSafeText(d.documentNumber || d.fileName);
    const catText = toPdfSafeText(getDocumentCategoryLabel(d.category));
    const dateText = getSafeDate(d.documentDate);
    const statusText = toPdfSafeText(d.processingStatus.replace(/_/g, ' '));

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const refLines: string[] = doc.splitTextToSize(refText, 136);
    const catLines: string[] = doc.splitTextToSize(catText, 164);
    const statusLines: string[] = doc.splitTextToSize(statusText, maxWidth - (colStatusX - margin) - 6);
    const rowLines = Math.max(refLines.length, catLines.length, statusLines.length, 1);
    const rowH = rowLines * 10.2 + 9;

    if (y + rowH > bottomLimit) {
      startNewPage();
      drawDocsTableHeader();
    }

    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, maxWidth, rowH, 'F');
    }
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.35);
    doc.line(margin, y + rowH, margin + maxWidth, y + rowH);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(refLines, colRefX, y + 12);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 65, 85);
    doc.text(catLines, colCatX, y + 12);
    doc.text(dateText, colDateX, y + 12);

    if (d.processingStatus === 'verified') {
      doc.setTextColor(15, 118, 110);
    } else {
      doc.setTextColor(71, 85, 105);
    }
    doc.text(statusLines, colStatusX, y + 12);

    y += rowH;
  });

  y += 16;

  // --- SECTION 6: CROSS-DOCUMENT RELATIONSHIPS ---
  const docRefById = new Map(batchDocs.map((d) => [d.id, d.documentNumber || d.fileName]));
  const relTitle = `6. Cross-Document Relationships (${summaryCounts.verifiedCount} verified, ${summaryCounts.pendingCount} pending)`;
  const rColLinkX = margin + 7;
  const rColPairX = margin + 230;
  const rColStatusX = margin + 412;

  const drawRelTableHeader = () => {
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y, maxWidth, 18, 'F');
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.5);
    doc.line(margin, y + 18, margin + maxWidth, y + 18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(51, 65, 85);
    doc.text('Relationship Link', rColLinkX, y + 12);
    doc.text('Source to Target', rColPairX, y + 12);
    doc.text('Verification Status', rColStatusX, y + 12);
    y += 18;
  };

  addSectionTitle(relTitle, 52);
  if (batchRels.length === 0) {
    ensureSpace(18);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(100, 116, 139);
    doc.text('No active cross-document relationships recorded for this batch scope.', margin, y + 2);
    y += 16;
  } else {
    drawRelTableHeader();
    batchRels.forEach((rel, idx) => {
      const linkText = toPdfSafeText(rel.title);
      const srcRef = docRefById.get(rel.sourceDocumentId) || rel.sourceDocumentId;
      const tgtRef = rel.targetDocumentId ? docRefById.get(rel.targetDocumentId) || rel.targetDocumentId : 'Missing';
      const pairText = toPdfSafeText(`${srcRef} to ${tgtRef}`);
      const statusText = toPdfSafeText(formatRelationshipStatus(rel.status));

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      const linkLines: string[] = doc.splitTextToSize(linkText, 214);
      const pairLines: string[] = doc.splitTextToSize(pairText, 174);
      const rowLines = Math.max(linkLines.length, pairLines.length, 1);
      const rowH = rowLines * 10 + 9;

      if (y + rowH > bottomLimit) {
        startNewPage();
        drawRelTableHeader();
      }

      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, maxWidth, rowH, 'F');
      }
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.35);
      doc.line(margin, y + rowH, margin + maxWidth, y + rowH);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.8);
      doc.setTextColor(15, 23, 42);
      doc.text(linkLines, rColLinkX, y + 11.5);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.text(pairLines, rColPairX, y + 11.5);

      if (rel.status === 'verified_by_user') {
        doc.setTextColor(15, 118, 110);
      } else if (rel.status === 'missing_evidence' || rel.status === 'inconsistent_info') {
        doc.setTextColor(180, 83, 9);
      } else {
        doc.setTextColor(3, 105, 161);
      }
      doc.setFont('helvetica', 'bold');
      doc.text(statusText, rColStatusX, y + 11.5);

      y += rowH;
    });
  }

  y += 16;

  // --- SECTION 7: MISSING EVIDENCE, FINDINGS & EXPLANATORY NOTES ---
  const findingCards = batchFindings.map((f) => {
    let tag = '[DISCREPANCY]';
    let accent: [number, number, number] = [180, 83, 9];
    let bg: [number, number, number] = [255, 251, 235];

    if (f.type === 'missing_supporting_record') {
      tag = '[MISSING EVIDENCE]';
      accent = [190, 18, 60];
      bg = [255, 241, 242];
    } else if (f.type === 'duplicate_document_number') {
      tag = '[DUPLICATE ALERT]';
      accent = [146, 64, 14];
      bg = [254, 243, 199];
    } else if (f.severity === 'info') {
      tag = '[INFO]';
      accent = [12, 74, 110];
      bg = [240, 249, 255];
    }

    const safeTitle = toPdfSafeText(`${tag}  ${f.title}`);
    const safeDesc = toPdfSafeText(f.description);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.1);
    const tLines: string[] = doc.splitTextToSize(safeTitle, maxWidth - 20);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.6);
    const dLines: string[] = doc.splitTextToSize(safeDesc, maxWidth - 20);
    const boxH = tLines.length * 10.2 + dLines.length * 9.8 + 11;

    return { tag, accent, bg, tLines, dLines, boxH };
  });

  // If all findings fit cleanly on a fresh page, keep Section 7 intact at the top of that page
  const totalSection7Height = 46 + findingCards.reduce((sum, c) => sum + c.boxH + 5, 0);
  if (
    findingCards.length > 0 &&
    y > continuationTopY + 10 &&
    totalSection7Height <= bottomLimit - continuationTopY &&
    y + totalSection7Height > bottomLimit
  ) {
    startNewPage();
  }

  addSectionTitle(`7. Missing Evidence, Findings & Explanatory Notes (${batchFindings.length})`, 52);

  if (batchFindings.length === 0) {
    ensureSpace(18);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(21, 128, 61);
    doc.text('No missing evidence alerts or open discrepancies detected for this batch.', margin, y + 2);
    y += 16;
  } else {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(71, 85, 105);
    const breakdownLine = toPdfSafeText(
      `Breakdown: ${summaryCounts.discrepancyCount} unresolved discrepancy | ${summaryCounts.duplicateAlertCount} duplicate-reference alerts | ${summaryCounts.missingCount} missing evidence | ${summaryCounts.informationalCount} informational notes`
    );
    const bdLines: string[] = doc.splitTextToSize(breakdownLine, maxWidth);
    ensureSpace(bdLines.length * 10 + 8);
    doc.text(bdLines, margin, y);
    y += bdLines.length * 10 + 7;

    for (const fc of findingCards) {
      if (fc.boxH <= bottomLimit - continuationTopY) {
        ensureSpace(fc.boxH + 4.5);
        doc.setFillColor(fc.bg[0], fc.bg[1], fc.bg[2]);
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.35);
        doc.roundedRect(margin, y, maxWidth, fc.boxH, 2.2, 2.2, 'FD');
        doc.setFillColor(fc.accent[0], fc.accent[1], fc.accent[2]);
        doc.rect(margin, y, 2.4, fc.boxH, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.1);
        doc.setTextColor(fc.accent[0], fc.accent[1], fc.accent[2]);
        doc.text(fc.tLines, margin + 9.5, y + 11);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.6);
        doc.setTextColor(51, 65, 85);
        doc.text(fc.dLines, margin + 9.5, y + 11 + fc.tLines.length * 10.2 + 1.5);

        y += fc.boxH + 5;
      } else {
        // Ultra-long finding fallback: paginate line-by-line without clipping
        ensureSpace(fc.tLines.length * 10.2 + 18);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.1);
        doc.setTextColor(fc.accent[0], fc.accent[1], fc.accent[2]);
        doc.text(fc.tLines, margin + 9.5, y + 11);
        y += fc.tLines.length * 10.2 + 13;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.6);
        doc.setTextColor(51, 65, 85);
        for (const line of fc.dLines) {
          ensureSpace(11);
          doc.text(line, margin + 9.5, y);
          y += 9.8;
        }
        y += 6;
      }
    }
  }

  // --- RESPONSIBLE AI, PRIVACY & SYNTHETIC DATA NOTICE ---
  const govLines = doc.splitTextToSize(
    toPdfSafeText(
      [
        isSynthetic
          ? 'Synthetic Data Notice: Names, batch identifiers, and figures in this pack include synthetic demonstration data prepared for GHCI 27 Round 2.'
          : 'Record Scope Notice: Findings reflect the deterministic reconciliation scope shown in the header of this report.',
        'Buyer Privacy Controls: Raw source files, internal attachments, and invoice financial totals are excluded from this PDF export and remain disabled on buyer-facing share links unless explicitly authorized by the business owner.',
        'Responsible AI Controls: Historical duplicate-reference alerts are never auto-merged. Unresolved balances and QC-held rework units are preserved neutrally pending supervisor disposition and are not classified as unexplained loss, scrap, or defect.',
      ].join('  ')
    ),
    maxWidth - 20
  );
  const govHeight = govLines.length * 9.5 + 24;
  y += 10;
  ensureSpace(govHeight);
  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.5);
  doc.roundedRect(margin, y, maxWidth, govHeight, 2.5, 2.5, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.6);
  doc.setTextColor(15, 27, 45);
  doc.text('GOVERNANCE, PRIVACY & RESPONSIBLE AI SAFEGUARDS', margin + 10, y + 12.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.1);
  doc.setTextColor(71, 85, 105);
  doc.text(govLines, margin + 10, y + 23);

  // --- FOOTER ACROSS ALL PAGES ---
  const pageCount = doc.getNumberOfPages();
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.5);
    doc.line(margin, footerTopY, pageWidth - margin, footerTopY);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    const footerText = isSynthetic
      ? 'LotLink AI (NIVERA AI LABS) | Synthetic demonstration data. Human verification required; not a statutory audit.'
      : 'LotLink AI (NIVERA AI LABS) | AI suggestions require human confirmation; not a statutory audit.';
    doc.text(toPdfSafeText(footerText), margin, pageHeight - 21);

    const pageLabel = `Page ${p} of ${pageCount}`;
    doc.text(pageLabel, pageWidth - margin - doc.getTextWidth(pageLabel), pageHeight - 21);
  }

  return doc;
}

export function downloadEvidenceReportPdf(
  report: EvidenceReport,
  batch: ProductionBatch,
  workspace: WorkspaceState
): void {
  const doc = buildEvidenceReportPdf(report, batch, workspace);
  doc.save(`${report.reportNumber}_${batch.batchCode}.pdf`);
}
