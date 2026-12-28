import {
  Archive,
  ArrowRight,
  Clock,
  FilePlus2,
  FileSpreadsheet,
  FolderPlus,
  GitCompare,
  GitCompareArrows,
  Upload,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { LanguageCode, WorkspaceState } from '../../server/types.ts';
import { getCopy } from '../i18n/translations.ts';
import {
  computeClientCompleteness,
  computeClientQuantityChain,
  computeVerificationSummary,
  formatDateTime,
  getDocumentCategoryLabel,
  getSegregationCounts,
  isCompletedDoc,
} from '../utils/reconcileClient.ts';

export type NavKey =
  | 'dashboard'
  | 'cofounder'
  | 'documents'
  | 'reconciliation'
  | 'batches'
  | 'reports'
  | 'workspace'
  | 'settings';

interface Props {
  workspace: WorkspaceState;
  language: LanguageCode;
  geminiConfigured: boolean;
  onNavigate: (view: NavKey, targetId?: string) => void;
}

export function DashboardView({ workspace, language, geminiConfigured, onNavigate }: Props) {
  const t = getCopy(language);

  const totalDocs = workspace.documents.length;
  const processedDocs = workspace.documents.filter(
    (d) => d.aiProcessed || d.processingStatus === 'verified' || d.processingStatus === 'extracted'
  ).length;
  const pendingReviews =
    workspace.documents.filter((d) => d.processingStatus === 'needs_review' || d.processingStatus === 'extracted').length +
    workspace.relationships.filter((r) => r.status === 'ai_suggested' || r.status === 'pending_review').length;
  const activeBatches = workspace.batches.filter((b) => b.currentStage !== 'Completed').length;
  const wsSummary = computeVerificationSummary(workspace.relationships, workspace.findings);
  const evidenceGaps = wsSummary.missingCount;
  const completedReports = workspace.reports.length;
  const segCounts = getSegregationCounts(workspace.documents);

  // Document category breakdown for Recharts BarChart
  const catCounts = new Map<string, number>();
  for (const doc of workspace.documents) {
    const label = getDocumentCategoryLabel(doc.category)
      .replace('Inspection Report', 'QC Report')
      .replace('Goods Receipt Note', 'GRN')
      .replace('Supplier Invoice', 'Supplier Inv')
      .replace('Purchase Invoice', 'Purchase Inv')
      .replace('Production Register', 'Prod. Reg')
      .replace('Delivery Challan', 'Challan')
      .replace('Job-Work Slip', 'Job-Work');
    catCounts.set(label, (catCounts.get(label) ?? 0) + 1);
  }
  const docChartData = Array.from(catCounts.entries()).map(([name, count]) => ({ name, count }));

  // Evidence Intelligence breakdown
  const verifiedLinks = workspace.relationships.filter((r) => r.status === 'verified_by_user').length;
  const suggestedLinks = workspace.relationships.filter(
    (r) => r.status === 'ai_suggested' || r.status === 'pending_review'
  ).length;
  const unresolvedIssues = workspace.relationships.filter(
    (r) => r.status === 'missing_evidence' || r.status === 'inconsistent_info'
  ).length;

  const evidenceChartData = [
    { name: 'Verified by user', value: verifiedLinks, color: '#0d9488' },
    { name: 'AI suggested / pending', value: suggestedLinks, color: '#0369a1' },
    { name: 'Missing / inconsistent', value: unresolvedIssues, color: '#d97706' },
  ].filter((d) => d.value > 0);

  const kpis = [
    { label: t.kpi.totalDocs, value: totalDocs, note: 'Across all batches', action: () => onNavigate('documents') },
    { label: t.kpi.processedDocs, value: processedDocs, note: 'Extracted or verified', action: () => onNavigate('documents') },
    { label: t.kpi.pendingReviews, value: pendingReviews, note: 'Awaiting human review', action: () => onNavigate('reconciliation') },
    { label: t.kpi.activeBatches, value: activeBatches, note: 'In production / QC', action: () => onNavigate('batches') },
    { label: t.kpi.evidenceGaps, value: evidenceGaps, note: 'Missing source docs', action: () => onNavigate('reconciliation') },
    { label: t.kpi.completedReports, value: completedReports, note: 'Buyer-ready packs', action: () => onNavigate('reports') },
  ];

  return (
    <div className="space-y-6">
      {/* Page Title & Quick Context */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-teal-700">
            {workspace.business.businessName} · {workspace.business.location}
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 mt-1 text-balance">
            {t.dashboard.title}
          </h1>
          <p className="text-sm text-slate-600 mt-1 max-w-2xl">
            {t.dashboard.subtitle}
          </p>
        </div>

        {/* Primary Quick Actions */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('documents')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="h-3.5 w-3.5" />
            {t.actions.uploadDocuments}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('batches', 'new')}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <FolderPlus className="h-3.5 w-3.5 text-slate-500" />
            {t.actions.createBatch}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('reconciliation')}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <GitCompareArrows className="h-3.5 w-3.5 text-slate-500" />
            {t.actions.analyseRecords}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <FilePlus2 className="h-3.5 w-3.5 text-slate-500" />
            {t.actions.generateReport}
          </button>
        </div>
      </div>

      {/* Transparent Demonstration Data Notice */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 bg-slate-100 border border-slate-200 rounded-lg text-xs text-slate-700">
        <span>
          {t.demoBanner}
          {!geminiConfigured && ` ${t.demoModeAiNotice}`}
        </span>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('workspace', 'blueprint')}
            className="font-medium text-teal-700 hover:underline whitespace-nowrap"
          >
            View pitch blueprint
          </button>
          <span aria-hidden="true" className="text-slate-300">|</span>
          <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap">
            {geminiConfigured ? 'Gemini Live Ready' : 'Demo Mode'}
          </span>
        </div>
      </div>

      {/* Document Lifecycle Segregation Summary */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-3" aria-label="Document segregation counts">
        <button
          type="button"
          onClick={() => onNavigate('documents')}
          className="text-left bg-white border border-slate-200 hover:border-amber-300 rounded-lg px-4 py-3 flex items-center justify-between gap-3 transition-colors"
        >
          <div className="min-w-0">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800">
              <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0" />
              Pending Reconciliation
            </span>
            <p className="text-[11px] text-slate-500 mt-0.5 truncate">New uploads awaiting reconciliation</p>
          </div>
          <span className="font-mono text-xl font-semibold text-slate-900 tabular-nums shrink-0">{segCounts.pending}</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('reconciliation')}
          className="text-left bg-white border border-slate-200 hover:border-teal-300 rounded-lg px-4 py-3 flex items-center justify-between gap-3 transition-colors"
        >
          <div className="min-w-0">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-800">
              <GitCompare className="h-3.5 w-3.5 text-teal-700 shrink-0" />
              Reconciliation Completed
            </span>
            <p className="text-[11px] text-slate-500 mt-0.5 truncate">Processed · awaiting human sign-off</p>
          </div>
          <span className="font-mono text-xl font-semibold text-slate-900 tabular-nums shrink-0">{segCounts.completed}</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('documents')}
          className="text-left bg-white border border-slate-200 hover:border-slate-300 rounded-lg px-4 py-3 flex items-center justify-between gap-3 transition-colors"
        >
          <div className="min-w-0">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <Archive className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              Demo &amp; Historical
            </span>
            <p className="text-[11px] text-slate-500 mt-0.5 truncate">Isolated demonstration dataset</p>
          </div>
          <span className="font-mono text-xl font-semibold text-slate-900 tabular-nums shrink-0">{segCounts.demo}</span>
        </button>
      </section>

      {/* Five-Step Evidence Journey (Pitch Deck Slide 5) */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Five-step journey: paper records to buyer-ready evidence pack
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any step to open that stage. All AI-suggested matches require human review.
            </p>
          </div>
          <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap">
            DOC → LOT → BUYER
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {[
            {
              step: '01',
              title: 'Capture',
              desc: 'PDFs, scans, WhatsApp photos, spreadsheets',
              metric: `${totalDocs} uploaded`,
              nav: 'documents' as NavKey,
            },
            {
              step: '02',
              title: 'Understand',
              desc: 'Gemini classification & field extraction',
              metric: `${processedDocs} processed`,
              nav: 'documents' as NavKey,
            },
            {
              step: '03',
              title: 'Connect',
              desc: 'Candidate links & deterministic checks',
              metric: `${workspace.relationships.length} links`,
              nav: 'reconciliation' as NavKey,
            },
            {
              step: '04',
              title: 'Review',
              desc: 'Owner checks uncertain fields & deltas',
              metric: `${verifiedLinks} verified · ${pendingReviews} pending`,
              nav: 'reconciliation' as NavKey,
            },
            {
              step: '05',
              title: 'Share',
              desc: 'Controlled PDF & QR buyer view',
              metric: `${completedReports} ready`,
              nav: 'reports' as NavKey,
            },
          ].map((item, idx) => (
            <button
              key={item.step}
              type="button"
              onClick={() => onNavigate(item.nav)}
              className="text-left p-3.5 rounded-lg border border-slate-200 bg-slate-50/60 hover:border-teal-600/60 hover:bg-teal-50/30 transition-colors flex flex-col justify-between gap-2"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-semibold text-teal-700">{item.step}. {item.title}</span>
                  {idx < 4 && <ArrowRight className="h-3.5 w-3.5 text-slate-400 shrink-0 hidden lg:block" />}
                </div>
                <p className="text-[11px] text-slate-600 mt-1 leading-snug">{item.desc}</p>
              </div>
              <span className="font-mono text-[11px] font-medium text-slate-900 tabular-nums pt-1 border-t border-slate-200/80">
                {item.metric}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* 6 KPI Summary Grid (Single-level elevation, tabular numerals) */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        {kpis.map((item) => (
          <button
            key={item.label}
            type="button"
            onClick={item.action}
            className="text-left bg-white border border-slate-200 rounded-lg p-4 hover:border-teal-600/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
          >
            <p className="text-xs font-medium text-slate-500 truncate">{item.label}</p>
            <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums mt-2">
              {item.value}
            </p>
            <p className="text-[11px] text-slate-500 mt-1 truncate">{item.note}</p>
          </button>
        ))}
      </div>

      {/* Charts Row: Document Overview & Evidence Intelligence Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Document Overview */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">{t.dashboard.docOverview}</h2>
              <p className="text-xs text-slate-500 mt-0.5">Uploaded records grouped by manufacturing document type</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('documents')}
              className="text-xs font-medium text-teal-700 hover:text-teal-800 inline-flex items-center gap-1 whitespace-nowrap"
            >
              Open library
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="h-[240px] w-full mt-auto">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={docChartData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis
                  dataKey="name"
                  tick={{ fontSize: 11, fill: '#475569' }}
                  axisLine={{ stroke: '#cbd5e1' }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: '#475569' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  cursor={{ fill: '#f1f5f9' }}
                  contentStyle={{
                    borderRadius: '8px',
                    border: '1px solid #e2e8f0',
                    fontSize: '12px',
                    color: '#0f172a',
                  }}
                />
                <Bar dataKey="count" fill="#0f1b2d" radius={[4, 4, 0, 0]} maxBarSize={44} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Evidence Intelligence Overview */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">{t.dashboard.evidenceOverview}</h2>
              <p className="text-xs text-slate-500 mt-0.5">Human verification state across linked documents</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reconciliation')}
              className="text-xs font-medium text-teal-700 hover:text-teal-800 inline-flex items-center gap-1 whitespace-nowrap"
            >
              Review
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center flex-1">
            <div className="h-[190px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={evidenceChartData}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={52}
                    outerRadius={78}
                    paddingAngle={2}
                  >
                    {evidenceChartData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      borderRadius: '8px',
                      border: '1px solid #e2e8f0',
                      fontSize: '12px',
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-slate-600">Verified by user</span>
                <span className="font-mono font-semibold text-teal-700 tabular-nums">{verifiedLinks}</span>
              </div>
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-slate-600">AI suggested / pending</span>
                <span className="font-mono font-semibold text-sky-700 tabular-nums">{suggestedLinks}</span>
              </div>
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-slate-600">Missing / inconsistent</span>
                <span className="font-mono font-semibold text-amber-700 tabular-nums">{unresolvedIssues}</span>
              </div>
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-slate-600">Unresolved discrepancies</span>
                <span className="font-mono font-semibold text-amber-700 tabular-nums">{wsSummary.discrepancyCount}</span>
              </div>
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-slate-600">Duplicate-reference alerts</span>
                <span className="font-mono font-semibold text-amber-800 tabular-nums">{wsSummary.duplicateAlertCount}</span>
              </div>
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-slate-600">Informational notes</span>
                <span className="font-mono font-semibold text-sky-700 tabular-nums">{wsSummary.informationalCount}</span>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed pt-1">
                AI suggestions never turn verified automatically. Human confirmation is always required.
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* Bottom Row: Recent Batches Table & Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Recent Batches */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">{t.dashboard.recentBatches}</h2>
              <p className="text-xs text-slate-500 mt-0.5">Batch traceability and supporting document completeness</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('batches')}
              className="text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap"
            >
              View all
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-5 font-medium">Batch</th>
                  <th className="py-2.5 px-4 font-medium">Product / Material</th>
                  <th className="py-2.5 px-4 font-medium">Stage</th>
                  <th className="py-2.5 px-5 font-medium text-right">Completeness</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {workspace.batches.map((batch) => {
                  const comp = computeClientCompleteness(batch, workspace);
                  return (
                    <tr
                      key={batch.id}
                      onClick={() => onNavigate('batches', batch.id)}
                      className="hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <td className="py-3.5 px-5 align-top">
                        <span className="font-mono font-semibold text-slate-900 block tabular-nums">
                          {batch.batchCode}
                        </span>
                        <span className="text-[11px] text-slate-500">{batch.supplierName}</span>
                      </td>
                      <td className="py-3.5 px-4 align-top">
                        <span className="font-medium text-slate-900 block">{batch.productName}</span>
                        <span className="text-[11px] text-slate-500">{batch.rawMaterial}</span>
                      </td>
                      <td className="py-3.5 px-4 align-top">
                        <span className={batch.currentStage === 'Quality Pending' ? 'text-amber-700 font-medium' : batch.currentStage === 'Completed' ? 'text-emerald-700 font-medium' : 'text-slate-700'}>
                          {batch.currentStage}
                        </span>
                      </td>
                      <td className="py-3.5 px-5 align-top text-right">
                        <div className="inline-flex flex-col items-end gap-1 min-w-[100px]">
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">
                            {comp.presentStages}/{comp.totalStages} stages · {comp.percentage}%
                          </span>
                          <div className="w-24 h-1.5 bg-slate-200 rounded-full overflow-hidden">
                            <div
                              className={comp.percentage >= 80 ? 'h-full bg-teal-600' : 'h-full bg-amber-500'}
                              style={{ width: `${comp.percentage}%` }}
                            />
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {/* Visual Spotlight Footer with generated precision component photo */}
          <div className="border-t border-slate-200 px-5 py-3.5 bg-slate-50/70 flex items-center gap-4">
            <img
              src="/src/assets/images/sample_precision_component_1797932962351.jpg"
              alt="SS-304 machined precision drive shaft assembly"
              referrerPolicy="no-referrer"
              className="w-16 h-12 rounded object-cover border border-slate-200 shrink-0"
            />
            <div className="min-w-0 flex-1">
              {(() => {
                const featBatch = workspace.batches.find((b) => b.id === 'batch-014');
                const liveCompleted = featBatch
                  ? workspace.documents.filter(
                      (d) =>
                        isCompletedDoc(d) &&
                        (featBatch.documentIds.includes(d.id) || d.batchId === featBatch.id)
                    )
                  : [];
                if (featBatch && liveCompleted.length > 0) {
                  const lc = computeClientQuantityChain(featBatch, liveCompleted, 'live');
                  const qc = lc.find((s) => s.stage === 'Quality Inspection');
                  const prod = lc.find((s) => s.stage === 'Production Register');
                  const dc = lc.find((s) => s.stage === 'Delivery Challan');
                  const qcPart =
                    qc && qc.status !== 'missing'
                      ? `QC: ${qc.inspectedCount ?? '—'} pres / ${qc.acceptedCount ?? '—'} acc / ${qc.heldCount ?? 0} held`
                      : 'QC pending';
                  const dcPart =
                    dc && dc.status !== 'missing'
                      ? `${dc.quantity ?? '—'} ${dc.unit} dispatched (${dc.pieceCount ?? '—'} pcs${dc.explainedByQcHeld ? ', diff explained by QC held' : ''})`
                      : 'dispatch pending';
                  return (
                    <>
                      <p className="text-xs font-medium text-slate-900 truncate">
                        Live Reconciled: {featBatch.batchCode} ({featBatch.productName})
                      </p>
                      <p className="text-[11px] text-slate-600 mt-0.5">
                        {prod?.finishedOutputQuantity ?? '—'} {prod?.finishedOutputUnit || 'kg'} output ({prod?.pieceCount ?? '—'} pcs) → {qcPart} → {dcPart}.
                      </p>
                    </>
                  );
                }
                return (
                  <>
                    <p className="text-xs font-medium text-slate-900 truncate">
                      Featured Demo Scenario: LOT-2026-014 (SS-304 Drive Shaft)
                    </p>
                    <p className="text-[11px] text-slate-600 mt-0.5">
                      Demo baseline: 100 kg received → 95 kg issued / input → 90 kg finished (180 pcs) → 88 kg dispatched (176 pcs), plus missing QC report.
                    </p>
                  </>
                );
              })()}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reconciliation', 'batch-014')}
              className="text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap shrink-0 inline-flex items-center gap-1"
            >
              Inspect
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </section>

        {/* Recent Activity */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">{t.dashboard.recentActivity}</h2>
              <p className="text-xs text-slate-500 mt-0.5">Uploads, extractions, and human confirmations</p>
            </div>
            <FileSpreadsheet className="h-4 w-4 text-slate-400" />
          </div>
          <ul className="divide-y divide-slate-100">
            {workspace.auditTrail.slice(0, 6).map((evt) => (
              <li key={evt.id} className="px-5 py-3 text-xs">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-medium text-slate-900">{evt.action}</span>
                  <span className="font-mono text-[11px] text-slate-400 whitespace-nowrap tabular-nums">
                    {formatDateTime(evt.timestamp)}
                  </span>
                </div>
                <p className="text-slate-600 mt-0.5 leading-relaxed">{evt.summary}</p>
                <p className="text-[11px] text-slate-400 mt-1">{evt.actor}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* Three Solution Pillars (Pitch Deck Slide 4) */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {[
          {
            title: '01. Business Guidance',
            desc: 'Conversational support in English and Tamil for cost planning, business models, and scheme discovery with source links.',
            cta: 'Open AI Co-Founder',
            nav: 'cofounder' as NavKey,
          },
          {
            title: '02. Evidence Intelligence',
            desc: 'Extract structured records, connect candidate links across documents, surface quantity differences, and flag missing evidence.',
            cta: 'Open Reconciliation',
            nav: 'reconciliation' as NavKey,
          },
          {
            title: '03. Daily Operations',
            desc: 'Unit economics calculations, supplier message drafts, batch traceability timelines, and buyer-ready PDF/QR packs.',
            cta: 'Open Evidence Reports',
            nav: 'reports' as NavKey,
          },
        ].map((p) => (
          <div key={p.title} className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">{p.title}</h3>
              <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">{p.desc}</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate(p.nav)}
              className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 w-fit"
            >
              {p.cta}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}
