import type {
  DocumentRecord,
  EvidenceReport,
  PublicBuyerReportPayload,
  WorkspaceState,
} from '../../server/types.ts';

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers ?? {}),
    },
    ...options,
  });
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }
  if (!res.ok) {
    throw new ApiError(
      typeof data.error === 'string' ? data.error : `Request failed (${res.status})`,
      res.status,
      typeof data.code === 'string' ? data.code : undefined
    );
  }
  return data as T;
}

export const api = {
  getWorkspace: () => request<{ workspace: WorkspaceState; geminiConfigured: boolean }>('/api/workspace'),
  restoreWorkspace: (workspace: WorkspaceState) =>
    request<{ workspace: WorkspaceState; restoredDocuments: number }>('/api/workspace/restore', {
      method: 'POST',
      body: JSON.stringify({ workspace }),
    }),
  resetWorkspace: () => request<{ workspace: WorkspaceState }>('/api/workspace/reset', { method: 'POST' }),
  updateBusiness: (patch: Record<string, string>) =>
    request<{ workspace: WorkspaceState }>('/api/workspace/business', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  updateSettings: (patch: Partial<WorkspaceState['settings']>) =>
    request<{ workspace: WorkspaceState }>('/api/workspace/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  addParty: (payload: Record<string, string>) =>
    request<{ workspace: WorkspaceState }>('/api/workspace/parties', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  uploadDocument: (payload: {
    fileName: string;
    mimeType: string;
    fileSizeBytes: number;
    dataUrl?: string;
    batchId?: string;
    uploadSessionId?: string;
    isSupplementary?: boolean;
    supplementaryNote?: string;
    uploadSource?: string;
    category?: string;
    documentNumber?: string;
    documentDate?: string;
    partyName?: string;
    remarks?: string;
    inspectedCount?: number;
    acceptedCount?: number;
    heldCount?: number;
    qcCountUnit?: string;
    qcDispositionNote?: string;
  }) =>
    request<{ document: DocumentRecord; workspace: WorkspaceState }>('/api/documents', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateDocument: (
    id: string,
    patch: {
      category?: string;
      batchId?: string;
      processingStatus?: string;
      documentNumber?: string;
      documentDate?: string;
      partyName?: string;
      poNumber?: string;
      quantity?: number;
      unit?: string;
    }
  ) =>
    request<{ document: DocumentRecord; workspace: WorkspaceState }>(`/api/documents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  verifyDocument: (id: string, action: 'verify' | 'reject', note?: string) =>
    request<{ document: DocumentRecord; workspace: WorkspaceState }>(
      `/api/documents/${encodeURIComponent(id)}/verify`,
      {
        method: 'POST',
        body: JSON.stringify({ action, note }),
      }
    ),
  reopenDocumentReconciliation: (id: string) =>
    request<{ document: DocumentRecord; workspace: WorkspaceState }>(
      `/api/documents/${encodeURIComponent(id)}/reopen-reconciliation`,
      {
        method: 'POST',
      }
    ),
  deleteDocument: (id: string) =>
    request<{ workspace: WorkspaceState }>(`/api/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  reviewField: (documentId: string, fieldId: string, action: 'confirm' | 'edit' | 'reject', correctedValue?: string) =>
    request<{ document: DocumentRecord; workspace: WorkspaceState }>(
      `/api/documents/${encodeURIComponent(documentId)}/fields/${encodeURIComponent(fieldId)}`,
      {
        method: 'POST',
        body: JSON.stringify({ action, correctedValue }),
      }
    ),
  extractDocumentWithAi: (documentId: string) =>
    request<{ document: DocumentRecord; workspace: WorkspaceState }>('/api/ai/extract-document', {
      method: 'POST',
      body: JSON.stringify({ documentId }),
    }),
  runScopedReconciliation: (payload: {
    batchId: string;
    uploadSessionId?: string;
    includeAiExplanation?: boolean;
    includeCompletedInSession?: boolean;
  }) =>
    request<{
      skipped?: boolean;
      skippedDuplicate?: boolean;
      reason?: string;
      run?: import('../../server/types.ts').ReconciliationRun;
      findings?: import('../../server/types.ts').ReconciliationFinding[];
      addedRelationships?: number;
      refreshedRelationships?: number;
      workspace: WorkspaceState;
    }>('/api/reconciliation/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  runReconciliationWithAi: (batchId: string) =>
    request<{
      analysis: {
        overallExplanation: string;
        suggestedLinks: Array<{
          sourceDocumentId: string;
          targetDocumentId: string;
          title: string;
          rationale: string;
        }>;
        reviewQuestions: string[];
      };
      addedRelationships: number;
      workspace: WorkspaceState;
    }>('/api/ai/reconcile', {
      method: 'POST',
      body: JSON.stringify({ batchId }),
    }),
  decideRelationship: (relationshipId: string, decision: 'verify' | 'flag' | 'pending' | 'dismiss', note?: string) =>
    request<{ workspace: WorkspaceState }>(`/api/relationships/${encodeURIComponent(relationshipId)}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision, note }),
    }),
  createBatch: (payload: Record<string, unknown>) =>
    request<{ workspace: WorkspaceState }>('/api/batches', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  attachDocToBatch: (batchId: string, documentId: string, attach: boolean) =>
    request<{ workspace: WorkspaceState }>(`/api/batches/${encodeURIComponent(batchId)}/attach-document`, {
      method: 'POST',
      body: JSON.stringify({ documentId, attach }),
    }),
  generateReportSummary: (batchId: string) =>
    request<{ summary: string; model: string; generatedAt: string }>('/api/ai/report-summary', {
      method: 'POST',
      body: JSON.stringify({ batchId }),
    }),
  saveReport: (batchId: string, aiSummary?: string, aiSummaryModel?: string) =>
    request<{ report: EvidenceReport; workspace: WorkspaceState }>('/api/reports', {
      method: 'POST',
      body: JSON.stringify({ batchId, aiSummary, aiSummaryModel }),
    }),
  updateReportShare: (reportId: string, patch: Record<string, boolean>) =>
    request<{ report: EvidenceReport; workspace: WorkspaceState }>(`/api/reports/${encodeURIComponent(reportId)}/share`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  getPublicBuyerReport: (token: string) =>
    request<{ report: PublicBuyerReportPayload }>(`/api/public/buyer-report/${encodeURIComponent(token)}`),
  askCoFounder: (payload: {
    message: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    language: 'en' | 'ta';
    category: string;
    includeWorkspaceContext: boolean;
    enableWebSearch: boolean;
  }) =>
    request<{
      reply: string;
      sources: Array<{ url: string; title?: string }>;
      groundedWithDocs: string[];
      timestamp: string;
    }>('/api/ai/cofounder', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
