import { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  FileQuestion,
  FileText,
  GitCompare,
  Info,
  Link2,
  Loader2,
  Plus,
  Unlink,
  X,
} from 'lucide-react';
import type { DocumentRecord, WorkspaceState } from '../../server/types.ts';
import { api } from '../utils/api.ts';
import {
  computeClientCompleteness,
  computeClientQuantityChain,
  formatDate,
  formatDateTime,
  getDocumentCategoryLabel,
  isCompletedDoc,
  isDemoDoc,
  isPendingDoc,
} from '../utils/reconcileClient.ts';
import { DocumentSheetPreview } from '../components/DocumentSheetPreview.tsx';
import {
  DocStatusLabel,
  HumanReviewStatusLabel,
  ReconciliationStatusLabel,
  RecordOriginLabel,
} from '../components/StatusText.tsx';

interface Props {
  workspace: WorkspaceState;
  initialBatchId?: string;
  onWorkspaceChange: (ws: WorkspaceState) => void;
  onOpenReconciliation: (batchId: string) => void;
}

export function BatchesView({ workspace, initialBatchId, onWorkspaceChange, onOpenReconciliation }: Props) {
  const [selectedBatchId, setSelectedBatchId] = useState<string>(
    initialBatchId && initialBatchId !== 'new' ? initialBatchId : workspace.batches[0]?.id || ''
  );
  const [showCreateModal, setShowCreateModal] = useState(initialBatchId === 'new');
  const [sourceDocModal, setSourceDocModal] = useState<DocumentRecord | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Create Batch form state
  const [batchCode, setBatchCode] = useState('');
  const [productName, setProductName] = useState('');
  const [productCode, setProductCode] = useState('');
  const [rawMaterial, setRawMaterial] = useState('');
  const [materialGrade, setMaterialGrade] = useState('');
  const [supplierName, setSupplierName] = useState(workspace.suppliers[0]?.name || '');
  const [buyerName, setBuyerName] = useState(workspace.buyers[0]?.name || '');
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [creating, setCreating] = useState(false);

  const [batchTab, setBatchTab] = useState<'demo' | 'pending' | 'completed'>('demo');
  const [runningRecon, setRunningRecon] = useState(false);

  const selectedBatch =
    workspace.batches.find((b) => b.id === selectedBatchId) || workspace.batches[0];

  const batchDocs = selectedBatch
    ? workspace.documents.filter((d) => selectedBatch.documentIds.includes(d.id) || d.batchId === selectedBatch.id)
    : [];
  const demoDocs = batchDocs.filter(isDemoDoc);
  const pendingDocs = batchDocs.filter(isPendingDoc);
  const completedDocs = batchDocs.filter(isCompletedDoc);
  const unassignedDocs = workspace.documents.filter((d) => !d.batchId);
  const chain = selectedBatch
    ? computeClientQuantityChain(
        selectedBatch,
        batchTab === 'completed' ? completedDocs : workspace.documents,
        batchTab === 'demo' ? 'demo' : 'live'
      )
    : [];
  const comp = selectedBatch ? computeClientCompleteness(selectedBatch, workspace) : null;

  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!batchCode.trim() || !productName.trim() || !rawMaterial.trim()) {
      setErrorMsg('Batch code, product name, and raw material are required.');
      return;
    }
    setCreating(true);
    try {
      const res = await api.createBatch({
        batchCode: batchCode.trim(),
        productName: productName.trim(),
        productCode: productCode.trim() || batchCode.trim(),
        rawMaterial: rawMaterial.trim(),
        materialGrade: materialGrade.trim() || 'Standard Grade',
        supplierName: supplierName.trim() || 'Pending supplier',
        buyerName: buyerName.trim() || undefined,
        startDate,
        currentStage: 'Raw Material Received',
      });
      onWorkspaceChange(res.workspace);
      setSelectedBatchId(res.workspace.batches[0]?.id || '');
      setShowCreateModal(false);
      setBatchCode('');
      setProductName('');
      setProductCode('');
      setRawMaterial('');
      setMaterialGrade('');
      setSuccessMsg(`Created production batch ${batchCode.trim()}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create batch.');
    } finally {
      setCreating(false);
    }
  };

  const handleAttach = async (docId: string, attach: boolean) => {
    if (!selectedBatch) return;
    try {
      const res = await api.attachDocToBatch(selectedBatch.id, docId, attach);
      onWorkspaceChange(res.workspace);
      setSuccessMsg(attach ? 'Linked document to batch.' : 'Removed document from batch.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update batch link.');
    }
  };

  const handleRunReconciliation = async () => {
    if (!selectedBatch) return;
    setRunningRecon(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await api.runScopedReconciliation({
        batchId: selectedBatch.id,
        includeAiExplanation: true,
      });
      onWorkspaceChange(res.workspace);
      if (res.skipped) {
        setSuccessMsg(res.reason || 'No pending newly uploaded documents for this batch.');
      } else if (res.skippedDuplicate) {
        setSuccessMsg(`Already reconciled (${res.run?.id}). No duplicate run created.`);
        setBatchTab('completed');
      } else if (res.run) {
        setBatchTab('completed');
        setSuccessMsg(
          `Reconciled ${res.run.documentIds.length} doc${res.run.documentIds.length === 1 ? '' : 's'} (Run ${res.run.id}). Awaiting human verification.`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to run reconciliation.');
    } finally {
      setRunningRecon(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-teal-700">Raw Material to Dispatch History</p>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 mt-1">
            Batch Traceability
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Inspect chronological lot histories, link supporting records, and spot missing stages before buyer audits.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setErrorMsg(null);
            setShowCreateModal(true);
          }}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          Create new batch
        </button>
      </div>

      {successMsg && (
        <div className="px-4 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center justify-between">
          <span>{successMsg}</span>
          <button type="button" onClick={() => setSuccessMsg(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Batch Selector Column */}
        <section className="xl:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-900">Production batches</h2>
            <span className="font-mono text-[11px] text-slate-500 tabular-nums">{workspace.batches.length}</span>
          </div>
          <ul className="divide-y divide-slate-100">
            {workspace.batches.map((b) => {
              const bComp = computeClientCompleteness(b, workspace);
              const active = selectedBatch?.id === b.id;
              return (
                <li key={b.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedBatchId(b.id)}
                    className={`w-full text-left px-4 py-3.5 transition-colors ${
                      active ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`font-mono text-xs font-semibold ${active ? 'text-teal-900' : 'text-slate-900'}`}>
                        {b.batchCode}
                      </span>
                      <span className={`text-[11px] font-medium ${b.currentStage === 'Quality Pending' ? 'text-amber-700' : b.currentStage === 'Completed' ? 'text-emerald-700' : 'text-slate-600'}`}>
                        {b.currentStage}
                      </span>
                    </div>
                    <p className="text-xs text-slate-800 mt-1 truncate">{b.productName}</p>
                    <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1.5">
                      <span className="truncate">{b.supplierName}</span>
                      <span className="font-mono tabular-nums shrink-0">{bComp.percentage}%</span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {/* Batch Detail & Chronological Timeline */}
        <section className="xl:col-span-8 space-y-5">
          {selectedBatch && (
            <>
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="flex flex-col md:flex-row gap-5">
                  <img
                    src="/src/assets/images/sample_precision_component_1797932962351.jpg"
                    alt={selectedBatch.productName}
                    referrerPolicy="no-referrer"
                    className="w-full md:w-44 h-36 rounded-lg object-cover border border-slate-200 shrink-0"
                  />
                  <div className="flex-1 min-w-0 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-mono text-xs font-semibold text-teal-700">{selectedBatch.batchCode}</p>
                        <h2 className="text-xl font-semibold text-slate-900 mt-0.5">{selectedBatch.productName}</h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Product Code: <span className="font-mono">{selectedBatch.productCode}</span> · Started {formatDate(selectedBatch.startDate)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenReconciliation(selectedBatch.id)}
                        className="px-3 py-1.5 text-xs font-medium text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-md transition-colors whitespace-nowrap"
                      >
                        Reconcile batch
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-slate-100 text-xs">
                      <div>
                        <span className="text-slate-500 block">Raw material</span>
                        <span className="font-medium text-slate-900">{selectedBatch.rawMaterial}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Material grade</span>
                        <span className="font-mono text-slate-800">{selectedBatch.materialGrade}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Supplier</span>
                        <span className="font-medium text-slate-900">{selectedBatch.supplierName}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Evidence completeness</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {comp?.presentStages}/{comp?.totalStages} stages ({comp?.percentage}%)
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Three Clearly Separated Tabs Within Selected Batch */}
              <div className="bg-white border border-slate-200 rounded-lg p-1.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Batch record categories">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={batchTab === 'demo'}
                    onClick={() => setBatchTab('demo')}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      batchTab === 'demo'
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
                    aria-selected={batchTab === 'pending'}
                    onClick={() => setBatchTab('pending')}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      batchTab === 'pending'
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
                    aria-selected={batchTab === 'completed'}
                    onClick={() => setBatchTab('completed')}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      batchTab === 'completed'
                        ? 'bg-teal-50 text-teal-900 border border-teal-200'
                        : 'text-slate-600 hover:bg-slate-50 border border-transparent'
                    }`}
                  >
                    <GitCompare className="h-3.5 w-3.5 text-teal-700" />
                    Reconciliation Completed
                    <span className="font-mono tabular-nums text-[11px] font-semibold">{completedDocs.length}</span>
                  </button>
                </div>

                {batchTab === 'pending' && pendingDocs.length > 0 && (
                  <button
                    type="button"
                    disabled={runningRecon}
                    onClick={() => void handleRunReconciliation()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md whitespace-nowrap"
                  >
                    {runningRecon ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitCompare className="h-3.5 w-3.5" />}
                    Run Reconciliation
                  </button>
                )}
              </div>

              {/* Chronological Evidence Timeline (Demo & Completed Tabs) */}
              {batchTab !== 'pending' && (
                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {batchTab === 'demo' ? 'Historical traceability timeline' : 'Completed live-upload timeline'}
                    </h3>
                    <RecordOriginLabel origin={batchTab === 'demo' ? 'demo' : 'live_upload'} isDemo={batchTab === 'demo'} />
                  </div>
                  <ol className="relative space-y-5 pl-6 border-l border-slate-200">
                  {chain.map((step) => {
                    const doc = step.documentId
                      ? workspace.documents.find((d) => d.id === step.documentId)
                      : undefined;
                    const missing = step.status === 'missing';
                    const diff = step.status === 'difference';

                    return (
                      <li key={step.stage} className="relative">
                        <span
                          className={`absolute -left-[29px] top-1 flex h-4 w-4 items-center justify-center rounded-full bg-white ${
                            missing
                              ? 'text-rose-600'
                              : diff
                                ? 'text-amber-600'
                                : 'text-emerald-600'
                          }`}
                        >
                          {missing ? (
                            <FileQuestion className="h-4 w-4" />
                          ) : diff ? (
                            <AlertTriangle className="h-4 w-4" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4" />
                          )}
                        </span>

                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 pb-4 border-b border-slate-100">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h4 className="text-xs font-semibold text-slate-900">{step.stage}</h4>
                              <span className="text-[11px] text-slate-400">·</span>
                              <span className="text-[11px] text-slate-500 tabular-nums">
                                {doc?.documentDate ? formatDate(doc.documentDate) : 'Date pending'}
                              </span>
                            </div>
                            {doc ? (
                              <div className="mt-1 space-y-1">
                                <p className="text-xs text-slate-600">
                                  {doc.partyName || 'Internal record'} — {doc.materialDescription || getDocumentCategoryLabel(doc.category)}
                                </p>
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                  <button
                                    type="button"
                                    onClick={() => setSourceDocModal(doc)}
                                    className="inline-flex items-center gap-1 font-mono text-teal-700 hover:text-teal-800 hover:underline"
                                  >
                                    <FileText className="h-3.5 w-3.5" />
                                    {doc.documentNumber || doc.fileName}
                                  </button>
                                  <span aria-hidden="true" className="text-slate-300">·</span>
                                  <DocStatusLabel status={doc.processingStatus} />
                                </div>
                                {step.deltaNote && (
                                  <p className={`text-[11px] border rounded px-2.5 py-1.5 mt-1.5 max-w-xl ${step.explainedByQcHeld ? 'text-sky-900 bg-sky-50/80 border-sky-200' : 'text-amber-800 bg-amber-50/80 border-amber-200'}`}>
                                    {step.deltaNote}
                                  </p>
                                )}
                                {step.qcAcceptedToDeliveryNote && (
                                  <p className={`text-[11px] border rounded px-2.5 py-1.5 mt-1.5 max-w-xl flex items-start gap-1.5 ${step.qcAcceptedToDeliveryWeightDelta === 0 && (step.qcAcceptedToDeliveryPieceDelta === 0 || step.qcAcceptedToDeliveryPieceDelta === null || step.qcAcceptedToDeliveryPieceDelta === undefined) ? 'text-emerald-800 bg-emerald-50/70 border-emerald-200' : 'text-amber-800 bg-amber-50/80 border-amber-200'}`}>
                                    <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                                    <span>{step.qcAcceptedToDeliveryNote}</span>
                                  </p>
                                )}
                                {step.processBalanceNote && (
                                  <p className="text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 mt-1.5 max-w-xl">
                                    {step.processBalanceNote}
                                  </p>
                                )}
                                {step.mappingNote && (
                                  <p className="text-[11px] text-rose-800 bg-rose-50 border border-rose-200 rounded px-2.5 py-1.5 mt-1.5 max-w-xl">
                                    {step.mappingNote}
                                  </p>
                                )}
                                {step.pieceCountDeltaNote && !step.explainedByQcHeld && (
                                  <p className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200 rounded px-2.5 py-1.5 mt-1.5 max-w-xl">
                                    {step.pieceCountDeltaNote}
                                  </p>
                                )}
                              </div>
                            ) : (
                              <p className="text-xs text-rose-700 mt-1">
                                Supporting document missing from uploaded records. Upload a {step.stage.toLowerCase()} in Document Intelligence to complete this stage.
                              </p>
                            )}
                          </div>

                          <div className="text-left sm:text-right shrink-0">
                            <span className={`font-mono text-sm font-semibold tabular-nums ${missing ? 'text-rose-700' : step.mappingNeedsReview ? 'text-amber-800' : 'text-slate-900'}`}>
                              {missing
                                ? 'Missing'
                                : step.stage === 'Production Register'
                                  ? step.finishedOutputQuantity !== null && step.finishedOutputQuantity !== undefined
                                    ? `${step.finishedOutputQuantity} ${step.finishedOutputUnit || step.unit} output`
                                    : 'Review output'
                                  : step.stage === 'Quality Inspection'
                                    ? `${step.inspectedCount ?? step.pieceCount ?? '—'} ${step.qcCountUnit || 'pcs'} presented`
                                    : step.quantity !== null
                                      ? `${step.quantity} ${step.unit}`
                                      : 'Review'}
                            </span>
                            {step.stage === 'Production Register' && !missing && (
                              <span className="block font-mono text-[11px] text-slate-600 tabular-nums mt-0.5">
                                Input: {step.inputQuantity ?? '—'} {step.inputUnit || step.unit}
                                {step.pieceCount !== null && step.pieceCount !== undefined ? ` · ${step.pieceCount} ${step.pieceCountUnit || 'pcs'}` : ''}
                                {typeof step.nominalUnitWeight === 'number' ? ` (${step.nominalUnitWeight} kg/pc)` : ''}
                              </span>
                            )}
                            {step.stage === 'Production Register' && typeof step.processBalanceQuantity === 'number' && step.processBalanceQuantity !== 0 && (
                              <span className="block font-mono text-[11px] text-slate-500 tabular-nums">
                                Process balance: {step.processBalanceQuantity} {step.processBalanceUnit || step.unit}
                              </span>
                            )}
                            {step.stage === 'Quality Inspection' && !missing && (
                              <div className="font-mono text-[11px] text-slate-600 tabular-nums mt-0.5 space-y-0.5">
                                {typeof step.inspectedWeight === 'number' && (
                                  <span className="block">
                                    Presented wt: {step.inspectedWeight} {step.qcWeightUnit || step.unit}{step.qcWeightIsNominal ? ' nominal' : ''}
                                  </span>
                                )}
                                {typeof step.acceptedCount === 'number' && (
                                  <span className="block text-emerald-700">
                                    Accepted: {step.acceptedCount} {step.qcCountUnit || 'pcs'}
                                    {typeof step.acceptedWeight === 'number' ? ` (${step.acceptedWeight} ${step.qcWeightUnit || step.unit}${step.qcWeightIsNominal ? ' nom.' : ''})` : ''}
                                  </span>
                                )}
                                {typeof step.heldCount === 'number' && step.heldCount > 0 && (
                                  <span className="block text-sky-800">
                                    Held: {step.heldCount} {step.qcCountUnit || 'pcs'}
                                    {typeof step.heldWeight === 'number' ? ` (${step.heldWeight} ${step.qcWeightUnit || step.unit}${step.qcWeightIsNominal ? ' nom.' : ''})` : ''}
                                  </span>
                                )}
                              </div>
                            )}
                            {step.stage === 'Delivery Challan' && !missing && step.pieceCount !== null && step.pieceCount !== undefined && (
                              <span className="block font-mono text-[11px] text-slate-600 tabular-nums mt-0.5">
                                {step.pieceCount} {step.pieceCountUnit || 'pcs'} dispatched
                              </span>
                            )}
                            {step.stage === 'Delivery Challan' && step.qcAcceptedToDeliveryWeightDelta === 0 && (
                              <span className="block font-mono text-[11px] text-emerald-700 tabular-nums">
                                0 {step.unit} vs QC accepted
                              </span>
                            )}
                            {typeof step.deltaFromPrevious === 'number' && step.deltaFromPrevious !== 0 && (
                              <span className={`block font-mono text-[11px] tabular-nums ${step.explainedByQcHeld ? 'text-sky-800' : 'text-amber-700'}`}>
                                {step.deltaFromPrevious > 0 ? '+' : ''}
                                {step.deltaFromPrevious} {step.unit} {step.stage === 'Delivery Challan' ? 'vs Production output' : step.stage === 'Quality Inspection' ? 'vs Production output' : 'vs prev'}
                                {step.explainedByQcHeld ? ' (QC held)' : ''}
                              </span>
                            )}
                            {typeof step.pieceCountDeltaFromPrevious === 'number' && step.pieceCountDeltaFromPrevious !== 0 && (
                              <span className={`block font-mono text-[11px] tabular-nums ${step.explainedByQcHeld ? 'text-sky-800' : 'text-amber-700'}`}>
                                {step.pieceCountDeltaFromPrevious > 0 ? '+' : ''}
                                {step.pieceCountDeltaFromPrevious} {step.pieceCountUnit || 'pcs'} {step.stage === 'Delivery Challan' ? 'vs Production output' : 'vs prev'}
                              </span>
                            )}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                  </ol>
                </div>
              )}

              {/* Tab-Scoped Associated Documents & Quick Attach */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">
                    {batchTab === 'demo'
                      ? 'Demo / Historical source documents'
                      : batchTab === 'pending'
                        ? 'Pending reconciliation uploads'
                        : 'Reconciliation completed documents'}
                  </h3>
                  <span className="font-mono text-xs text-slate-500 tabular-nums">
                    {(batchTab === 'demo' ? demoDocs : batchTab === 'pending' ? pendingDocs : completedDocs).length} records
                  </span>
                </div>
                {(batchTab === 'demo' ? demoDocs : batchTab === 'pending' ? pendingDocs : completedDocs).length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">
                    {batchTab === 'pending'
                      ? 'No newly uploaded documents are awaiting reconciliation for this batch.'
                      : batchTab === 'completed'
                        ? 'No newly uploaded documents have completed reconciliation for this batch yet.'
                        : 'No demonstration documents linked to this batch.'}
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {(batchTab === 'demo' ? demoDocs : batchTab === 'pending' ? pendingDocs : completedDocs).map((doc) => (
                      <li key={doc.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setSourceDocModal(doc)}
                              className="font-mono font-medium text-teal-700 hover:underline truncate"
                            >
                              {doc.fileName}
                            </button>
                            <ReconciliationStatusLabel status={doc.reconciliationStatus} />
                          </div>
                          <span className="text-[11px] text-slate-500 block">
                            <span className="font-mono">{doc.id}</span> · {getDocumentCategoryLabel(doc.category)} · {formatDateTime(doc.uploadedAt)}
                            {doc.uploadSessionId ? ` · Session ${doc.uploadSessionId}` : ''}
                          </span>
                          {!isDemoDoc(doc) && (
                            <div className="pt-0.5">
                              <HumanReviewStatusLabel status={doc.humanReviewStatus} />
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAttach(doc.id, false)}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-rose-700 px-2 py-1 rounded hover:bg-rose-50 whitespace-nowrap self-start sm:self-center"
                        >
                          <Unlink className="h-3 w-3" />
                          Unlink
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {unassignedDocs.length > 0 && (
                  <div className="pt-3 border-t border-slate-100">
                    <p className="text-xs font-medium text-slate-700 mb-2">Attach unassigned records</p>
                    <div className="flex flex-wrap gap-2">
                      {unassignedDocs.map((doc) => (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => handleAttach(doc.id, true)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-slate-100 hover:bg-teal-50 text-slate-700 hover:text-teal-800 rounded-md transition-colors"
                        >
                          <Link2 className="h-3 w-3" />
                          <span>{doc.documentNumber || doc.fileName}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Create Batch Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          onClick={() => setShowCreateModal(false)}
        >
          <form
            onSubmit={handleCreateBatch}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-slate-200 w-full max-w-lg shadow-xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Create new production batch</h3>
              <button type="button" onClick={() => setShowCreateModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs">
              {errorMsg && (
                <div className="p-2.5 bg-rose-50 border border-rose-200 rounded text-rose-800">{errorMsg}</div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Batch code *</label>
                  <input
                    type="text"
                    required
                    value={batchCode}
                    onChange={(e) => setBatchCode(e.target.value)}
                    placeholder="BATCH-TN-2026-019"
                    className="w-full px-3 py-2 border border-slate-200 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Start date</label>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Product name *</label>
                  <input
                    type="text"
                    required
                    value={productName}
                    onChange={(e) => setProductName(e.target.value)}
                    placeholder="CNC Flange Collar"
                    className="w-full px-3 py-2 border border-slate-200 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Product code</label>
                  <input
                    type="text"
                    value={productCode}
                    onChange={(e) => setProductCode(e.target.value)}
                    placeholder="APC-FC-019"
                    className="w-full px-3 py-2 border border-slate-200 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Raw material *</label>
                  <input
                    type="text"
                    required
                    value={rawMaterial}
                    onChange={(e) => setRawMaterial(e.target.value)}
                    placeholder="SS-316 Round Bar"
                    className="w-full px-3 py-2 border border-slate-200 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Material grade</label>
                  <input
                    type="text"
                    value={materialGrade}
                    onChange={(e) => setMaterialGrade(e.target.value)}
                    placeholder="ASTM A276"
                    className="w-full px-3 py-2 border border-slate-200 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Supplier</label>
                  <input
                    type="text"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Buyer (optional)</label>
                  <input
                    type="text"
                    value={buyerName}
                    onChange={(e) => setBuyerName(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                  />
                </div>
              </div>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md disabled:opacity-60"
              >
                {creating ? 'Creating...' : 'Create batch'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Source Document Preview Modal */}
      {sourceDocModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          onClick={() => setSourceDocModal(null)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 w-full max-w-2xl max-h-[88vh] overflow-y-auto shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                {getDocumentCategoryLabel(sourceDocModal.category)} — {sourceDocModal.documentNumber || sourceDocModal.fileName}
              </h3>
              <button type="button" onClick={() => setSourceDocModal(null)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5">
              <DocumentSheetPreview doc={sourceDocModal} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
