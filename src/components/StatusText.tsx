import {
  CheckCircle2,
  AlertTriangle,
  Clock,
  FileQuestion,
  Sparkles,
  XCircle,
  Archive,
  GitCompare,
  UploadCloud,
} from 'lucide-react';
import type {
  FieldVerificationStatus,
  HumanReviewStatus,
  ProcessingStatus,
  ReconciliationStatus,
  RecordOrigin,
  RelationshipStatus,
} from '../../server/types.ts';

export function RelationshipStatusLabel({ status }: { status: RelationshipStatus }) {
  switch (status) {
    case 'verified_by_user':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Verified by user
        </span>
      );
    case 'ai_suggested':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 whitespace-nowrap">
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          AI suggested
        </span>
      );
    case 'pending_review':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Pending review
        </span>
      );
    case 'missing_evidence':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 whitespace-nowrap">
          <FileQuestion className="h-3.5 w-3.5 shrink-0" />
          Missing evidence
        </span>
      );
    case 'inconsistent_info':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 whitespace-nowrap">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Inconsistent info
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          Dismissed
        </span>
      );
  }
}

export function DocStatusLabel({ status }: { status: ProcessingStatus }) {
  switch (status) {
    case 'verified':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Verified
        </span>
      );
    case 'needs_review':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Needs review
        </span>
      );
    case 'extracted':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 whitespace-nowrap">
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          AI extracted
        </span>
      );
    case 'processing':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Processing
        </span>
      );
    case 'error':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 whitespace-nowrap">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          Error
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Uploaded
        </span>
      );
  }
}

export function FieldStatusLabel({ status }: { status: FieldVerificationStatus }) {
  switch (status) {
    case 'confirmed':
      return <span className="text-xs font-medium text-emerald-700 whitespace-nowrap">Confirmed</span>;
    case 'edited':
      return <span className="text-xs font-medium text-teal-700 whitespace-nowrap">User edited</span>;
    case 'rejected':
      return <span className="text-xs font-medium text-rose-700 whitespace-nowrap">Rejected</span>;
    case 'needs_review':
      return <span className="text-xs font-medium text-amber-700 whitespace-nowrap">Needs review</span>;
    default:
      return <span className="text-xs font-medium text-sky-700 whitespace-nowrap">AI extracted</span>;
  }
}

export function RecordOriginLabel({ origin, isDemo }: { origin?: RecordOrigin; isDemo?: boolean }) {
  const demo = origin === 'demo' || (origin === undefined && Boolean(isDemo));
  if (demo) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-500 whitespace-nowrap">
        <Archive className="h-3 w-3 shrink-0" />
        Demonstration Data
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-teal-700 whitespace-nowrap">
      <UploadCloud className="h-3 w-3 shrink-0" />
      New Upload
    </span>
  );
}

export function ReconciliationStatusLabel({ status }: { status?: ReconciliationStatus }) {
  switch (status) {
    case 'demo_historical':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
          <Archive className="h-3.5 w-3.5 shrink-0" />
          Demo / Historical
        </span>
      );
    case 'completed_no_discrepancies':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 whitespace-nowrap">
          <GitCompare className="h-3.5 w-3.5 shrink-0" />
          Completed – no discrepancies
        </span>
      );
    case 'completed_discrepancies_detected':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 whitespace-nowrap">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Completed – discrepancies detected
        </span>
      );
    case 'awaiting_human_verification':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Awaiting human verification
        </span>
      );
    case 'verified_by_user':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Verified by user
        </span>
      );
    case 'rejected_by_user':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 whitespace-nowrap">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          Rejected by user
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Pending reconciliation
        </span>
      );
  }
}

export function HumanReviewStatusLabel({ status }: { status?: HumanReviewStatus }) {
  switch (status) {
    case 'verified_by_user':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Verified by user
        </span>
      );
    case 'rejected_by_user':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 whitespace-nowrap">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          Rejected by user
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Awaiting human review
        </span>
      );
  }
}
