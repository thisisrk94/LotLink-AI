import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Edit3,
  FileUp,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { DocumentCategory, DocumentRecord, WorkspaceState } from '../../server/types.ts';
import { api, ApiError } from '../utils/api.ts';
import {
  formatBytes,
  formatDate,
  getDocumentCategoryLabel,
  readFileAsDataUrl,
} from '../utils/reconcileClient.ts';
import { DocumentSheetPreview } from '../components/DocumentSheetPreview.tsx';
import { DocStatusLabel, FieldStatusLabel } from '../components/StatusText.tsx';

interface Props {
  workspace: WorkspaceState;
  geminiConfigured: boolean;
  initialSelectedDocId?: string;
  onWorkspaceChange: (ws: WorkspaceState) => void;
}

const ACCEPTED_EXT = '.pdf,.jpg,.jpeg,.png,.xlsx,.csv';
const CATEGORIES: DocumentCategory[] = [
  'supplier_invoice',
  'purchase_invoice',
  'goods_receipt_note',
  'job_work_slip',
  'production_register',
  'delivery_challan',
  'quality_inspection_report',
  'other',
];

export function DocumentsView({ workspace, geminiConfigured, initialSelectedDocId, onWorkspaceChange }: Props) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string>(
    initialSelectedDocId || workspace.documents[0]?.id || ''
  );
  const [filter, setFilter] = useState<'all' | 'needs_review' | 'verified' | 'unassigned'>('all');
  const [search, setSearch] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  const [extractingId, setExtractingId] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(null);
  const [uploadBatchId, setUploadBatchId] = useState<string>('batch-014');

  // Inline field editing state
  const [editingFieldId, setEditingFieldId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState<string>('');
  const [highlightKey, setHighlightKey] = useState<string | undefined>(undefined);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workspace.documents.filter((doc) => {
      if (filter === 'needs_review' && doc.processingStatus !== 'needs_review' && doc.processingStatus !== 'extracted') {
        return false;
      }
      if (filter === 'verified' && doc.processingStatus !== 'verified') return false;
      if (filter === 'unassigned' && Boolean(doc.batchId)) return false;
      if (q) {
        const hay = `${doc.fileName} ${doc.documentNumber || ''} ${doc.partyName || ''} ${doc.materialDescription || ''} ${doc.id}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });
  }, [workspace.documents, filter, search]);

  const selectedDoc: DocumentRecord | undefined =
    workspace.documents.find((d) => d.id === selectedDocId) || filteredDocs[0];

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    setBannerMessage(null);
    const files = Array.from(fileList);
    let uploadedCount = 0;
    let lastDocId = '';
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        setUploadProgress(`Uploading ${i + 1} of ${files.length}: ${file.name}`);
        const dataUrl = await readFileAsDataUrl(file);
        let mimeType = file.type;
        if (!mimeType) {
          const ext = file.name.split('.').pop()?.toLowerCase();
          if (ext === 'csv') mimeType = 'text/csv';
          else if (ext === 'xlsx') mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
          else if (ext === 'pdf') mimeType = 'application/pdf';
          else if (ext === 'png') mimeType = 'image/png';
          else mimeType = 'image/jpeg';
        }
        const res = await api.uploadDocument({
          fileName: file.name,
          mimeType,
          fileSizeBytes: file.size,
          dataUrl,
          batchId: uploadBatchId || undefined,
        });
        onWorkspaceChange(res.workspace);
        lastDocId = res.document.id;
        uploadedCount++;
      }
      if (lastDocId) setSelectedDocId(lastDocId);
      setBannerMessage({
        type: 'success',
        text: `Uploaded ${uploadedCount} document${uploadedCount === 1 ? '' : 's'}. Click "Process with Gemini AI" to extract structured fields.`,
      });
    } catch (err) {
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Upload failed.',
      });
    } finally {
      setUploading(false);
      setUploadProgress('');
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleExtractWithAi = async (docId: string) => {
    setExtractingId(docId);
    setBannerMessage(null);
    try {
      const res = await api.extractDocumentWithAi(docId);
      onWorkspaceChange(res.workspace);
      setSelectedDocId(docId);
      setBannerMessage({
        type: 'success',
        text: `Gemini extracted ${res.document.fields.length} structured fields. Review and confirm uncertain items below.`,
      });
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'AI extraction could not complete. Check server configuration and retry.';
      setBannerMessage({ type: err instanceof ApiError && err.code === 'API_KEY_MISSING' ? 'info' : 'error', text: msg });
    } finally {
      setExtractingId(null);
    }
  };

  const handleFieldAction = async (
    docId: string,
    fieldId: string,
    action: 'confirm' | 'edit' | 'reject',
    correctedValue?: string
  ) => {
    try {
      const res = await api.reviewField(docId, fieldId, action, correctedValue);
      onWorkspaceChange(res.workspace);
      setEditingFieldId(null);
      setEditingValue('');
    } catch (err) {
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save field review.',
      });
    }
  };

  const handleCategoryChange = async (docId: string, category: DocumentCategory) => {
    try {
      const res = await api.updateDocument(docId, { category });
      onWorkspaceChange(res.workspace);
    } catch (err) {
      setBannerMessage({ type: 'error', text: err instanceof Error ? err.message : 'Update failed.' });
    }
  };

  const handleBatchAssign = async (docId: string, batchId: string) => {
    try {
      const res = await api.updateDocument(docId, { batchId });
      onWorkspaceChange(res.workspace);
    } catch (err) {
      setBannerMessage({ type: 'error', text: err instanceof Error ? err.message : 'Batch link failed.' });
    }
  };

  const handleDeleteDoc = async (doc: DocumentRecord) => {
    try {
      const res = await api.deleteDocument(doc.id);
      onWorkspaceChange(res.workspace);
      if (selectedDocId === doc.id) {
        setSelectedDocId(res.workspace.documents[0]?.id || '');
      }
      setBannerMessage({ type: 'info', text: `Removed ${doc.fileName}.` });
    } catch (err) {
      setBannerMessage({ type: 'error', text: err instanceof Error ? err.message : 'Delete failed.' });
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-teal-700">Multimodal Extraction & Human Review</p>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 mt-1">
            Document Intelligence
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Upload invoices, GRNs, job-work slips, WhatsApp photos, spreadsheets, or challans. Uncertain fields are always flagged for manual verification.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <select
            value={uploadBatchId}
            onChange={(e) => setUploadBatchId(e.target.value)}
            className="text-xs bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
            aria-label="Target batch for uploads"
          >
            <option value="">Leave unassigned</option>
            {workspace.batches.map((b) => (
              <option key={b.id} value={b.id}>
                Link to {b.batchCode}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
          >
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileUp className="h-3.5 w-3.5" />}
            Upload files
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ACCEPTED_EXT}
            onChange={(e) => handleFiles(e.target.files)}
            className="hidden"
          />
        </div>
      </div>

      {/* Drag and Drop Zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          void handleFiles(e.dataTransfer.files);
        }}
        onClick={() => fileInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
        }}
        className={`rounded-lg border border-dashed px-6 py-5 text-center transition-colors cursor-pointer ${
          isDragging
            ? 'border-teal-600 bg-teal-50/70'
            : 'border-slate-300 bg-white hover:border-teal-600/60 hover:bg-slate-50/60'
        }`}
      >
        <FileUp className="h-5 w-5 text-teal-700 mx-auto" />
        <p className="text-sm font-medium text-slate-900 mt-2">
          {uploading ? uploadProgress : 'Drop invoices, scans, WhatsApp photos, or spreadsheets here'}
        </p>
        <p className="text-xs text-slate-500 mt-1">
          Supports PDF, JPG, JPEG, PNG, XLSX, and CSV (max 10 MB per file). All extracted fields retain original source-document traceability.
        </p>
      </div>

      {bannerMessage && (
        <div
          className={`px-4 py-3 rounded-lg border text-xs flex items-start justify-between gap-3 ${
            bannerMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : bannerMessage.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-sky-50 border-sky-200 text-sky-900'
          }`}
        >
          <span>{bannerMessage.text}</span>
          <button type="button" onClick={() => setBannerMessage(null)} className="shrink-0 opacity-70 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {!geminiConfigured && (
        <div className="px-4 py-2.5 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-900 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
          <span>
            Live Gemini extraction requires server key configuration. You can still upload, preview, manually edit, and verify all records in demo mode.
          </span>
        </div>
      )}

      {/* Main Split Workspace: Document Queue (Left) + Preview & Editable Extraction (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Document List */}
        <section className="xl:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="p-3.5 border-b border-slate-200 space-y-3">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search file, invoice #, or supplier"
                className="w-full pl-8 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
              />
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md overflow-x-auto">
              {[
                { key: 'all', label: 'All' },
                { key: 'needs_review', label: 'Needs review' },
                { key: 'verified', label: 'Verified' },
                { key: 'unassigned', label: 'Unlinked' },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilter(tab.key as typeof filter)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    filter === tab.key
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <ul className="divide-y divide-slate-100 max-h-[640px] overflow-y-auto">
            {filteredDocs.length === 0 ? (
              <li className="px-4 py-10 text-center text-xs text-slate-500">
                No documents match this filter.
              </li>
            ) : (
              filteredDocs.map((doc) => {
                const isActive = selectedDoc?.id === doc.id;
                const batch = workspace.batches.find((b) => b.id === doc.batchId);
                return (
                  <li key={doc.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDocId(doc.id);
                        setEditingFieldId(null);
                        setHighlightKey(undefined);
                      }}
                      className={`w-full text-left px-4 py-3.5 transition-colors ${
                        isActive ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className={`text-xs font-semibold truncate ${isActive ? 'text-teal-900' : 'text-slate-900'}`}>
                          {doc.documentNumber || doc.fileName}
                        </span>
                        <DocStatusLabel status={doc.processingStatus} />
                      </div>
                      <p className="text-[11px] text-slate-600 mt-1 truncate">
                        {getDocumentCategoryLabel(doc.category)} · {doc.partyName || doc.fileName}
                      </p>
                      <div className="flex items-center justify-between gap-2 mt-1.5 text-[11px] text-slate-500">
                        <span className="font-mono tabular-nums">
                          {batch ? batch.batchCode : 'Unassigned'}
                        </span>
                        <span className="tabular-nums">{formatDate(doc.documentDate || doc.uploadedAt)}</span>
                      </div>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </section>

        {/* Right: Preview & Editable Field Review Table */}
        <section className="xl:col-span-8 space-y-5">
          {!selectedDoc ? (
            <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
              <p className="text-sm font-medium text-slate-900">Select a document to inspect</p>
              <p className="text-xs text-slate-500 mt-1">
                Choose a record on the left or upload a PDF, photo, or spreadsheet above.
              </p>
            </div>
          ) : (
            <>
              {/* Document Header & Metadata Controls */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 pb-4 border-b border-slate-100">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono">{selectedDoc.id}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(selectedDoc.fileSizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <DocStatusLabel status={selectedDoc.processingStatus} />
                      {selectedDoc.isDemo && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-500">Demo record</span>
                        </>
                      )}
                    </div>
                    <h2 className="text-lg font-semibold text-slate-900 mt-1 truncate">
                      {selectedDoc.fileName}
                    </h2>
                    {selectedDoc.aiSummary && (
                      <p className="text-xs text-slate-600 mt-1.5 leading-relaxed max-w-2xl">
                        {selectedDoc.aiSummary}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleExtractWithAi(selectedDoc.id)}
                      disabled={extractingId === selectedDoc.id}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                    >
                      {extractingId === selectedDoc.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : selectedDoc.aiProcessed ? (
                        <RefreshCw className="h-3.5 w-3.5" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {selectedDoc.aiProcessed ? 'Reprocess with AI' : 'Process with Gemini AI'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteDoc(selectedDoc)}
                      className="p-2 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors"
                      title="Delete document"
                      aria-label="Delete document"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Quick Classification & Batch Assignment */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">
                      Document category
                    </label>
                    <select
                      value={selectedDoc.category}
                      onChange={(e) => handleCategoryChange(selectedDoc.id, e.target.value as DocumentCategory)}
                      className="w-full text-xs bg-slate-50 border border-slate-200 rounded-md px-3 py-2 text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {getDocumentCategoryLabel(c)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">
                      Linked production batch
                    </label>
                    <select
                      value={selectedDoc.batchId || ''}
                      onChange={(e) => handleBatchAssign(selectedDoc.id, e.target.value)}
                      className="w-full text-xs bg-slate-50 border border-slate-200 rounded-md px-3 py-2 text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                    >
                      <option value="">Unassigned</option>
                      {workspace.batches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.batchCode} — {b.productName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {selectedDoc.extractionError && (
                  <div className="px-3.5 py-2.5 bg-rose-50 border border-rose-200 rounded-md text-xs text-rose-800">
                    {selectedDoc.extractionError}
                  </div>
                )}

                {/* Document Preview */}
                <div>
                  <p className="text-[11px] font-medium text-slate-500 mb-2">Source document preview</p>
                  <DocumentSheetPreview doc={selectedDoc} highlightFieldKey={highlightKey} />
                </div>
              </div>

              {/* Extracted Fields Review Table */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">Extracted information review</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Every value remains linked to <span className="font-mono">{selectedDoc.id}</span>. Confirm, edit, or reject each extracted field.
                    </p>
                  </div>
                  <span className="font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                    {selectedDoc.fields.length} fields
                  </span>
                </div>

                {selectedDoc.fields.length === 0 ? (
                  <div className="px-5 py-10 text-center">
                    <p className="text-xs font-medium text-slate-800">No structured fields extracted yet</p>
                    <p className="text-xs text-slate-500 mt-1">
                      Click "Process with Gemini AI" above to classify and extract key fields from this uploaded record.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-5 font-medium">Field & source snippet</th>
                          <th className="py-2.5 px-4 font-medium">Extracted / edited value</th>
                          <th className="py-2.5 px-4 font-medium">Status</th>
                          <th className="py-2.5 px-5 font-medium text-right">Human review</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {selectedDoc.fields.map((field) => {
                          const isEditing = editingFieldId === field.id;
                          const displayValue = field.correctedValue !== undefined ? field.correctedValue : field.originalValue;
                          return (
                            <tr
                              key={field.id}
                              onMouseEnter={() => setHighlightKey(field.key)}
                              onMouseLeave={() => setHighlightKey(undefined)}
                              className="hover:bg-slate-50/70 transition-colors"
                            >
                              <td className="py-3 px-5 align-top max-w-[240px]">
                                <span className="font-medium text-slate-900 block">{field.label}</span>
                                {field.sourceSnippet && (
                                  <span className="text-[11px] text-slate-500 block mt-0.5 truncate" title={field.sourceSnippet}>
                                    {field.sourceSnippet}
                                  </span>
                                )}
                                {field.extractionNote && (
                                  <span className="text-[11px] text-amber-700 block mt-1 leading-snug">
                                    {field.extractionNote}
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4 align-top">
                                {isEditing ? (
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="text"
                                      value={editingValue}
                                      onChange={(e) => setEditingValue(e.target.value)}
                                      className="px-2.5 py-1.5 text-xs border border-teal-600 rounded bg-white text-slate-900 min-w-[160px] focus-visible:outline-none"
                                      autoFocus
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleFieldAction(selectedDoc.id, field.id, 'edit', editingValue)}
                                      className="p-1.5 bg-teal-700 text-white rounded hover:bg-teal-800"
                                      title="Save edit"
                                    >
                                      <Check className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingFieldId(null);
                                        setEditingValue('');
                                      }}
                                      className="p-1.5 bg-slate-100 text-slate-600 rounded hover:bg-slate-200"
                                      title="Cancel edit"
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                ) : (
                                  <div>
                                    <span className="font-mono text-slate-900 tabular-nums">
                                      {displayValue || <em className="text-rose-700 font-sans not-italic">Missing / unreadable</em>}
                                    </span>
                                    {field.correctedValue !== undefined && field.correctedValue !== field.originalValue && (
                                      <span className="block text-[11px] text-slate-400 mt-0.5 line-through">
                                        Original: {field.originalValue || '(blank)'}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-4 align-top">
                                <FieldStatusLabel status={field.verificationStatus} />
                                {field.confidence === 'uncertain' || field.confidence === 'missing' ? (
                                  <span className="block text-[10px] text-amber-700 mt-0.5">
                                    Flagged: {field.confidence}
                                  </span>
                                ) : null}
                              </td>
                              <td className="py-3 px-5 align-top text-right">
                                <div className="inline-flex items-center gap-1 whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => handleFieldAction(selectedDoc.id, field.id, 'confirm')}
                                    className="px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50 rounded transition-colors"
                                    title="Confirm value"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingFieldId(field.id);
                                      setEditingValue(displayValue);
                                    }}
                                    className="p-1 text-slate-500 hover:text-teal-700 hover:bg-teal-50 rounded transition-colors"
                                    title="Edit value"
                                  >
                                    <Edit3 className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleFieldAction(selectedDoc.id, field.id, 'reject')}
                                    className="px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 rounded transition-colors"
                                    title="Reject value"
                                  >
                                    Reject
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
