import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  FileQuestion,
  FileText,
  Flag,
  GitCompare,
  Info,
  Loader2,
  PlusCircle,
  RotateCcw,
  Sparkles,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type { DocumentRecord, EvidenceRelationship, WorkspaceState } from '../../server/types.ts';
import { RECONCILIATION_LOGIC_VERSION } from '../../server/quantitySemantics.ts';
import { api, ApiError } from '../utils/api.ts';
import {
  computeClientQuantityChain,
  formatDate,
  formatDateTime,
  getDocumentCategoryLabel,
  isCompletedDoc,
  isDemoDoc,
  isPendingDoc,
} from '../utils/reconcileClient.ts';
import {
  DocStatusLabel,
  HumanReviewStatusLabel,
  ReconciliationStatusLabel,
  RecordOriginLabel,
  RelationshipStatusLabel,
} from '../components/StatusText.tsx';
import { DocumentSheetPreview } from '../components/DocumentSheetPreview.tsx';

interface Props {
  workspace: WorkspaceState;
  geminiConfigured: boolean;
  initialBatchId?: string;
  onWorkspaceChange: (ws: WorkspaceState) => void;
}

type ReconTab = 'demo' | 'pending' | 'completed';

export function ReconciliationView({ workspace, geminiConfigured, initialBatchId, onWorkspaceChange }: Props) {
  const [selectedBatchId, setSelectedBatchId] = useState<string>(
    initialBatchId || workspace.batches[0]?.id || ''
  );
  const batch = workspace.batches.find((b) => b.id === selectedBatchId) || workspace.batches[0];

  const [activeTab, setActiveTab] = useState<ReconTab>(() => {
    if (!batch) return 'demo';
    const bDocs = workspace.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
    if (bDocs.some(isPendingDoc)) return 'pending';
    if (bDocs.some(isCompletedDoc)) return 'completed';
    return 'demo';
  });

  const [runningScoped, setRunningScoped] = useState(false);
  const [analysingDemo, setAnalysingDemo] = useState(false);
  const [demoAiAnalysis, setDemoAiAnalysis] = useState<{
    overallExplanation: string;
    reviewQuestions: string[];
    addedRelationships: number;
  } | null>(null);
  const [banner, setBanner] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(null);
  const [sourceDocModal, setSourceDocModal] = useState<DocumentRecord | null>(null);
  const [reviewerNotes, setReviewerNotes] = useState<Record<string, string>>({});
  const [suppTarget, setSuppTarget] = useState<{ batchId: string; batchCode: string; uploadSessionId: string; runId: string } | null>(null);
  const [suppFile, setSuppFile] = useState<File | null>(null);
  const [suppCategory, setSuppCategory] = useState<DocumentRecord['category']>('quality_inspection_report');
  const [suppDocNumber, setSuppDocNumber] = useState('');
  const [suppNote, setSuppNote] = useState('');
  const [suppExtractAi, setSuppExtractAi] = useState(true);
  const [uploadingSupp, setUploadingSupp] = useState(false);
  const [suppError, setSuppError] = useState<string | null>(null);

  const batchDocs = useMemo(() => {
    if (!batch) return [];
    return workspace.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
  }, [workspace.documents, batch]);

  const demoDocs = useMemo(() => batchDocs.filter(isDemoDoc), [batchDocs]);
  const pendingDocs = useMemo(() => batchDocs.filter(isPendingDoc), [batchDocs]);
  const completedDocs = useMemo(() => batchDocs.filter(isCompletedDoc), [batchDocs]);

  const pendingSessions = useMemo(() => {
    const groups = new Map<string, DocumentRecord[]>();
    for (const d of pendingDocs) {
      const sid = d.uploadSessionId || 'UNASSIGNED-SESSION';
      const arr = groups.get(sid) ?? [];
      arr.push(d);
      groups.set(sid, arr);
    }
    return Array.from(groups.entries());
  }, [pendingDocs]);

  const completedRuns = useMemo(() => {
    if (!batch) return [];
    return (workspace.reconciliationRuns || []).filter((r) => r.batchId === batch.id);
  }, [workspace.reconciliationRuns, batch]);

  const demoRelationships = useMemo(() => {
    if (!batch) return [];
    return workspace.relationships.filter(
      (r) => r.batchId === batch.id && r.status !== 'dismissed' && (r.scope === 'demo' || !r.scope)
    );
  }, [workspace.relationships, batch]);

  const liveRelationships = useMemo(() => {
    if (!batch) return [];
    return workspace.relationships.filter(
      (r) => r.batchId === batch.id && r.status !== 'dismissed' && r.scope === 'live'
    );
  }, [workspace.relationships, batch]);

  const demoFindings = useMemo(() => {
    if (!batch) return [];
    return workspace.findings.filter((f) => f.batchId === batch.id && (f.scope === 'demo' || !f.scope));
  }, [workspace.findings, batch]);

  const demoQuantityChain = useMemo(() => {
    if (!batch) return [];
    return computeClientQuantityChain(batch, workspace.documents, 'demo');
  }, [batch, workspace.documents]);

  const liveQuantityChain = useMemo(() => {
    if (!batch) return [];
    return computeClientQuantityChain(batch, completedDocs, 'live');
  }, [batch, completedDocs]);

  const handleRunScopedReconciliation = async (uploadSessionId?: string) => {
    if (!batch) return;
    setRunningScoped(true);
    setBanner(null);
    try {
      const res = await api.runScopedReconciliation({
        batchId: batch.id,
        uploadSessionId,
        includeAiExplanation: true,
        includeCompletedInSession: true,
      });
      onWorkspaceChange(res.workspace);
      if (res.skipped) {
        setBanner({ type: 'info', text: res.reason || 'No pending documents to reconcile.' });
      } else if (res.skippedDuplicate) {
        setBanner({
          type: 'info',
          text: `Idempotent check: this exact upload session was already reconciled (${res.run?.id}). No duplicate runs or findings were created.`,
        });
        setActiveTab('completed');
      } else if (res.run) {
        setActiveTab('completed');
        const refreshedNote =
          typeof res.refreshedRelationships === 'number' && res.refreshedRelationships > 0
            ? ` Refreshed ${res.refreshedRelationships} canonical link explanation${res.refreshedRelationships === 1 ? '' : 's'}.`
            : '';
        setBanner({
          type: 'success',
          text: `Reconciliation completed for ${res.run.documentIds.length} doc${res.run.documentIds.length === 1 ? '' : 's'} in session ${res.run.uploadSessionId} (Run ${res.run.id}). Found ${res.run.discrepancyCount} item${res.run.discrepancyCount === 1 ? '' : 's'}.${refreshedNote} Previous runs remain preserved as superseded history.`,
        });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to run scoped reconciliation.',
      });
    } finally {
      setRunningScoped(false);
    }
  };

  const openSupplementaryModal = (run: NonNullable<WorkspaceState['reconciliationRuns']>[number]) => {
    if (!batch) return;
    const sessionDocs = workspace.documents.filter(
      (d) => !isDemoDoc(d) && (d.batchId === batch.id || batch.documentIds.includes(d.id)) && d.uploadSessionId === run.uploadSessionId
    );
    const hasQc = sessionDocs.some((d) => d.category === 'quality_inspection_report');
    setSuppCategory(hasQc ? 'other' : 'quality_inspection_report');
    setSuppFile(null);
    setSuppDocNumber('');
    setSuppNote('');
    setSuppError(null);
    setSuppExtractAi(geminiConfigured);
    setSuppTarget({
      batchId: batch.id,
      batchCode: batch.batchCode,
      uploadSessionId: run.uploadSessionId,
      runId: run.id,
    });
  };

  const handleUploadSupplementary = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!suppTarget || !suppFile) {
      setSuppError('Please select a file to upload.');
      return;
    }
    setUploadingSupp(true);
    setSuppError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(suppFile);
      });
      const mimeType =
        suppFile.type ||
        (suppFile.name.toLowerCase().endsWith('.csv')
          ? 'text/csv'
          : suppFile.name.toLowerCase().endsWith('.xlsx')
            ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            : suppFile.name.toLowerCase().endsWith('.pdf')
              ? 'application/pdf'
              : 'application/octet-stream');

      const uploadRes = await api.uploadDocument({
        fileName: suppFile.name,
        mimeType,
        fileSizeBytes: suppFile.size,
        dataUrl,
        batchId: suppTarget.batchId,
        uploadSessionId: suppTarget.uploadSessionId,
        isSupplementary: true,
        supplementaryNote: suppNote.trim() || undefined,
        uploadSource: `Supplementary evidence (session ${suppTarget.uploadSessionId})`,
        category: suppCategory,
        documentNumber: suppDocNumber.trim() || undefined,
      });

      let latestWs = uploadRes.workspace;
      let extractNote = '';
      if (suppExtractAi && geminiConfigured) {
        try {
          const extRes = await api.extractDocumentWithAi(uploadRes.document.id);
          latestWs = extRes.workspace;
          extractNote = ' AI extraction completed (awaiting human review).';
        } catch (extErr) {
          extractNote = ` Uploaded cleanly; AI extraction skipped (${extErr instanceof Error ? extErr.message : 'unavailable'}).`;
        }
      }

      onWorkspaceChange(latestWs);
      const targetSessionId = suppTarget.uploadSessionId;
      setSuppTarget(null);
      setActiveTab('pending');
      setBanner({
        type: 'success',
        text: `Added supplementary document ${uploadRes.document.fileName} to session ${targetSessionId}.${extractNote} Click "Reconcile full session" to run a new versioned reconciliation across all session documents.`,
      });
    } catch (err) {
      setSuppError(err instanceof Error ? err.message : 'Unable to upload supplementary evidence.');
    } finally {
      setUploadingSupp(false);
    }
  };

  const handleRunDemoAnalysis = async () => {
    if (!batch) return;
    setAnalysingDemo(true);
    setBanner(null);
    try {
      const res = await api.runReconciliationWithAi(batch.id);
      onWorkspaceChange(res.workspace);
      setDemoAiAnalysis({
        overallExplanation: res.analysis.overallExplanation,
        reviewQuestions: res.analysis.reviewQuestions || [],
        addedRelationships: res.addedRelationships,
      });
      setBanner({
        type: 'success',
        text: `Gemini analysed historical demo records only (${res.addedRelationships} new suggested link${res.addedRelationships === 1 ? '' : 's'}). Live uploads remain untouched.`,
      });
    } catch (err) {
      setBanner({
        type: err instanceof ApiError && err.code === 'API_KEY_MISSING' ? 'info' : 'error',
        text: err instanceof Error ? err.message : 'Unable to analyse demo records.',
      });
    } finally {
      setAnalysingDemo(false);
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

  const handleVerifyDocument = async (doc: DocumentRecord, action: 'verify' | 'reject') => {
    try {
      const res = await api.verifyDocument(doc.id, action);
      onWorkspaceChange(res.workspace);
      setBanner({
        type: 'success',
        text: action === 'verify'
          ? `Verified ${doc.fileName} (recorded in audit trail).`
          : `Rejected ${doc.fileName} for follow-up.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Verification failed.',
      });
    }
  };

  const handleReopenDoc = async (doc: DocumentRecord) => {
    try {
      const res = await api.reopenDocumentReconciliation(doc.id);
      onWorkspaceChange(res.workspace);
      setActiveTab('pending');
      setBanner({
        type: 'info',
        text: `Moved ${doc.fileName} back into Pending Reconciliation (${res.document.uploadSessionId}).`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to reopen document.',
      });
    }
  };

  const renderRelationshipList = (rels: EvidenceRelationship[], emptyText: string) => (
    <div className="divide-y divide-slate-200">
      {rels.length === 0 ? (
        <div className="px-5 py-10 text-center text-xs text-slate-500">{emptyText}</div>
      ) : (
        rels.map((rel) => {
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
                    {rel.pieceCountDelta && (
                      <p className={`font-mono text-[11px] tabular-nums mt-0.5 ${rel.pieceCountDelta.difference === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {rel.pieceCountDelta.fromValue} → {rel.pieceCountDelta.toValue} {rel.pieceCountDelta.unit} ({rel.pieceCountDelta.difference > 0 ? '+' : ''}{rel.pieceCountDelta.difference} {rel.pieceCountDelta.unit})
                      </p>
                    )}
                  </div>
                )}
              </div>

              {rel.quantityDelta && rel.quantityDelta.difference !== 0 && (() => {
                const isExplainedQcHeld =
                  rel.kind === 'production_to_delivery' &&
                  /explained by|qc-held|qc held|dimensional rework/i.test(rel.quantityDelta.note || '');
                return (
                  <div
                    className={`px-3.5 py-2.5 border rounded-md text-xs ${
                      isExplainedQcHeld
                        ? 'bg-sky-50/70 border-sky-200 text-sky-900'
                        : 'bg-amber-50/70 border-amber-200 text-amber-900'
                    }`}
                  >
                    {rel.quantityDelta.note}
                  </div>
                );
              })()}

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
  );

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
          <p className="text-xs font-medium text-teal-700">Controlled Segregation &amp; Evidence Intelligence</p>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 mt-1">
            Evidence Reconciliation
          </h1>
          <p className="text-sm text-slate-600 mt-1 max-w-2xl">
            Historical demonstration data, newly uploaded documents awaiting reconciliation, and completed reconciliation runs are strictly isolated for every batch.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <select
            value={batch.id}
            onChange={(e) => {
              const nextId = e.target.value;
              setSelectedBatchId(nextId);
              setDemoAiAnalysis(null);
              const nextBatch = workspace.batches.find((b) => b.id === nextId);
              if (nextBatch) {
                const nextDocs = workspace.documents.filter((d) => nextBatch.documentIds.includes(d.id) || d.batchId === nextBatch.id);
                if (nextDocs.some(isPendingDoc)) setActiveTab('pending');
                else if (nextDocs.some(isCompletedDoc)) setActiveTab('completed');
                else setActiveTab('demo');
              }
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

          {pendingDocs.length > 0 && (
            <button
              type="button"
              onClick={() => void handleRunScopedReconciliation()}
              disabled={runningScoped}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              {runningScoped ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitCompare className="h-3.5 w-3.5" />}
              Run Reconciliation ({pendingDocs.length})
            </button>
          )}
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

      {/* Three Clearly Separated Tabs Within Each Batch */}
      <div className="bg-white border border-slate-200 rounded-lg p-1.5 flex flex-wrap items-center gap-1" role="tablist" aria-label="Batch reconciliation sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'demo'}
          onClick={() => setActiveTab('demo')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
            activeTab === 'demo'
              ? 'bg-slate-100 text-slate-900 border border-slate-300'
              : 'text-slate-600 hover:bg-slate-50 border border-transparent'
          }`}
        >
          <Archive className="h-3.5 w-3.5 text-slate-500" />
          Demo / Historical Records
          <span className="font-mono tabular-nums text-[11px] font-semibold">{demoDocs.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'pending'}
          onClick={() => setActiveTab('pending')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
            activeTab === 'pending'
              ? 'bg-amber-50 text-amber-900 border border-amber-200'
              : 'text-slate-600 hover:bg-slate-50 border border-transparent'
          }`}
        >
          <Clock className="h-3.5 w-3.5 text-amber-600" />
          Pending Reconciliation
          <span className="font-mono tabular-nums text-[11px] font-semibold">{pendingDocs.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'completed'}
          onClick={() => setActiveTab('completed')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
            activeTab === 'completed'
              ? 'bg-teal-50 text-teal-900 border border-teal-200'
              : 'text-slate-600 hover:bg-slate-50 border border-transparent'
          }`}
        >
          <GitCompare className="h-3.5 w-3.5 text-teal-700" />
          Reconciliation Completed
          <span className="font-mono tabular-nums text-[11px] font-semibold">{completedDocs.length}</span>
        </button>
      </div>

      {/* TAB 1: DEMO / HISTORICAL RECORDS */}
      {activeTab === 'demo' && (
        <div className="space-y-6">
          <div className="px-4 py-3 rounded-lg border border-slate-200 bg-slate-100 text-xs text-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span>
              <strong className="font-semibold text-slate-900">DEMONSTRATION DATA</strong> — Preloaded sample records for <span className="font-mono">{batch.batchCode}</span>. Excluded from new-upload reconciliation runs by default.
            </span>
            {geminiConfigured && (
              <button
                type="button"
                onClick={() => void handleRunDemoAnalysis()}
                disabled={analysingDemo}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-md whitespace-nowrap shrink-0"
              >
                {analysingDemo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-teal-700" />}
                Analyse demo records
              </button>
            )}
          </div>

          {/* Demo Quantity Chain */}
          <section className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Historical connected document chain — <span className="font-mono">{batch.batchCode}</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Click any linked document node to inspect its original source record.
                </p>
              </div>
              <RecordOriginLabel origin="demo" isDemo />
            </div>

            <div className="overflow-x-auto pb-2">
              <div className="flex items-stretch gap-2 min-w-[820px]">
                {demoQuantityChain.map((step, idx) => {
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
                        <p className={`font-mono text-base font-semibold tabular-nums mt-1.5 ${isMissing ? 'text-rose-700' : step.mappingNeedsReview ? 'text-amber-800' : 'text-slate-900'}`}>
                          {isMissing
                            ? 'Missing'
                            : step.stage === 'Production Register'
                              ? step.finishedOutputQuantity !== null && step.finishedOutputQuantity !== undefined
                                ? `${step.finishedOutputQuantity} ${step.finishedOutputUnit || step.unit}`
                                : 'Review output'
                              : step.quantity !== null
                                ? `${step.quantity} ${step.unit}`
                                : 'Review'}
                        </p>
                        {step.stage === 'Production Register' && !isMissing && (
                          <p className="font-mono text-[10px] text-slate-600 tabular-nums mt-0.5 leading-snug">
                            In: {step.inputQuantity ?? '—'} {step.inputUnit || step.unit}
                            {step.pieceCount !== null && step.pieceCount !== undefined ? ` · ${step.pieceCount} ${step.pieceCountUnit || 'pcs'}` : ''}
                            {typeof step.processBalanceQuantity === 'number' && step.processBalanceQuantity !== 0
                              ? ` · Bal: ${step.processBalanceQuantity} ${step.processBalanceUnit || step.unit}`
                              : ''}
                          </p>
                        )}
                        {step.stage === 'Delivery Challan' && !isMissing && step.pieceCount !== null && step.pieceCount !== undefined && (
                          <p className="font-mono text-[10px] text-slate-600 tabular-nums mt-0.5">
                            {step.pieceCount} {step.pieceCountUnit || 'pcs'} dispatched
                          </p>
                        )}
                        <p className="font-mono text-[10px] text-slate-500 truncate mt-1">
                          {doc ? doc.documentNumber || doc.fileName : 'Not uploaded'}
                        </p>
                        <p className={`text-[10px] font-medium mt-2 ${isMissing ? 'text-rose-700' : step.mappingNeedsReview ? 'text-amber-700' : doc?.processingStatus === 'verified' ? 'text-emerald-700' : 'text-amber-700'}`}>
                          {isMissing ? 'Evidence gap' : step.mappingNeedsReview ? 'Qty mapping review' : doc?.processingStatus === 'verified' ? 'User verified' : 'Pending review'}
                        </p>
                      </button>

                      {idx < demoQuantityChain.length - 1 && (
                        <div className="flex flex-col items-center justify-center px-1.5 shrink-0 min-w-[44px]">
                          {typeof demoQuantityChain[idx + 1].deltaFromPrevious === 'number' &&
                            demoQuantityChain[idx + 1].deltaFromPrevious !== 0 && (
                              <span className="font-mono text-[10px] font-semibold text-amber-700 tabular-nums mb-0.5 whitespace-nowrap">
                                {demoQuantityChain[idx + 1].deltaFromPrevious! > 0 ? '+' : ''}
                                {demoQuantityChain[idx + 1].deltaFromPrevious} {demoQuantityChain[idx + 1].unit}
                              </span>
                            )}
                          <ArrowRight className={`h-4 w-4 ${demoQuantityChain[idx + 1].status === 'difference' ? 'text-amber-600' : demoQuantityChain[idx + 1].status === 'missing' ? 'text-rose-400' : 'text-slate-400'}`} />
                          {typeof demoQuantityChain[idx + 1].pieceCountDeltaFromPrevious === 'number' &&
                            demoQuantityChain[idx + 1].pieceCountDeltaFromPrevious !== 0 && (
                              <span className="font-mono text-[9px] text-amber-700 tabular-nums mt-0.5 whitespace-nowrap">
                                {demoQuantityChain[idx + 1].pieceCountDeltaFromPrevious! > 0 ? '+' : ''}
                                {demoQuantityChain[idx + 1].pieceCountDeltaFromPrevious} {demoQuantityChain[idx + 1].pieceCountUnit || 'pcs'}
                              </span>
                            )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {demoAiAnalysis && (
            <section className="bg-slate-900 text-slate-100 rounded-lg p-5 space-y-3">
              <div className="flex items-center gap-2 text-teal-400 text-xs font-medium">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Gemini Historical Demo Analysis (Draft — verify independently)</span>
              </div>
              <p className="text-sm leading-relaxed text-slate-200">{demoAiAnalysis.overallExplanation}</p>
              {demoAiAnalysis.reviewQuestions.length > 0 && (
                <ul className="space-y-1 text-xs text-slate-300 list-disc pl-4 pt-2 border-t border-slate-700">
                  {demoAiAnalysis.reviewQuestions.map((q, idx) => (
                    <li key={idx}>{q}</li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {demoFindings.length > 0 && (
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">
                  Historical deterministic alerts &amp; missing evidence
                </h2>
                <span className="font-mono text-xs text-slate-500 tabular-nums">{demoFindings.length} items</span>
              </div>
              <div className="divide-y divide-slate-100">
                {demoFindings.map((finding) => (
                  <div key={finding.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      {finding.type === 'missing_supporting_record' ? (
                        <FileQuestion className="h-4 w-4 text-rose-600 mt-0.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                      )}
                      <div>
                        <p className="text-xs font-semibold text-slate-900">{finding.title}</p>
                        <p className="text-xs text-slate-600 mt-0.5 leading-relaxed max-w-3xl">{finding.description}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 pl-7 sm:pl-0">
                      {finding.metricLabel && (
                        <span className="font-mono text-xs font-semibold text-slate-800 tabular-nums whitespace-nowrap">
                          {finding.metricLabel}
                        </span>
                      )}
                      <span className="text-[11px] text-slate-400 whitespace-nowrap">Demo rule check</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Historical relationships &amp; human verification</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Preserved demonstration records and prior verification history.
                </p>
              </div>
              <span className="font-mono text-xs text-slate-500 tabular-nums">{demoRelationships.length} links</span>
            </div>
            {renderRelationshipList(demoRelationships, 'No historical demonstration links for this batch.')}
          </section>
        </div>
      )}

      {/* TAB 2: PENDING RECONCILIATION (NEW UPLOADS ONLY) */}
      {activeTab === 'pending' && (
        <div className="space-y-5">
          <div className="px-4 py-3 rounded-lg border border-amber-200 bg-amber-50/70 text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span>
              Only newly uploaded documents assigned to <strong className="font-mono">{batch.batchCode}</strong> appear here. Clicking <strong>Run Reconciliation</strong> processes only this batch&apos;s eligible upload session without mixing historical demo records.
            </span>
            {pendingDocs.length > 0 && (
              <button
                type="button"
                disabled={runningScoped}
                onClick={() => void handleRunScopedReconciliation()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md whitespace-nowrap shrink-0"
              >
                {runningScoped ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitCompare className="h-3.5 w-3.5" />}
                Run Reconciliation
              </button>
            )}
          </div>

          {pendingSessions.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-12 text-center space-y-2">
              <Clock className="h-6 w-6 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-900">No newly uploaded documents pending reconciliation</p>
              <p className="text-xs text-slate-500">
                Upload documents to <span className="font-mono">{batch.batchCode}</span> in Document Intelligence. Every new upload automatically enters this queue.
              </p>
            </div>
          ) : (
            pendingSessions.map(([sessionId, docs]) => {
              const existingCompletedInSession = completedDocs.filter((d) => d.uploadSessionId === sessionId);
              const totalSessionCount = docs.length + existingCompletedInSession.length;
              return (
              <section key={sessionId} className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/70">
                  <div>
                    <p className="text-[11px] font-medium text-amber-800 uppercase tracking-wider">
                      {existingCompletedInSession.length > 0 ? 'Upload Session · Supplementary Evidence Added' : 'Upload Session'}
                    </p>
                    <h2 className="font-mono text-sm font-semibold text-slate-900 mt-0.5">
                      {sessionId}{' '}
                      <span className="font-sans font-normal text-xs text-slate-500">
                        ({docs.length} pending{existingCompletedInSession.length > 0 ? ` + ${existingCompletedInSession.length} existing reconciled = ${totalSessionCount} total docs` : ''})
                      </span>
                    </h2>
                    {existingCompletedInSession.length > 0 && (
                      <p className="text-[11px] text-slate-600 mt-1">
                        Existing files, confirmed fields, and prior runs are preserved. Reconciling will evaluate all {totalSessionCount} documents together and mark the previous run superseded.
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={runningScoped}
                    onClick={() => void handleRunScopedReconciliation(sessionId)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md whitespace-nowrap"
                  >
                    {runningScoped ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitCompare className="h-3.5 w-3.5" />}
                    {existingCompletedInSession.length > 0 ? `Reconcile full session (${totalSessionCount})` : 'Reconcile session'}
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-white text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-5 font-medium">Document &amp; ID</th>
                        <th className="py-2.5 px-3 font-medium">Category</th>
                        <th className="py-2.5 px-3 font-medium">Uploaded / Source</th>
                        <th className="py-2.5 px-3 font-medium">AI Extraction</th>
                        <th className="py-2.5 px-3 font-medium">Human Review</th>
                        <th className="py-2.5 px-5 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {docs.map((doc) => (
                        <tr key={doc.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-5">
                            <button
                              type="button"
                              onClick={() => setSourceDocModal(doc)}
                              className="font-medium text-teal-700 hover:underline block text-left"
                            >
                              {doc.fileName}
                            </button>
                            <span className="font-mono text-[10px] text-slate-500">
                              {doc.id}{doc.documentNumber ? ` · #${doc.documentNumber}` : ''}
                              {doc.isSupplementary ? ' · Supplementary' : ''}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                            {getDocumentCategoryLabel(doc.category)}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <span className="font-mono text-[11px] text-slate-700 block tabular-nums">{formatDateTime(doc.uploadedAt)}</span>
                            <span className="text-[10px] text-slate-500">{doc.uploadSource || 'Web upload'}</span>
                          </td>
                          <td className="py-3 px-3"><DocStatusLabel status={doc.processingStatus} /></td>
                          <td className="py-3 px-3"><HumanReviewStatusLabel status={doc.humanReviewStatus} /></td>
                          <td className="py-3 px-5"><ReconciliationStatusLabel status={doc.reconciliationStatus} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: RECONCILIATION COMPLETED */}
      {activeTab === 'completed' && (
        <div className="space-y-6">
          <div className="px-4 py-3 rounded-lg border border-teal-200 bg-teal-50/60 text-xs text-teal-900">
            Reconciliation completion is separate from human approval. Every processed record below remains <strong>Awaiting human review</strong> until you explicitly click Verify or Reject.
          </div>

          {completedRuns.length === 0 && completedDocs.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-12 text-center space-y-2">
              <GitCompare className="h-6 w-6 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-900">No completed reconciliation runs yet</p>
              <p className="text-xs text-slate-500">
                Upload new documents in Pending Reconciliation and click Run Reconciliation to generate a scoped audit run.
              </p>
            </div>
          ) : (
            <>
              {/* Live Quantity Chain */}
              {completedDocs.length > 0 && (
                <section className="bg-white border border-slate-200 rounded-lg p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                    <h2 className="text-sm font-semibold text-slate-900">
                      Reconciled live-upload quantity chain — <span className="font-mono">{batch.batchCode}</span>
                    </h2>
                    <RecordOriginLabel origin="live_upload" />
                  </div>
                  <div className="overflow-x-auto pb-1">
                    <div className="flex items-stretch gap-2 min-w-[780px]">
                      {liveQuantityChain.map((step, idx) => {
                        const doc = step.documentId
                          ? completedDocs.find((d) => d.id === step.documentId)
                          : undefined;
                        const isMissing = step.status === 'missing';
                        const isDiff = step.status === 'difference';
                        return (
                          <div key={step.stage} className="flex items-center flex-1 min-w-[120px]">
                            <button
                              type="button"
                              disabled={!doc}
                              onClick={() => doc && setSourceDocModal(doc)}
                              className={`w-full h-full text-left p-3 rounded-lg border ${
                                isMissing
                                  ? 'border-dashed border-slate-200 bg-slate-50/50 cursor-default'
                                  : isDiff
                                    ? 'border-amber-300 bg-amber-50/50'
                                    : 'border-teal-200 bg-teal-50/40'
                              }`}
                            >
                              <p className="text-[11px] font-medium text-slate-500 truncate">{step.stage}</p>
                              <p className={`font-mono text-sm font-semibold tabular-nums mt-1 ${isMissing ? 'text-slate-400' : step.mappingNeedsReview ? 'text-amber-800' : 'text-slate-900'}`}>
                                {isMissing
                                  ? 'Not in upload'
                                  : step.stage === 'Production Register'
                                    ? step.finishedOutputQuantity !== null && step.finishedOutputQuantity !== undefined
                                      ? `${step.finishedOutputQuantity} ${step.finishedOutputUnit || step.unit}`
                                      : 'Review output'
                                    : step.stage === 'Quality Inspection'
                                      ? step.pieceCount !== null && step.pieceCount !== undefined
                                        ? `${step.pieceCount} ${step.pieceCountUnit || 'pcs'}`
                                        : step.quantity !== null
                                          ? `${step.quantity} ${step.unit}`
                                          : 'Review'
                                      : step.quantity !== null
                                        ? `${step.quantity} ${step.unit}`
                                        : 'Review'}
                              </p>
                              {step.stage === 'Production Register' && !isMissing && (
                                <p className="font-mono text-[10px] text-slate-600 tabular-nums mt-0.5 leading-snug">
                                  In: {step.inputQuantity ?? '—'} {step.inputUnit || step.unit}
                                  {step.pieceCount !== null && step.pieceCount !== undefined ? ` · ${step.pieceCount} ${step.pieceCountUnit || 'pcs'}` : ''}
                                  {typeof step.processBalanceQuantity === 'number' && step.processBalanceQuantity !== 0
                                    ? ` · Bal: ${step.processBalanceQuantity} ${step.processBalanceUnit || step.unit}`
                                    : ''}
                                </p>
                              )}
                              {step.stage === 'Quality Inspection' && !isMissing && (
                                <div className="font-mono text-[10px] text-slate-600 tabular-nums mt-1 leading-snug space-y-0.5">
                                  <p>
                                    Pres: {step.inspectedCount ?? step.pieceCount ?? '—'} {step.qcCountUnit || 'pcs'}
                                    {typeof step.inspectedWeight === 'number'
                                      ? ` (${step.inspectedWeight} ${step.qcWeightUnit || step.unit}${step.qcWeightIsNominal ? ' nom.' : ''})`
                                      : ''}
                                  </p>
                                  {(step.acceptedCount !== null && step.acceptedCount !== undefined) && (
                                    <p className="text-emerald-700">
                                      Acc: {step.acceptedCount} {step.qcCountUnit || 'pcs'}
                                      {typeof step.acceptedWeight === 'number'
                                        ? ` (${step.acceptedWeight} ${step.qcWeightUnit || step.unit}${step.qcWeightIsNominal ? ' nom.' : ''})`
                                        : ''}
                                    </p>
                                  )}
                                  {typeof step.heldCount === 'number' && step.heldCount > 0 && (
                                    <p className="text-sky-800">
                                      Held: {step.heldCount} {step.qcCountUnit || 'pcs'}
                                      {typeof step.heldWeight === 'number'
                                        ? ` (${step.heldWeight} ${step.qcWeightUnit || step.unit}${step.qcWeightIsNominal ? ' nom.' : ''})`
                                        : ''}
                                    </p>
                                  )}
                                </div>
                              )}
                              {step.stage === 'Delivery Challan' && !isMissing && (
                                <div className="font-mono text-[10px] text-slate-600 tabular-nums mt-0.5 space-y-0.5">
                                  {step.pieceCount !== null && step.pieceCount !== undefined && (
                                    <p>{step.pieceCount} {step.pieceCountUnit || 'pcs'}</p>
                                  )}
                                  {step.explainedByQcHeld && typeof step.deltaFromPrevious === 'number' && (
                                    <p className="text-sky-800">
                                      Prod→DC: {step.deltaFromPrevious} {step.unit}
                                      {typeof step.pieceCountDeltaFromPrevious === 'number' ? ` / ${step.pieceCountDeltaFromPrevious} pcs` : ''} (QC held)
                                    </p>
                                  )}
                                </div>
                              )}
                              <p className="font-mono text-[10px] text-slate-500 truncate mt-1">
                                {doc ? doc.documentNumber || doc.fileName : '—'}
                              </p>
                            </button>
                            {idx < liveQuantityChain.length - 1 && (() => {
                              const nextStep = liveQuantityChain[idx + 1];
                              const isQcToDelivery =
                                step.stage === 'Quality Inspection' && nextStep.stage === 'Delivery Challan';
                              const arrowWeightDelta = isQcToDelivery
                                ? nextStep.qcAcceptedToDeliveryWeightDelta
                                : nextStep.deltaFromPrevious;
                              const arrowPieceDelta = isQcToDelivery
                                ? nextStep.qcAcceptedToDeliveryPieceDelta
                                : nextStep.pieceCountDeltaFromPrevious;
                              const hasArrowDiff =
                                (typeof arrowWeightDelta === 'number' && arrowWeightDelta !== 0) ||
                                (typeof arrowPieceDelta === 'number' && arrowPieceDelta !== 0);
                              const isMatchedZero =
                                isQcToDelivery &&
                                arrowWeightDelta === 0 &&
                                (arrowPieceDelta === 0 || arrowPieceDelta === null || arrowPieceDelta === undefined);
                              return (
                                <div className="flex flex-col items-center justify-center px-1 shrink-0 min-w-[42px]">
                                  {typeof arrowWeightDelta === 'number' && arrowWeightDelta !== 0 && (
                                    <span className="font-mono text-[9px] font-semibold text-amber-700 tabular-nums whitespace-nowrap">
                                      {arrowWeightDelta > 0 ? '+' : ''}
                                      {arrowWeightDelta}
                                    </span>
                                  )}
                                  {isMatchedZero && (
                                    <span className="font-mono text-[9px] font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                                      0
                                    </span>
                                  )}
                                  <ArrowRight className={`h-3.5 w-3.5 ${hasArrowDiff ? 'text-amber-600' : isMatchedZero ? 'text-emerald-600' : 'text-slate-400'}`} />
                                  {typeof arrowPieceDelta === 'number' && arrowPieceDelta !== 0 && (
                                    <span className="font-mono text-[9px] text-amber-700 tabular-nums whitespace-nowrap">
                                      {arrowPieceDelta > 0 ? '+' : ''}
                                      {arrowPieceDelta} pcs
                                    </span>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </section>
              )}

              {/* Run Cards */}
              {completedRuns.map((run) => {
                const runDocs = workspace.documents.filter((d) => run.documentIds.includes(d.id));
                const runFindings = workspace.findings.filter((f) => f.reconciliationRunId === run.id);
                return (
                  <section key={run.id} className={`bg-white border rounded-lg overflow-hidden ${run.isSuperseded ? 'border-slate-200 opacity-90' : 'border-slate-200'}`}>
                    <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono font-semibold text-slate-900">{run.id}</span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <ReconciliationStatusLabel status={run.status} />
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-mono text-[11px] text-slate-500">{run.uploadSessionId}</span>
                          {run.isSuperseded && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="text-[11px] font-medium text-amber-800">
                                Historical run · Superseded{run.supersededByRunId ? ` by ${run.supersededByRunId}` : ''}
                              </span>
                            </>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1">
                          Completed {formatDateTime(run.completedAt)} by {run.triggeredBy} · {run.documentIds.length} document{run.documentIds.length === 1 ? '' : 's'} · {run.discrepancyCount} finding{run.discrepancyCount === 1 ? '' : 's'}
                          {run.logicVersion ? ` · Logic ${run.logicVersion}` : ''}
                          {run.supplementaryDocumentIds?.length ? ` · +${run.supplementaryDocumentIds.length} supplementary` : ''}
                        </p>
                      </div>
                      {!run.isSuperseded && (
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {run.logicVersion !== RECONCILIATION_LOGIC_VERSION && (
                            <button
                              type="button"
                              disabled={runningScoped}
                              onClick={() => void handleRunScopedReconciliation(run.uploadSessionId)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-md whitespace-nowrap"
                            >
                              {runningScoped ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                              Re-run with {RECONCILIATION_LOGIC_VERSION}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openSupplementaryModal(run)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-md whitespace-nowrap"
                          >
                            <PlusCircle className="h-3.5 w-3.5" />
                            Add Supplementary Evidence
                          </button>
                          {pendingDocs.some((d) => d.uploadSessionId === run.uploadSessionId) && (
                            <button
                              type="button"
                              disabled={runningScoped}
                              onClick={() => void handleRunScopedReconciliation(run.uploadSessionId)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md whitespace-nowrap"
                            >
                              {runningScoped ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitCompare className="h-3.5 w-3.5" />}
                              Reconcile full session
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {run.aiExplanation && (
                      <div className="px-5 py-4 bg-slate-900 text-slate-100 space-y-2">
                        <div className="flex items-center gap-1.5 text-teal-400 text-[11px] font-medium">
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>{run.aiModel || 'Gemini'} Discrepancy Explanation (neutral draft — verify manually)</span>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-200">{run.aiExplanation}</p>
                        {run.aiReviewQuestions && run.aiReviewQuestions.length > 0 && (
                          <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-slate-300 pt-1">
                            {run.aiReviewQuestions.map((q, i) => (
                              <li key={i}>{q}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}

                    {!run.aiExplanation && run.aiStatusNote && (
                      <div className="px-5 py-2.5 bg-slate-100 border-b border-slate-200 text-xs text-slate-600">
                        {run.aiStatusNote}
                      </div>
                    )}

                    {runFindings.length > 0 && (
                      <div className="divide-y divide-slate-100 border-b border-slate-200">
                        {runFindings.map((finding) => (
                          <div key={finding.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2 text-xs">
                            <div className="flex items-start gap-2.5">
                              {finding.severity === 'info' ? (
                                <Info className="h-4 w-4 text-sky-600 mt-0.5 shrink-0" />
                              ) : finding.type === 'missing_supporting_record' || finding.type === 'duplicate_document_number' ? (
                                <AlertTriangle className="h-4 w-4 text-rose-600 mt-0.5 shrink-0" />
                              ) : (
                                <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                              )}
                              <div>
                                <p className="font-semibold text-slate-900">{finding.title}</p>
                                <p className="text-slate-600 mt-0.5 leading-relaxed">{finding.description}</p>
                              </div>
                            </div>
                            {finding.metricLabel && (
                              <span className="font-mono font-semibold text-slate-800 whitespace-nowrap tabular-nums">
                                {finding.metricLabel}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Documents in this Run with Explicit Verify / Reject / Reopen */}
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-white text-slate-500 border-b border-slate-100">
                          <tr>
                            <th className="py-2.5 px-5 font-medium">Processed document</th>
                            <th className="py-2.5 px-3 font-medium">Reconciliation status</th>
                            <th className="py-2.5 px-3 font-medium">Human review</th>
                            <th className="py-2.5 px-5 font-medium text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {runDocs.map((doc) => (
                            <tr key={doc.id} className="hover:bg-slate-50/70">
                              <td className="py-3 px-5">
                                <button
                                  type="button"
                                  onClick={() => setSourceDocModal(doc)}
                                  className="font-medium text-teal-700 hover:underline block text-left"
                                >
                                  {doc.fileName}
                                </button>
                                <span className="font-mono text-[10px] text-slate-500">
                                  {doc.id} · {getDocumentCategoryLabel(doc.category)}
                                  {doc.isSupplementary ? ' · Supplementary' : ''}
                                </span>
                              </td>
                              <td className="py-3 px-3"><ReconciliationStatusLabel status={doc.reconciliationStatus} /></td>
                              <td className="py-3 px-3"><HumanReviewStatusLabel status={doc.humanReviewStatus} /></td>
                              <td className="py-3 px-5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  {doc.humanReviewStatus !== 'verified_by_user' && (
                                    <button
                                      type="button"
                                      onClick={() => void handleVerifyDocument(doc, 'verify')}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                                    >
                                      <CheckCircle2 className="h-3 w-3" />
                                      Verify
                                    </button>
                                  )}
                                  {doc.humanReviewStatus !== 'rejected_by_user' && (
                                    <button
                                      type="button"
                                      onClick={() => void handleVerifyDocument(doc, 'reject')}
                                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 rounded"
                                    >
                                      <XCircle className="h-3 w-3" />
                                      Reject
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => void handleReopenDoc(doc)}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 rounded"
                                    title="Move back to Pending Reconciliation"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    Reopen
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                );
              })}

              {liveRelationships.length > 0 && (
                <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900">Evidence links for completed live uploads</h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Every link stays unverified until you explicitly confirm it.
                      </p>
                    </div>
                    <span className="font-mono text-xs text-slate-500 tabular-nums">{liveRelationships.length} links</span>
                  </div>
                  {renderRelationshipList(liveRelationships, 'No live-upload relationships yet.')}
                </section>
              )}
            </>
          )}
        </div>
      )}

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
              <div className="text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
                <span>
                  {isDemoDoc(sourceDocModal) ? 'DEMONSTRATION DATA' : `Uploaded by ${sourceDocModal.uploadedBy} (${sourceDocModal.uploadSource || 'Web upload'})`}
                </span>
                <span className="font-mono">{sourceDocModal.id}</span>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Add Supplementary Evidence Modal */}
      {suppTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          onClick={() => !uploadingSupp && setSuppTarget(null)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 w-full max-w-lg shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <p className="text-[11px] font-medium text-teal-700">Supplementary Evidence</p>
                <h3 className="text-sm font-semibold text-slate-900">
                  Add missing document to <span className="font-mono">{suppTarget.batchCode}</span>
                </h3>
              </div>
              <button
                type="button"
                disabled={uploadingSupp}
                onClick={() => setSuppTarget(null)}
                className="p-1.5 text-slate-500 hover:text-slate-800 rounded-md hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleUploadSupplementary(e)} className="p-5 space-y-4 text-xs">
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 space-y-1 text-[11px] text-slate-700">
                <p>Inherited Batch: <span className="font-mono font-semibold text-slate-900">{suppTarget.batchCode}</span></p>
                <p>Inherited Session: <span className="font-mono font-semibold text-slate-900">{suppTarget.uploadSessionId}</span></p>
                <p>Classification: <span className="font-medium text-slate-900">Live Upload (Supplementary)</span> · Prior run <span className="font-mono">{suppTarget.runId}</span> stays preserved as history.</p>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Document category</label>
                <select
                  value={suppCategory}
                  onChange={(e) => setSuppCategory(e.target.value as DocumentRecord['category'])}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 bg-white focus:border-teal-600 focus:outline-none"
                >
                  <option value="quality_inspection_report">Quality Inspection Report</option>
                  <option value="supplier_invoice">Supplier Invoice</option>
                  <option value="goods_receipt_note">Goods Receipt Note (GRN)</option>
                  <option value="job_work_slip">Job-Work Slip</option>
                  <option value="production_register">Production Register</option>
                  <option value="delivery_challan">Delivery Challan</option>
                  <option value="other">Other Supporting Record</option>
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Document reference number (optional)</label>
                <input
                  type="text"
                  value={suppDocNumber}
                  onChange={(e) => setSuppDocNumber(e.target.value)}
                  placeholder="e.g. QC-2026-063"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Select file (PDF, JPG, PNG, XLSX, or CSV)</label>
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.xlsx,.xls,.csv"
                  onChange={(e) => setSuppFile(e.target.files?.[0] || null)}
                  className="w-full text-xs text-slate-700 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-medium file:bg-slate-100 file:text-slate-700 hover:file:bg-slate-200"
                />
                {suppFile && (
                  <p className="mt-1 font-mono text-[10px] text-slate-500">
                    Selected: {suppFile.name} ({Math.max(1, Math.round(suppFile.size / 1024))} KB)
                  </p>
                )}
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Note (optional)</label>
                <input
                  type="text"
                  value={suppNote}
                  onChange={(e) => setSuppNote(e.target.value)}
                  placeholder="e.g. Missing QC sheet closing LOT-2026-014 inspection gap"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>

              {geminiConfigured && (
                <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={suppExtractAi}
                    onChange={(e) => setSuppExtractAi(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  Run Gemini AI extraction right after upload (never auto-verifies)
                </label>
              )}

              {suppError && (
                <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                  {suppError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={uploadingSupp}
                  onClick={() => setSuppTarget(null)}
                  className="px-3.5 py-2 rounded-md text-xs font-medium text-slate-600 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploadingSupp || !suppFile}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60"
                >
                  {uploadingSupp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                  Upload to session
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
