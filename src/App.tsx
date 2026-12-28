import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Building2,
  CheckCircle2,
  Database,
  FileBarChart2,
  FileSearch,
  GitCompareArrows,
  LayoutDashboard,
  Layers,
  Loader2,
  Menu,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import type { LanguageCode, WorkspaceState } from '../server/types.ts';
import { api } from './utils/api.ts';
import {
  classifyStorageError,
  isIndexedDbAvailable,
  loadWorkspaceFromLocalDb,
  mergeWorkspacesNonDestructive,
  saveWorkspaceToLocalDb,
  type StorageIndicatorStatus,
} from './storage/localDb.ts';
import { getCopy } from './i18n/translations.ts';
import { DashboardView, type NavKey } from './pages/DashboardView.tsx';
import { DocumentsView } from './pages/DocumentsView.tsx';
import { ReconciliationView } from './pages/ReconciliationView.tsx';
import { BatchesView } from './pages/BatchesView.tsx';
import { ReportsView } from './pages/ReportsView.tsx';
import { CoFounderView } from './pages/CoFounderView.tsx';
import { WorkspaceView } from './pages/WorkspaceView.tsx';
import { SettingsView } from './pages/SettingsView.tsx';
import { BuyerPublicView } from './pages/BuyerPublicView.tsx';

function getBuyerTokenFromHash(): string | null {
  const hash = window.location.hash || '';
  const match = /^#\/buyer\/([A-Za-z0-9_-]+)$/.exec(hash);
  return match ? match[1] : null;
}

export default function App() {
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeNav, setActiveNav] = useState<NavKey>('dashboard');
  const [navTargetId, setNavTargetId] = useState<string | undefined>(undefined);
  const [language, setLanguage] = useState<LanguageCode>('en');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [buyerToken, setBuyerToken] = useState<string | null>(getBuyerTokenFromHash);
  const [storageStatus, setStorageStatus] = useState<StorageIndicatorStatus>('initializing');
  const [storageError, setStorageError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());

  const persistWorkspaceLocally = useCallback(
    (nextWs: WorkspaceState, options?: { pruneRemoved?: boolean }) => {
      if (!isIndexedDbAvailable()) {
        setStorageStatus('unavailable');
        setStorageError('Browser local storage (IndexedDB) is unavailable.');
        return;
      }
      setStorageStatus('saving');
      setStorageError(null);
      saveChainRef.current = saveChainRef.current
        .then(async () => {
          const savedIso = await saveWorkspaceToLocalDb(nextWs, options);
          setLastSavedAt(savedIso);
          setStorageStatus('saved');
          setStorageError(null);
        })
        .catch((err) => {
          setStorageStatus('error');
          setStorageError(classifyStorageError(err));
        });
    },
    []
  );

  const handleWorkspaceChange = useCallback(
    (nextWs: WorkspaceState) => {
      setWorkspace(nextWs);
      persistWorkspaceLocally(nextWs, { pruneRemoved: true });
    },
    [persistWorkspaceLocally]
  );

  useEffect(() => {
    const onHashChange = () => setBuyerToken(getBuyerTokenFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (buyerToken) return;
    let cancelled = false;

    async function bootstrap() {
      setLoading(true);
      setLoadError(null);

      // 1. Initialize and read existing browser-local IndexedDB first
      let localData: { workspace: WorkspaceState; lastSavedAt: string | null } | null = null;
      const idbSupported = isIndexedDbAvailable();
      if (idbSupported) {
        try {
          localData = await loadWorkspaceFromLocalDb();
          if (!cancelled && localData?.lastSavedAt) {
            setLastSavedAt(localData.lastSavedAt);
          }
        } catch (err) {
          if (!cancelled) {
            setStorageStatus('error');
            setStorageError(classifyStorageError(err));
          }
        }
      } else if (!cancelled) {
        setStorageStatus('unavailable');
        setStorageError('IndexedDB is unavailable in this browser mode.');
      }

      // 2. Fetch server state (checks Gemini readiness + provides default demo baseline)
      let serverData: { workspace: WorkspaceState; geminiConfigured: boolean } | null = null;
      try {
        serverData = await api.getWorkspace();
        if (!cancelled) {
          setGeminiConfigured(serverData.geminiConfigured);
        }
      } catch (err) {
        if (!localData && !cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load workspace.');
          setLoading(false);
          return;
        }
      }

      // 3. Decide authoritative startup state (NEVER overwrite existing IndexedDB with demo-only data)
      let finalWorkspace: WorkspaceState | null = null;
      if (localData && serverData) {
        const merged = mergeWorkspacesNonDestructive(localData.workspace, serverData.workspace);
        finalWorkspace = merged;

        // Re-hydrate server memory/store if local browser has records missing on server (e.g. after restart)
        const serverDocIds = new Set(serverData.workspace.documents.map((d) => d.id));
        const serverRunIds = new Set((serverData.workspace.reconciliationRuns || []).map((r) => r.id));
        const hasLocalOnly =
          merged.documents.some((d) => !serverDocIds.has(d.id)) ||
          (merged.reconciliationRuns || []).some((r) => !serverRunIds.has(r.id));
        const hasLocalLiveDocs = localData.workspace.documents.some(
          (d) => d.recordOrigin === 'live_upload' || !d.isDemo
        );

        if (hasLocalOnly || hasLocalLiveDocs) {
          try {
            await api.restoreWorkspace(merged);
          } catch {
            // Retry with structured metadata only (browser IndexedDB keeps full binary Blobs)
            try {
              const slimWorkspace: WorkspaceState = {
                ...merged,
                documents: merged.documents.map(({ previewDataUrl: _omit, ...rest }) => rest),
              };
              await api.restoreWorkspace(slimWorkspace);
            } catch {
              // Non-fatal: browser-local IndexedDB stays intact even if server restore is temporarily unavailable
            }
          }
        }
        persistWorkspaceLocally(merged, { pruneRemoved: false });
      } else if (localData) {
        finalWorkspace = localData.workspace;
        if (!cancelled) setStorageStatus('saved');
      } else if (serverData) {
        finalWorkspace = serverData.workspace;
        // First visit / empty IndexedDB: migrate server/demo baseline into LotLinkAI_LocalDB automatically
        persistWorkspaceLocally(serverData.workspace, { pruneRemoved: false });
      }

      if (!cancelled && finalWorkspace) {
        setWorkspace(finalWorkspace);
        setLanguage(finalWorkspace.settings.language || 'en');
      }
      if (!cancelled) setLoading(false);
    }

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [buyerToken, persistWorkspaceLocally]);

  const handleNavigate = (view: NavKey, targetId?: string) => {
    setActiveNav(view);
    setNavTargetId(targetId);
    setMobileMenuOpen(false);
    setNotifOpen(false);
  };

  const handleLanguageChange = async (next: LanguageCode) => {
    setLanguage(next);
    if (workspace) {
      const localUpdated: WorkspaceState = {
        ...workspace,
        settings: { ...workspace.settings, language: next },
      };
      handleWorkspaceChange(localUpdated);
      try {
        const res = await api.updateSettings({ language: next });
        handleWorkspaceChange(res.workspace);
      } catch {
        // Keep local language persisted in IndexedDB
      }
    }
  };

  const handleOpenBuyerView = (token: string) => {
    window.location.hash = `#/buyer/${token}`;
    setBuyerToken(token);
  };

  const handleExitBuyerView = () => {
    window.location.hash = '';
    setBuyerToken(null);
  };

  // Controlled public buyer-facing view (separate clean layout)
  if (buyerToken) {
    return <BuyerPublicView token={buyerToken} onExit={handleExitBuyerView} />;
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#f4f6f9] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
          Loading LotLink AI workspace...
        </div>
      </div>
    );
  }

  if (loadError || !workspace) {
    return (
      <div className="min-h-screen bg-[#f4f6f9] flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl p-8 max-w-md text-center space-y-3">
          <h1 className="text-base font-semibold text-slate-900">Unable to load LotLink AI</h1>
          <p className="text-xs text-slate-600">{loadError || 'Workspace state unavailable.'}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 text-xs font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const t = getCopy(language);
  const pendingNotifs = [
    ...workspace.findings.slice(0, 4).map((f) => ({
      id: f.id,
      title: f.title,
      sub: f.metricLabel || 'Deterministic alert',
      target: 'reconciliation' as NavKey,
      targetId: f.batchId,
    })),
    ...workspace.documents
      .filter((d) => d.processingStatus === 'needs_review')
      .slice(0, 2)
      .map((d) => ({
        id: d.id,
        title: `Review needed: ${d.documentNumber || d.fileName}`,
        sub: 'Uncertain or blank extracted fields',
        target: 'documents' as NavKey,
        targetId: d.id,
      })),
  ];

  const navItems: Array<{ key: NavKey; label: string; icon: typeof LayoutDashboard }> = [
    { key: 'dashboard', label: t.nav.dashboard, icon: LayoutDashboard },
    { key: 'cofounder', label: t.nav.cofounder, icon: Sparkles },
    { key: 'documents', label: t.nav.documents, icon: FileSearch },
    { key: 'reconciliation', label: t.nav.reconciliation, icon: GitCompareArrows },
    { key: 'batches', label: t.nav.batches, icon: Layers },
    { key: 'reports', label: t.nav.reports, icon: FileBarChart2 },
    { key: 'workspace', label: t.nav.workspace, icon: Building2 },
    { key: 'settings', label: t.nav.settings, icon: Settings },
  ];

  const activeNavLabel = navItems.find((n) => n.key === activeNav)?.label || 'Dashboard';

  const SidebarContent = (
    <div className="flex flex-col h-full bg-[#0f1b2d] text-slate-200 select-none">
      {/* Brand */}
      <div className="px-5 py-5 border-b border-white/10">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-teal-600 flex items-center justify-center shrink-0">
              <svg viewBox="0 0 24 24" className="w-4 h-4 text-white" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
              </svg>
            </div>
            <div>
              <p className="text-sm font-semibold tracking-tight text-white leading-tight whitespace-nowrap">
                LOTLINK AI
              </p>
              <p className="text-[10px] tracking-wider text-teal-400 font-medium">
                NIVERA AI LABS
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1 text-slate-400 hover:text-white"
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary navigation">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeNav === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => handleNavigate(item.key)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-[13px] font-medium transition-colors text-left ${
                active
                  ? 'bg-teal-600/20 text-white'
                  : 'text-slate-300 hover:bg-white/5 hover:text-white'
              }`}
            >
              <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-teal-400' : 'text-slate-400'}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Responsible AI Sidebar Footer */}
      <div className="p-4 border-t border-white/10 text-[11px] text-slate-400 leading-relaxed space-y-2">
        <p className="font-medium text-slate-200">{workspace.business.businessName}</p>
        <p>{workspace.business.workspaceName} · {workspace.business.state}</p>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#f4f6f9] text-slate-900">
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 h-screen sticky top-0 border-r border-slate-800">
        {SidebarContent}
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-slate-900/60"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div className="w-64 h-full" onClick={(e) => e.stopPropagation()}>
            {SidebarContent}
          </div>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar (Clean, functional, single-line controls) */}
        <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:bg-slate-100 rounded-md"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0">
              <span className="hidden sm:inline truncate max-w-[180px]">{workspace.business.businessName}</span>
              <span className="hidden sm:inline text-slate-300" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 truncate whitespace-nowrap">{activeNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Compact Local Storage Status Indicator */}
            <button
              type="button"
              onClick={() => handleNavigate('settings')}
              title={
                storageError ||
                (storageStatus === 'saved' && lastSavedAt
                  ? `Saved locally in IndexedDB (${new Date(lastSavedAt).toLocaleString('en-IN')})`
                  : 'Local browser storage status')
              }
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors whitespace-nowrap ${
                storageStatus === 'saved'
                  ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-50'
                  : storageStatus === 'saving' || storageStatus === 'initializing'
                    ? 'border-slate-200 bg-slate-50 text-slate-600'
                    : storageStatus === 'unavailable'
                      ? 'border-amber-200 bg-amber-50 text-amber-800'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {storageStatus === 'saving' || storageStatus === 'initializing' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : storageStatus === 'saved' ? (
                <CheckCircle2 className="h-3 w-3 text-emerald-700" />
              ) : storageStatus === 'unavailable' ? (
                <Database className="h-3 w-3 text-amber-700" />
              ) : (
                <AlertTriangle className="h-3 w-3 text-rose-700" />
              )}
              <span>
                {storageStatus === 'saving'
                  ? 'Saving...'
                  : storageStatus === 'saved'
                    ? 'Saved locally'
                    : storageStatus === 'unavailable'
                      ? 'Storage unavailable'
                      : storageStatus === 'error'
                        ? 'Save failed'
                        : 'Loading...'}
              </span>
            </button>

            {/* Bilingual Toggle */}
            <div className="flex items-center bg-slate-100 rounded-md p-0.5">
              <button
                type="button"
                onClick={() => handleLanguageChange('en')}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  language === 'en' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => handleLanguageChange('ta')}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  language === 'ta' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                தமிழ்
              </button>
            </div>

            {/* Notification Popover (wired to real alerts) */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((v) => !v)}
                className="relative p-2 text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                aria-label="Open review notifications"
              >
                <Bell className="h-4 w-4" />
                {pendingNotifs.length > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-600 text-white text-[10px] font-mono font-semibold flex items-center justify-center tabular-nums">
                    {pendingNotifs.length}
                  </span>
                )}
              </button>
              {notifOpen && (
                <div
                  className="absolute right-0 mt-2 w-80 bg-white border border-slate-200 rounded-lg shadow-lg overflow-hidden z-40"
                >
                  <div className="px-4 py-2.5 border-b border-slate-100 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">Action items ({pendingNotifs.length})</span>
                    <button type="button" onClick={() => setNotifOpen(false)} className="text-slate-400 hover:text-slate-700">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <ul className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                    {pendingNotifs.map((n) => (
                      <li key={n.id}>
                        <button
                          type="button"
                          onClick={() => handleNavigate(n.target, n.targetId)}
                          className="w-full text-left px-4 py-2.5 hover:bg-slate-50 transition-colors"
                        >
                          <p className="text-xs font-medium text-slate-900 truncate">{n.title}</p>
                          <p className="text-[11px] text-slate-500 mt-0.5">{n.sub}</p>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Profile Link */}
            <button
              type="button"
              onClick={() => handleNavigate('workspace')}
              className="flex items-center gap-2 pl-2 border-l border-slate-200"
              title="Open Business Workspace"
            >
              <img
                src="/src/assets/images/avatar_business_owner_1797932960413.jpg"
                alt={workspace.business.ownerName}
                referrerPolicy="no-referrer"
                className="w-7 h-7 rounded-full object-cover border border-slate-200"
              />
              <span className="hidden md:inline text-xs font-medium text-slate-800 whitespace-nowrap">
                {workspace.business.ownerName.split(' ')[0]}
              </span>
            </button>
          </div>
        </header>

        {/* Active Module Viewport */}
        <main className="flex-1 p-4 md:p-6 lg:p-7 max-w-[1440px] w-full mx-auto">
          {activeNav === 'dashboard' && (
            <DashboardView
              workspace={workspace}
              language={language}
              geminiConfigured={geminiConfigured}
              onNavigate={handleNavigate}
            />
          )}
          {activeNav === 'documents' && (
            <DocumentsView
              workspace={workspace}
              geminiConfigured={geminiConfigured}
              initialSelectedDocId={navTargetId}
              onWorkspaceChange={handleWorkspaceChange}
            />
          )}
          {activeNav === 'reconciliation' && (
            <ReconciliationView
              workspace={workspace}
              geminiConfigured={geminiConfigured}
              initialBatchId={navTargetId}
              onWorkspaceChange={handleWorkspaceChange}
            />
          )}
          {activeNav === 'batches' && (
            <BatchesView
              workspace={workspace}
              initialBatchId={navTargetId}
              onWorkspaceChange={handleWorkspaceChange}
              onOpenReconciliation={(batchId) => handleNavigate('reconciliation', batchId)}
            />
          )}
          {activeNav === 'reports' && (
            <ReportsView
              workspace={workspace}
              geminiConfigured={geminiConfigured}
              onWorkspaceChange={handleWorkspaceChange}
              onOpenBuyerView={handleOpenBuyerView}
            />
          )}
          {activeNav === 'cofounder' && (
            <CoFounderView
              workspace={workspace}
              language={language}
              geminiConfigured={geminiConfigured}
            />
          )}
          {activeNav === 'workspace' && (
            <WorkspaceView
              workspace={workspace}
              initialTab={navTargetId}
              onWorkspaceChange={handleWorkspaceChange}
            />
          )}
          {activeNav === 'settings' && (
            <SettingsView
              workspace={workspace}
              language={language}
              geminiConfigured={geminiConfigured}
              storageStatus={storageStatus}
              storageError={storageError}
              lastSavedAt={lastSavedAt}
              onLanguageChange={handleLanguageChange}
              onWorkspaceChange={handleWorkspaceChange}
            />
          )}
        </main>

        {/* Quiet Responsible AI Footer */}
        <footer className="px-6 py-4 border-t border-slate-200 bg-white/70 text-[11px] text-slate-500 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>{t.responsibleAiNotice}</span>
          <span className="whitespace-nowrap shrink-0 font-medium text-slate-600">
            LotLink AI · NIVERA AI LABS
          </span>
        </footer>
      </div>
    </div>
  );
}
