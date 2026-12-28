import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileQuestion,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import type { PublicBuyerReportPayload } from '../../server/types.ts';
import { api } from '../utils/api.ts';
import { formatDate } from '../utils/reconcileClient.ts';

interface Props {
  token: string;
  onExit: () => void;
}

export function BuyerPublicView({ token, onExit }: Props) {
  const [data, setData] = useState<PublicBuyerReportPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    api
      .getPublicBuyerReport(token)
      .then((res) => setData(res.report))
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load buyer report.'))
      .finally(() => setLoading(false));
  }, [token]);

  return (
    <div className="min-h-screen bg-slate-100 py-8 px-4">
      <div className="max-w-3xl mx-auto space-y-5">
        <div className="flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Return to LotLink AI workspace
          </button>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-800">
            <ShieldCheck className="h-4 w-4" />
            Buyer-facing controlled view
          </span>
        </div>

        {loading ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-xs text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin mx-auto mb-2 text-teal-700" />
            Loading shared evidence report...
          </div>
        ) : error || !data ? (
          <div className="bg-white border border-rose-200 rounded-xl p-10 text-center space-y-2">
            <p className="text-sm font-semibold text-rose-800">Shared report unavailable</p>
            <p className="text-xs text-slate-600">{error || 'This share link is invalid or disabled.'}</p>
          </div>
        ) : (
          <article className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
            <div className="bg-slate-900 text-white px-6 py-6 border-b-4 border-teal-600">
              <p className="text-xs font-medium text-teal-400">
                NIVERA AI LABS · LOTLINK AI · {data.reportNumber}
              </p>
              <h1 className="text-xl font-semibold mt-1">{data.productName}</h1>
              <p className="text-xs text-slate-300 mt-1">
                Batch <span className="font-mono text-white">{data.batchCode}</span> · Supplied by {data.businessName} ({data.location})
              </p>
              {data.isDemo && (
                <p className="text-[11px] text-amber-300 mt-2">
                  Demonstration Data — Synthetic manufacturing evidence pack for GHCI 27 Round 2.
                </p>
              )}
            </div>

            <div className="p-6 space-y-6 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pb-5 border-b border-slate-200">
                <div>
                  <span className="text-slate-500 block">Raw material</span>
                  <span className="font-medium text-slate-900">{data.rawMaterial}</span>
                  <span className="block font-mono text-[11px] text-slate-500">{data.materialGrade}</span>
                  {data.supplierName && (
                    <span className="block text-[11px] text-slate-600 mt-1">
                      Source: {data.supplierName}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block">Current stage</span>
                  <span className="font-medium text-slate-900">{data.currentStage}</span>
                  <span className="block text-[11px] text-slate-500">Generated {formatDate(data.generatedAt)}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Verification summary</span>
                  <span className="font-mono font-semibold text-emerald-700">
                    {data.verificationSummary.verifiedCount} verified
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    {data.verificationSummary.pendingCount} pending · {data.verificationSummary.missingCount} missing
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    {data.verificationSummary.discrepancyCount} discrepancies
                    {typeof data.verificationSummary.duplicateAlertCount === 'number'
                      ? ` · ${data.verificationSummary.duplicateAlertCount} duplicate alerts`
                      : ''}
                    {typeof data.verificationSummary.informationalCount === 'number'
                      ? ` · ${data.verificationSummary.informationalCount} notes`
                      : ''}
                  </span>
                </div>
              </div>

              {data.aiSummary && (
                <section className="pb-5 border-b border-slate-200 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <h2 className="font-semibold text-slate-900">Batch summary</h2>
                    <span className="text-[11px] text-sky-700">AI-assisted narrative</span>
                  </div>
                  <p className="text-slate-700 leading-relaxed whitespace-pre-line">{data.aiSummary}</p>
                </section>
              )}

              <section className="space-y-3 pb-5 border-b border-slate-200">
                <h2 className="font-semibold text-slate-900">Stage & quantity reconciliation</h2>
                <ul className="divide-y divide-slate-100">
                  {data.timeline.map((step) => (
                    <li key={step.stage} className="py-3 flex items-start justify-between gap-4">
                      <div className="flex items-start gap-2.5">
                        {step.status === 'verified' ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
                        ) : step.status === 'missing' ? (
                          <FileQuestion className="h-4 w-4 text-rose-600 mt-0.5 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                        )}
                        <div>
                          <span className="font-semibold text-slate-900">{step.stage}</span>
                          {step.reference && <span className="font-mono text-slate-500 ml-2">{step.reference}</span>}
                          <p className="text-slate-600 mt-0.5">{step.note}</p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {step.quantityLabel || 'Missing'}
                        </span>
                        {step.date && <span className="block text-[11px] text-slate-500">{formatDate(step.date)}</span>}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>

              {data.relationships && data.relationships.length > 0 && (
                <section className="space-y-2.5 pb-5 border-b border-slate-200">
                  <h2 className="font-semibold text-slate-900">
                    Cross-document relationships ({data.relationships.length})
                  </h2>
                  <ul className="divide-y divide-slate-100">
                    {data.relationships.map((rel, idx) => (
                      <li key={`rel-${idx}`} className="py-2 flex items-center justify-between gap-3">
                        <span className="text-slate-800 font-medium">{rel.title}</span>
                        <span
                          className={`text-[11px] font-medium whitespace-nowrap shrink-0 ${
                            rel.status === 'verified_by_user'
                              ? 'text-emerald-700'
                              : rel.status === 'missing_evidence' || rel.status === 'inconsistent_info'
                                ? 'text-amber-700'
                                : 'text-sky-700'
                          }`}
                        >
                          {rel.note}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {(data.missingEvidence.length > 0 || data.unresolvedDiscrepancies.length > 0) && (
                <section className="space-y-2 pb-5 border-b border-slate-200">
                  <h2 className="font-semibold text-slate-900">Open evidence items</h2>
                  <ul className="space-y-1.5 text-slate-700 list-disc pl-4">
                    {data.missingEvidence.map((item, i) => (
                      <li key={`m-${i}`} className="text-rose-800">{item}</li>
                    ))}
                    {data.unresolvedDiscrepancies.map((item, i) => (
                      <li key={`d-${i}`} className="text-amber-800">{item}</li>
                    ))}
                  </ul>
                </section>
              )}

              <p className="text-[11px] text-slate-500 leading-relaxed">{data.shareNotice}</p>
            </div>
          </article>
        )}
      </div>
    </div>
  );
}
