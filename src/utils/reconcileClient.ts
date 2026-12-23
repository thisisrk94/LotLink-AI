import type {
  DocumentCategory,
  DocumentRecord,
  ProductionBatch,
  QuantityStageMetric,
  WorkspaceState,
} from '../../server/types.ts';

const STAGE_ORDER: Array<{
  label: string;
  categories: DocumentCategory[];
}> = [
  { label: 'Supplier Invoice', categories: ['supplier_invoice', 'purchase_invoice'] },
  { label: 'Goods Receipt Note', categories: ['goods_receipt_note'] },
  { label: 'Job-Work Slip', categories: ['job_work_slip'] },
  { label: 'Production Register', categories: ['production_register'] },
  { label: 'Quality Inspection', categories: ['quality_inspection_report'] },
  { label: 'Delivery Challan', categories: ['delivery_challan'] },
];

export function computeClientQuantityChain(
  batch: ProductionBatch,
  documents: DocumentRecord[]
): QuantityStageMetric[] {
  const batchDocs = documents.filter((d) => batch.documentIds.includes(d.id) || d.batchId === batch.id);
  const metrics: QuantityStageMetric[] = [];
  let prevQty: number | null = null;
  let prevUnit = 'kg';

  for (const stage of STAGE_ORDER) {
    const match = batchDocs.find((d) => stage.categories.includes(d.category));
    if (!match) {
      metrics.push({
        stage: stage.label,
        quantity: null,
        unit: prevUnit,
        deltaFromPrevious: null,
        status: 'missing',
      });
      continue;
    }
    const qty = typeof match.quantity === 'number' && !Number.isNaN(match.quantity) ? match.quantity : null;
    const unit = match.unit || 'kg';
    let delta: number | null = null;
    let status: QuantityStageMetric['status'] = 'matched';
    let deltaNote: string | undefined;

    if (qty !== null && prevQty !== null) {
      if (unit.toLowerCase() === prevUnit.toLowerCase()) {
        delta = Number((qty - prevQty).toFixed(2));
        if (delta !== 0) {
          status = 'difference';
          deltaNote = `Difference of ${Math.abs(delta)} ${unit} compared to previous stage. Requires human review — do not assume wastage, defect, or loss.`;
        }
      } else {
        status = 'unit_converted';
        deltaNote = `Unit changed from ${prevUnit} to ${unit}; confirm conversion manually.`;
      }
    }
    if (qty !== null) {
      prevQty = qty;
      prevUnit = unit;
    }
    metrics.push({
      stage: stage.label,
      documentId: match.id,
      documentNumber: match.documentNumber || match.fileName,
      quantity: qty,
      unit,
      deltaFromPrevious: delta,
      deltaNote,
      status,
    });
  }
  return metrics;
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
