import { ExternalLink, FileText, Layers, ShieldCheck, Smartphone, Users } from 'lucide-react';

const PITCH_DECK_URL = '/assets/aistudio/LotLink_AI_GHCI27_Round2_Pitch_Deck_NIVERA_AI_LABS_008289d0.pdf';

const MARKET_STATS = [
  {
    value: '15.96M',
    label: 'Manufacturing registrations',
    detail: 'Udyam + UAP, India · 31 Jan 2026',
  },
  {
    value: '21%',
    label: 'Manufacturing sector share',
    detail: 'Of Udyam + UAP registrations · 31 Jan 2026',
  },
  {
    value: '6.23M',
    label: 'Total MSME registrations',
    detail: 'Tamil Nadu, all sectors · 28 Feb 2026',
  },
];

const ARCHITECTURE_LAYERS = [
  {
    layer: '01. User Experience',
    proposed: 'Responsive web app · Tamil / English',
    status: 'Live in this prototype',
  },
  {
    layer: '02. Application Layer',
    proposed: 'Workspace · upload API · controlled buyer share',
    status: 'Live (Express + TypeScript API)',
  },
  {
    layer: '03. GenAI Layer',
    proposed: 'Multimodal extraction · classification · explanations',
    status: 'Live (Google Gemini Interactions API)',
  },
  {
    layer: '04. Validation Layer',
    proposed: 'Schema checks · arithmetic · entity matching rules',
    status: 'Live (deterministic engine)',
  },
  {
    layer: '05. Data & Output',
    proposed: 'PostgreSQL · secure file store · PDF / QR',
    status: 'Prototype uses local JSON store + PDF/QR; PostgreSQL planned next',
  },
];

const ROADMAP_PHASES = [
  {
    phase: 'Phase 1 · Current MVP',
    subtitle: 'Responsive web application',
    window: 'GHCI Round 2 window: 17 Dec 2026 – 3 Jan 2027',
    items: [
      'Business workspace & bilingual EN/TA UI',
      'PDF, image, WhatsApp photo & spreadsheet uploads',
      'Gemini multimodal extraction & uncertainty flags',
      'Evidence links, quantity checks & gap analysis',
      'Human review, audit trail & PDF / QR buyer view',
    ],
  },
  {
    phase: 'Phase 2 · Mobile',
    subtitle: 'Dedicated mobile application',
    window: 'After workflow validation',
    items: [
      'Camera-based shop-floor document capture',
      'Photograph & upload records in a few taps',
      'On-the-go batch lookup',
      'Reminders for missing supporting records',
      'Reuses the same backend APIs & permissions',
    ],
  },
  {
    phase: 'Phase 3 · Expansion',
    subtitle: 'Broader MSME evidence platform',
    window: 'Subject to demand & partnerships',
    items: [
      'Supplier / buyer collaborative workflows',
      'Additional manufacturing sectors',
      'Textile & food-processing templates',
      'Accounting & ERP imports',
      'Multi-business & enterprise controls',
    ],
  },
];

const PILOT_METRICS = [
  { area: 'Time', metric: 'Time to assemble one batch evidence pack' },
  { area: 'Quality', metric: 'Field extraction accuracy after human review' },
  { area: 'Completeness', metric: 'Missing or conflicting evidence detected' },
  { area: 'Usability', metric: 'Task completion by low-digital-literacy users' },
];

const RISK_CONTROLS = [
  { risk: 'Poor scans / handwriting', control: 'Flag for human correction and retain original source record.' },
  { risk: 'False record links', control: 'AI suggests only; explicit human confirmation required.' },
  { risk: 'Quantity differences', control: 'Flag neutrally for explanation; never infer defect or fraud.' },
  { risk: 'Confidential records', control: 'Controlled sharing, consent toggles, and private file exclusion.' },
];

export function BlueprintPanel() {
  return (
    <div className="space-y-6 text-xs">
      {/* Founding Team & Mission */}
      <section className="bg-slate-900 text-white rounded-lg p-6 border-b-4 border-teal-600 flex flex-col md:flex-row md:items-center justify-between gap-5">
        <div className="space-y-2 max-w-2xl">
          <p className="text-[11px] font-medium text-teal-400">
            GHCI 27 · ROUND 2 BLUEPRINT · NIVERA AI LABS
          </p>
          <h2 className="text-xl font-semibold tracking-tight">
            LotLink AI — Your AI Co-Founder for Manufacturing MSMEs.
          </h2>
          <p className="text-slate-300 leading-relaxed">
            From scattered business records to buyer-ready evidence. Built web-first with modular APIs so a dedicated mobile capture app can reuse the same business logic later.
          </p>
          <div className="pt-2 flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5 text-teal-400" />
              <strong className="text-white">A. Rajendra Kumar</strong> — Product strategy & validation
            </span>
            <span className="text-slate-600" aria-hidden="true">|</span>
            <span>
              <strong className="text-white">Nivetha S.</strong> — IT professional, technical planning & implementation
            </span>
          </div>
        </div>
        <a
          href={PITCH_DECK_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-slate-900 bg-white hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <FileText className="h-4 w-4 text-teal-700" />
          Open 13-slide pitch deck
          <ExternalLink className="h-3.5 w-3.5 text-slate-500" />
        </a>
      </section>

      {/* Sourced Market Context (Slide 3) */}
      <section className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
          <h3 className="text-sm font-semibold text-slate-900">Market context (cited from pitch deck)</h3>
          <span className="text-[11px] text-slate-500">
            Sources: Ministry of MSME Annual Report 2025–26; PIB (30 Mar 2026)
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {MARKET_STATS.map((s) => (
            <div key={s.label} className="bg-white border border-slate-200 rounded-lg p-5">
              <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">{s.value}</p>
              <p className="text-xs font-semibold text-slate-800 mt-1">{s.label}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">{s.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 5-Layer Architecture (Slide 8) */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <Layers className="h-4 w-4 text-teal-700" />
          <h3 className="text-sm font-semibold text-slate-900">Proposed architecture vs. current prototype</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-5 font-medium">Layer</th>
                <th className="py-2.5 px-4 font-medium">Pitch deck specification</th>
                <th className="py-2.5 px-5 font-medium">Round 2 web status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ARCHITECTURE_LAYERS.map((row) => (
                <tr key={row.layer}>
                  <td className="py-3 px-5 font-semibold text-slate-900 whitespace-nowrap">{row.layer}</td>
                  <td className="py-3 px-4 text-slate-700">{row.proposed}</td>
                  <td className="py-3 px-5 text-slate-600">{row.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 3-Phase Roadmap (Slide 9) */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Smartphone className="h-4 w-4 text-teal-700" />
          <h3 className="text-sm font-semibold text-slate-900">Product roadmap</h3>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {ROADMAP_PHASES.map((p, idx) => (
            <div key={p.phase} className={`bg-white border rounded-lg p-5 space-y-3 ${idx === 0 ? 'border-teal-600/60' : 'border-slate-200'}`}>
              <div>
                <p className={`text-[11px] font-semibold ${idx === 0 ? 'text-teal-700' : 'text-slate-500'}`}>{p.phase}</p>
                <h4 className="text-sm font-semibold text-slate-900 mt-0.5">{p.subtitle}</h4>
                <p className="text-[11px] text-slate-500 mt-0.5">{p.window}</p>
              </div>
              <ul className="space-y-1.5 text-slate-700 list-disc pl-4 leading-relaxed">
                {p.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {/* Pilot Validation Metrics & Risk Controls (Slide 12) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Pilot metrics to measure (no claimed impact yet)</h3>
          <p className="text-[11px] text-slate-500">
            Per Slide 12 of the pitch deck, outcomes will be documented only after real MSME pilot testing.
          </p>
          <ul className="divide-y divide-slate-100">
            {PILOT_METRICS.map((m) => (
              <li key={m.area} className="py-2.5 flex items-baseline justify-between gap-4">
                <span className="font-semibold text-slate-800">{m.area}</span>
                <span className="text-slate-600 text-right">{m.metric}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-teal-700" />
            <h3 className="text-sm font-semibold text-slate-900">Key risks & built-in controls</h3>
          </div>
          <ul className="divide-y divide-slate-100">
            {RISK_CONTROLS.map((r) => (
              <li key={r.risk} className="py-2.5">
                <span className="font-semibold text-slate-900 block">{r.risk}</span>
                <span className="text-slate-600 mt-0.5 block">{r.control}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
