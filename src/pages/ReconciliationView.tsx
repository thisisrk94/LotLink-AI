import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  FileQuestion,
  FileText,
  Flag,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import type { DocumentRecord, EvidenceRelationship, WorkspaceState } from '../../server/types.ts';
import { api, ApiError } from '../utils/api.ts';
import {
  computeClientQuantityChain,
  formatDate,
  getDocumentCategoryLabel,
} from '../utils/reconcileClient.ts';
import { RelationshipStatusLabel } from '../components/StatusText.tsx';
import { DocumentSheetPreview } from '../components/DocumentSheetPreview.tsx';

interface Props {
  workspace: WorkspaceState;
  geminiConfigured: boolean;
  initialBatchId?: string;
  onWorkspaceChange: (ws: WorkspaceState) => void;
}

export function ReconciliationView({ workspace, geminiConfigured, initialBatchId, onWorkspaceChange }: Props) {
  const [selectedBatchId, setSelectedBatchId] = useState<string>(
    initialBatchId || workspace.batches[0]?.id || ''
  );
  const [analysing, setAnalysing] = useState(false);
  const [aiAnalysis, setAiAnalysis] = useState<{
    overallExplanation: string;
    reviewQuestions: string[];
    addedRelationships: number;
  } | null>(null);
  const [banner, setBanner] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(null);
  const [sourceDocModal, setSourceDocModal] = useState<DocumentRecord | null>(null);
  const [reviewerNotes, setReviewerNotes] = useState<Record<string, string>>({});

  const batch = workspace.batches.find((b) => b.id === selectedBatchId) || workspace.batches[0];

  const batchRelationships = useMemo(() => {
    if (!batch) return [];
    return workspace.relationships.filter((r) => r.batchId === batch.id && r.status !== 'dismissed');
  }, [workspace.relationships, batch]);

  const batchFindings = useMemo(() => {
    if (!batch) return [];
    return workspace.findings.filter((f) => f.batchId === batch.id);
  }, [workspace.findings, batch]);

  const quantityChain = useMemo(() => {
    if (!batch) return [];
    return computeClientQuantityChain(batch, workspace.documents);
  }, [batch, workspace.documents]);

  const handleRunAnalysis = async () => {
    if (!batch) return;
    setAnalysing(true);
    setBanner(null);
    try {
      const res = await api.runReconciliationWithAi(batch.id);
      onWorkspaceChange(res.workspace);
      setAiAnalysis({
        overallExplanation: res.analysis.overallExplanation,
        reviewQuestions: res.analysis.reviewQuestions || [],
        addedRelationships: res.addedRelationships,
      });
      setBanner({
        type: 'success',
        text: `Gemini completed semantic reconciliation (${res.addedRelationships} new suggested link${res.addedRelationships === 1 ? '' : 's'}). Human review required before verifying.`,
      });
    } catch (err) {
      setBanner({
        type: err instanceof ApiError && err.code === 'API_KEY_MISSING' ? 'info' : 'error',
        text: err instanceof Error ? err.message : 'Unable to run AI reconciliation.',
      });
    } finally {
      setAnalysing(false);
    }
  };

  const handleDecision = async (
    rel: EvidenceRelationship,
    decision: 'verify' | 'flag' | 'dismiss'
  ) => {
    try {
      const res = await api.decideRelationship(rel.id, decision, reviewerNotes[rel.id]);
      onWorkspaceChange(res.workspace);
      setBanner({
        type: 'success',
        text:
          decision === 'verify'
            ? `Confirmed link: ${rel.title}. Recorded in audit trail.`
            : decision === 'flag'
              ? `Flagged for further review: ${rel.title}.`
              : `Dismissed suggested link: ${rel.title}.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Decision failed.',
      });
    }
  };

  if (!batch) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
        <p className="text-sm font-medium text-slate-900">No production batches available</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-teal-700">Evidence Intelligence Differentiator</p>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 mt-1">
            Evidence Reconciliation
          </h1>
          <p className="text-sm text-slate-600 mt-1 max-w-2xl">
            Deterministic checks validate quantities, dates, references, and missing records. Gemini explains semantic links — humans make every verification decision.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <select
            value={batch.id}
            onChange={(e) => {
              setSelectedBatchId(e.target.value);
              setAiAnalysis(null);
            }}
            className="text-xs font-medium bg-white border border-slate-200 rounded-lg px-3.5 py-2 text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
            aria-label="Select production batch"
          >
            {workspace.batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.batchCode} — {b.productName}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleRunAnalysis}
            disabled={analysing}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
          >
            {analysing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            Run AI reconciliation
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`px-4 py-3 rounded-lg border text-xs flex items-start justify-between gap-3 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : banner.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-sky-50 border-sky-200 text-sky-900'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {!geminiConfigured && (
        <div className="px-4 py-2.5 rounded-lg border border-slate-200 bg-slate-100 text-xs text-slate-700">
          Deterministic quantity, date, and missing-document checks run live right now. Semantic AI link suggestions require Gemini server configuration.
        </div>
      )}

      {/* Visual Connected-Document Graph */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Connected document evidence chain — <span className="font-mono">{batch.batchCode}</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any linked document node to inspect its original source record.
            </p>
          </div>
          <span className="text-[11px] text-slate-500">
            Differences are highlighted neutrally — never assumed as wastage or defect.
          </span>
        </div>

        <div className="overflow-x-auto pb-2">
          <div className="flex items-stretch gap-2 min-w-[820px]">
            {quantityChain.map((step, idx) => {
              const doc = step.documentId
                ? workspace.documents.find((d) => d.id === step.documentId)
                : undefined;
              const isMissing = step.status === 'missing';
              const isDiff = step.status === 'difference';

              return (
                <div key={step.stage} className="flex items-center flex-1 min-w-[125px]">
                  <button
                    type="button"
                    disabled={!doc}
                    onClick={() => doc && setSourceDocModal(doc)}
                    className={`w-full h-full text-left p-3.5 rounded-lg border transition-colors ${
                      isMissing
                        ? 'border-dashed border-rose-300 bg-rose-50/60 cursor-default'
                        : isDiff
                          ? 'border-amber-300 bg-amber-50/50 hover:border-amber-400'
                          : 'border-slate-200 bg-slate-50/70 hover:border-teal-600/60'
                    }`}
                  >
                    <p className="text-[11px] font-medium text-slate-500 truncate">{step.stage}</p>
                    <p className={`font-mono text-base font-semibold tabular-nums mt-1.5 ${isMissing ? 'text-rose-700' : 'text-slate-900'}`}>
                      {step.quantity !== null ? `${step.quantity} ${step.unit}` : 'Missing'}
                    </p>
                    <p className="font-mono text-[10px] text-slate-500 truncate mt-1">
                      {doc ? doc.documentNumber || doc.fileName : 'Not uploaded'}
                    </p>
                    <p className={`text-[10px] font-medium mt-2 ${isMissing ? 'text-rose-700' : doc?.processingStatus === 'verified' ? 'text-emerald-700' : 'text-amber-700'}`}>
                      {isMissing ? 'Evidence gap' : doc?.processingStatus === 'verified' ? 'User verified' : 'Pending review'}
                    </p>
                  </button>

                  {idx < quantityChain.length - 1 && (
                    <div className="flex flex-col items-center justify-center px-1.5 shrink-0 min-w-[38px]">
                      {quantityChain[idx + 1].deltaFromPrevious !== null &&
                        quantityChain[idx + 1].deltaFromPrevious !== 0 && (
                          <span className="font-mono text-[10px] font-semibold text-amber-700 tabular-nums mb-0.5">
                            {quantityChain[idx + 1].deltaFromPrevious! > 0 ? '+' : ''}
                            {quantityChain[idx + 1].deltaFromPrevious}
                          </span>
                        )}
                      <ArrowRight className={`h-4 w-4 ${quantityChain[idx + 1].status === 'difference' ? 'text-amber-600' : quantityChain[idx + 1].status === 'missing' ? 'text-rose-400' : 'text-slate-400'}`} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* AI Reconciliation Summary (shown only when real Gemini call returned) */}
      {aiAnalysis && (
        <section className="bg-slate-900 text-slate-100 rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2 text-teal-400 text-xs font-medium">
            <Sparkles className="h-3.5 w-3.5" />
            <span>Gemini Reconciliation Explanation (Draft — verify independently)</span>
          </div>
          <p className="text-sm leading-relaxed text-slate-200">{aiAnalysis.overallExplanation}</p>
          {aiAnalysis.reviewQuestions.length > 0 && (
            <div className="pt-2 border-t border-slate-700">
              <p className="text-xs font-medium text-slate-400 mb-1.5">Questions for business owner review</p>
              <ul className="space-y-1 text-xs text-slate-300 list-disc pl-4">
                {aiAnalysis.reviewQuestions.map((q, idx) => (
                  <li key={idx}>{q}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* Missing Evidence & Deterministic Findings */}
      {batchFindings.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Deterministic alerts & missing evidence
            </h2>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {batchFindings.length} items
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {batchFindings.map((finding) => (
              <div key={finding.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  {finding.type === 'missing_supporting_record' ? (
                    <FileQuestion className="h-4 w-4 text-rose-600 mt-0.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                  )}
                  <div>
                    <p className="text-xs font-semibold text-slate-900">{finding.title}</p>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed max-w-3xl">
                      {finding.description}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0 pl-7 sm:pl-0">
                  {finding.metricLabel && (
                    <span className="font-mono text-xs font-semibold text-slate-800 tabular-nums whitespace-nowrap">
                      {finding.metricLabel}
                    </span>
                  )}
                  <span className="text-[11px] text-slate-400 whitespace-nowrap">Deterministic check</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Relationship Review Cards (Human Confirmation Required) */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Document relationships & human verification</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              AI-suggested links stay unverified until you explicitly click Verify relationship.
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {batchRelationships.length} links
          </span>
        </div>

        <div className="divide-y divide-slate-200">
          {batchRelationships.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-slate-500">
              No relationships linked to this batch yet. Run AI reconciliation or link documents in Batch Traceability.
            </div>
          ) : (
            batchRelationships.map((rel) => {
              const sourceDoc = workspace.documents.find((d) => d.id === rel.sourceDocumentId);
              const targetDoc = rel.targetDocumentId
                ? workspace.documents.find((d) => d.id === rel.targetDocumentId)
                : undefined;

              return (
                <div key={rel.id} className="p-5 space-y-3">
                  <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                        <RelationshipStatusLabel status={rel.status} />
                        <span aria-hidden="true">·</span>
                        <span>Origin: {rel.origin === 'ai' ? 'AI suggested' : rel.origin === 'deterministic' ? 'Rule check' : 'Manual link'}</span>
                        {rel.reviewedBy && rel.reviewedAt && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              Reviewed by {rel.reviewedBy} ({formatDate(rel.reviewedAt)})
                            </span>
                          </>
                        )}
                      </div>
                      <h3 className="text-sm font-semibold text-slate-900">{rel.title}</h3>
                      <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">{rel.rationale}</p>
                    </div>

                    {rel.quantityDelta && (
                      <div className="text-left md:text-right shrink-0">
                        <p className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                          {rel.quantityDelta.fromValue} → {rel.quantityDelta.toValue} {rel.quantityDelta.unit}
                        </p>
                        <p
                          className={`text-[11px] font-medium tabular-nums ${
                            rel.quantityDelta.difference === 0 ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {rel.quantityDelta.difference === 0
                            ? 'Exact match'
                            : `Diff: ${rel.quantityDelta.difference > 0 ? '+' : ''}${rel.quantityDelta.difference} ${rel.quantityDelta.unit}`}
                        </p>
                      </div>
                    )}
                  </div>

                  {rel.quantityDelta && rel.quantityDelta.difference !== 0 && (
                    <div className="px-3.5 py-2.5 bg-amber-50/70 border border-amber-200 rounded-md text-xs text-amber-900">
                      {rel.quantityDelta.note}
                    </div>
                  )}

                  {/* Source Traceability Buttons */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {sourceDoc && (
                        <button
                          type="button"
                          onClick={() => setSourceDocModal(sourceDoc)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded transition-colors"
                        >
                          <FileText className="h-3.5 w-3.5 text-slate-500" />
                          <span className="font-mono">{sourceDoc.documentNumber || sourceDoc.fileName}</span>
                        </button>
                      )}
                      <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                      {targetDoc ? (
                        <button
                          type="button"
                          onClick={() => setSourceDocModal(targetDoc)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded transition-colors"
                        >
                          <FileText className="h-3.5 w-3.5 text-slate-500" />
                          <span className="font-mono">{targetDoc.documentNumber || targetDoc.fileName}</span>
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-rose-50 text-rose-700 rounded text-xs font-medium">
                          <FileQuestion className="h-3.5 w-3.5" />
                          Missing supporting record
                        </span>
                      )}
                    </div>

                    {rel.status !== 'missing_evidence' && (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={reviewerNotes[rel.id] ?? rel.reviewerNote ?? ''}
                          onChange={(e) =>
                            setReviewerNotes((prev) => ({ ...prev, [rel.id]: e.target.value }))
                          }
                          placeholder="Optional review note"
                          className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md w-44 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                        />
                        {rel.status !== 'verified_by_user' && (
                          <button
                            type="button"
                            onClick={() => handleDecision(rel, 'verify')}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors whitespace-nowrap"
                          >
                            <Check className="h-3.5 w-3.5" />
                            Verify link
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDecision(rel, 'flag')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 rounded-md transition-colors whitespace-nowrap"
                        >
                          <Flag className="h-3.5 w-3.5" />
                          Flag
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDecision(rel, 'dismiss')}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap"
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Source Traceability Modal */}
      {sourceDocModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          onClick={() => setSourceDocModal(null)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 w-full max-w-2xl max-h-[88vh] overflow-y-auto shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4 sticky top-0 bg-white">
              <div>
                <p className="text-[11px] font-medium text-teal-700">Source Document Traceability</p>
                <h3 className="text-sm font-semibold text-slate-900">
                  {getDocumentCategoryLabel(sourceDocModal.category)} — {sourceDocModal.documentNumber || sourceDocModal.fileName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSourceDocModal(null)}
                className="p-1.5 text-slate-500 hover:text-slate-800 rounded-md hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <DocumentSheetPreview doc={sourceDocModal} />
              <div className="text-xs text-slate-600 flex items-center justify-between">
                <span>Uploaded by {sourceDocModal.uploadedBy}</span>
                <span className="font-mono">{sourceDocModal.id}</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
