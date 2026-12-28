import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Download,
  ExternalLink,
  FilePlus2,
  Loader2,
  Lock,
  Share2,
  Sparkles,
} from 'lucide-react';
import type { EvidenceReport, WorkspaceState } from '../../server/types.ts';
import { api, ApiError } from '../utils/api.ts';
import {
  computeClientQuantityChain,
  computeVerificationSummary,
  formatDate,
  getDocumentCategoryLabel,
  isCompletedDoc,
  isDemoDoc,
} from '../utils/reconcileClient.ts';
import { downloadEvidenceReportPdf, finalizeSummaryNarrative } from '../utils/pdfReport.ts';

interface Props {
  workspace: WorkspaceState;
  geminiConfigured: boolean;
  onWorkspaceChange: (ws: WorkspaceState) => void;
  onOpenBuyerView: (token: string) => void;
}

export function ReportsView({ workspace, geminiConfigured, onWorkspaceChange, onOpenBuyerView }: Props) {
  const [selectedBatchId, setSelectedBatchId] = useState<string>(workspace.batches[0]?.id || '');
  const [generatingAi, setGeneratingAi] = useState(false);
  const [savingReport, setSavingReport] = useState(false);
  const [draftSummary, setDraftSummary] = useState('');
  const [draftModel, setDraftModel] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [banner, setBanner] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(null);

  const batch = workspace.batches.find((b) => b.id === selectedBatchId) || workspace.batches[0];
  const report: EvidenceReport | undefined = batch
    ? workspace.reports.find((r) => r.batchId === batch.id)
    : undefined;

  const buyerUrl = report
    ? `${window.location.origin}${window.location.pathname}#/buyer/${report.shareConfig.shareToken}`
    : '';

  useEffect(() => {
    if (!report || !buyerUrl) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(buyerUrl, {
      width: 180,
      margin: 1,
      color: { dark: '#0f1b2d', light: '#ffffff' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [report?.shareConfig.shareToken, report?.shareConfig.enabled, buyerUrl]);

  const handleGenerateAiSummary = async () => {
    if (!batch) return;
    setGeneratingAi(true);
    setBanner(null);
    try {
      const res = await api.generateReportSummary(batch.id);
      setDraftSummary(res.summary);
      setDraftModel(res.model);
      const saved = await api.saveReport(batch.id, res.summary, res.model);
      onWorkspaceChange(saved.workspace);
      setBanner({
        type: 'success',
        text: 'Generated grounded AI summary and saved evidence report.',
      });
    } catch (err) {
      setBanner({
        type: err instanceof ApiError && err.code === 'API_KEY_MISSING' ? 'info' : 'error',
        text: err instanceof Error ? err.message : 'Unable to generate AI summary.',
      });
    } finally {
      setGeneratingAi(false);
    }
  };

  const handleSaveReport = async () => {
    if (!batch) return;
    setSavingReport(true);
    setBanner(null);
    try {
      const res = await api.saveReport(batch.id, draftSummary || undefined, draftModel || undefined);
      onWorkspaceChange(res.workspace);
      setBanner({
        type: 'success',
        text: `Evidence report ${res.report.reportNumber} saved for ${batch.batchCode}.`,
      });
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Failed to save report.' });
    } finally {
      setSavingReport(false);
    }
  };

  const handleShareToggle = async (key: string, value: boolean) => {
    if (!report) return;
    try {
      const res = await api.updateReportShare(report.id, { [key]: value });
      onWorkspaceChange(res.workspace);
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Failed to update share settings.' });
    }
  };

  if (!batch) {
    return <div className="p-8 text-sm text-slate-500">Create a production batch first to generate evidence reports.</div>;
  }

  const allBatchDocs = workspace.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
  const completedLiveDocs = allBatchDocs.filter(isCompletedDoc);
  const reportScope: 'live' | 'demo' = completedLiveDocs.length > 0 ? 'live' : 'demo';
  const batchDocs =
    reportScope === 'live' ? completedLiveDocs : allBatchDocs.filter(isDemoDoc);
  const latestActiveLiveRun =
    reportScope === 'live'
      ? (workspace.reconciliationRuns || []).find((r) => r.batchId === batch.id && !r.isSuperseded)
      : undefined;
  const chain = computeClientQuantityChain(batch, batchDocs, reportScope);
  const batchFindings = workspace.findings.filter((f) => {
    if (f.batchId !== batch.id || (f.scope || 'demo') !== reportScope) return false;
    if (reportScope === 'live' && latestActiveLiveRun && f.reconciliationRunId) {
      return f.reconciliationRunId === latestActiveLiveRun.id;
    }
    return true;
  });
  const batchRels = workspace.relationships.filter(
    (r) => r.batchId === batch.id && r.status !== 'dismissed' && (r.scope || 'demo') === reportScope
  );
  const summaryCounts = computeVerificationSummary(batchRels, batchFindings);
  const activeSummary = finalizeSummaryNarrative(draftSummary || report?.aiSummary || '');

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-teal-700">Buyer-Ready Packs, PDF Export & QR View</p>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 mt-1">
            Evidence Reports
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Compile verified batch records, quantity reconciliation, and open gaps into a downloadable PDF and controlled buyer link.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={batch.id}
            onChange={(e) => {
              setSelectedBatchId(e.target.value);
              setDraftSummary('');
              setDraftModel('');
            }}
            className="text-xs font-medium bg-white border border-slate-200 rounded-lg px-3.5 py-2 text-slate-900"
          >
            {workspace.batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.batchCode} — {b.productName}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleSaveReport}
            disabled={savingReport}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
          >
            {savingReport ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FilePlus2 className="h-3.5 w-3.5" />}
            {report ? 'Refresh report' : 'Create report'}
          </button>
          <button
            type="button"
            onClick={handleGenerateAiSummary}
            disabled={generatingAi}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg whitespace-nowrap"
          >
            {generatingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            Generate AI summary
          </button>
          {report && (
            <button
              type="button"
              onClick={() => downloadEvidenceReportPdf(report, batch, workspace)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Download PDF
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div
          className={`px-4 py-3 rounded-lg border text-xs ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : banner.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-sky-50 border-sky-200 text-sky-900'
          }`}
        >
          {banner.text}
        </div>
      )}

      {!geminiConfigured && (
        <div className="px-4 py-2.5 rounded-lg border border-slate-200 bg-slate-100 text-xs text-slate-700">
          You can create reports, export PDFs, and share controlled buyer QR views right now. AI narrative summaries require Gemini server configuration.
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Main Report Document Preview */}
        <article className="xl:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="bg-slate-900 text-white px-6 py-5 border-b-4 border-teal-600 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium text-teal-400">
                NIVERA AI LABS · {report ? report.reportNumber : 'DRAFT PREVIEW'}
              </p>
              <h2 className="text-lg font-semibold mt-0.5">Batch Evidence Report</h2>
            </div>
            <div className="text-left sm:text-right text-xs text-slate-300 tabular-nums">
              <p className="font-mono font-semibold text-white">{batch.batchCode}</p>
              <p>{report ? `Generated ${formatDate(report.generatedAt)}` : 'Not yet saved'}</p>
            </div>
          </div>

          <div className="p-6 space-y-6 text-xs">
            {/* 1-4 Business / Batch / Material / Supplier */}
            <section className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 pb-5 border-b border-slate-200">
              <div>
                <span className="text-slate-500 block">Business</span>
                <span className="font-semibold text-slate-900">{workspace.business.businessName}</span>
                <span className="block text-slate-600">{workspace.business.location}, {workspace.business.state}</span>
              </div>
              <div>
                <span className="text-slate-500 block">Product & material</span>
                <span className="font-semibold text-slate-900">{batch.productName}</span>
                <span className="block text-slate-600">{batch.rawMaterial} ({batch.materialGrade})</span>
              </div>
              <div>
                <span className="text-slate-500 block">Supplier</span>
                <span className="font-medium text-slate-900">{batch.supplierName}</span>
              </div>
              <div>
                <span className="text-slate-500 block">Buyer & stage</span>
                <span className="font-medium text-slate-900">{batch.buyerName || 'Not assigned'} · {batch.currentStage}</span>
              </div>
            </section>

            {/* Verification Summary Strip */}
            <section className="space-y-3 pb-5 border-b border-slate-200">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-50 rounded-md p-3">
                  <p className="text-slate-500 text-[11px]">User-verified links</p>
                  <p className="font-mono text-lg font-semibold text-emerald-700 tabular-nums mt-0.5">{summaryCounts.verifiedCount}</p>
                </div>
                <div className="bg-slate-50 rounded-md p-3">
                  <p className="text-slate-500 text-[11px]">AI-suggested / pending</p>
                  <p className="font-mono text-lg font-semibold text-sky-700 tabular-nums mt-0.5">{summaryCounts.pendingCount}</p>
                </div>
                <div className="bg-slate-50 rounded-md p-3">
                  <p className="text-slate-500 text-[11px]">Missing evidence</p>
                  <p className="font-mono text-lg font-semibold text-rose-700 tabular-nums mt-0.5">{summaryCounts.missingCount}</p>
                </div>
                <div className="bg-slate-50 rounded-md p-3">
                  <p className="text-slate-500 text-[11px]">Unresolved discrepancies</p>
                  <p className="font-mono text-lg font-semibold text-amber-700 tabular-nums mt-0.5">
                    {summaryCounts.discrepancyCount}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-50 rounded-md p-2.5 border border-slate-100">
                  <p className="text-slate-500 text-[10px]">Potential duplicate alerts</p>
                  <p className="font-mono text-sm font-semibold text-amber-800 tabular-nums mt-0.5">
                    {summaryCounts.duplicateAlertCount}
                  </p>
                </div>
                <div className="bg-slate-50 rounded-md p-2.5 border border-slate-100">
                  <p className="text-slate-500 text-[10px]">Open actionable findings</p>
                  <p className="font-mono text-sm font-semibold text-slate-900 tabular-nums mt-0.5">
                    {summaryCounts.openActionableCount}
                  </p>
                </div>
                <div className="bg-slate-50 rounded-md p-2.5 border border-slate-100">
                  <p className="text-slate-500 text-[10px]">Informational notes</p>
                  <p className="font-mono text-sm font-semibold text-sky-800 tabular-nums mt-0.5">
                    {summaryCounts.informationalCount}
                  </p>
                </div>
                <div className="bg-slate-50 rounded-md p-2.5 border border-slate-100">
                  <p className="text-slate-500 text-[10px]">Total findings listed</p>
                  <p className="font-mono text-sm font-semibold text-slate-900 tabular-nums mt-0.5">
                    {summaryCounts.totalFindingsCount}
                  </p>
                </div>
              </div>
            </section>

            {/* Executive Narrative (Clearly labeled) */}
            <section className="space-y-2 pb-5 border-b border-slate-200">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">Evidence summary</h3>
                {activeSummary && (
                  <span className="text-[11px] text-sky-700 font-medium">
                    AI-generated draft ({draftModel || report?.aiSummaryModel || 'Gemini'})
                  </span>
                )}
              </div>
              {activeSummary ? (
                <p className="text-slate-700 leading-relaxed whitespace-pre-line">{activeSummary}</p>
              ) : (
                <p className="text-slate-500 italic">
                  No AI narrative summary attached yet. Click "Generate AI summary" above to draft one using only confirmed and flagged batch facts.
                </p>
              )}
            </section>

            {/* Quantity Reconciliation Table */}
            <section className="space-y-2 pb-5 border-b border-slate-200">
              <h3 className="text-xs font-semibold text-slate-900">Quantity reconciliation</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3 font-medium">Stage</th>
                      <th className="py-2 px-3 font-medium">Source reference</th>
                      <th className="py-2 px-3 font-medium text-right">Quantity</th>
                      <th className="py-2 px-3 font-medium text-right">Difference</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {chain.map((step) => (
                      <tr key={step.stage}>
                        <td className="py-2 px-3 font-medium text-slate-900">
                          {step.stage}
                          {step.comparisonLabel && (
                            <span className="block text-[10px] font-normal text-slate-500">{step.comparisonLabel}</span>
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600">{step.documentNumber || 'Missing'}</td>
                        <td className="py-2 px-3 font-mono text-right tabular-nums">
                          {step.status === 'missing' ? (
                            '—'
                          ) : step.stage === 'Production Register' ? (
                            <>
                              <span className="block text-slate-900">
                                {step.finishedOutputQuantity !== null && step.finishedOutputQuantity !== undefined
                                  ? `${step.finishedOutputQuantity} ${step.finishedOutputUnit || step.unit} output`
                                  : 'Review output'}
                                {step.pieceCount !== null && step.pieceCount !== undefined
                                  ? ` (${step.pieceCount} ${step.pieceCountUnit || 'pcs'})`
                                  : ''}
                              </span>
                              <span className="block text-[10px] text-slate-500">
                                Input: {step.inputQuantity ?? '—'} {step.inputUnit || step.unit}
                                {typeof step.processBalanceQuantity === 'number' && step.processBalanceQuantity !== 0
                                  ? ` · Bal: ${step.processBalanceQuantity} ${step.processBalanceUnit || step.unit}`
                                  : ''}
                              </span>
                            </>
                          ) : step.stage === 'Quality Inspection' ? (
                            <div className="space-y-0.5">
                              <span className="block text-slate-900">
                                Pres: {step.inspectedCount ?? step.pieceCount ?? '—'} {step.qcCountUnit || 'pcs'}
                                {typeof step.inspectedWeight === 'number'
                                  ? ` (${step.inspectedWeight} ${step.qcWeightUnit || step.unit}${step.qcWeightIsNominal ? ' nom.' : ''})`
                                  : ''}
                              </span>
                              {typeof step.acceptedCount === 'number' && (
                                <span className="block text-[10px] text-emerald-700">
                                  Acc: {step.acceptedCount} {step.qcCountUnit || 'pcs'}
                                  {typeof step.acceptedWeight === 'number'
                                    ? ` (${step.acceptedWeight} ${step.qcWeightUnit || step.unit}${step.qcWeightIsNominal ? ' nom.' : ''})`
                                    : ''}
                                </span>
                              )}
                              {typeof step.heldCount === 'number' && step.heldCount > 0 && (
                                <span className="block text-[10px] text-sky-800">
                                  Held: {step.heldCount} {step.qcCountUnit || 'pcs'}
                                  {typeof step.heldWeight === 'number'
                                    ? ` (${step.heldWeight} ${step.qcWeightUnit || step.unit}${step.qcWeightIsNominal ? ' nom.' : ''})`
                                    : ''}
                                </span>
                              )}
                            </div>
                          ) : (
                            <>
                              <span>{step.quantity !== null ? `${step.quantity} ${step.unit}` : '—'}</span>
                              {step.pieceCount !== null && step.pieceCount !== undefined && (
                                <span className="block text-[10px] text-slate-500">
                                  {step.pieceCount} {step.pieceCountUnit || 'pcs'}
                                </span>
                              )}
                            </>
                          )}
                        </td>
                        <td className={`py-2 px-3 font-mono text-right tabular-nums ${step.explainedByQcHeld ? 'text-sky-800' : step.status === 'difference' || step.status === 'needs_review' ? 'text-amber-700 font-semibold' : step.status === 'missing' ? 'text-rose-700' : 'text-slate-500'}`}>
                          {step.status === 'missing'
                            ? 'Missing'
                            : step.status === 'needs_review'
                              ? 'Review'
                              : (
                                <>
                                  {step.stage === 'Delivery Challan' && step.qcAcceptedToDeliveryWeightDelta === 0 && (
                                    <span className="block text-[10px] text-emerald-700 font-medium">
                                      0 {step.unit} vs QC acc.
                                    </span>
                                  )}
                                  {typeof step.deltaFromPrevious === 'number' && step.deltaFromPrevious !== 0
                                    ? `${step.deltaFromPrevious > 0 ? '+' : ''}${step.deltaFromPrevious} ${step.unit}${step.explainedByQcHeld ? ' (QC held)' : ''}`
                                    : '0 ' + step.unit}
                                  {typeof step.pieceCountDeltaFromPrevious === 'number' && step.pieceCountDeltaFromPrevious !== 0 && (
                                    <span className="block text-[10px]">
                                      {step.pieceCountDeltaFromPrevious > 0 ? '+' : ''}
                                      {step.pieceCountDeltaFromPrevious} {step.pieceCountUnit || 'pcs'}
                                      {step.stage === 'Delivery Challan' ? ' vs Prod' : ''}
                                    </span>
                                  )}
                                </>
                              )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Associated Source Documents */}
            <section className="space-y-2 pb-5 border-b border-slate-200">
              <h3 className="text-xs font-semibold text-slate-900">Associated source documents ({batchDocs.length})</h3>
              <ul className="divide-y divide-slate-100">
                {batchDocs.map((doc) => (
                  <li key={doc.id} className="py-2 flex items-center justify-between gap-3">
                    <div>
                      <span className="font-mono font-medium text-slate-900">{doc.documentNumber || doc.fileName}</span>
                      <span className="text-slate-500 ml-2">{getDocumentCategoryLabel(doc.category)}</span>
                    </div>
                    <span className="text-slate-500 tabular-nums">{formatDate(doc.documentDate)} · {doc.processingStatus.replace(/_/g, ' ')}</span>
                  </li>
                ))}
              </ul>
            </section>

            {/* Open Discrepancies, Explanatory Notes & Missing Evidence */}
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-900">
                Missing evidence, findings &amp; explanatory notes ({batchFindings.length})
              </h3>
              {batchFindings.length === 0 ? (
                <p className="text-emerald-700 font-medium">No missing records or unresolved discrepancies flagged.</p>
              ) : (
                <ul className="space-y-2">
                  {batchFindings.map((f) => {
                    const tag =
                      f.type === 'missing_supporting_record'
                        ? { label: 'Missing evidence', cls: 'text-rose-700' }
                        : f.type === 'duplicate_document_number'
                          ? { label: 'Duplicate alert', cls: 'text-amber-800' }
                          : f.severity === 'info'
                            ? { label: 'Informational', cls: 'text-sky-700' }
                            : { label: 'Discrepancy', cls: 'text-amber-700' };
                    return (
                      <li
                        key={f.id}
                        className={`p-3 rounded-md border ${
                          f.severity === 'info'
                            ? 'bg-sky-50/70 border-sky-200'
                            : 'bg-slate-50 border-slate-200'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-semibold text-slate-900 block">{f.title}</span>
                          <span className={`text-[10px] font-medium whitespace-nowrap shrink-0 ${tag.cls}`}>
                            {tag.label}
                          </span>
                        </div>
                        <span className="text-slate-600 mt-0.5 block">{f.description}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </article>

        {/* Right: Controlled Buyer Sharing & QR Code */}
        <aside className="xl:col-span-4 space-y-5">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Share2 className="h-4 w-4 text-teal-700" />
              <h3 className="text-sm font-semibold text-slate-900">Controlled buyer-facing share</h3>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Private uploaded documents, raw invoices, and internal notes are excluded from the buyer link by default.
            </p>

            {!report ? (
              <button
                type="button"
                onClick={handleSaveReport}
                className="w-full py-2.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
              >
                Save report to enable QR sharing
              </button>
            ) : (
              <>
                <div className="space-y-2.5 pt-2 border-t border-slate-100 text-xs">
                  {[
                    { key: 'enabled', label: 'Enable buyer link access' },
                    { key: 'includeSupplierNames', label: 'Show raw material supplier name' },
                    { key: 'includeFinancialValues', label: 'Show invoice financial totals' },
                    { key: 'includeAiNotes', label: 'Include AI-assisted summary' },
                    { key: 'includeUnresolvedDiscrepancies', label: 'Show unresolved discrepancies' },
                    { key: 'includeSourceDocNames', label: 'Show internal document numbers' },
                  ].map((opt) => {
                    const checked = Boolean(
                      report.shareConfig[opt.key as keyof typeof report.shareConfig]
                    );
                    return (
                      <label
                        key={opt.key}
                        className="flex items-center justify-between gap-3 py-1 cursor-pointer"
                      >
                        <span className={opt.key === 'enabled' ? 'font-semibold text-slate-900' : 'text-slate-700'}>
                          {opt.label}
                        </span>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => handleShareToggle(opt.key, e.target.checked)}
                          className="h-4 w-4 accent-teal-700 rounded"
                        />
                      </label>
                    );
                  })}
                </div>

                {/* QR Code Card */}
                <div className="pt-4 border-t border-slate-100 text-center space-y-3">
                  {report.shareConfig.enabled && qrDataUrl ? (
                    <>
                      <img
                        src={qrDataUrl}
                        alt={`QR code for buyer report ${report.reportNumber}`}
                        className="mx-auto w-36 h-36 border border-slate-200 rounded-lg p-1.5 bg-white"
                      />
                      <p className="font-mono text-[10px] text-slate-500 break-all px-2">
                        {buyerUrl}
                      </p>
                      <button
                        type="button"
                        onClick={() => onOpenBuyerView(report.shareConfig.shareToken)}
                        className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Open buyer-facing view
                      </button>
                    </>
                  ) : (
                    <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 flex flex-col items-center gap-2">
                      <Lock className="h-5 w-5 text-slate-400" />
                      <span>Buyer sharing is currently disabled. Toggle "Enable buyer link access" above to activate the QR code.</span>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
