import { CheckCircle2, AlertTriangle, Clock, FileQuestion, Sparkles, XCircle } from 'lucide-react';
import type { FieldVerificationStatus, ProcessingStatus, RelationshipStatus } from '../../server/types.ts';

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
