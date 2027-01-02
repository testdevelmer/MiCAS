import {
  Banknote,
  Bell,
  Building2,
  PanelLeftClose,
  PanelLeftOpen,
  Calculator,
  FileBarChart2,
  HelpCircle,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Network,
  PhoneCall,
  ScrollText,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { WorkspaceAppearance } from './components/WorkspaceAppearance.tsx';
import { AuthGate } from './components/AuthGate.tsx';
import type { AuthTransitionMode, TouchscreenRect } from './components/login/types.ts';
import { AccountSecurityModal } from './components/AccountSecurityModal.tsx';
import { ChangePasswordModal } from './components/ChangePasswordModal.tsx';
import { Drawer } from './components/ui/Drawer.tsx';
import { ToastProvider } from './components/ui/ToastRegion.tsx';
import { ViewErrorBoundary } from './components/ui/ViewErrorBoundary.tsx';
import { ApiError, apiFetch, setAuthToken, setReauthenticationHandler, setUnauthorizedHandler } from './lib/api.ts';
import { isDepartmentScopedRole } from './lib/permissions.ts';
import {
  areCallQueriesEqualExceptCall,
  type CallRouteQuery,
  formatRouteHash,
  guardRouteModule,
  type NavModuleId,
  normalizeModuleTab,
  parseRouteHash,
} from './lib/router.ts';
import { UnsavedChangesProvider, useConfirmUnsavedChanges } from './lib/unsavedChanges.tsx';
import {
  applyUiThemeToDocument,
  DEFAULT_CLIENT_UI_THEME,
  normalizeUiTheme,
  readStoredColorMode,
  readSystemColorMode,
  writeStoredColorMode,
} from './lib/theme.ts';
import type { CallFilterPreset, SessionUser, UiThemeSettings, UserAppearance } from './types/smdr.ts';

export type { NavModuleId };

const loadAccountingTariffsView = () => import('./views/AccountingTariffsView.tsx');
const loadAdminLinuxView = () => import('./views/AdminLinuxView.tsx');
const loadAuditLogsView = () => import('./views/AuditLogsView.tsx');
const loadCallRecordsView = () => import('./views/CallRecordsView.tsx');
const loadDashboardView = () => import('./views/DashboardView.tsx');
const loadHelpView = () => import('./views/HelpView.tsx');
const loadPbxOrganizationView = () => import('./views/PbxOrganizationView.tsx');
const loadReportsAlertsView = () => import('./views/ReportsAlertsView.tsx');
const loadSmdrInspectorView = () => import('./views/SmdrInspectorView.tsx');

const AccountingTariffsView = lazy(() =>
  loadAccountingTariffsView().then((m) => ({ default: m.AccountingTariffsView })),
);
const AdminLinuxView = lazy(() => loadAdminLinuxView().then((m) => ({ default: m.AdminLinuxView })));
const AuditLogsView = lazy(() => loadAuditLogsView().then((m) => ({ default: m.AuditLogsView })));
const CallRecordsView = lazy(() =>
  loadCallRecordsView().then((m) => ({ default: m.CallRecordsView })),
);
const DashboardView = lazy(() => loadDashboardView().then((m) => ({ default: m.DashboardView })));
const HelpView = lazy(() => loadHelpView().then((m) => ({ default: m.HelpView })));
const PbxOrganizationView = lazy(() =>
  loadPbxOrganizationView().then((m) => ({ default: m.PbxOrganizationView })),
);
const ReportsAlertsView = lazy(() =>
  loadReportsAlertsView().then((m) => ({ default: m.ReportsAlertsView })),
);
const SmdrInspectorView = lazy(() =>
  loadSmdrInspectorView().then((m) => ({ default: m.SmdrInspectorView })),
);

const VIEW_PRELOADERS: Record<NavModuleId, () => Promise<unknown>> = {
  dashboard: loadDashboardView,
  calls: loadCallRecordsView,
  accounting: loadAccountingTariffsView,
  tariffs: loadAccountingTariffsView,
  pbx: loadPbxOrganizationView,
  organization: loadPbxOrganizationView,
  reports: loadReportsAlertsView,
  alerts: loadReportsAlertsView,
  inspector: loadSmdrInspectorView,
  audit: loadAuditLogsView,
  admin: loadAdminLinuxView,
  help: loadHelpView,
};

function preloadNavModule(id: NavModuleId) {
  void VIEW_PRELOADERS[id]?.().catch(() => {});
}

function ViewSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading view">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-2">
          <div className="dash-skeleton-block h-7 w-48" />
          <div className="dash-skeleton-block h-4 w-72 max-w-[70vw]" />
        </div>
        <div className="dash-skeleton-block h-9 w-36" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <div className="dash-skeleton-block h-28" />
        <div className="dash-skeleton-block h-28" />
        <div className="dash-skeleton-block h-28" />
      </div>
      <div className="dash-skeleton-block h-72" />
    </div>
  );
}

const NAV_ITEMS: Array<{ id: NavModuleId; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'calls', label: 'Call Records', icon: PhoneCall },
  { id: 'accounting', label: 'Call Accounting', icon: Calculator },
  { id: 'tariffs', label: 'Tariff Plans', icon: Banknote },
  { id: 'pbx', label: 'PBX Systems', icon: Network },
  { id: 'organization', label: 'Organization', icon: Users },
  { id: 'reports', label: 'Reports', icon: FileBarChart2 },
  { id: 'alerts', label: 'Alerts', icon: ShieldAlert },
  { id: 'inspector', label: 'SMDR Inspector', icon: Terminal },
  { id: 'audit', label: 'Audit Logs', icon: ScrollText },
  { id: 'admin', label: 'Administration', icon: Settings },
  { id: 'help', label: 'Help', icon: HelpCircle },
];

const NAV_GROUPS: Array<{ label: string; items: NavModuleId[] }> = [
  { label: 'Monitor', items: ['dashboard', 'calls', 'alerts', 'inspector'] },
  { label: 'Analyze', items: ['accounting', 'reports', 'tariffs'] },
  { label: 'Manage', items: ['pbx', 'organization', 'audit', 'admin', 'help'] },
];

const PENDING_SIGN_OUT = 'micas_pending_sign_out';

function pendingSignOut() {
  try {
    return window.sessionStorage.getItem(PENDING_SIGN_OUT) === '1';
  } catch {
    return false;
  }
}

const ACTIVE_TAB_STORAGE_KEY = 'smdr_active_tab';
const SITE_FILTER_STORAGE_KEY = 'smdr_site_filter';
const SIDEBAR_COLLAPSED_STORAGE_KEY = 'micas_sidebar_collapsed';

function readStoredSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function readStoredTab(): NavModuleId {
  const hashed = parseRouteHash(window.location.hash);
  if (hashed) return hashed.module;
  try {
    const saved = window.sessionStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
    if (saved && NAV_ITEMS.some((item) => item.id === saved)) {
      return saved as NavModuleId;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'dashboard';
}

function readStoredSiteFilter(): string {
  const hashed = parseRouteHash(window.location.hash);
  if (hashed) return hashed.siteFilter;
  try {
    const saved = window.sessionStorage.getItem(SITE_FILTER_STORAGE_KEY);
    if (saved && (saved === 'all' || /^\d+$/.test(saved))) {
      return saved;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'all';
}

function readInitialCallsRoute(): CallRouteQuery | null {
  const hashed = parseRouteHash(window.location.hash);
  return hashed?.module === 'calls' && hashed.calls ? hashed.calls : null;
}

function readPrefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function readInitialModuleTab(): string | undefined {
  const hashed = parseRouteHash(window.location.hash);
  return hashed && hashed.module !== 'calls' ? hashed.tab : undefined;
}

export default function App() {
  return (
    <UnsavedChangesProvider>
      <AppShell />
    </UnsavedChangesProvider>
  );
}

interface AuthStatus {
  needsBootstrap: boolean;
  bootstrapTokenRequired?: boolean;
  minPasswordLength?: number;
  adminMfaRequired?: boolean;
  sessionIdleTimeoutMinutes?: number;
  sessionMaxAgeHours?: number;
  envPasscodeActive: boolean;
  enterpriseName: string;
  pbxLocation?: string;
  pbxHomeAreaCode?: string;
  pbxIpAddress?: string;
  pbxSmdrPort?: number;
  areaCodes?: Array<{ area_code: string; area_name: string; region: string; subscriber_length: number }>;
  uiTheme?: UiThemeSettings;
}

function AppShell() {
  const { confirmLeave } = useConfirmUnsavedChanges();
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [startupAttempt, setStartupAttempt] = useState(0);
  const [startupFailed, setStartupFailed] = useState(false);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [sessionRestoring, setSessionRestoring] = useState(true);
  const [sessionNotice, setSessionNotice] = useState('');
  const [signOutState, setSignOutState] = useState<'idle' | 'pending' | 'failed'>(() => pendingSignOut() ? 'failed' : 'idle');
  const [activeTab, setActiveTab] = useState<NavModuleId>(() => readStoredTab());
  const [activeSubTab, setActiveSubTab] = useState<string | undefined>(() => readInitialModuleTab());
  const [callsRouteQuery, setCallsRouteQuery] = useState<CallRouteQuery | null>(() => readInitialCallsRoute());
  const [callFilterPreset, setCallFilterPreset] = useState<CallFilterPreset | null>(callsRouteQuery);
  const [callsEntry, setCallsEntry] = useState(0);
  const syncedHash = useRef(window.location.hash);
  const pushedCallDrawerRef = useRef(false);
  const callsRouteQueryRef = useRef<CallRouteQuery | null>(callsRouteQuery);
  const activeTabRef = useRef<NavModuleId>(activeTab);
  const activeSubTabRef = useRef<string | undefined>(activeSubTab);
  const siteFilterRef = useRef<string>('');
  callsRouteQueryRef.current = callsRouteQuery;
  activeTabRef.current = activeTab;
  activeSubTabRef.current = activeSubTab;
  const [siteFilter, setSiteFilter] = useState<string>(() => readStoredSiteFilter());
  siteFilterRef.current = siteFilter;
  const [siteListStatus, setSiteListStatus] = useState<'loading' | 'ready' | 'failed' | 'retrying'>('loading');
  const [sites, setSites] = useState<Array<{ id: number; name: string }>>([]);
  const [alertBadge, setAlertBadge] = useState<{ user: SessionUser; site: string; count: number } | null>(null);
  const [openFeedRequest, setOpenFeedRequest] = useState(0);
  const alertsRequest = useRef<AbortController | null>(null);
  const sitesRequest = useRef<AbortController | null>(null);
  const openAlertsCount = alertBadge?.user === user && alertBadge.site === siteFilter ? alertBadge.count : 0;
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => readStoredSidebarCollapsed());
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [securityDialog, setSecurityDialog] = useState<'account' | 'verify' | null>(null);
  const [mfaSetupBanner, setMfaSetupBanner] = useState(false);
  // Administration edits the shared theme. Only the toolbar changes the browser preference.
  const [workspaceTheme, setWorkspaceTheme] = useState(DEFAULT_CLIENT_UI_THEME);
  const [workspacePreview, setWorkspacePreview] = useState<UiThemeSettings | null>(null);
  const [localColorMode, setLocalColorMode] = useState(() => readStoredColorMode());
  const [preferences, setPreferences] = useState<UserAppearance>({});
  const [appearanceOriginal, setAppearanceOriginal] = useState<UserAppearance | null>(null);
  const loginMode = localColorMode ?? (authStatus?.uiTheme ? workspaceTheme.colorMode : (readSystemColorMode() ?? workspaceTheme.colorMode));
  const activeTheme = useMemo(() => user
    ? normalizeUiTheme(preferences, workspacePreview ?? workspaceTheme)
    : { ...workspaceTheme, colorMode: loginMode }, [user, preferences, workspaceTheme, workspacePreview, loginMode]);
  const [transitionMode, setTransitionMode] = useState<AuthTransitionMode>('none');
  const [originRect, setOriginRect] = useState<TouchscreenRect | null>(null);
  const [skipLoginBoot, setSkipLoginBoot] = useState(false);
  const transitionTimerRef = useRef<number | null>(null);
  const mainContentRef = useRef<HTMLElement | null>(null);

  const scheduleTransitionEnd = useCallback((durationMs: number, onComplete?: () => void) => {
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
    transitionTimerRef.current = window.setTimeout(() => {
      transitionTimerRef.current = null;
      setTransitionMode('none');
      setOriginRect(null);
      onComplete?.();
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
      }
    };
  }, []);

  const clearWorkspace = useCallback((notice: string) => {
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
    setTransitionMode('none');
    setAuthToken(null);
    alertsRequest.current?.abort();
    sitesRequest.current?.abort();
    setSessionNotice(notice);
    setActiveTab('dashboard');
    setActiveSubTab(undefined);
    setSiteFilter('all');
    setSites([]);
    setSiteListStatus('loading');
    setCallsRouteQuery(null);
    setCallFilterPreset(null);
    pushedCallDrawerRef.current = false;
    setAlertBadge(null);
    setChangePasswordOpen(false);
    setSecurityDialog(null);
    setMfaSetupBanner(false);
    setMobileNavOpen(false);
    try {
      window.sessionStorage.removeItem(ACTIVE_TAB_STORAGE_KEY);
      window.sessionStorage.removeItem(SITE_FILTER_STORAGE_KEY);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      syncedHash.current = '';
    } catch {
      // Ignore storage/history access errors
    }

    setPreferences({});
    setAppearanceOriginal(null);
    setWorkspacePreview(null);
    setUser(null);
    setOriginRect(null);
    setSkipLoginBoot(true);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => clearWorkspace('Your session expired or was revoked. Please sign in again.'));
    setReauthenticationHandler(() => setSecurityDialog('verify'));
    return () => {
      setUnauthorizedHandler(null);
      setReauthenticationHandler(null);
    };
  }, [clearWorkspace]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, sidebarCollapsed ? '1' : '0');
    } catch {
      // Ignore storage access errors
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    if (!user) return;
    const guarded = guardRouteModule(activeTab, user.role);
    if (guarded !== activeTab) {
      setActiveTab(guarded);
      setActiveSubTab(undefined);
      return;
    }
    if (guarded !== 'calls') {
      const guardedSubTab = normalizeModuleTab(guarded, activeSubTab, user.role);
      if (guardedSubTab !== activeSubTab) {
        setActiveSubTab(guardedSubTab);
      }
    }
  }, [user, activeTab, activeSubTab]);

  useEffect(() => {
    if (!user) return;
    const handleHashChange = () => {
      const incomingHash = window.location.hash;
      const parsed = parseRouteHash(incomingHash);
      const currentCanonicalHash = formatRouteHash({
        module: activeTabRef.current,
        siteFilter: siteFilterRef.current,
        tab: activeTabRef.current !== 'calls' ? activeSubTabRef.current : undefined,
        calls: activeTabRef.current === 'calls' ? callsRouteQueryRef.current ?? undefined : undefined,
      });

      if (!parsed) {
        // F14: keep URL aligned with the view actually shown when hash is unknown.
        if (window.location.hash !== currentCanonicalHash) {
          window.history.replaceState(null, '', currentCanonicalHash);
        }
        syncedHash.current = currentCanonicalHash;
        return;
      }

      const guarded = guardRouteModule(parsed.module, user.role);
      const guardedSubTab = guarded === parsed.module && guarded !== 'calls'
        ? normalizeModuleTab(guarded, parsed.tab, user.role)
        : undefined;
      const query = guarded === 'calls' ? parsed.calls ?? null : null;

      // F07: When only ?call= changed inside Calls view, update drawer without remounting or losing filters/scroll.
      const isDrawerOnlyChange =
        guarded === 'calls' &&
        activeTabRef.current === 'calls' &&
        parsed.siteFilter === siteFilterRef.current &&
        areCallQueriesEqualExceptCall(query, callsRouteQueryRef.current);

      if (isDrawerOnlyChange) {
        pushedCallDrawerRef.current = Boolean(
          query?.callId && (window.history.state as { micasCallDrawer?: boolean } | null)?.micasCallDrawer,
        );
        syncedHash.current = incomingHash;
        setCallsRouteQuery(query);
        return;
      }

      const applyRoute = () => {
        pushedCallDrawerRef.current = Boolean(
          query?.callId && (window.history.state as { micasCallDrawer?: boolean } | null)?.micasCallDrawer,
        );
        if (guarded !== parsed.module || (guarded !== 'calls' && parsed.tab && guardedSubTab !== parsed.tab)) {
          const safeHash = formatRouteHash({
            module: guarded,
            siteFilter: parsed.siteFilter,
            tab: guardedSubTab,
            calls: query ?? undefined,
          });
          if (window.location.hash !== safeHash) {
            window.history.replaceState(null, '', safeHash);
          }
          syncedHash.current = safeHash;
        } else {
          syncedHash.current = incomingHash;
        }
        setActiveTab(guarded);
        setActiveSubTab(guardedSubTab);
        setSiteFilter(parsed.siteFilter);
        setCallsRouteQuery(query);
        setCallFilterPreset(query);
        if (guarded === 'calls') setCallsEntry(entry => entry + 1);
        setMobileNavOpen(false);
      };

      // Alerts is keyed by site, so changing sites also unmounts its editors.
      if (guarded !== activeTabRef.current || (guarded === 'alerts' && parsed.siteFilter !== siteFilterRef.current)) {
        confirmLeave(applyRoute, {
          onCancel: () => {
            window.history.replaceState(null, '', currentCanonicalHash);
            syncedHash.current = currentCanonicalHash;
          },
        });
      } else {
        applyRoute();
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [user, confirmLeave]);

  useEffect(() => {
    applyUiThemeToDocument(activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    const enterpriseName = authStatus?.enterpriseName;
    if (user) {
      const currentNav = NAV_ITEMS.find((entry) => entry.id === activeTab);
      const pageLabel = currentNav?.label || 'Dashboard';
      document.title = enterpriseName && enterpriseName !== 'MiCAS'
        ? `${pageLabel} · ${enterpriseName} — MiCAS`
        : `${pageLabel} — MiCAS`;
    } else {
      document.title = enterpriseName && enterpriseName !== 'MiCAS' ? `${enterpriseName} — MiCAS` : 'MiCAS';
    }
  }, [authStatus?.enterpriseName, user, activeTab]);

  const retryStartup = useCallback(() => {
    setSessionRestoring(true);
    setStartupFailed(false);
    setStartupAttempt(value => value + 1);
  }, []);

  useEffect(() => {
    if (pendingSignOut()) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const session = apiFetch<{ user: SessionUser; securityPolicy?: { mfaSetupRecommended?: boolean } }>('/api/v1/auth/me', { signal })
      .catch(err => {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      });
    // Commit both responses together. A transport error says nothing about
    // whether the installation has an administrator or the session is valid.
    Promise.all([apiFetch<AuthStatus>('/api/v1/auth/status', { signal }), session])
      .then(([status, result]) => {
        const operator = result === null ? null : result?.user;
        if (controller.signal.aborted) return;
        if (typeof status?.needsBootstrap !== 'boolean' || operator === undefined) throw new Error('Invalid startup response');
        setAuthStatus(status);
        if (status.uiTheme) setWorkspaceTheme(prev => normalizeUiTheme(status.uiTheme, prev));
        if (operator) {
          setMfaSetupBanner(result?.securityPolicy?.mfaSetupRecommended === true);
          setPreferences(operator.appearance ?? {});
          setUser(operator);
        }
        setSessionRestoring(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        controller.abort();
        setStartupFailed(true);
      });
    return () => controller.abort();
  }, [startupAttempt]);

  useEffect(() => {
    if (!user) return;
    try {
      window.sessionStorage.setItem(ACTIVE_TAB_STORAGE_KEY, activeTab);
      window.sessionStorage.setItem(SITE_FILTER_STORAGE_KEY, siteFilter);
    } catch {
      // A blocked session store should not disable shareable links.
    }
    const nextHash = formatRouteHash({
      module: activeTab,
      siteFilter,
      tab: activeTab !== 'calls' ? activeSubTab : undefined,
      calls: activeTab === 'calls' ? callsRouteQuery ?? undefined : undefined,
    });
    // Back/Forward changes location before hashchange. A pending drawer close
    // or filter update must not replace the history entry we just landed on.
    if (window.location.hash !== syncedHash.current) return;
    if (window.location.hash !== nextHash) window.history.replaceState(null, '', nextHash);
    syncedHash.current = window.location.hash;
  }, [user, activeTab, activeSubTab, siteFilter, callsRouteQuery]);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 768px)');
    const closeOnDesktop = () => { if (desktop.matches) setMobileNavOpen(false); };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);

  useEffect(() => {
    if (user) window.scrollTo({ top: 0, behavior: 'instant' });
  }, [activeTab, user]);

  const loadSites = useCallback(() => {
    if (!user) return Promise.resolve();
    sitesRequest.current?.abort();
    const request = new AbortController();
    sitesRequest.current = request;
    setSiteListStatus(status => status === 'failed' || status === 'retrying' ? 'retrying' : 'loading');
    return apiFetch<{ sites: Array<{ id: number; name: string }> }>('/api/v1/organization/sites', {
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
    })
      .then((res) => {
        if (request.signal.aborted) return;
        if (!Array.isArray(res.sites)) throw new Error('Missing site list');
        setSites(res.sites);
        setSiteListStatus('ready');
        setSiteFilter((prev) =>
          prev === 'all' || res.sites.some((s) => String(s.id) === prev) ? prev : 'all'
        );
      })
      .catch(() => {
        if (!request.signal.aborted) setSiteListStatus('failed');
      });
  }, [user]);

  const updateAlertBadge = useCallback((count: number) => {
    if (user) setAlertBadge({ user, site: siteFilter, count });
  }, [user, siteFilter]);

  const refreshOpenAlerts = useCallback(async () => {
    if (!user) return;
    alertsRequest.current?.abort();
    const request = new AbortController();
    alertsRequest.current = request;
    const query = siteFilter === 'all' ? '' : `?siteId=${encodeURIComponent(siteFilter)}`;
    try {
      const result = await apiFetch<{ openAlerts: number }>(`/api/v1/alerts/count${query}`, { signal: request.signal });
      if (!request.signal.aborted) updateAlertBadge(result.openAlerts);
    } catch {
      // Keep the last count for this site if refreshing fails.
    }
  }, [user, siteFilter, updateAlertBadge]);

  const handleDatabaseRestored = useCallback((collectorsStarted: boolean) => {
    clearWorkspace(collectorsStarted
      ? 'Database restored. Sign in with an account from the backup or complete setup.'
      : 'Database restored. Collectors could not restart. Check PBX Systems after signing in.');
    setAuthStatus(null);
    retryStartup();
  }, [clearWorkspace, retryStartup]);

  useEffect(() => {
    void loadSites();
    return () => sitesRequest.current?.abort();
  }, [loadSites]);

  useEffect(() => {
    if (activeTab !== 'alerts') setOpenFeedRequest(0);
    if (activeTab !== 'dashboard' && activeTab !== 'alerts') void refreshOpenAlerts();
    return () => alertsRequest.current?.abort();
  }, [refreshOpenAlerts, activeTab]);

  function navigateToModule(target: NavModuleId, preset?: CallFilterPreset, site = siteFilter, tab?: string) {
    const guarded = guardRouteModule(target, user?.role);
    if (guarded !== target || (guarded === activeTab && !preset && !tab)) return;
    const runNavigate = () => {
      const normalizedTab = guarded !== 'calls' ? normalizeModuleTab(guarded, tab, user?.role) : undefined;
      const query = guarded === 'calls' && preset
        ? { ...preset, minSubtotal: preset.minSubtotal ?? preset.minCost }
        : null;
      pushedCallDrawerRef.current = false;
      setCallFilterPreset(query);
      setCallsRouteQuery(query);
      if (guarded === 'calls') setCallsEntry(entry => entry + 1);
      if (guarded === 'alerts' && tab === 'feed') setOpenFeedRequest(value => value + 1);
      const hash = formatRouteHash({ module: guarded, siteFilter: site, tab: normalizedTab, calls: query ?? undefined });
      if (window.location.hash !== hash) window.history.pushState(null, '', hash);
      syncedHash.current = window.location.hash;
      setSiteFilter(site);
      setActiveSubTab(normalizedTab);
      setActiveTab(guarded);
    };
    if (guarded !== activeTab || (guarded === 'alerts' && site !== siteFilter)) {
      confirmLeave(runNavigate);
    } else {
      runNavigate();
    }
  }

  const handleModuleSubTabChange = useCallback((nextTab: string) => {
    const normalized = normalizeModuleTab(activeTabRef.current, nextTab, user?.role);
    if (normalized === activeSubTabRef.current) return;
    setActiveSubTab(normalized);
    const hash = formatRouteHash({
      module: activeTabRef.current,
      siteFilter: siteFilterRef.current,
      tab: normalized,
    });
    if (window.location.hash !== hash) {
      window.history.replaceState(null, '', hash);
    }
    syncedHash.current = hash;
  }, [user?.role]);

  const handleCallsRouteQueryChange = useCallback((nextQuery: CallRouteQuery | null) => {
    const prevQuery = callsRouteQueryRef.current;
    const prevCallId = prevQuery?.callId ?? null;
    const nextCallId = nextQuery?.callId ?? null;

    if (activeTabRef.current === 'calls' && !prevCallId && nextCallId) {
      // F07: push a history entry when opening the call drawer so Back closes it.
      const nextHash = formatRouteHash({
        module: 'calls',
        siteFilter: siteFilterRef.current,
        calls: nextQuery ?? undefined,
      });
      if (window.location.hash !== nextHash) {
        window.history.pushState({ micasCallDrawer: true }, '', nextHash);
        pushedCallDrawerRef.current = true;
        syncedHash.current = nextHash;
      }
    } else if (activeTabRef.current === 'calls' && prevCallId && !nextCallId) {
      if (pushedCallDrawerRef.current || (window.history.state as { micasCallDrawer?: boolean } | null)?.micasCallDrawer) {
        pushedCallDrawerRef.current = false;
        window.history.back();
        return;
      }
    }

    setCallsRouteQuery(nextQuery);
  }, []);

  function toggleLoginMode() {
    const nextColorMode = loginMode === 'dark' ? 'light' : 'dark';
    writeStoredColorMode(nextColorMode);
    setLocalColorMode(nextColorMode);
  }

  function handleSignOut() {
    confirmLeave(() => void finishSignOut());
  }

  async function finishSignOut() {
    if (signOutState === 'pending') return;
    setSignOutState('pending');
    try {
      window.sessionStorage.setItem(PENDING_SIGN_OUT, '1');
    } catch { /* A blocked store still allows sign-out in this page. */ }

    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', signal: AbortSignal.timeout(15000) });
    } catch {
      setSignOutState('failed');
      return;
    }

    try {
      window.sessionStorage.removeItem(PENDING_SIGN_OUT);
    } catch { /* Storage is optional. */ }
    clearWorkspace('');
    if (!authStatus) retryStartup();
    setSignOutState('idle');
    const reduced = readPrefersReducedMotion();
    const exitMode: AuthTransitionMode = reduced ? 'exiting-reduced' : 'exiting';
    setTransitionMode(exitMode);
    scheduleTransitionEnd(reduced ? 180 : 900);
  }

  function handleAuthenticated(
    u: SessionUser,
    updatedCompanyName?: string,
    rect?: TouchscreenRect | null,
    mfaSetupRecommended?: boolean,
  ) {
    setSessionNotice('');
    if (updatedCompanyName) {
      setAuthStatus((prev) =>
        prev ? { ...prev, enterpriseName: updatedCompanyName, needsBootstrap: false } : prev
      );
    }
    setSkipLoginBoot(false);
    setOriginRect(rect ?? null);
    setMfaSetupBanner(Boolean(mfaSetupRecommended));

    // Mount dashboard & trigger authenticated data fetches immediately at t = 0ms
    setPreferences(u.appearance ?? {});
    setUser(u);

    const reduced = readPrefersReducedMotion();
    const enterMode: AuthTransitionMode = reduced ? 'entering-reduced' : 'entering';
    setTransitionMode(enterMode);
    scheduleTransitionEnd(reduced ? 180 : 1220, () => {
      mainContentRef.current?.focus({ preventScroll: true });
    });
  }

  if (signOutState !== 'idle') {
    return (
      <div className="min-h-screen glass-canvas flex items-center justify-center p-6">
        <div className="glass-panel rounded-[18px] p-5 max-w-sm text-sm text-slate-900 dark:text-slate-100 space-y-3">
          {signOutState === 'pending' ? <p role="status">Signing out…</p> : (
            <>
              <p role="alert">MiCAS could not confirm sign-out. Your session may still be active. Reconnect and try again before leaving this device.</p>
              <button type="button" autoFocus className="glass-btn-primary rounded-xl px-4 py-2" onClick={finishSignOut}>
                Retry sign-out
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  if (startupFailed) {
    return (
      <div className="min-h-screen glass-canvas flex items-center justify-center p-6">
        <div className="glass-panel rounded-[18px] p-5 max-w-sm text-sm text-slate-900 dark:text-slate-100 space-y-3">
          {sessionNotice && <p role="status">{sessionNotice}</p>}
          <p role="alert">MiCAS could not check your session or setup status. Check the connection and try again.</p>
          <button type="button" autoFocus onClick={retryStartup} className="glass-btn-primary px-3.5 py-2 rounded-[11px]">
            Retry connection
          </button>
        </div>
      </div>
    );
  }

  if (!authStatus || sessionRestoring) {
    return (
      <div className="min-h-screen glass-canvas flex items-center justify-center p-6">
        <div role="status" className="glass-panel rounded-[18px] px-6 py-4 text-xs text-slate-600 dark:text-slate-300 font-medium">
          Initializing MiCAS...
        </div>
      </div>
    );
  }

  const showAuthGate =
    !user || transitionMode === 'entering' || transitionMode === 'entering-reduced';
  const authGateElement = showAuthGate ? (
    <AuthGate
      key="micas-auth-gate"
      needsBootstrap={authStatus.needsBootstrap}
      bootstrapTokenRequired={authStatus.bootstrapTokenRequired}
      minPasswordLength={authStatus.minPasswordLength}
      envPasscodeActive={authStatus.envPasscodeActive}
      enterpriseName={authStatus.enterpriseName}
      defaultPbxLocation={authStatus.pbxLocation}
      defaultPbxHomeAreaCode={authStatus.pbxHomeAreaCode}
      defaultPbxIpAddress={authStatus.pbxIpAddress}
      defaultPbxSmdrPort={authStatus.pbxSmdrPort}
      areaCodes={authStatus.areaCodes}
      sessionNotice={sessionNotice}
      transitionMode={transitionMode}
      originRect={originRect}
      skipBoot={skipLoginBoot}
      colorMode={loginMode}
      defaultPhoneSoundEnabled={workspaceTheme.phoneSoundEnabled}
      onToggleColorMode={toggleLoginMode}
      onAuthenticated={handleAuthenticated}
    />
  ) : null;

  if (!user) {
    return <>{authGateElement}</>;
  }

  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (item.id === 'inspector') return !isDepartmentScopedRole(user.role);
    if (item.id === 'admin' || item.id === 'audit') {
      return user.role === 'Super Administrator' || user.role === 'System Administrator' || user.role === 'Auditor';
    }
    return true;
  });
  const activeNav = visibleNavItems.find((n) => n.id === activeTab) ?? visibleNavItems[0];
  const darkMode = activeTheme.colorMode === 'dark';

  function renderSidebarContent(isMobileDrawer: boolean, currentUser: SessionUser) {
    const collapsed = !isMobileDrawer && sidebarCollapsed;
    const ToggleIcon = isMobileDrawer ? X : collapsed ? PanelLeftOpen : PanelLeftClose;
    return (
      <>
        <div className={`app-brand ${collapsed ? 'app-brand-collapsed' : ''}`}>
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="app-brand-mark">
              <img src="/micas.png" alt="" className="h-6 w-6 shrink-0 rounded-md object-cover" />
            </span>
            {!collapsed && <span className="truncate font-display text-[17px] font-bold tracking-tight">MiCAS</span>}
          </div>
          <button type="button"
            onClick={() => isMobileDrawer ? setMobileNavOpen(false) : setSidebarCollapsed((value) => !value)}
            className="app-icon-button"
            aria-label={isMobileDrawer ? 'Close navigation' : collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={isMobileDrawer ? undefined : !collapsed}>
            <ToggleIcon size={16} aria-hidden="true" />
          </button>
        </div>

        <nav aria-label="Workspace" className="app-nav">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="app-nav-group" role="group" aria-label={group.label}>
              {!collapsed && <div className="app-nav-label" aria-hidden="true">{group.label}</div>}
              {group.items.map((id) => {
                const item = visibleNavItems.find((entry) => entry.id === id);
                if (!item) return null;
                const Icon = item.icon;
                const badge = id === 'alerts' && openAlertsCount > 0 ? openAlertsCount : null;
                return (
                  <button type="button" key={id} title={item.label}
                    aria-label={badge !== null ? `${item.label} ${badge > 99 ? '99+, ' : ''}${badge} open` : item.label}
                    aria-current={activeTab === id ? 'page' : undefined}
                    onMouseEnter={() => preloadNavModule(id)}
                    onFocus={() => preloadNavModule(id)}
                    onClick={() => {
                      navigateToModule(id);
                      if (isMobileDrawer) setMobileNavOpen(false);
                    }}
                    className={`app-nav-item ${collapsed ? 'app-nav-item-collapsed' : ''}`}>
                    <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                    {badge !== null && <span className="app-nav-badge" aria-hidden="true"> {badge > 99 ? '99+' : badge}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className={`app-account ${collapsed ? 'app-account-collapsed' : ''}`}>
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="app-avatar" aria-hidden="true">
              {currentUser.fullName.trim().split(/\s+/).slice(0, 2).map((name) => name[0]).join('').toUpperCase() || 'M'}
            </span>
            {!collapsed && (
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold">{currentUser.fullName}</p>
                <p className="truncate text-[11px] app-muted">{currentUser.role}</p>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <button type="button" className="app-icon-button" title="Account security & MFA" aria-label="Account security and MFA"
              onClick={() => {
                if (isMobileDrawer) setMobileNavOpen(false);
                setSecurityDialog('account');
              }}>
              <ShieldCheck size={15} aria-hidden="true" />
            </button>
            <button type="button" className="app-icon-button" title="Change password" aria-label="Change password"
              onClick={() => {
                if (isMobileDrawer) setMobileNavOpen(false);
                setChangePasswordOpen(true);
              }}>
              <KeyRound size={15} aria-hidden="true" />
            </button>
            <button type="button" className="app-icon-button" title="Sign out" aria-label="Sign out" onClick={() => void handleSignOut()}>
              <LogOut size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
        {!collapsed && (
          <div className="flex justify-center px-3 pb-3">
            <p className="app-credit-capsule">
              Developed by{' '}
              <a
                href="https://elmertech.work"
                target="_blank"
                rel="noopener noreferrer"
              >
                elmertech.work
              </a>
            </p>
          </div>
        )}
      </>
    );
  }

  const loginRevealAttr =
    transitionMode === 'entering' || transitionMode === 'entering-reduced'
      ? transitionMode
      : undefined;

  return (
    <ToastProvider>
      <div
        className="app-shell min-h-screen flex"
        data-login-reveal={loginRevealAttr}
      >
        <a href="#main" onClick={(event) => {
          event.preventDefault();
          mainContentRef.current?.focus();
        }} className="sr-only focus:not-sr-only skip-to-content">
          Skip to content
        </a>
        <aside data-app-sidebar="desktop"
          className={`app-rail hidden shrink-0 md:flex ${sidebarCollapsed ? 'app-rail-collapsed' : ''}`}>
          {renderSidebarContent(false, user)}
        </aside>

        <Drawer
          open={mobileNavOpen}
          onClose={() => setMobileNavOpen(false)}
          side="left"
          size="sm"
          ariaLabel="Workspace navigation"
          className="md:hidden"
          panelClassName="app-mobile-rail"
        >
          {renderSidebarContent(true, user)}
        </Drawer>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="app-topbar sticky z-20">
            <div className="flex min-w-0 items-center gap-3">
              <button type="button" onClick={() => setMobileNavOpen(true)} className="app-icon-button md:hidden"
                aria-label="Open navigation menu" aria-expanded={mobileNavOpen}>
                <Menu size={19} aria-hidden="true" />
              </button>
              <div className="min-w-0 max-[390px]:sr-only">
                <p className="truncate text-[11px] font-medium app-muted">{authStatus.enterpriseName || 'MiCAS'}</p>
                <p className="truncate text-sm font-semibold tracking-tight">{activeNav.label}</p>
              </div>
            </div>

            <div className="flex min-w-0 shrink-0 items-center gap-2">
              <div className="app-site-filter">
                <Building2 size={15} aria-hidden="true" />
                <select value={siteFilter} onChange={(event) => {
                  const site = event.target.value;
                  if (activeTab === 'alerts') {
                    confirmLeave(() => setSiteFilter(site));
                    return;
                  }
                  setSiteFilter(site);
                  if (activeTab === 'calls' && (callsRouteQuery?.siteId || callsRouteQuery?.exceptionGroup)) {
                    const next = { ...callsRouteQuery, siteId: undefined, exceptionGroup: undefined, page: undefined };
                    setCallsRouteQuery(next);
                    setCallFilterPreset(next);
                    setCallsEntry(entry => entry + 1);
                  }
                }} aria-label="Global site filter">
                  <option value="all">All sites</option>
                  {siteFilter !== 'all' && !sites.some(site => String(site.id) === siteFilter) && (
                    <option value={siteFilter}>Site #{siteFilter}</option>
                  )}
                  {sites.map((site) => <option key={site.id} value={String(site.id)}>{site.name}</option>)}
                </select>
              </div>
              <button type="button" className="app-icon-button relative inline-grid"
                title="Open alerts" aria-label={`Open alerts (${openAlertsCount})`} onClick={() => navigateToModule('alerts', undefined, siteFilter, 'feed')}>
                <Bell size={17} aria-hidden="true" />
                {openAlertsCount > 0 && <span aria-hidden="true" className="app-alert-dot" />}
              </button>
              <WorkspaceAppearance key={user.id} theme={activeTheme} preferences={preferences}
                original={appearanceOriginal} setOriginal={setAppearanceOriginal}
                onPreview={setPreferences} onDefaults={setWorkspaceTheme} />
            </div>
          </header>

          <main id="main" ref={mainContentRef} tabIndex={-1} className="app-content flex-1 flex flex-col focus:outline-none">
            {(siteListStatus === 'failed' || siteListStatus === 'retrying') && (
              <div className="glass-notice mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] px-4 py-2 text-xs">
                <span role="status">Couldn’t refresh site names. The current filter is still applied.</span>
                <button type="button" className="glass-btn-secondary px-3 py-2 rounded-[11px]"
                  disabled={siteListStatus === 'retrying'} onClick={() => void loadSites()}>
                  {siteListStatus === 'retrying' ? 'Refreshing sites…' : 'Retry site list'}
                </button>
              </div>
            )}
            {mfaSetupBanner && !user.mfaEnabled && (
              <div className="glass-notice mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] px-4 py-2 text-xs">
                <span role="status" className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0 text-[var(--dashboard-accent)]" aria-hidden="true" />
                  <span>Protect this privileged account by enabling two-factor authentication (TOTP).</span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="glass-btn-primary px-3 py-1.5 rounded-[10px] font-semibold"
                    onClick={() => setSecurityDialog('account')}
                  >
                    Set up MFA
                  </button>
                  <button
                    type="button"
                    className="glass-btn-secondary px-2.5 py-1.5 rounded-[10px]"
                    onClick={() => setMfaSetupBanner(false)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
            <div key={activeTab} className="ui-view-enter flex-1 flex flex-col min-h-0">
              <ViewErrorBoundary viewKey={activeTab}>
                <Suspense fallback={<ViewSkeleton />}>
            {activeTab === 'dashboard' && (
              <DashboardView
                siteFilter={siteFilter}
                darkMode={darkMode}
                accentHue={activeTheme.accentHue}
                userRole={user.role}
                onNavigate={(t, preset) => navigateToModule(t as NavModuleId, preset)}
                onAlertsChanged={refreshOpenAlerts}
                onAlertCount={updateAlertBadge}
                onOpenQuarantine={isDepartmentScopedRole(user.role) ? undefined : () => {
                  navigateToModule('inspector', undefined, siteFilter, 'quarantine');
                }}
              />
            )}
            {activeTab === 'calls' && (
              <CallRecordsView
                userRole={user.role}
                key={callsEntry}
                siteFilter={siteFilter}
                initialFilters={callFilterPreset}
                initialRouteQuery={callsRouteQuery}
                onRouteQueryChange={handleCallsRouteQueryChange}
                onClearInitialFilters={() => setCallFilterPreset(null)}
              />
            )}
            {activeTab === 'accounting' && (
              <AccountingTariffsView
                mode="accounting"
                userRole={user.role}
                onNavigateCalls={(preset) => {
                  // Accounting statements span all sites, including shared departments.
                  navigateToModule('calls', preset, 'all');
                }}
              />
            )}
            {activeTab === 'tariffs' && (
              <AccountingTariffsView
                mode="tariffs"
                userRole={user.role}
                routeTab={activeSubTab}
                onRouteTabChange={handleModuleSubTabChange}
              />
            )}
            {activeTab === 'pbx' && (
              <PbxOrganizationView
                mode="pbx"
                userRole={user.role}
                onSitesChanged={loadSites}
              />
            )}
            {activeTab === 'organization' && (
              <PbxOrganizationView
                mode="organization"
                userRole={user.role}
                routeTab={activeSubTab}
                onRouteTabChange={handleModuleSubTabChange}
                onSitesChanged={loadSites}
                onEnterpriseUpdated={(name) =>
                  setAuthStatus((prev) => (prev ? { ...prev, enterpriseName: name } : prev))
                }
              />
            )}
            {activeTab === 'reports' && (
              <ReportsAlertsView
                mode="reports"
                siteFilter={siteFilter}
                userRole={user.role}
                onNavigateCalls={(preset) => navigateToModule('calls', preset, preset.siteId ? siteFilter : 'all')}
              />
            )}
            {activeTab === 'alerts' && (
              <ReportsAlertsView
                key={siteFilter}
                mode="alerts"
                openFeedRequest={openFeedRequest}
                siteFilter={siteFilter}
                userRole={user.role}
                routeTab={activeSubTab}
                onRouteTabChange={handleModuleSubTabChange}
                onAlertCount={updateAlertBadge}
                onNavigateCalls={(preset) => navigateToModule('calls', preset)}
              />
            )}
            {activeTab === 'inspector' && !isDepartmentScopedRole(user.role) && (
              <SmdrInspectorView
                userRole={user.role}
                onAlertsChanged={refreshOpenAlerts}
                routeTab={activeSubTab}
                onRouteTabChange={handleModuleSubTabChange}
                siteFilter={siteFilter}
                onShowAllSites={() => setSiteFilter('all')}
              />
            )}
            {activeTab === 'audit' && <AuditLogsView currentUsername={user.username} />}
            {activeTab === 'admin' && (
              <AdminLinuxView
                currentUserId={user.id}
                uiTheme={workspacePreview ?? workspaceTheme}
                onThemePreview={setWorkspacePreview}
                preferences={appearanceOriginal ?? preferences}
                onPreviewDefaults={() => {
                  setAppearanceOriginal(preferences);
                  setPreferences({});
                }}
                userRole={user.role}
                routeTab={activeSubTab}
                onRouteTabChange={handleModuleSubTabChange}
                onThemeChange={setWorkspaceTheme}
                onDatabaseRestored={handleDatabaseRestored}
                onOpenAuditLogs={() => navigateToModule('audit')}
              />
            )}
            {activeTab === 'help' && (
              <HelpView
                userRole={user.role}
                onNavigate={(target) => navigateToModule(target)}
              />
            )}
                </Suspense>
              </ViewErrorBoundary>
            </div>
          </main>
        </div>

        <ChangePasswordModal
          open={changePasswordOpen}
          username={user.username}
          minPasswordLength={authStatus.minPasswordLength}
          onClose={() => setChangePasswordOpen(false)}
          onPasswordChanged={(updatedUser) => {
            setUser(updatedUser);
          }}
        />
        {securityDialog && (
          <AccountSecurityModal
            verifyOnly={securityDialog === 'verify'}
            user={user}
            onClose={() => setSecurityDialog(null)}
            onUserUpdated={(patch) => {
              setUser((prev) => (prev ? { ...prev, ...patch } : prev));
              if (patch.mfaEnabled) setMfaSetupBanner(false);
            }}
          />
        )}
      </div>
      {authGateElement}
    </ToastProvider>
  );
}
