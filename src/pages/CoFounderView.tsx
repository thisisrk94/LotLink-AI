import { useState } from 'react';
import {
  Calculator,
  ExternalLink,
  Globe,
  Loader2,
  Send,
  Sparkles,
} from 'lucide-react';
import type { CoFounderMessage, LanguageCode, WorkspaceState } from '../../server/types.ts';
import { api, ApiError } from '../utils/api.ts';
import { formatInr } from '../utils/reconcileClient.ts';

interface Props {
  workspace: WorkspaceState;
  language: LanguageCode;
  geminiConfigured: boolean;
}

const CATEGORIES = [
  {
    id: 'Ask My Records',
    label: 'Ask My Records',
    prompts: [
      'Summarize the quantity differences in LOT-2026-014.',
      'Which records are still missing before sharing with Southern Automotive?',
      'LOT-2026-014 தொகுதியில் என்ன ஆவணங்கள் விடுபட்டுள்ளன?',
    ],
  },
  {
    id: 'Cost & Pricing',
    label: 'Cost & Pricing',
    prompts: [
      'Help me calculate unit price for 180 SS-304 shafts with 18% margin.',
      'How should I factor subcontract job-work cost into my quote?',
    ],
  },
  {
    id: 'Operations',
    label: 'Operations & Drafting',
    prompts: [
      'Draft a polite supplier email asking Kaveri Metal Strips for Mill Test Certificate MTC-KMS-882.',
      'Draft a short WhatsApp update to Sri Murugan Turning Works about confirming the 5 kg balance bar stock.',
    ],
  },
  {
    id: 'Compliance & Schemes',
    label: 'Compliance & Schemes',
    prompts: [
      'What general GST job-work documentation checklist should a Tamil Nadu CNC unit maintain?',
      'What official portals should MSMEs in Tamil Nadu check for manufacturing subsidies?',
    ],
  },
  {
    id: 'Business Planning',
    label: 'Business Planning',
    prompts: [
      'How can a small Coimbatore CNC shop prepare for Tier-1 automotive buyer audits?',
      'Outline a practical 90-day plan to reduce document gaps across batches.',
    ],
  },
];

export function CoFounderView({ workspace, language, geminiConfigured }: Props) {
  const [category, setCategory] = useState(CATEGORIES[0].id);
  const [includeDocs, setIncludeDocs] = useState(true);
  const [enableWebSearch, setEnableWebSearch] = useState(false);
  const [chatLang, setChatLang] = useState<LanguageCode>(language);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [messages, setMessages] = useState<CoFounderMessage[]>([
    {
      id: 'welcome-1',
      role: 'assistant',
      timestamp: new Date().toISOString(),
      category: 'Ask My Records',
      content:
        language === 'ta'
          ? 'வணக்கம்! நான் LotLink AI இணை நிறுவுனர். உங்கள் உற்பத்தி ஆவணங்கள், செலவு கணக்கீடு, சப்ளையர் கடிதங்கள் மற்றும் பொதுவான இணக்கச் சரிபார்ப்புப் பட்டியல்கள் பற்றி ஆங்கிலத்திலோ தமிழிலோ கேளுங்கள். நான் எப்போதும் சரிபார்க்கப்பட்ட பதிவுகளையும் நிலுவை மதிப்பாய்வுகளையும் தெளிவாகப் பிரித்துக் காட்டுவேன்.'
          : 'Welcome! I am your AI Co-Founder for manufacturing MSMEs. Ask questions in English or Tamil about your uploaded batch records, cost breakdowns, supplier messages, or compliance checklists. When workspace context is enabled, I will cite exact document numbers and distinguish verified records from pending reviews.',
    },
  ]);

  // Deterministic Unit Economics Calculator state
  const [matCost, setMatCost] = useState('28500');
  const [jobWorkCost, setJobWorkCost] = useState('9200');
  const [overheadCost, setOverheadCost] = useState('6500');
  const [outputUnits, setOutputUnits] = useState('180');
  const [marginPct, setMarginPct] = useState('18');

  const nMat = Number(matCost) || 0;
  const nJob = Number(jobWorkCost) || 0;
  const nOvh = Number(overheadCost) || 0;
  const nUnits = Math.max(1, Number(outputUnits) || 1);
  const nMargin = Math.min(80, Math.max(0, Number(marginPct) || 0));
  const totalBatchCost = nMat + nJob + nOvh;
  const unitCost = totalBatchCost / nUnits;
  const suggestedUnitPrice = unitCost / (1 - nMargin / 100);
  const estBatchRevenue = suggestedUnitPrice * nUnits;

  const activeCategory = CATEGORIES.find((c) => c.id === category) || CATEGORIES[0];

  const handleSend = async (promptOverride?: string) => {
    const text = (promptOverride ?? input).trim();
    if (!text || sending) return;
    setErrorMsg(null);
    const userMsg: CoFounderMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      category,
      timestamp: new Date().toISOString(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setSending(true);

    try {
      const res = await api.askCoFounder({
        message: text,
        history: messages.map((m) => ({ role: m.role, content: m.content })),
        language: chatLang,
        category,
        includeWorkspaceContext: includeDocs,
        enableWebSearch,
      });
      setMessages([
        ...nextHistory,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: res.reply,
          category,
          sources: res.sources,
          groundedWithDocs: res.groundedWithDocs,
          timestamp: res.timestamp,
        },
      ]);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Unable to reach AI Co-Founder right now.';
      setErrorMsg(msg);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-teal-700">Bilingual Manufacturing Business Intelligence</p>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 mt-1">
            AI Co-Founder
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Contextual guidance grounded in your business records, Tamil Nadu MSME workflows, and optional verified web sources.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg shrink-0">
          <button
            type="button"
            onClick={() => setChatLang('en')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
              chatLang === 'en' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            English
          </button>
          <button
            type="button"
            onClick={() => setChatLang('ta')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
              chatLang === 'ta' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            தமிழ் (Tamil)
          </button>
        </div>
      </div>

      {!geminiConfigured && (
        <div className="px-4 py-2.5 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-900">
          Live Gemini responses require server key configuration. The deterministic Unit Economics calculator on the right works offline anytime.
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Main Conversation Workspace */}
        <section className="xl:col-span-8 bg-white border border-slate-200 rounded-lg flex flex-col overflow-hidden min-h-[600px]">
          {/* Topic Tabs & Grounding Controls */}
          <div className="p-4 border-b border-slate-200 space-y-3 bg-slate-50/70">
            <div className="flex flex-wrap gap-1.5">
              {CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategory(c.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    category === c.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeDocs}
                  onChange={(e) => setIncludeDocs(e.target.checked)}
                  className="accent-teal-700"
                />
                <span>Include workspace records ({workspace.documents.length} docs)</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableWebSearch}
                  onChange={(e) => setEnableWebSearch(e.target.checked)}
                  className="accent-teal-700"
                />
                <Globe className="h-3.5 w-3.5 text-slate-500" />
                <span>Ground compliance queries with web sources</span>
              </label>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 p-5 space-y-4 overflow-y-auto max-h-[420px]">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-lg px-4 py-3 text-xs leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-50 border border-slate-200 text-slate-800'
                  }`}
                >
                  {msg.role === 'assistant' && (
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-teal-700 mb-1.5">
                      <Sparkles className="h-3 w-3" />
                      <span>LotLink AI Co-Founder</span>
                      {msg.category && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-500">{msg.category}</span>
                        </>
                      )}
                    </div>
                  )}
                  <div className="whitespace-pre-wrap">{msg.content}</div>
                  {msg.sources && msg.sources.length > 0 && (
                    <div className="mt-3 pt-2.5 border-t border-slate-200 space-y-1">
                      <p className="text-[11px] font-medium text-slate-500">Web sources cited</p>
                      <ul className="space-y-1">
                        {msg.sources.map((src) => (
                          <li key={src.url}>
                            <a
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] text-teal-700 hover:underline break-all"
                            >
                              <ExternalLink className="h-3 w-3 shrink-0" />
                              {src.title || src.url}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            ))}
            {sending && (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-700" />
                Drafting response with Gemini...
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="mx-5 mb-2 px-3.5 py-2.5 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-800">
              {errorMsg}
            </div>
          )}

          {/* Suggested Prompts + Input */}
          <div className="p-4 border-t border-slate-200 space-y-3 bg-white">
            <div className="flex flex-wrap gap-1.5">
              {activeCategory.prompts.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => void handleSend(p)}
                  className="text-left text-[11px] px-2.5 py-1.5 bg-slate-100 hover:bg-teal-50 text-slate-700 hover:text-teal-800 rounded-md transition-colors"
                >
                  {p}
                </button>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  chatLang === 'ta'
                    ? 'உங்கள் வணிக கேள்வியை இங்கே தட்டச்சு செய்யுங்கள்...'
                    : 'Ask about your batches, pricing, supplier drafts, or compliance...'
                }
                className="flex-1 px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
              >
                <Send className="h-3.5 w-3.5" />
                Send
              </button>
            </form>
          </div>
        </section>

        {/* Right: Deterministic Unit Economics Calculator */}
        <aside className="xl:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Calculator className="h-4 w-4 text-teal-700" />
            <h2 className="text-sm font-semibold text-slate-900">Cost & pricing calculator</h2>
          </div>
          <p className="text-xs text-slate-500">
            Deterministic arithmetic for quick quotation planning — zero AI guessing.
          </p>

          <div className="space-y-3 text-xs">
            <div>
              <label className="block text-slate-600 mb-1">Raw material cost (INR)</label>
              <input
                type="number"
                min="0"
                value={matCost}
                onChange={(e) => setMatCost(e.target.value)}
                className="w-full px-3 py-2 font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Job-work / machining cost (INR)</label>
              <input
                type="number"
                min="0"
                value={jobWorkCost}
                onChange={(e) => setJobWorkCost(e.target.value)}
                className="w-full px-3 py-2 font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Power, packing & overheads (INR)</label>
              <input
                type="number"
                min="0"
                value={overheadCost}
                onChange={(e) => setOverheadCost(e.target.value)}
                className="w-full px-3 py-2 font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 mb-1">Finished units (pcs)</label>
                <input
                  type="number"
                  min="1"
                  value={outputUnits}
                  onChange={(e) => setOutputUnits(e.target.value)}
                  className="w-full px-3 py-2 font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Target margin (%)</label>
                <input
                  type="number"
                  min="0"
                  max="80"
                  value={marginPct}
                  onChange={(e) => setMarginPct(e.target.value)}
                  className="w-full px-3 py-2 font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
                />
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-600">Total batch cost</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                {formatInr(totalBatchCost)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-600">Cost per unit</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                {formatInr(unitCost)}
              </span>
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-slate-100">
              <span className="font-medium text-teal-800">Suggested quote / unit</span>
              <span className="font-mono text-base font-semibold text-teal-700 tabular-nums">
                {formatInr(suggestedUnitPrice)}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>Est. batch revenue ({nUnits} pcs)</span>
              <span className="font-mono tabular-nums">{formatInr(estBatchRevenue)}</span>
            </div>
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            Excludes applicable GST and freight charges. Confirm tax treatment with your accountant before issuing final quotes.
          </p>
        </aside>
      </div>
    </div>
  );
}
