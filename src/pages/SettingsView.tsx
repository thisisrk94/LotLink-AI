import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  Globe,
  HardDrive,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import type { LanguageCode, WorkspaceState } from '../../server/types.ts';
import { FUTURE_LANGUAGES, SUPPORTED_LANGUAGES } from '../i18n/translations.ts';
import { api } from '../utils/api.ts';
import { formatBytes, formatDateTime } from '../utils/reconcileClient.ts';
import {
  clearLocalDb,
  DB_NAME,
  exportCompleteBackup,
  getStorageUsageReport,
  importBackupNonDestructive,
  validateBackupPayload,
  type StorageIndicatorStatus,
  type StorageUsageReport,
} from '../storage/localDb.ts';

interface Props {
  workspace: WorkspaceState;
  language: LanguageCode;
  geminiConfigured: boolean;
  storageStatus?: StorageIndicatorStatus;
  storageError?: string | null;
  lastSavedAt?: string | null;
  onLanguageChange: (lang: LanguageCode) => void;
  onWorkspaceChange: (ws: WorkspaceState) => void;
}

export function SettingsView({
  workspace,
  language,
  geminiConfigured,
  storageStatus = 'saved',
  storageError,
  lastSavedAt,
  onLanguageChange,
  onWorkspaceChange,
}: Props) {
  const [resetting, setResetting] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [usage, setUsage] = useState<StorageUsageReport | null>(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [clearConfirmText, setClearConfirmText] = useState('');
  const [clearing, setClearing] = useState(false);
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  const refreshUsage = useCallback(async () => {
    try {
      const report = await getStorageUsageReport();
      setUsage(report);
    } catch {
      setUsage(null);
    }
  }, []);

  useEffect(() => {
    void refreshUsage();
  }, [refreshUsage, lastSavedAt, workspace.documents.length]);

  const handleToggleSetting = async (key: keyof WorkspaceState['settings'], value: boolean) => {
    const localUpdated: WorkspaceState = {
      ...workspace,
      settings: { ...workspace.settings, [key]: value },
    };
    onWorkspaceChange(localUpdated);
    try {
      const res = await api.updateSettings({ [key]: value });
      onWorkspaceChange(res.workspace);
      setMsg({ type: 'success', text: 'Workspace preferences saved locally and synced.' });
    } catch {
      setMsg({ type: 'info', text: 'Preferences saved locally in browser storage.' });
    }
  };

  const handleExportBackup = async () => {
    setExporting(true);
    setMsg(null);
    try {
      const backup = await exportCompleteBackup();
      const json = JSON.stringify(backup, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lotlink-ai-backup-v${backup.version}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setMsg({
        type: 'success',
        text: `Exported backup with ${backup.workspace.documents.length} documents, ${backup.documentFiles.length} attached binary files, and ${backup.workspace.auditTrail.length} audit events.`,
      });
    } catch (err) {
      setMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to export local backup.',
      });
    } finally {
      setExporting(false);
    }
  };

  const handleImportBackup = async (file: File | undefined) => {
    if (!file) return;
    setImporting(true);
    setMsg(null);
    try {
      const rawText = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new Error('Selected file is not valid JSON or is corrupted.');
      }
      const check = validateBackupPayload(parsed);
      if (!check.valid || !check.backup) {
        throw new Error(check.error || 'Backup validation failed.');
      }

      const result = await importBackupNonDestructive(check.backup, workspace);
      onWorkspaceChange(result.workspace);
      try {
        await api.restoreWorkspace(result.workspace);
      } catch {
        // Local IndexedDB import succeeded even if server sync is unreachable
      }
      await refreshUsage();
      setMsg({
        type: 'success',
        text: `Backup imported safely: ${result.addedDocuments} new document${result.addedDocuments === 1 ? '' : 's'} added, ${result.restoredFiles} binary file${result.restoredFiles === 1 ? '' : 's'} restored, ${result.skippedDuplicates} existing record${result.skippedDuplicates === 1 ? '' : 's'} preserved without overwriting.`,
      });
    } catch (err) {
      setMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to import backup file.',
      });
    } finally {
      setImporting(false);
      if (backupInputRef.current) backupInputRef.current.value = '';
    }
  };

  const handleClearLocalData = async () => {
    if (clearConfirmText.trim().toUpperCase() !== 'CLEAR') return;
    setClearing(true);
    setMsg(null);
    try {
      await clearLocalDb();
      setShowClearConfirm(false);
      setClearConfirmText('');
      await refreshUsage();
      setMsg({
        type: 'info',
        text: 'Cleared browser-local IndexedDB storage (LotLinkAI_LocalDB). Reload to re-initialize from the server baseline.',
      });
    } catch (err) {
      setMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to clear local browser data.',
      });
    } finally {
      setClearing(false);
    }
  };

  const handleResetDemo = async () => {
    setResetting(true);
    setMsg(null);
    try {
      const res = await api.resetWorkspace();
      onWorkspaceChange(res.workspace);
      setMsg({
        type: 'success',
        text: 'Workspace reset to the default Apex Precision Components demonstration dataset.',
      });
      await refreshUsage();
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <p className="text-xs font-medium text-teal-700">Language, Local Persistence &amp; Responsible AI Controls</p>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 mt-1">
          Settings
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Manage browser-local IndexedDB storage, backups, interface language, and buyer-sharing privacy defaults.
        </p>
      </div>

      {msg && (
        <div
          className={`px-4 py-2.5 rounded-lg border text-xs ${
            msg.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : msg.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-sky-50 border-sky-200 text-sky-900'
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Local Data Management (IndexedDB Backup, Restore & Storage Diagnostics) */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-teal-700" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Local Data Management</h2>
              <p className="text-[11px] text-slate-500">
                Browser-local database: <span className="font-mono">{DB_NAME}</span> (persists across Opera &amp; system restarts)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            {storageStatus === 'saved' ? (
              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" /> Saved locally
              </span>
            ) : storageStatus === 'saving' ? (
              <span className="inline-flex items-center gap-1 text-slate-600 font-medium">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving...
              </span>
            ) : storageStatus === 'unavailable' ? (
              <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                <AlertTriangle className="h-3.5 w-3.5" /> Storage unavailable
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-rose-700 font-medium">
                <AlertTriangle className="h-3.5 w-3.5" /> Save failed
              </span>
            )}
          </div>
        </div>

        {storageError && (
          <div className="px-3.5 py-2.5 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-800">
            {storageError}
          </div>
        )}

        {/* Storage Usage & Counts */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="p-3 rounded-md bg-slate-50 border border-slate-200">
            <span className="text-slate-500 flex items-center gap-1.5">
              <HardDrive className="h-3.5 w-3.5" /> Storage usage
            </span>
            <p className="font-mono font-semibold text-slate-900 tabular-nums mt-1">
              {usage?.estimatedUsageBytes !== null && usage?.estimatedUsageBytes !== undefined
                ? formatBytes(usage.estimatedUsageBytes)
                : formatBytes(usage?.storedFileBytes || 0)}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
              {usage?.estimatedQuotaBytes
                ? `of ${formatBytes(usage.estimatedQuotaBytes)} quota`
                : 'Browser quota estimate'}
            </p>
          </div>
          <div className="p-3 rounded-md bg-slate-50 border border-slate-200">
            <span className="text-slate-500 block">Stored records &amp; files</span>
            <p className="font-mono font-semibold text-slate-900 tabular-nums mt-1">
              {usage?.counts.documents ?? workspace.documents.length} docs · {usage?.storedFileCount ?? 0} Blobs
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
              {usage?.counts.reconciliationRuns ?? (workspace.reconciliationRuns || []).length} runs · {usage?.counts.auditEvents ?? workspace.auditTrail.length} audit logs
            </p>
          </div>
          <div className="p-3 rounded-md bg-slate-50 border border-slate-200">
            <span className="text-slate-500 block">Last successful save</span>
            <p className="font-mono font-semibold text-slate-900 tabular-nums mt-1">
              {lastSavedAt || usage?.lastSavedAt ? formatDateTime(lastSavedAt || usage?.lastSavedAt || undefined) : 'Not saved yet'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {usage?.persistentGranted === true
                ? 'Durable storage granted'
                : usage?.persistentGranted === false
                  ? 'Standard browser storage'
                  : 'Automatic transaction save'}
            </p>
          </div>
        </div>

        {/* Backup / Import / Clear Actions */}
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => void handleExportBackup()}
            disabled={exporting}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            Export complete backup
          </button>

          <button
            type="button"
            onClick={() => backupInputRef.current?.click()}
            disabled={importing}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
          >
            {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            Import existing backup
          </button>
          <input
            ref={backupInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleImportBackup(e.target.files?.[0])}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => {
              setShowClearConfirm((v) => !v);
              setClearConfirmText('');
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-lg transition-colors whitespace-nowrap sm:ml-auto"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear local data
          </button>
        </div>

        <p className="text-[11px] text-slate-500">
          Backups use a versioned JSON format containing original uploaded file Blobs, extracted fields, human review statuses, reconciliation runs, findings, reports, and audit logs. Importing validates the file first and merges non-destructively without deleting existing records.
        </p>

        {showClearConfirm && (
          <div className="p-4 rounded-lg border border-rose-200 bg-rose-50/70 space-y-3 text-xs">
            <p className="font-semibold text-rose-900">
              Confirm clearing browser-local data ({DB_NAME})
            </p>
            <p className="text-rose-800">
              Export a backup first if you want to keep your uploaded files. Type <strong className="font-mono">CLEAR</strong> below to wipe only this browser&apos;s local IndexedDB database.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={clearConfirmText}
                onChange={(e) => setClearConfirmText(e.target.value)}
                placeholder="Type CLEAR to confirm"
                className="px-3 py-1.5 text-xs bg-white border border-rose-300 rounded-md font-mono text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
              />
              <button
                type="button"
                disabled={clearing || clearConfirmText.trim().toUpperCase() !== 'CLEAR'}
                onClick={() => void handleClearLocalData()}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-50 rounded-md"
              >
                {clearing ? 'Clearing...' : 'Permanently clear local storage'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowClearConfirm(false);
                  setClearConfirmText('');
                }}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-rose-100 rounded-md"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>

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
        <h2 className="text-sm font-semibold text-slate-900">Buyer sharing &amp; verification defaults</h2>
        <label className="flex items-center justify-between py-2 border-b border-slate-100 cursor-pointer">
          <div>
            <span className="font-medium text-slate-900 block">Include invoice totals in new buyer links</span>
            <span className="text-slate-500">Recommended off to protect supplier pricing privacy.</span>
          </div>
          <input
            type="checkbox"
            checked={workspace.settings.defaultIncludeFinancialsInShare}
            onChange={(e) => void handleToggleSetting('defaultIncludeFinancialsInShare', e.target.checked)}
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
            onChange={(e) => void handleToggleSetting('defaultIncludeAiNotesInShare', e.target.checked)}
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
            onChange={(e) => void handleToggleSetting('requireConfirmBeforeVerify', e.target.checked)}
            className="h-4 w-4 accent-teal-700"
          />
        </label>
      </section>

      {/* AI Connection & Responsible AI Safeguards (Read-only, zero API key UI) */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-teal-700" />
          <h2 className="text-sm font-semibold text-slate-900">Responsible AI &amp; service readiness</h2>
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
          onClick={() => void handleResetDemo()}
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
