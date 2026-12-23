import { jsPDF } from 'jspdf';
import type { EvidenceReport, ProductionBatch, WorkspaceState } from '../../server/types.ts';
import { computeClientQuantityChain, formatDate, getDocumentCategoryLabel } from './reconcileClient.ts';

export function downloadEvidenceReportPdf(
  report: EvidenceReport,
  batch: ProductionBatch,
  workspace: WorkspaceState
): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 44;
  const maxWidth = pageWidth - margin * 2;
  let y = 0;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 54) {
      doc.addPage();
      y = 48;
    }
  };

  // Dark Navy Header Band
  doc.setFillColor(15, 27, 45);
  doc.rect(0, 0, pageWidth, 92, 'F');
  doc.setFillColor(13, 148, 136);
  doc.rect(0, 88, pageWidth, 4, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text('LOTLINK AI  —  EVIDENCE REPORT', margin, 40);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(203, 213, 225);
  doc.text(`NIVERA AI LABS  |  ${workspace.business.businessName} (${workspace.business.state}, India)`, margin, 60);
  doc.text(`Report: ${report.reportNumber}  |  Generated: ${formatDate(report.generatedAt)}`, margin, 75);

  y = 122;

  const addSectionTitle = (title: string) => {
    ensureSpace(32);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 27, 45);
    doc.text(title, margin, y);
    y += 5;
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y, pageWidth - margin, y);
    y += 14;
  };

  const addKeyValueRow = (label: string, value: string) => {
    ensureSpace(18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(71, 85, 105);
    doc.text(label, margin, y);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
    const lines = doc.splitTextToSize(value || '—', maxWidth - 150);
    doc.text(lines, margin + 150, y);
    y += Math.max(15, lines.length * 12 + 3);
  };

  // 1. Business & Batch Information
  addSectionTitle('1. Business & Batch Identification');
  addKeyValueRow('Business Name', workspace.business.businessName);
  addKeyValueRow('Location', `${workspace.business.location}, ${workspace.business.state}, ${workspace.business.country}`);
  addKeyValueRow('Industry', workspace.business.industry);
  addKeyValueRow('Batch Code', batch.batchCode);
  addKeyValueRow('Product', `${batch.productName} (${batch.productCode})`);
  addKeyValueRow('Raw Material', `${batch.rawMaterial} — ${batch.materialGrade}`);
  addKeyValueRow('Supplier', batch.supplierName);
  addKeyValueRow('Buyer', batch.buyerName || 'Not assigned');
  addKeyValueRow('Current Stage', batch.currentStage);
  addKeyValueRow('Data Classification', batch.isDemo ? 'Demonstration synthetic record (GHCI 27)' : 'Workspace business record');

  y += 10;

  // 2. Verification Summary
  addSectionTitle('2. Verification Summary');
  addKeyValueRow('User-Verified Links', String(report.verificationSummary.verifiedCount));
  addKeyValueRow('AI-Suggested / Pending', String(report.verificationSummary.pendingCount));
  addKeyValueRow('Missing Evidence Items', String(report.verificationSummary.missingCount));
  addKeyValueRow('Discrepancies Flagged', String(report.verificationSummary.discrepancyCount));

  y += 10;

  // 3. Executive Summary (Clearly labeled as AI-generated when present)
  addSectionTitle(
    report.aiSummary
      ? `3. Evidence Summary (AI-Assisted Draft — ${report.aiSummaryModel || 'Gemini'})`
      : '3. Evidence Summary'
  );
  const summaryText =
    report.aiSummary ||
    'No AI narrative summary has been generated yet. Deterministic document linkages, quantity checks, and missing evidence flags are listed below.';
  const summaryLines = doc.splitTextToSize(summaryText, maxWidth);
  ensureSpace(summaryLines.length * 12 + 16);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(30, 41, 59);
  doc.text(summaryLines, margin, y);
  y += summaryLines.length * 12 + 12;

  // 4. Quantity Reconciliation
  addSectionTitle('4. Deterministic Quantity Reconciliation');
  const chain = computeClientQuantityChain(batch, workspace.documents);
  for (const step of chain) {
    ensureSpace(26);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    const qtyLabel = step.quantity !== null ? `${step.quantity} ${step.unit}` : 'Missing record';
    const deltaLabel =
      typeof step.deltaFromPrevious === 'number' && step.deltaFromPrevious !== 0
        ? `  (Delta: ${step.deltaFromPrevious > 0 ? '+' : ''}${step.deltaFromPrevious} ${step.unit})`
        : '';
    doc.text(`${step.stage}: ${qtyLabel}${deltaLabel}`, margin, y);
    y += 12;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    const detail = step.documentNumber
      ? `Source: ${step.documentNumber}${step.deltaNote ? ` — ${step.deltaNote}` : ''}`
      : 'Supporting document not found in uploaded records.';
    const detailLines = doc.splitTextToSize(detail, maxWidth - 10);
    doc.text(detailLines, margin + 8, y);
    y += detailLines.length * 10 + 7;
  }

  y += 6;

  // 5. Associated Source Documents
  addSectionTitle('5. Associated Source Documents');
  const batchDocs = workspace.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
  for (const d of batchDocs) {
    ensureSpace(22);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    const line = `${d.documentNumber || d.fileName}  |  ${getDocumentCategoryLabel(d.category)}  |  ${formatDate(d.documentDate)}  |  Status: ${d.processingStatus.replace(/_/g, ' ')}`;
    const wrapped = doc.splitTextToSize(line, maxWidth);
    doc.text(wrapped, margin, y);
    y += wrapped.length * 11 + 4;
  }

  y += 8;

  // 6. Missing Evidence & Unresolved Discrepancies
  const batchFindings = workspace.findings.filter((f) => f.batchId === batch.id);
  addSectionTitle('6. Missing Evidence & Open Discrepancies');
  if (batchFindings.length === 0) {
    ensureSpace(16);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(21, 128, 61);
    doc.text('No missing evidence alerts or open discrepancies detected for this batch.', margin, y);
    y += 14;
  } else {
    for (const f of batchFindings) {
      ensureSpace(28);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(f.severity === 'alert' ? 185 : 146, f.severity === 'alert' ? 28 : 64, f.severity === 'alert' ? 28 : 14);
      doc.text(`• ${f.title}`, margin, y);
      y += 11;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(51, 65, 85);
      const descLines = doc.splitTextToSize(f.description, maxWidth - 12);
      doc.text(descLines, margin + 10, y);
      y += descLines.length * 10 + 6;
    }
  }

  // Footer across all pages
  const pageCount = doc.getNumberOfPages();
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, pageHeight - 36, pageWidth - margin, pageHeight - 36);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      'Generated by LotLink AI (NIVERA AI LABS). AI suggestions require human confirmation. Never substitute for statutory audits.',
      margin,
      pageHeight - 22
    );
    doc.text(`Page ${p} of ${pageCount}`, pageWidth - margin - 48, pageHeight - 22);
  }

  doc.save(`${report.reportNumber}_${batch.batchCode}.pdf`);
}
