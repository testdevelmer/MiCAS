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
  Moon,
  Network,
  PhoneCall,
  ScrollText,
  Settings,
  ShieldAlert,
  Sun,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AuthGate } from './components/AuthGate.tsx';
import type { AuthTransitionMode, TouchscreenRect } from './components/login/types.ts';
import { ChangePasswordModal } from './components/ChangePasswordModal.tsx';
import { Drawer } from './components/ui/Drawer.tsx';
import { ToastProvider } from './components/ui/ToastRegion.tsx';
import { ViewErrorBoundary } from './components/ui/ViewErrorBoundary.tsx';
import { apiFetch, setAuthToken, setUnauthorizedHandler } from './lib/api.ts';
import { isDepartmentScopedRole } from './lib/permissions.ts';
import {
  type CallRouteQuery,
  formatRouteHash,
  guardRouteModule,
  type NavModuleId,
  parseRouteHash,
} from './lib/router.ts';
import {
  applyUiThemeToDocument,
  DEFAULT_CLIENT_UI_THEME,
  normalizeUiTheme,
  readStoredColorMode,
  readSystemColorMode,
  writeStoredColorMode,
} from './lib/theme.ts';
import type { CallFilterPreset, SessionUser, UiThemeSettings } from './types/smdr.ts';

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

const FALLBACK_UI_THEME: UiThemeSettings = DEFAULT_CLIENT_UI_THEME;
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

function callRouteToPreset(query: CallRouteQuery): CallFilterPreset {
  return {
    view: query.view,
    direction: query.direction,
    destinationType: query.destinationType,
    billingStatus: query.billingStatus,
    outcome: query.outcome,
    search: query.search,
    searchField: query.searchField,
    searchOp: query.searchOp,
    startDate: query.startDate,
    endDate: query.endDate,
    minDur: query.minDur,
    afterHours: query.afterHours,
  };
}

function readPrefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export default function App() {
  const [authStatus, setAuthStatus] = useState<{
    needsBootstrap: boolean;
    envPasscodeActive: boolean;
    enterpriseName: string;
    pbxLocation?: string;
    pbxHomeAreaCode?: string;
    pbxIpAddress?: string;
    pbxSmdrPort?: number;
    areaCodes?: Array<{ area_code: string; area_name: string; region: string; subscriber_length: number }>;
    uiTheme?: UiThemeSettings;
  } | null>(null);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [sessionRestoring, setSessionRestoring] = useState(true);
  const [sessionNotice, setSessionNotice] = useState('');
  const [activeTab, setActiveTab] = useState<NavModuleId>(() => readStoredTab());
  const [callsRouteQuery, setCallsRouteQuery] = useState<CallRouteQuery | null>(() => readInitialCallsRoute());
  const [callFilterPreset, setCallFilterPreset] = useState<CallFilterPreset | null>(() => {
    const initial = readInitialCallsRoute();
    return initial ? callRouteToPreset(initial) : null;
  });
  const [quarantineSite, setQuarantineSite] = useState<{ id?: number; name?: string } | null>(null);
  const [simulatorPreset, setSimulatorPreset] = useState<{
    dialedNumber?: string;
    durationSec?: number;
    tariffPlanId?: number;
    direction?: string;
  } | null>(null);
  const [siteFilter, setSiteFilter] = useState<string>(() => readStoredSiteFilter());
  const [sites, setSites] = useState<Array<{ id: number; name: string }>>([]);
  const [alertBadge, setAlertBadge] = useState<{ user: SessionUser; site: string; count: number } | null>(null);
  const alertsRequest = useRef<AbortController | null>(null);
  const openAlertsCount = alertBadge?.user === user && alertBadge.site === siteFilter ? alertBadge.count : 0;
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => readStoredSidebarCollapsed());
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [uiTheme, setUiTheme] = useState<UiThemeSettings>(() => ({
    ...FALLBACK_UI_THEME,
    colorMode: readStoredColorMode() ?? readSystemColorMode() ?? FALLBACK_UI_THEME.colorMode,
  }));
  const [transitionMode, setTransitionMode] = useState<AuthTransitionMode>('none');
  const [originRect, setOriginRect] = useState<TouchscreenRect | null>(null);
  const [skipLoginBoot, setSkipLoginBoot] = useState(false);
  const transitionTimerRef = useRef<number | null>(null);
  const mainContentRef = useRef<HTMLElement | null>(null);
  const isHandlingHashChangeRef = useRef(false);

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
    setSessionNotice(notice);
    setActiveTab('dashboard');
    setSiteFilter('all');
    setSites([]);
    setCallsRouteQuery(null);
    setCallFilterPreset(null);
    setQuarantineSite(null);
    setSimulatorPreset(null);
    setAlertBadge(null);
    setChangePasswordOpen(false);
    setMobileNavOpen(false);
    try {
      window.sessionStorage.removeItem(ACTIVE_TAB_STORAGE_KEY);
      window.sessionStorage.removeItem(SITE_FILTER_STORAGE_KEY);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      // Ignore storage/history access errors
    }

    setUser(null);
    setOriginRect(null);
    setSkipLoginBoot(true);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => clearWorkspace('Your session expired or was revoked. Please sign in again.'));
    return () => setUnauthorizedHandler(null);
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
    }
  }, [user, activeTab]);

  useEffect(() => {
    if (!user) return;
    const handleHashChange = () => {
      const parsed = parseRouteHash(window.location.hash);
      if (!parsed) return;
      isHandlingHashChangeRef.current = true;
      const guarded = guardRouteModule(parsed.module, user.role);
      setActiveTab(guarded);
      setSiteFilter(parsed.siteFilter);
      if (guarded === 'calls') {
        const q = parsed.calls ?? null;
        setCallsRouteQuery(q);
        setCallFilterPreset(q ? callRouteToPreset(q) : null);
      } else {
        setCallsRouteQuery(null);
      }
      window.setTimeout(() => {
        isHandlingHashChangeRef.current = false;
      }, 0);
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [user]);

  function updateThemeState(next: unknown, options?: { respectLocalColorMode?: boolean }) {
    setUiTheme((prev) => {
      const normalized = normalizeUiTheme(next, prev ?? FALLBACK_UI_THEME);
      if (options?.respectLocalColorMode) {
        const preferred = readStoredColorMode() ?? readSystemColorMode();
        if (preferred) {
          return { ...normalized, colorMode: preferred };
        }
      }
      return normalized;
    });
  }

  useEffect(() => {
    applyUiThemeToDocument(uiTheme);
  }, [uiTheme]);

  useEffect(() => {
    const enterpriseName = authStatus?.enterpriseName;
    document.title = enterpriseName && enterpriseName !== 'MiCAS' ? `${enterpriseName} — MiCAS` : 'MiCAS';
  }, [authStatus?.enterpriseName]);

  const refreshAuthStatus = useCallback(() => {
    return apiFetch<{
      needsBootstrap: boolean;
      envPasscodeActive: boolean;
      enterpriseName: string;
      pbxLocation?: string;
      pbxHomeAreaCode?: string;
      pbxIpAddress?: string;
      pbxSmdrPort?: number;
      areaCodes?: Array<{ area_code: string; area_name: string; region: string; subscriber_length: number }>;
      uiTheme?: UiThemeSettings;
    }>('/api/v1/auth/status')
      .then((res) => {
        setAuthStatus(res);
        if (res.uiTheme) {
          updateThemeState(res.uiTheme, { respectLocalColorMode: true });
        }
      })
      .catch(() => setAuthStatus({ needsBootstrap: false, envPasscodeActive: false, enterpriseName: 'MiCAS' }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      refreshAuthStatus(),
      apiFetch<{ user: SessionUser }>('/api/v1/auth/me')
        .then((res) => {
          if (!cancelled && res?.user) {
            setUser(res.user);
          }
        })
        .catch(() => {
          // No active session cookie; remain on sign-in gate
        }),
    ]).finally(() => {
      if (!cancelled) {
        setSessionRestoring(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [refreshAuthStatus]);

  useEffect(() => {
    if (!user) return;
    try {
      window.sessionStorage.setItem(ACTIVE_TAB_STORAGE_KEY, activeTab);
      window.sessionStorage.setItem(SITE_FILTER_STORAGE_KEY, siteFilter);
      if (!isHandlingHashChangeRef.current) {
        const nextHash = formatRouteHash({
          module: activeTab,
          siteFilter,
          calls: activeTab === 'calls' ? callsRouteQuery ?? undefined : undefined,
        });
        if (window.location.hash !== nextHash) {
          window.history.replaceState(null, '', nextHash);
        }
      }
    } catch {
      // Ignore storage/history access errors
    }
  }, [user, activeTab, siteFilter, callsRouteQuery]);

  const loadSites = useCallback(() => {
    if (!user) return Promise.resolve();
    return apiFetch<{ sites: Array<{ id: number; name: string }> }>('/api/v1/organization')
      .then((res) => {
        setSites(res.sites);
        setSiteFilter((prev) =>
          prev === 'all' || res.sites.some((s) => String(s.id) === prev) ? prev : 'all'
        );
      })
      .catch(() => {});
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

  const handleDatabaseRestored = useCallback(async () => {
    clearWorkspace('Database restored. Sign in again with an account from the backup.');
    await refreshAuthStatus();
  }, [clearWorkspace, refreshAuthStatus]);

  useEffect(() => {
    loadSites();
  }, [loadSites]);

  useEffect(() => {
    if (activeTab !== 'dashboard') void refreshOpenAlerts();
    return () => alertsRequest.current?.abort();
  }, [refreshOpenAlerts, activeTab]);

  function navigateToModule(target: NavModuleId, preset?: CallFilterPreset) {
    const guarded = guardRouteModule(target, user?.role);
    if (guarded !== target && target === 'inspector') return;
    if (guarded === 'inspector') {
      setQuarantineSite(null);
    }
    if (guarded === 'calls') {
      setCallFilterPreset(preset ?? null);
      setCallsRouteQuery(
        preset
          ? {
              view: preset.view,
              direction: preset.direction,
              destinationType: preset.destinationType,
              billingStatus: preset.billingStatus,
              outcome: preset.outcome,
              search: preset.search,
              searchField: preset.searchField,
              searchOp: preset.searchOp,
              startDate: preset.startDate,
              endDate: preset.endDate,
              minDur: preset.minDur,
              afterHours: preset.afterHours,
            }
          : null,
      );
    } else {
      setCallsRouteQuery(null);
    }
    if (guarded !== activeTab) {
      try {
        const nextHash = formatRouteHash({
          module: guarded,
          siteFilter,
          calls:
            guarded === 'calls' && preset
              ? {
                  view: preset.view,
                  direction: preset.direction,
                  destinationType: preset.destinationType,
                  billingStatus: preset.billingStatus,
                  outcome: preset.outcome,
                  search: preset.search,
                  searchField: preset.searchField,
                  searchOp: preset.searchOp,
                  startDate: preset.startDate,
                  endDate: preset.endDate,
                  minDur: preset.minDur,
                  afterHours: preset.afterHours,
                }
              : undefined,
        });
        if (window.location.hash !== nextHash) {
          window.history.pushState(null, '', nextHash);
        }
      } catch {
        // Ignore history errors
      }
    }
    setActiveTab(guarded);
  }

  const handleCallsRouteQueryChange = useCallback((nextQuery: CallRouteQuery | null) => {
    setCallsRouteQuery(nextQuery);
  }, []);

  function toggleColorMode() {
    const current = uiTheme ?? FALLBACK_UI_THEME;
    const nextColorMode: UiThemeSettings['colorMode'] = current.colorMode === 'dark' ? 'light' : 'dark';
    writeStoredColorMode(nextColorMode);
    setUiTheme({ ...current, colorMode: nextColorMode });
  }

  function handleSignOut() {
    // Send logout before clearing the in-memory bearer token.
    void apiFetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => {
      // Clear local state regardless of server logout failure
    });

    clearWorkspace('');

    const reduced = readPrefersReducedMotion();
    const exitMode: AuthTransitionMode = reduced ? 'exiting-reduced' : 'exiting';
    setTransitionMode(exitMode);
    scheduleTransitionEnd(reduced ? 180 : 900);
  }

  function handleAuthenticated(
    u: SessionUser,
    updatedCompanyName?: string,
    rect?: TouchscreenRect | null
  ) {
    setSessionNotice('');
    if (updatedCompanyName) {
      setAuthStatus((prev) =>
        prev ? { ...prev, enterpriseName: updatedCompanyName, needsBootstrap: false } : prev
      );
    }
    setSkipLoginBoot(false);
    setOriginRect(rect ?? null);

    // Mount dashboard & trigger authenticated data fetches immediately at t = 0ms
    setUser(u);

    const reduced = readPrefersReducedMotion();
    const enterMode: AuthTransitionMode = reduced ? 'entering-reduced' : 'entering';
    setTransitionMode(enterMode);
    scheduleTransitionEnd(reduced ? 180 : 1220, () => {
      mainContentRef.current?.focus({ preventScroll: true });
    });
  }

  if (!authStatus || sessionRestoring) {
    return (
      <div className="min-h-screen glass-canvas flex items-center justify-center p-6">
        <div className="glass-panel rounded-[18px] px-6 py-4 text-xs text-slate-600 dark:text-slate-300 font-medium">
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
  const darkMode = uiTheme.colorMode === 'dark';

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
                  <button type="button" key={id} title={item.label} aria-label={item.label}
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
                    {badge !== null && <span className="app-nav-badge" aria-hidden="true">{badge > 99 ? '99+' : badge}</span>}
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
          <p className="px-3.5 pb-2.5 text-center text-[11px] app-muted">
            Developed by{' '}
            <a
              href="https://elmertech.work"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium hover:text-[var(--dashboard-accent)] underline underline-offset-2 transition-colors"
            >
              elmertech.work
            </a>
          </p>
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
        <a href="#main" className="sr-only focus:not-sr-only skip-to-content">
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
          <header className="app-topbar sticky top-0 z-20">
            <div className="flex min-w-0 items-center gap-3">
              <button type="button" onClick={() => setMobileNavOpen(true)} className="app-icon-button md:hidden"
                aria-label="Open navigation menu" aria-expanded={mobileNavOpen}>
                <Menu size={19} aria-hidden="true" />
              </button>
              <div className="min-w-0">
                <p className="truncate text-[11px] font-medium app-muted">{authStatus.enterpriseName || 'MiCAS'}</p>
                <p className="truncate text-sm font-semibold tracking-tight">{activeNav.label}</p>
              </div>
            </div>

            <div className="flex min-w-0 shrink-0 items-center gap-2">
              <div className="app-site-filter">
                <Building2 size={15} aria-hidden="true" />
                <select value={siteFilter} onChange={(event) => setSiteFilter(event.target.value)} aria-label="Global site filter">
                  <option value="all">All sites</option>
                  {sites.map((site) => <option key={site.id} value={String(site.id)}>{site.name}</option>)}
                </select>
              </div>
              <button type="button" className="app-icon-button relative hidden sm:inline-grid"
                title="Open alerts" aria-label={`Open alerts (${openAlertsCount})`} onClick={() => navigateToModule('alerts')}>
                <Bell size={17} aria-hidden="true" />
                {openAlertsCount > 0 && <span aria-hidden="true" className="app-alert-dot" />}
              </button>
              <button type="button" onClick={toggleColorMode} className="app-icon-button"
                aria-label="Toggle color theme" title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}>
                {darkMode ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
              </button>
            </div>
          </header>

          <main id="main" ref={mainContentRef} tabIndex={-1} className="app-content flex-1 focus:outline-none">
            <div key={activeTab} className="ui-view-enter">
              <ViewErrorBoundary viewKey={activeTab}>
                <Suspense fallback={<ViewSkeleton />}>
            {activeTab === 'dashboard' && (
              <DashboardView
                siteFilter={siteFilter}
                darkMode={darkMode}
                accentHue={uiTheme.accentHue}
                userRole={user.role}
                onNavigate={(t, preset) => navigateToModule(t as NavModuleId, preset)}
                onAlertsChanged={refreshOpenAlerts}
                onAlertCount={updateAlertBadge}
                onOpenQuarantine={isDepartmentScopedRole(user.role) ? undefined : () => {
                  setQuarantineSite(siteFilter === 'all' ? {} : {
                    id: Number(siteFilter),
                    name: sites.find((site) => String(site.id) === siteFilter)?.name,
                  });
                  setActiveTab('inspector');
                }}
              />
            )}
            {activeTab === 'calls' && (
              <CallRecordsView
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
                  setSiteFilter('all');
                  navigateToModule('calls', preset);
                }}
              />
            )}
            {activeTab === 'tariffs' && (
              <AccountingTariffsView
                mode="tariffs"
                userRole={user.role}
                simulatorPreset={simulatorPreset}
                onClearSimulatorPreset={() => setSimulatorPreset(null)}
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
                onNavigateCalls={(preset) => navigateToModule('calls', preset)}
              />
            )}
            {activeTab === 'alerts' && (
              <ReportsAlertsView
                mode="alerts"
                siteFilter={siteFilter}
                userRole={user.role}
                onAlertsChanged={refreshOpenAlerts}
                onNavigateCalls={(preset) => navigateToModule('calls', preset)}
              />
            )}
            {activeTab === 'inspector' && !isDepartmentScopedRole(user.role) && (
              <SmdrInspectorView
                userRole={user.role}
                onAlertsChanged={refreshOpenAlerts}
                key={quarantineSite ? 'quarantine' : 'live'}
                initialQuarantineSite={quarantineSite}
              />
            )}
            {activeTab === 'audit' && <AuditLogsView currentUsername={user.username} />}
            {activeTab === 'admin' && (
              <AdminLinuxView
                uiTheme={uiTheme ?? FALLBACK_UI_THEME}
                userRole={user.role}
                onThemeChange={updateThemeState}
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
          onClose={() => setChangePasswordOpen(false)}
          onPasswordChanged={(updatedUser) => {
            setUser(updatedUser);
          }}
        />
      </div>
      {authGateElement}
    </ToastProvider>
  );
}
