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
import { useCallback, useEffect, useRef, useState } from 'react';
import { AuthGate } from './components/AuthGate.tsx';
import type { AuthTransitionMode, TouchscreenRect } from './components/login/types.ts';
import { ChangePasswordModal } from './components/ChangePasswordModal.tsx';
import { apiFetch, setAuthToken, setUnauthorizedHandler } from './lib/api.ts';
import { isDepartmentScopedRole } from './lib/permissions.ts';
import { applyUiThemeToDocument, DEFAULT_CLIENT_UI_THEME, normalizeUiTheme } from './lib/theme.ts';
import type { CallFilterPreset, SessionUser, UiThemeSettings } from './types/smdr.ts';
import { AccountingTariffsView } from './views/AccountingTariffsView.tsx';
import { AdminLinuxView } from './views/AdminLinuxView.tsx';
import { AuditLogsView } from './views/AuditLogsView.tsx';
import { CallRecordsView } from './views/CallRecordsView.tsx';
import { DashboardView } from './views/DashboardView.tsx';
import { HelpView } from './views/HelpView.tsx';
import { PbxOrganizationView } from './views/PbxOrganizationView.tsx';
import { ReportsAlertsView } from './views/ReportsAlertsView.tsx';
import { SmdrInspectorView } from './views/SmdrInspectorView.tsx';

export type NavModuleId =
  | 'dashboard'
  | 'calls'
  | 'accounting'
  | 'tariffs'
  | 'pbx'
  | 'organization'
  | 'reports'
  | 'alerts'
  | 'inspector'
  | 'audit'
  | 'admin'
  | 'help';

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

function readStoredTab(): NavModuleId {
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
  const [callFilterPreset, setCallFilterPreset] = useState<CallFilterPreset | null>(null);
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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [savingColorMode, setSavingColorMode] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [uiTheme, setUiTheme] = useState<UiThemeSettings>(FALLBACK_UI_THEME);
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

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = null;
      }
      setTransitionMode('none');
      setOriginRect(null);
      setSkipLoginBoot(true);
      setUser(null);
      setActiveTab('dashboard');
      try {
        window.sessionStorage.removeItem(ACTIVE_TAB_STORAGE_KEY);
      } catch {
        // Ignore storage access errors
      }
      setSessionNotice('Your session expired or was revoked. Please sign in again.');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (!user) return;
    const isAdminTabAllowed =
      user.role === 'Super Administrator' || user.role === 'System Administrator' || user.role === 'Auditor';
    if (((activeTab === 'admin' || activeTab === 'audit') && !isAdminTabAllowed) ||
        (activeTab === 'inspector' && isDepartmentScopedRole(user.role))) {
      setActiveTab('dashboard');
    }
  }, [user, activeTab]);

  function updateThemeState(next: unknown) {
    setUiTheme((prev) => normalizeUiTheme(next, prev ?? FALLBACK_UI_THEME));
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
          updateThemeState(res.uiTheme);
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
    } catch {
      // Ignore storage access errors
    }
  }, [user, activeTab, siteFilter]);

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
    await Promise.all([refreshAuthStatus(), loadSites(), refreshOpenAlerts()]);
  }, [refreshAuthStatus, loadSites, refreshOpenAlerts]);

  useEffect(() => {
    loadSites();
  }, [loadSites]);

  useEffect(() => {
    if (activeTab !== 'dashboard') void refreshOpenAlerts();
    return () => alertsRequest.current?.abort();
  }, [refreshOpenAlerts, activeTab]);

  function navigateToModule(target: NavModuleId, preset?: CallFilterPreset) {
    if (target === 'inspector') {
      if (isDepartmentScopedRole(user?.role)) return;
      setQuarantineSite(null);
    }
    if (target === 'calls') {
      setCallFilterPreset(preset ?? null);
    }
    setActiveTab(target);
  }

  async function toggleColorMode() {
    if (savingColorMode) return;
    const current = uiTheme ?? FALLBACK_UI_THEME;
    const nextColorMode: UiThemeSettings['colorMode'] = current.colorMode === 'dark' ? 'light' : 'dark';
    const optimistic: UiThemeSettings = { ...current, colorMode: nextColorMode };
    updateThemeState(optimistic);

    const canPersistTheme =
      user?.role === 'Super Administrator' || user?.role === 'System Administrator';
    if (canPersistTheme) {
      setSavingColorMode(true);
      try {
        const res = await apiFetch<{ uiTheme: UiThemeSettings }>('/api/v1/system/theme', {
          method: 'PUT',
          body: JSON.stringify({ colorMode: nextColorMode }),
        });
        updateThemeState(res);
      } catch {
        updateThemeState(current);
      } finally {
        setSavingColorMode(false);
      }
    }
  }

  function handleSignOut() {
    // 1. Immediately invalidate server session (reads in-memory bearer token synchronously)
    void apiFetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => {
      // Clear local state regardless of server logout failure
    });

    // 2. Immediately clear client credentials, cached state, URL history state, and unmount workspace
    setAuthToken(null);
    alertsRequest.current?.abort();
    setSessionNotice('');
    setActiveTab('dashboard');
    setSiteFilter('all');
    setSites([]);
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

    // 3. Unmount sensitive dashboard immediately before playing scrubbed reverse transition
    setUser(null);
    setOriginRect(null);
    setSkipLoginBoot(true);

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
          <p className="px-3.5 pb-2.5 text-center text-[10px] app-muted">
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
    <>
      <div
        className="app-shell min-h-screen flex"
        data-login-reveal={loginRevealAttr}
      >
      <aside data-app-sidebar="desktop"
        className={`app-rail hidden shrink-0 md:flex ${sidebarCollapsed ? 'app-rail-collapsed' : ''}`}>
        {renderSidebarContent(false, user)}
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden" onKeyDown={(event) => {
          if (event.key === 'Escape') setMobileNavOpen(false);
        }}>
          <div className="fixed inset-0 bg-slate-950/65 ui-backdrop-enter" onClick={() => setMobileNavOpen(false)} />
          <aside className="app-mobile-rail relative z-10 flex w-64 max-w-[85vw] flex-col ui-drawer-left-enter"
            role="dialog" aria-modal="true" aria-label="Workspace navigation">
            {renderSidebarContent(true, user)}
          </aside>
        </div>
      )}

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
            <button type="button" onClick={toggleColorMode} disabled={savingColorMode} className="app-icon-button"
              aria-label="Toggle color theme" title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}>
              {darkMode ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
            </button>
          </div>
        </header>

        <main ref={mainContentRef} tabIndex={-1} className="app-content flex-1 focus:outline-none">
          <div key={activeTab} className="ui-view-enter">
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
                onOpenAuditLogs={() => setActiveTab('audit')}
              />
            )}
            {activeTab === 'help' && (
              <HelpView
                userRole={user.role}
                onNavigate={(target) => navigateToModule(target)}
              />
            )}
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
    </>
  );
}
