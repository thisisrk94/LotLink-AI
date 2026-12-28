import type {
  DocumentCategory,
  DocumentRecord,
  HumanReviewStatus,
  ProductionBatch,
  QuantityStageMetric,
  ReconciliationStatus,
  WorkspaceState,
} from '../../server/types.ts';
import { computeSemanticQuantityChain, computeVerificationSummary } from '../../server/quantitySemantics.ts';
export { computeVerificationSummary };

export function isDemoDoc(doc: DocumentRecord): boolean {
  return doc.recordOrigin === 'demo' || (doc.recordOrigin === undefined && doc.isDemo === true);
}

export function isPendingDoc(doc: DocumentRecord): boolean {
  if (isDemoDoc(doc)) return false;
  return !doc.reconciliationStatus || doc.reconciliationStatus === 'pending_reconciliation';
}

export function isCompletedDoc(doc: DocumentRecord): boolean {
  if (isDemoDoc(doc)) return false;
  return Boolean(
    doc.reconciliationStatus &&
      doc.reconciliationStatus !== 'demo_historical' &&
      doc.reconciliationStatus !== 'pending_reconciliation'
  );
}

export function getSegregationCounts(docs: DocumentRecord[]) {
  let demo = 0;
  let pending = 0;
  let completed = 0;
  for (const d of docs) {
    if (isDemoDoc(d)) demo++;
    else if (isPendingDoc(d)) pending++;
    else completed++;
  }
  return { demo, pending, completed, total: docs.length };
}

export function getReconciliationStatusText(status?: ReconciliationStatus): string {
  switch (status) {
    case 'demo_historical':
      return 'Demonstration data';
    case 'pending_reconciliation':
      return 'Pending reconciliation';
    case 'completed_no_discrepancies':
      return 'Completed – no discrepancies';
    case 'completed_discrepancies_detected':
      return 'Completed – discrepancies detected';
    case 'awaiting_human_verification':
      return 'Awaiting human verification';
    case 'verified_by_user':
      return 'Verified by user';
    case 'rejected_by_user':
      return 'Rejected by user';
    default:
      return 'Pending reconciliation';
  }
}

export function getHumanReviewText(status?: HumanReviewStatus): string {
  switch (status) {
    case 'verified_by_user':
      return 'Verified by user';
    case 'rejected_by_user':
      return 'Rejected by user';
    default:
      return 'Awaiting human review';
  }
}

// Shared stage ordering and semantic quantity chain live in server/quantitySemantics.ts

export function computeClientQuantityChain(
  batch: ProductionBatch,
  documents: DocumentRecord[],
  scope: 'all' | 'demo' | 'live' = 'all'
): QuantityStageMetric[] {
  return computeSemanticQuantityChain(batch, documents, scope);
}

export function computeClientCompleteness(batch: ProductionBatch, state: WorkspaceState) {
  const batchDocs = state.documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
  const essential: DocumentCategory[][] = [
    ['supplier_invoice', 'purchase_invoice'],
    ['goods_receipt_note'],
    ['job_work_slip'],
    ['production_register'],
    ['quality_inspection_report'],
    ['delivery_challan'],
  ];
  const presentStages = essential.filter((g) => batchDocs.some((d) => g.includes(d.category))).length;
  const rels = state.relationships.filter((r) => r.batchId === batch.id && r.status !== 'dismissed');
  const verifiedLinks = rels.filter((r) => r.status === 'verified_by_user').length;
  const percentage = Math.round(
    ((presentStages / essential.length) * 0.7 + (rels.length ? verifiedLinks / rels.length : 0) * 0.3) * 100
  );
  return {
    presentStages,
    totalStages: essential.length,
    verifiedLinks,
    totalLinks: rels.length,
    percentage: Math.min(100, Math.max(0, percentage)),
  };
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDate(dateStr?: string): string {
  if (!dateStr) return '—';
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatInr(val?: number): string {
  if (typeof val !== 'number' || Number.isNaN(val)) return '—';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(val);
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function getDocumentCategoryLabel(category: DocumentCategory): string {
  const map: Record<DocumentCategory, string> = {
    purchase_invoice: 'Purchase Invoice',
    supplier_invoice: 'Supplier Invoice',
    goods_receipt_note: 'Goods Receipt Note',
    job_work_slip: 'Job-Work Slip',
    production_register: 'Production Register',
    delivery_challan: 'Delivery Challan',
    quality_inspection_report: 'Quality Inspection Report',
    other: 'Other Document',
  };
  return map[category] || 'Document';
}
