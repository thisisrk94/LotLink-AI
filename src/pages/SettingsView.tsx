import { useState } from 'react';
import { Globe, RotateCcw, ShieldCheck } from 'lucide-react';
import type { LanguageCode, WorkspaceState } from '../../server/types.ts';
import { FUTURE_LANGUAGES, SUPPORTED_LANGUAGES } from '../i18n/translations.ts';
import { api } from '../utils/api.ts';

interface Props {
  workspace: WorkspaceState;
  language: LanguageCode;
  geminiConfigured: boolean;
  onLanguageChange: (lang: LanguageCode) => void;
  onWorkspaceChange: (ws: WorkspaceState) => void;
}

export function SettingsView({ workspace, language, geminiConfigured, onLanguageChange, onWorkspaceChange }: Props) {
  const [resetting, setResetting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const handleToggleSetting = async (key: keyof WorkspaceState['settings'], value: boolean) => {
    const res = await api.updateSettings({ [key]: value });
    onWorkspaceChange(res.workspace);
    setMsg('Workspace preferences saved.');
  };

  const handleResetDemo = async () => {
    setResetting(true);
    setMsg(null);
    try {
      const res = await api.resetWorkspace();
      onWorkspaceChange(res.workspace);
      setMsg('Workspace reset to the default Apex Precision Components demonstration dataset.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <p className="text-xs font-medium text-teal-700">Language, Privacy & Responsible AI Controls</p>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 mt-1">
          Settings
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Configure interface language, default buyer-sharing privacy, and demonstration data controls.
        </p>
      </div>

      {msg && (
        <div className="px-4 py-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">
          {msg}
        </div>
      )}

      {/* Language Selector */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-teal-700" />
          <h2 className="text-sm font-semibold text-slate-900">Interface language</h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {SUPPORTED_LANGUAGES.map((lang) => (
            <button
              key={lang.code}
              type="button"
              onClick={() => onLanguageChange(lang.code)}
              className={`text-left p-3.5 rounded-lg border transition-colors ${
                language === lang.code
                  ? 'border-teal-600 bg-teal-50/70'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <p className="text-sm font-semibold text-slate-900">{lang.nativeLabel}</p>
              <p className="text-xs text-slate-500 mt-0.5">{lang.label}</p>
            </button>
          ))}
        </div>
        <p className="text-xs text-slate-500">
          Structured localization ready for future Indian languages: {FUTURE_LANGUAGES.join(' · ')}
        </p>
      </section>

      {/* Buyer Sharing Defaults */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
        <h2 className="text-sm font-semibold text-slate-900">Buyer sharing & verification defaults</h2>
        <label className="flex items-center justify-between py-2 border-b border-slate-100 cursor-pointer">
          <div>
            <span className="font-medium text-slate-900 block">Include invoice totals in new buyer links</span>
            <span className="text-slate-500">Recommended off to protect supplier pricing privacy.</span>
          </div>
          <input
            type="checkbox"
            checked={workspace.settings.defaultIncludeFinancialsInShare}
            onChange={(e) => handleToggleSetting('defaultIncludeFinancialsInShare', e.target.checked)}
            className="h-4 w-4 accent-teal-700"
          />
        </label>
        <label className="flex items-center justify-between py-2 border-b border-slate-100 cursor-pointer">
          <div>
            <span className="font-medium text-slate-900 block">Include AI-assisted summary in new buyer links</span>
            <span className="text-slate-500">Always labelled as AI-generated alongside verified facts.</span>
          </div>
          <input
            type="checkbox"
            checked={workspace.settings.defaultIncludeAiNotesInShare}
            onChange={(e) => handleToggleSetting('defaultIncludeAiNotesInShare', e.target.checked)}
            className="h-4 w-4 accent-teal-700"
          />
        </label>
        <label className="flex items-center justify-between py-2 cursor-pointer">
          <div>
            <span className="font-medium text-slate-900 block">Require explicit human confirmation</span>
            <span className="text-slate-500">AI-suggested relationships can never auto-verify.</span>
          </div>
          <input
            type="checkbox"
            checked={workspace.settings.requireConfirmBeforeVerify}
            onChange={(e) => handleToggleSetting('requireConfirmBeforeVerify', e.target.checked)}
            className="h-4 w-4 accent-teal-700"
          />
        </label>
      </section>

      {/* AI Connection & Responsible AI Safeguards (Read-only, zero API key UI) */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-teal-700" />
          <h2 className="text-sm font-semibold text-slate-900">Responsible AI & service readiness</h2>
        </div>
        <p className="text-slate-700">
          Server-side Gemini status:{' '}
          <strong className={geminiConfigured ? 'text-emerald-700' : 'text-amber-700'}>
            {geminiConfigured ? 'Configured and ready (managed securely on server)' : 'Not configured — running in demo mode'}
          </strong>
        </p>
        <ul className="space-y-1.5 text-slate-600 list-disc pl-4">
          <li>API credentials remain strictly server-side and are never sent to the browser.</li>
          <li>Every extracted value retains its original source document ID and snippet.</li>
          <li>Quantity differences are flagged neutrally without assuming defect, wastage, or fraud.</li>
          <li>Buyer-facing QR links exclude raw internal documents unless explicitly shared.</li>
        </ul>
      </section>

      {/* Demo Data Reset */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="text-xs">
          <h2 className="text-sm font-semibold text-slate-900">Demonstration dataset</h2>
          <p className="text-slate-600 mt-0.5">
            Restore the initial Apex Precision Components (Coimbatore, Tamil Nadu) GHCI 27 Round 2 demo scenario.
          </p>
        </div>
        <button
          type="button"
          onClick={handleResetDemo}
          disabled={resetting}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-lg whitespace-nowrap shrink-0 disabled:opacity-60"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {resetting ? 'Resetting...' : 'Reset demo data'}
        </button>
      </section>
    </div>
  );
}
