export type LanguageCode = 'en' | 'ta';

export type DocumentCategory =
  | 'purchase_invoice'
  | 'goods_receipt_note'
  | 'job_work_slip'
  | 'production_register'
  | 'delivery_challan'
  | 'quality_inspection_report'
  | 'supplier_invoice'
  | 'other';

export type ProcessingStatus = 'uploaded' | 'processing' | 'extracted' | 'needs_review' | 'verified' | 'error';

export type FieldVerificationStatus = 'ai_extracted' | 'needs_review' | 'confirmed' | 'edited' | 'rejected';

export interface ExtractedField {
  id: string;
  key: string;
  label: string;
  originalValue: string;
  correctedValue?: string;
  sourceDocumentId: string;
  sourceSnippet?: string;
  confidence: 'high' | 'medium' | 'uncertain' | 'missing';
  extractionNote?: string;
  verificationStatus: FieldVerificationStatus;
  updatedAt: string;
}

export interface DocumentRecord {
  id: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  category: DocumentCategory;
  uploadedAt: string;
  uploadedBy: string;
  isDemo: boolean;
  processingStatus: ProcessingStatus;
  aiProcessed: boolean;
  aiSummary?: string;
  extractionError?: string;
  batchId?: string;
  previewDataUrl?: string; // Stored only for user uploads (capped) or omitted for built-in demo docs
  parsedText?: string; // Spreadsheet or OCR-free text summary
  fields: ExtractedField[];
  documentNumber?: string;
  documentDate?: string;
  partyName?: string;
  poNumber?: string;
  materialDescription?: string;
  quantity?: number;
  unit?: string;
  totalValue?: number;
  currency?: string;
  remarks?: string;
}

export type RelationshipStatus =
  | 'verified_by_user'
  | 'ai_suggested'
  | 'pending_review'
  | 'missing_evidence'
  | 'inconsistent_info'
  | 'dismissed';

export type RelationshipKind =
  | 'invoice_to_grn'
  | 'grn_to_job_work'
  | 'job_work_to_production'
  | 'production_to_quality'
  | 'production_to_delivery'
  | 'quality_to_delivery'
  | 'po_reference'
  | 'semantic_match';

export interface EvidenceRelationship {
  id: string;
  batchId: string;
  sourceDocumentId: string;
  targetDocumentId?: string; // undefined when missing supporting evidence
  kind: RelationshipKind;
  title: string;
  rationale: string;
  origin: 'ai' | 'deterministic' | 'user';
  status: RelationshipStatus;
  quantityDelta?: {
    fromValue: number;
    toValue: number;
    unit: string;
    difference: number;
    note: string;
  };
  dateWarning?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewerNote?: string;
}

export interface ReconciliationFinding {
  id: string;
  batchId: string;
  severity: 'info' | 'warning' | 'alert';
  type:
    | 'quantity_difference'
    | 'date_inconsistency'
    | 'missing_reference'
    | 'duplicate_document_number'
    | 'supplier_mismatch'
    | 'missing_supporting_record';
  title: string;
  description: string;
  sourceDocumentIds: string[];
  metricLabel?: string;
  detectedBy: 'deterministic' | 'ai';
}

export interface QuantityStageMetric {
  stage: string;
  documentId?: string;
  documentNumber?: string;
  quantity: number | null;
  unit: string;
  deltaFromPrevious?: number | null;
  deltaNote?: string;
  status: 'matched' | 'difference' | 'missing' | 'unit_converted';
}

export interface ProductionBatch {
  id: string;
  batchCode: string;
  productName: string;
  productCode: string;
  rawMaterial: string;
  materialGrade: string;
  supplierId: string;
  supplierName: string;
  buyerId?: string;
  buyerName?: string;
  currentStage:
    | 'Raw Material Received'
    | 'Job-Work Processing'
    | 'Production Completed'
    | 'Quality Pending'
    | 'Dispatched'
    | 'Completed';
  startDate: string;
  targetDispatchDate?: string;
  documentIds: string[];
  isDemo: boolean;
  notes?: string;
}

export interface BusinessProfile {
  id: string;
  businessName: string;
  ownerName: string;
  role: string;
  location: string;
  state: string;
  country: string;
  industry: string;
  gstinDemo: string;
  udyamDemo: string;
  contactEmail: string;
  contactPhone: string;
  workspaceName: string;
  isDemoData: boolean;
}

export interface PartyRecord {
  id: string;
  name: string;
  type: 'supplier' | 'buyer' | 'subcontractor';
  location: string;
  category: string;
  gstinDemo: string;
  contactPerson: string;
  email: string;
  phone: string;
  verifiedRecordCount: number;
}

export interface AuditEvent {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  entityType: 'document' | 'field' | 'relationship' | 'batch' | 'report' | 'workspace';
  entityId: string;
  summary: string;
  details?: string;
}

export interface EvidenceReportShareConfig {
  enabled: boolean;
  shareToken: string;
  includeSupplierNames: boolean;
  includeFinancialValues: boolean;
  includeAiNotes: boolean;
  includeUnresolvedDiscrepancies: boolean;
  includeSourceDocNames: boolean;
  expiresAt?: string;
}

export interface EvidenceReport {
  id: string;
  reportNumber: string;
  batchId: string;
  batchCode: string;
  generatedAt: string;
  generatedBy: string;
  aiSummary?: string;
  aiSummaryGeneratedAt?: string;
  aiSummaryModel?: string;
  verificationSummary: {
    verifiedCount: number;
    pendingCount: number;
    missingCount: number;
    discrepancyCount: number;
  };
  shareConfig: EvidenceReportShareConfig;
  isDemo: boolean;
}

export interface WorkspaceState {
  business: BusinessProfile;
  suppliers: PartyRecord[];
  buyers: PartyRecord[];
  documents: DocumentRecord[];
  batches: ProductionBatch[];
  relationships: EvidenceRelationship[];
  findings: ReconciliationFinding[];
  reports: EvidenceReport[];
  auditTrail: AuditEvent[];
  settings: {
    language: LanguageCode;
    defaultIncludeFinancialsInShare: boolean;
    defaultIncludeAiNotesInShare: boolean;
    requireConfirmBeforeVerify: boolean;
  };
}

export interface PublicBuyerReportPayload {
  reportNumber: string;
  generatedAt: string;
  businessName: string;
  location: string;
  industry: string;
  batchCode: string;
  productName: string;
  productCode: string;
  rawMaterial: string;
  materialGrade: string;
  currentStage: string;
  supplierName?: string;
  timeline: Array<{
    stage: string;
    date?: string;
    reference?: string;
    quantityLabel?: string;
    status: 'verified' | 'pending_review' | 'missing';
    note: string;
  }>;
  quantityReconciliation: QuantityStageMetric[];
  missingEvidence: string[];
  unresolvedDiscrepancies: string[];
  aiSummary?: string;
  verificationSummary: {
    verifiedCount: number;
    pendingCount: number;
    missingCount: number;
    discrepancyCount: number;
  };
  shareNotice: string;
  isDemo: boolean;
}

export interface CoFounderMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  category?: string;
  sources?: Array<{ url: string; title?: string }>;
  groundedWithDocs?: string[];
  isDemoFallback?: boolean;
}
