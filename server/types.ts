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

export type RecordOrigin = 'demo' | 'live_upload';

export type ReconciliationStatus =
  | 'demo_historical'
  | 'pending_reconciliation'
  | 'completed_no_discrepancies'
  | 'completed_discrepancies_detected'
  | 'awaiting_human_verification'
  | 'verified_by_user'
  | 'rejected_by_user';

export type HumanReviewStatus = 'pending' | 'verified_by_user' | 'rejected_by_user';

export interface DocumentRecord {
  id: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  category: DocumentCategory;
  uploadedAt: string;
  uploadedBy: string;
  isDemo: boolean;
  recordOrigin?: RecordOrigin;
  uploadSource?: string;
  uploadSessionId?: string;
  reconciliationStatus?: ReconciliationStatus;
  reconciliationRunId?: string;
  reconciliationCompletedAt?: string;
  humanReviewStatus?: HumanReviewStatus;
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
  // Semantic production & dispatch quantity fields (prevent conflating input vs finished output)
  inputQuantity?: number;
  inputUnit?: string;
  finishedOutputQuantity?: number;
  finishedOutputUnit?: string;
  finishedOutputCount?: number;
  finishedOutputCountUnit?: string;
  nominalUnitWeight?: number;
  processBalanceQuantity?: number;
  processBalanceUnit?: string;
  dispatchedCount?: number;
  dispatchedCountUnit?: string;
  quantityMappingNeedsReview?: boolean;
  quantityMappingNote?: string;
  // Semantic Quality Inspection counts and weights (strictly separated; never substitute accepted for presented)
  inspectedCount?: number;
  acceptedCount?: number;
  heldCount?: number;
  qcCountUnit?: string;
  inspectedWeight?: number;
  acceptedWeight?: number;
  heldWeight?: number;
  qcWeightUnit?: string;
  qcWeightIsNominal?: boolean;
  qcDispositionNote?: string;
  // Supplementary evidence attached to an existing reconciliation session
  isSupplementary?: boolean;
  supplementaryNote?: string;
}

export interface ReconciliationRun {
  id: string;
  batchId: string;
  batchCode: string;
  uploadSessionId: string;
  documentIds: string[];
  startedAt: string;
  completedAt: string;
  status: 'completed_no_discrepancies' | 'completed_discrepancies_detected';
  discrepancyCount: number;
  hasDiscrepancies: boolean;
  aiExplanation?: string;
  aiReviewQuestions?: string[];
  aiModel?: string;
  aiStatusNote?: string;
  fingerprint: string;
  triggeredBy: string;
  logicVersion?: string;
  isSuperseded?: boolean;
  supersededByRunId?: string;
  supplementaryDocumentIds?: string[];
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
  scope?: 'demo' | 'live';
  uploadSessionId?: string;
  reconciliationRunId?: string;
  status: RelationshipStatus;
  quantityDelta?: {
    fromValue: number;
    toValue: number;
    unit: string;
    difference: number;
    note: string;
  };
  pieceCountDelta?: {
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
    | 'process_balance'
    | 'piece_count_difference'
    | 'quantity_mapping_review'
    | 'qc_disposition'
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
  scope?: 'demo' | 'live';
  uploadSessionId?: string;
  reconciliationRunId?: string;
}

export interface QuantityStageMetric {
  stage: string;
  documentId?: string;
  documentNumber?: string;
  quantity: number | null;
  unit: string;
  deltaFromPrevious?: number | null;
  deltaNote?: string;
  comparisonLabel?: string;
  status: 'matched' | 'difference' | 'missing' | 'unit_converted' | 'needs_review';
  // Production input vs finished output separation & piece count traceability
  inputQuantity?: number | null;
  inputUnit?: string;
  inputDeltaFromPrevious?: number | null;
  inputDeltaNote?: string;
  inputStatus?: 'matched' | 'difference' | 'missing' | 'unit_converted' | 'needs_review';
  finishedOutputQuantity?: number | null;
  finishedOutputUnit?: string;
  processBalanceQuantity?: number | null;
  processBalanceUnit?: string;
  processBalanceNote?: string;
  nominalUnitWeight?: number | null;
  pieceCount?: number | null;
  pieceCountUnit?: string;
  pieceCountDeltaFromPrevious?: number | null;
  pieceCountDeltaNote?: string;
  mappingNeedsReview?: boolean;
  mappingNote?: string;
  // Quality Inspection breakdown (presented vs accepted vs held; counts & nominal weights strictly separated)
  inspectedCount?: number | null;
  inspectedWeight?: number | null;
  acceptedCount?: number | null;
  acceptedWeight?: number | null;
  heldCount?: number | null;
  heldWeight?: number | null;
  qcCountUnit?: string;
  qcWeightUnit?: string;
  qcWeightIsNominal?: boolean;
  qcDispositionNote?: string;
  // Cross-stage Delivery Challan reconciliation endpoints (kept explicit to avoid QC -> Delivery mislabelling)
  explainedByQcHeld?: boolean;
  qcAcceptedToDeliveryWeightDelta?: number | null;
  qcAcceptedToDeliveryPieceDelta?: number | null;
  qcAcceptedToDeliveryNote?: string;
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

export interface VerificationSummary {
  verifiedCount: number;
  pendingCount: number;
  missingCount: number;
  discrepancyCount: number;
  duplicateAlertCount?: number;
  openActionableCount?: number;
  informationalCount?: number;
  totalFindingsCount?: number;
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
  verificationSummary: VerificationSummary;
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
  reconciliationRuns?: ReconciliationRun[];
  activeUploadSessions?: Record<string, string>;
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
  relationships?: Array<{
    title: string;
    status: RelationshipStatus;
    note: string;
  }>;
  quantityReconciliation: QuantityStageMetric[];
  missingEvidence: string[];
  unresolvedDiscrepancies: string[];
  aiSummary?: string;
  verificationSummary: VerificationSummary;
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
