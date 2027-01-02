import { WorkspaceFeedback } from '../components/ui/WorkspaceFeedback.tsx';
import { ViewState } from '../components/ui/ViewState.tsx';
import { departmentLabel } from '../lib/departmentLabel.ts';
import { BACKUP_LIMIT, uploadLimitMessage } from '../lib/upload-limits.ts';
import { Tabs, tabPanelProps } from '../components/ui/Tabs.tsx';
import { WIZARD_STEPS, ACCEPTANCE_ITEMS, type CommissioningState } from '../lib/commissioning.ts';
import {
  Activity,
  Archive,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Database,
  Download,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
  UserPlus,
} from 'lucide-react';
import { useUnsavedChanges } from '../lib/unsavedChanges.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiDownload, apiFetch, setAuthToken } from '../lib/api.ts';
import { formatServerTime } from '../lib/date.ts';
import { MIVB_SMDR_GOLDEN_RULES } from '../lib/mivbGuidelines.ts';
import { isDepartmentScopedRole } from '../lib/permissions.ts';
import { AccentPicker, GlassControls } from '../components/WorkspaceAppearance.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import { normalizeUiTheme } from '../lib/theme.ts';
import type { SecuritySummary, UiThemeSettings, UserAppearance, UserRole } from '../types/smdr.ts';

interface DataRetentionPolicy {
  enabled: boolean;
  rawRecordsDays: number;
  callRecordsDays: number;
  eventsAndAlertsDays: number;
  auditLogsDays: number;
  spoolRetentionDays: number;
  backupRetentionCount: number;
  archiveBeforePurge: boolean;
  lastRunAt: string | null;
  lastRunSummary: string | null;
}

const retentionFields = [
  { key: 'rawRecordsDays', id: 'raw-days', label: 'Raw SMDR (Days)', min: 7, max: 3650 },
  { key: 'callRecordsDays', id: 'call-days', label: 'Call Records (Days)', min: 30, max: 3650 },
  { key: 'eventsAndAlertsDays', id: 'events-days', label: 'Alerts & Events (Days)', min: 7, max: 3650 },
  { key: 'auditLogsDays', id: 'audit-days', label: 'Audit Logs (Days)', min: 90, max: 3650 },
  { key: 'spoolRetentionDays', id: 'spool-days', label: 'Disk Spool (Days)', min: 1, max: 3650 },
  { key: 'backupRetentionCount', id: 'backup-count', label: 'Keep DB Backups', min: 3, max: 365 },
] as const;
type RetentionKey = typeof retentionFields[number]['key'];
type RetentionDraft = Omit<DataRetentionPolicy, RetentionKey> & Record<RetentionKey, string | number>;

function invalidRetentionValue(value: string | number, min: number, max: number) {
  const n = Number(value);
  return value === '' || !Number.isInteger(n) || (n !== 0 && (n < min || n > max));
}

interface DataRetentionPreview {
  previewId: string;
  checkedAt: string;
  policy: DataRetentionPolicy;
  counts: {
    rawRecords: number;
    callLegs: number;
    callCharges: number;
    callRecords: number;
    skippedOpenPeriodCalls: number;
    parseErrors: number;
    pbxEvents: number;
    acknowledgedAlerts: number;
    auditLogs: number;
    backupsToPrune: number;
    spoolSegmentsToPrune?: number;
    spoolBytesToPrune?: number;
  };
  totalDatabaseRows: number;
}

type StoredFile = { folder: 'backups' | 'archives'; fileName: string };
type FileAction = 'create' | 'download-new' | StoredFile;

interface ArchiveFileItem {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
}

interface AdminOverview {
  users: Array<{
    id: number;
    username: string;
    accessRevision: string;
    full_name: string;
    email: string;
    role: UserRole;
    department_id?: number | null;
    active: number;
    last_login_at: string | null;
    password_changed_at?: string | null;
  }>;
  departments?: Array<{
    id: number;
    name: string;
    division: string;
    site_id: number | null;
    site_name: string | null;
    revision: string;
  }>;
  backups: Array<{
    fileName: string;
    sizeBytes: number;
    createdAt: string;
    contents?: string;
    status?: string;
  }>;
  archives?: ArchiveFileItem[];
  retentionPolicy: DataRetentionPolicy;
  retentionRevision: string;
  services?: Array<{
    unit: string;
    fn: string;
    state: string;
    detail: string;
  }>;
  spoolSizeBytes: number;
  uiTheme?: UiThemeSettings;
}

const DEFAULT_RETENTION_POLICY: DataRetentionPolicy = {
  enabled: false,
  rawRecordsDays: 90,
  callRecordsDays: 0,
  eventsAndAlertsDays: 180,
  auditLogsDays: 0,
  spoolRetentionDays: 14,
  backupRetentionCount: 14,
  archiveBeforePurge: true,
  lastRunAt: null,
  lastRunSummary: null,
};

interface DoctorCheck {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

const RBAC_MATRIX: Array<{ role: string; calls: string; billing: string; pbx: string; admin: string }> = [
  { role: 'Super Administrator', calls: 'All Sites', billing: 'Full Write', pbx: 'Full Write', admin: 'Full + Users' },
  { role: 'System Administrator', calls: 'All Sites', billing: 'Re-rate & Rules', pbx: 'Full Write', admin: 'System, Appearance & Backups' },
  { role: 'Billing Administrator', calls: 'All Sites', billing: 'Full Write', pbx: 'Assign Tariffs', admin: 'No' },
  { role: 'Department Manager', calls: 'Own Dept', billing: 'Dept Chargeback', pbx: 'Read', admin: 'No' },
  { role: 'Supervisor', calls: 'Own Dept', billing: 'Read + Ack Alerts', pbx: 'Read', admin: 'No' },
  { role: 'Auditor', calls: 'All Sites', billing: 'Read Only', pbx: 'Read Only', admin: 'Read Audit/Doctor' },
  { role: 'Report Viewer', calls: 'Read Only', billing: 'Reports Only', pbx: 'Read Only', admin: 'No' },
  { role: 'Employee', calls: 'Own Dept', billing: 'Read Only', pbx: 'Read Only', admin: 'No' },
];

const preferenceLabels: Record<keyof UserAppearance, string> = {
  accentHue: 'accent', colorMode: 'color mode', glassBlurPx: 'blur', glassTintPct: 'opacity',
};

type DefaultChanges = UserAppearance & { phoneSoundEnabled?: boolean };

type Operator = AdminOverview['users'][number];
type AccessDepartment = NonNullable<AdminOverview['departments']>[number];

interface AdminLinuxViewProps {
  currentUserId: number;
  preferences: UserAppearance;
  onPreviewDefaults: () => void;
  uiTheme: UiThemeSettings;
  userRole?: UserRole;
  routeTab?: string;
  onRouteTabChange?: (tab: string) => void;
  onThemePreview: (preview: UiThemeSettings | null) => void;
  onThemeChange: (next: UiThemeSettings) => void;
  onDatabaseRestored?: (collectorsStarted: boolean) => void;
  onOpenAuditLogs?: () => void;
}

export function AdminLinuxView({
  currentUserId,
  preferences, onPreviewDefaults,
  uiTheme,
  userRole,
  routeTab,
  onRouteTabChange,
  onThemeChange, onThemePreview,
  onDatabaseRestored,
}: AdminLinuxViewProps) {
  const isAuditor = userRole === 'Auditor';
  const isSuperAdmin = !userRole || userRole === 'Super Administrator';
  type AdminTabId = 'users' | 'system' | 'backups' | 'commissioning';
  const resolveAdminTab = (raw?: string): AdminTabId =>
    raw === 'system' || raw === 'backups' || raw === 'commissioning' ? raw : 'users';
  const [subTab, setSubTabState] = useState<AdminTabId>(() => resolveAdminTab(routeTab));
  useEffect(() => {
    setSubTabState(resolveAdminTab(routeTab));
  }, [routeTab]);
  const setSubTab = (next: AdminTabId) => {
    if (onRouteTabChange) {
      onRouteTabChange(next);
    } else {
      setSubTabState(next);
    }
  };
  const [data, setData] = useState<AdminOverview | null>(null);
  const [doctor, setDoctor] = useState<{ checkedAt: string; checks: DoctorCheck[] } | null>(null);
  const [doctorLoading, setDoctorLoading] = useState(false);
  const [securitySummary, setSecuritySummary] = useState<SecuritySummary | null>(null);
  const [securityLoading, setSecurityLoading] = useState(false);
  const [commissioning, setCommissioning] = useState<CommissioningState | null>(null);
  const [checklistError, setChecklistError] = useState('');
  const [savingChecklist, setSavingChecklist] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [themeSaving, setThemeSaving] = useState(false);
  const [refreshingTheme, setRefreshingTheme] = useState(false);
  const [themeStatus, setThemeStatus] = useState('');
  const lastSavedTheme = useRef(uiTheme);
  const themeRevision = useRef(0);
  const themeRequest = useRef<AbortController | null>(null);
  const pendingTheme = useRef<DefaultChanges | null>(null);
  const themeTimer = useRef<number | undefined>(undefined);
  useUnsavedChanges(themeSaving, 'workspace-defaults');
  useEffect(() => {
    if (!themeSaving) lastSavedTheme.current = uiTheme;
  }, [themeSaving, uiTheme]);
  const overrides = (Object.keys(preferences) as (keyof UserAppearance)[]).map(key => preferenceLabels[key]);

  // Storage estimator
  const [dailyRecords, setDailyRecords] = useState(20000);
  const [retentionMonths, setRetentionMonths] = useState(12);
  const [kbPerRecord, setKbPerRecord] = useState(3);

  // Add user form
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('Billing Administrator');
  const [newDepartment, setNewDepartment] = useState<AccessDepartment>();
  const departmentId = newDepartment ? String(newDepartment.id) : '';
  const departmentsById = useMemo(
    () => new Map((data?.departments ?? []).map(d => [d.id, d])),
    [data?.departments],
  );
  const newDepartmentStale = !!newDepartment && newDepartment.revision !== departmentsById.get(newDepartment.id)?.revision;
  function departmentName(id?: number | null) {
    const department = id && departmentsById.get(id);
    return department ? departmentLabel(department) : id ? 'Unavailable' : 'Unassigned';
  }
  const [password, setPassword] = useState('');

  // Backup & Restore state
  const [fileError, setFileError] = useState('');
  const [selectedBackupFile, setSelectedBackupFile] = useState<File | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<File | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [fileAction, setFileAction] = useState<FileAction | null>(null);
  const fileRequest = useRef<AbortController | null>(null);
  const [transferFailure, setTransferFailure] = useState<{ message: string; retry?: StoredFile } | null>(null);
  const fileBusy = fileAction !== null || restoring;
  const transferErrorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (transferFailure) transferErrorRef.current?.focus();
  }, [transferFailure]);
  const [creatingUser, setCreatingUser] = useState(false);
  const [createError, setCreateError] = useState('');
  const [assigningDeptUserId, setAssigningDeptUserId] = useState<number | null>(null);
  const [togglingUserId, setTogglingUserId] = useState<number | null>(null);
  const [confirmDeactivateUser, setConfirmDeactivateUser] = useState<Operator | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  // The native file input is unmounted when the Backups tab closes.
  useEffect(() => {
    if (subTab !== 'backups') {
      setSelectedBackupFile(null);
      setRestoreTarget(null);
      setFileError('');
    }
  }, [subTab]);


  // Admin password reset state
  const [resetTarget, setResetTarget] = useState<Operator | null>(null);
  const [resetError, setResetError] = useState('');
  const [resetConflict, setResetConflict] = useState(false);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetSaving, setResetSaving] = useState(false);

  // Retention & archival state
  const [retentionPolicy, setRetentionPolicy] = useState<RetentionDraft>(DEFAULT_RETENTION_POLICY);
  const [draftRevision, setDraftRevision] = useState('');
  const [retentionNotice, setRetentionNotice] = useState('');
  const runButton = useRef<HTMLButtonElement>(null);
  const cancelRunButton = useRef<HTMLButtonElement>(null);
  const restoreRunFocus = useRef(false);
  const [retentionPreview, setRetentionPreview] = useState<DataRetentionPreview | null>(null);
  const [archives, setArchives] = useState<ArchiveFileItem[]>([]);
  const [retentionError, setRetentionError] = useState('');
  const [retentionLoading, setRetentionLoading] = useState(false);
  const [retentionSaving, setRetentionSaving] = useState(false);
  const [retentionRunning, setRetentionRunning] = useState(false);
  const [confirmRetentionRun, setConfirmRetentionRun] = useState(false);
  const retentionBusy = retentionLoading || retentionSaving || retentionRunning;

  // Commissioning SMDR Options reference filter
  const [guidelineFilter, setGuidelineFilter] = useState<'all' | 'required' | 'disable' | 'optional'>('all');
  const [guidelineSearch, setGuidelineSearch] = useState('');

  const mountedRef = useRef(true);
  const overviewRequest = useRef(0);
  const overviewAbort = useRef<AbortController | null>(null);
  const [overviewError, setOverviewError] = useState('');
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [retentionEdited, setRetentionEdited] = useState(false);
  const retentionRevision = useRef(0);
  const retentionConflict = Boolean(data && draftRevision !== data.retentionRevision);
  const invalidField = retentionFields.find(({ key, min, max }) => invalidRetentionValue(retentionPolicy[key], min, max));
  const blockRetention = retentionBusy || retentionConflict || Boolean(invalidField) || !draftRevision;
  useEffect(() => {
    if (retentionBusy || subTab !== 'backups') return;
    if (confirmRetentionRun) {
      const cancel = cancelRunButton.current;
      cancel?.focus({ preventScroll: true });
      cancel?.closest('[role="group"]')?.scrollIntoView({ block: 'center', behavior: 'instant' });
    } else if (restoreRunFocus.current) {
      runButton.current?.focus();
    }
    restoreRunFocus.current = false;
  }, [confirmRetentionRun, retentionBusy, subTab]);

  function restoreSavedRetention() {
    if (!data) return;
    retentionRevision.current++;
    setRetentionPolicy(data.retentionPolicy);
    setDraftRevision(data.retentionRevision);
    setRetentionEdited(false);
    setRetentionPreview(null);
    setConfirmRetentionRun(false);
    setRetentionError('');
    setRetentionNotice('');
  }

  const [departmentDrafts, setDepartmentDrafts] = useState<Record<number, { original: number | null; department: AccessDepartment; accessRevision: string }>>({});
  const retryOverview = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (overviewError && !confirmDeactivateUser && !resetTarget) retryOverview.current?.focus();
  }, [overviewError, confirmDeactivateUser, resetTarget]);
  const changingAccess = overviewLoading || !!overviewError || assigningDeptUserId !== null || togglingUserId !== null;
  useUnsavedChanges(Boolean(username || fullName || email || password || departmentId || resetNewPassword || resetConfirmPassword ||
    Object.keys(departmentDrafts).length || retentionEdited), 'admin-drafts');

  // A pending admin action may call an older render's loadOverview after
  // the operator has started editing. Read draft flags from the latest commit.
  const draftState = useRef({ retentionEdited, draftRevision, themeSaving });
  useLayoutEffect(() => {
    draftState.current = { retentionEdited, draftRevision, themeSaving };
  }, [retentionEdited, draftRevision, themeSaving]);

  async function loadOverview() {
    const request = ++overviewRequest.current;
    overviewAbort.current?.abort();
    const controller = new AbortController();
    overviewAbort.current = controller;
    setOverviewLoading(true);
    const policyRevision = retentionRevision.current;
    const revision = themeRevision.current;
    try {
      // A preview scans historical records and disk captures. Only calculate it on request.
      const res = await apiFetch<AdminOverview>('/api/v1/admin/overview?includeAudit=0', { signal: controller.signal });
      if (request !== overviewRequest.current) return;
      setOverviewError('');
      setData(res);
      // Preserve drafts until a successful save or an explicit conflict resolution.
      setArchives(res.archives ?? []);
      if (policyRevision === retentionRevision.current) {
        if (!draftState.current.retentionEdited) {
          setRetentionPolicy(res.retentionPolicy);
          setDraftRevision(res.retentionRevision);
        } else {
          const { lastRunAt, lastRunSummary } = res.retentionPolicy;
          setRetentionPolicy(prev => ({ ...prev, lastRunAt, lastRunSummary }));
        }
        if (res.retentionRevision !== draftState.current.draftRevision) {
          setConfirmRetentionRun(false);
          setRetentionPreview(null);
        }
      }
      if (res.uiTheme && revision === themeRevision.current && !draftState.current.themeSaving) {
        lastSavedTheme.current = normalizeUiTheme(res.uiTheme, uiTheme);
        onThemeChange(lastSavedTheme.current);
      }
    } catch (err) {
      if (request === overviewRequest.current) setOverviewError(err instanceof Error ? err.message : 'Unable to load administration panel');
    } finally {
      if (request === overviewRequest.current) setOverviewLoading(false);
    }
  }

  async function runDoctor() {
    if (doctorLoading) return;
    setDoctorLoading(true);
    setSecurityLoading(true);
    setErrorMsg('');
    try {
      const [docRes, secRes] = await Promise.all([
        apiFetch<{ checkedAt: string; checks: DoctorCheck[] }>('/api/v1/admin/doctor'),
        apiFetch<SecuritySummary>('/api/v1/admin/security-summary').catch(() => null),
      ]);
      if (mountedRef.current) {
        setDoctor(docRes);
        if (secRes) setSecuritySummary(secRes);
      }
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to run system diagnostics');
    } finally {
      if (mountedRef.current) {
        setDoctorLoading(false);
        setSecurityLoading(false);
      }
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    void loadOverview();
    return () => {
      mountedRef.current = false;
      fileRequest.current?.abort();
      overviewRequest.current++;
      overviewAbort.current?.abort();
      window.clearTimeout(themeTimer.current);
      themeRequest.current?.abort();
      pendingTheme.current = null;
      onThemePreview(null);
    };
  }, []);

  useEffect(() => {
    if (subTab === 'system' && !doctor) {
      runDoctor();
    }
  }, [subTab]);

  // Keep at most one request and one merged set of newer edits. Acknowledging
  // an earlier slider value must not replace the live preview during a drag.
  function persistTheme(changes: DefaultChanges, sliding = false) {
    themeRevision.current++;
    pendingTheme.current = { ...pendingTheme.current, ...changes };
    setThemeSaving(true);
    setThemeStatus('');
    onThemePreview({ ...uiTheme, ...pendingTheme.current });
    window.clearTimeout(themeTimer.current);
    if (sliding) themeTimer.current = window.setTimeout(flushTheme, 350);
    else flushTheme();
  }

  function flushTheme() {
    window.clearTimeout(themeTimer.current);
    themeTimer.current = undefined;
    if (!pendingTheme.current || themeRequest.current) return;
    const changes = pendingTheme.current;
    pendingTheme.current = null;
    const controller = new AbortController();
    themeRequest.current = controller;
    const { signal } = controller;
    const { colorMode, accentHue, glassBlurPx, glassTintPct, phoneSoundEnabled } = lastSavedTheme.current;
    const expectedDefaults = { colorMode, accentHue, glassBlurPx, glassTintPct, phoneSoundEnabled };
    void apiFetch<{ uiTheme: UiThemeSettings }>('/api/v1/system/theme', {
      method: 'PUT', signal, body: JSON.stringify({ ...changes, expectedDefaults }),
    }).then(result => {
      if (signal.aborted) return;
      lastSavedTheme.current = normalizeUiTheme(result.uiTheme);
      onThemeChange(lastSavedTheme.current);
      if (!pendingTheme.current) setThemeStatus('Workspace defaults saved.');
    }).catch(async err => {
      if (signal.aborted) return;
      // A failed response can also mean the write committed. Re-read the server
      // before accepting another edit, dropping queued edits based on stale data.
      pendingTheme.current = null;
      setRefreshingTheme(true);
      try {
        const latest = await apiFetch<UiThemeSettings>('/api/v1/system/theme', { signal });
        if (signal.aborted) return;
        lastSavedTheme.current = normalizeUiTheme(latest);
        onThemeChange(lastSavedTheme.current);
        setThemeStatus(err instanceof ApiError && err.status === 409
          ? 'Workspace defaults changed elsewhere. Latest settings loaded. Review them before editing again.'
          : 'Save could not be confirmed. Latest settings loaded. Review your changes.');
      } catch {
        if (!signal.aborted) setThemeStatus('Could not save or reload workspace defaults. Refresh before trying again.');
      }
    }).finally(() => {
      if (signal.aborted) return;
      themeRequest.current = null;
      setRefreshingTheme(false);
      if (pendingTheme.current) {
        if (themeTimer.current === undefined) flushTheme();
        return;
      }
      onThemePreview(null);
      setThemeSaving(false);
    });
  }

  async function handleFileAction(action: FileAction) {
    if (fileRequest.current || restoring || restoreTarget || isAuditor) return;
    if (!isSuperAdmin && (action === 'download-new' || (typeof action !== 'string' && action.folder === 'backups'))) return;
    const controller = new AbortController();
    fileRequest.current = controller;
    setFileAction(action);
    setNotice('');
    setErrorMsg('');
    setTransferFailure(null);
    let file = typeof action === 'string' ? undefined : action;
    try {
      if (!file) {
        // Keep snapshot creation separate from transfer. A failed GET can
        // then be retried without creating or rotating another snapshot.
        const { fileName } = await apiFetch<{ fileName: string }>('/api/v1/admin/backup', {
          method: 'POST', signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!fileName) throw new Error('Missing snapshot filename.');
        void loadOverview();
        if (action === 'create') {
          setNotice(`Database backup snapshot created: ${fileName}`);
          return;
        }
        file = { folder: 'backups', fileName };
      }
      const { folder, fileName } = file;
      await apiDownload(`/api/v1/admin/${folder}/${encodeURIComponent(fileName)}`, fileName, controller.signal);
      if (!controller.signal.aborted) setNotice(`Download started for ${fileName}.`);
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : 'File request failed.';
      if (!file) {
        if (err instanceof ApiError && err.status < 500 && err.status !== 408) {
          setErrorMsg(message);
        } else {
          setErrorMsg('Snapshot creation could not be confirmed. Check Backups for a new file before creating another.');
          void loadOverview();
        }
      } else if (err instanceof ApiError && err.status === 404) {
        const { folder, fileName } = file;
        if (folder === 'backups') {
          setData(prev => prev && ({ ...prev, backups: prev.backups.filter(b => b.fileName !== fileName) }));
        } else {
          setArchives(prev => prev.filter(a => a.fileName !== fileName));
        }
        setTransferFailure({ message: `${fileName} is no longer available. Check the refreshed file list.` });
        void loadOverview();
      } else {
        const prefix = action === 'download-new' ? 'Snapshot created. ' : '';
        setTransferFailure({ message: `${prefix}Could not download ${file.fileName}. ${message}`, retry: file });
      }
    } finally {
      fileRequest.current = null;
      if (mountedRef.current) setFileAction(null);
    }
  }

  function downloadButton(folder: StoredFile['folder'], fileName: string, size: number) {
    if (!size) return <span className="app-muted">Unavailable</span>;
    const pending = fileAction && typeof fileAction !== 'string' &&
      fileAction.folder === folder && fileAction.fileName === fileName;
    return (
      <button type="button" disabled={fileBusy || !!restoreTarget} aria-busy={Boolean(pending)}
        onClick={() => void handleFileAction({ folder, fileName })}
        aria-label={`Download ${fileName}`}
        className="glass-btn-secondary inline-flex items-center gap-1 px-2 py-1 font-medium whitespace-nowrap disabled:opacity-60">
        <Download aria-hidden="true" className="w-3.5 h-3.5" />
        <span>{pending ? 'Downloading…' : 'Download'}</span>
      </button>
    );
  }

  async function handleRestoreBackupUpload() {
    if (!isSuperAdmin || !restoreTarget || restoring) return;
    if (restoreTarget !== selectedBackupFile || restoreTarget !== restoreInputRef.current?.files?.[0]) {
      setRestoreTarget(null);
      setSelectedBackupFile(null);
      setFileError('The file selection changed. Choose the backup again.');
      return;
    }
    setRestoring(true);
    setNotice('');
    setErrorMsg('');
    setFileError('');
    try {
      const fd = new FormData();
      fd.append('backup', restoreTarget);
      const result = await apiFetch<{ collectorsStarted: boolean }>('/api/v1/admin/backups/restore', {
        method: 'POST',
        body: fd,
      });
      if (!mountedRef.current) return;
      onDatabaseRestored?.(result.collectorsStarted);
    } catch (err) {
      if (mountedRef.current) {
        setFileError(err instanceof ApiError && err.status < 500
          ? err.message : 'Could not confirm the restore. Check the database and audit log before trying again.');
      }
    } finally {
      if (mountedRef.current) {
        setRestoreTarget(null);
        setRestoring(false);
      }
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    if (creatingUser || changingAccess || newDepartmentStale) return;
    setNotice('');
    setErrorMsg('');
    setCreateError('');
    if (username.trim().length < 3 || fullName.trim().length < 2) {
      setCreateError('Enter at least 3 characters for the username and 2 for the full name, excluding outer spaces.');
      return;
    }
    setCreatingUser(true);
    const requiresDepartment = isDepartmentScopedRole(role);
    try {
      await apiFetch('/api/v1/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username,
          fullName,
          email,
          role,
          departmentId: requiresDepartment ? newDepartment?.id : null,
          expectedDepartmentRevision: requiresDepartment ? newDepartment?.revision : undefined,
          password,
        }),
      });
      if (!mountedRef.current) return;
      setUsername('');
      setFullName('');
      setEmail('');
      setPassword('');
      setNewDepartment(undefined);
      setNotice('Operator account created.');
      void loadOverview();
    } catch (err) {
      if (!mountedRef.current) return;
      setCreateError(err instanceof Error ? err.message : 'Failed to create operator account');
      if (requiresDepartment && err instanceof ApiError && [404, 409].includes(err.status)) await loadOverview();
    } finally {
      if (mountedRef.current) setCreatingUser(false);
    }
  }

  function departmentForm(operator: Operator) {
    const { id, username, department_id } = operator;
    const draft = departmentDrafts[id];
    const selected = String(draft?.department.id ?? department_id ?? '');
    const proposed = departmentsById.get(Number(selected));
    if (draft && (draft.original !== (department_id ?? null) || draft.accessRevision !== operator.accessRevision ||
        draft.department.revision !== proposed?.revision)) {
      return (
        <div className="mt-1 text-xs whitespace-normal [overflow-wrap:anywhere] space-y-1">
          <p role="alert">Access details changed. Current department <strong>{departmentName(department_id)}</strong>.
            Your selection was <strong>{departmentLabel(draft.department)}</strong>.
            {proposed ? ` Latest option is ${departmentLabel(proposed)}.` : ' That department is no longer available.'}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={changingAccess} className="underline" onClick={() => {
              const next = { ...departmentDrafts };
              delete next[id];
              setDepartmentDrafts(next);
            }}>Use latest</button>
            <button type="button" disabled={changingAccess || !proposed || proposed.id === department_id} className="underline disabled:opacity-50" onClick={() => {
              if (proposed) setDepartmentDrafts({ ...departmentDrafts, [id]: {
                department: proposed, original: department_id ?? null, accessRevision: operator.accessRevision,
              } });
            }}>Keep my selection</button>
          </div>
        </div>
      );
    }
    return (
      <form onSubmit={event => assignDepartment(event, operator)} className="mt-1 flex flex-wrap items-center gap-2">
        <select
          required
          name="department"
          disabled={changingAccess}
          value={selected}
          onChange={event => {
            const next = { ...departmentDrafts };
            const department = departmentsById.get(Number(event.target.value));
            if (!department || department.id === department_id) delete next[id];
            else next[id] = { department, original: department_id ?? null, accessRevision: operator.accessRevision };
            setDepartmentDrafts(next);
          }}
          aria-label={`Department for ${username}`}
          className="glass-input rounded-lg px-2 py-1 flex-1 min-w-0 md:max-w-44"
        >
          <option value="">Assign department</option>
          {data?.departments?.map(dept => <option key={dept.id} value={dept.id}>{departmentLabel(dept)}</option>)}
        </select>
        <button type="submit" disabled={changingAccess || !selected || selected === String(department_id ?? '')}
          className="min-h-6 text-[var(--dashboard-accent)] hover:underline shrink-0 disabled:opacity-50">
          {assigningDeptUserId === id ? 'Saving...' : 'Save'}
        </button>
        {proposed && <span className="basis-full whitespace-normal [overflow-wrap:anywhere]">{departmentLabel(proposed)}</span>}
      </form>
    );
  }

  async function assignDepartment(event: FormEvent<HTMLFormElement>, operator: Operator) {
    const { id } = operator;
    event.preventDefault();
    if (changingAccess) return;
    const draft = departmentDrafts[id];
    if (!draft) return;
    setAssigningDeptUserId(id);
    setNotice('');
    setErrorMsg('');
    try {
      await apiFetch(`/api/v1/admin/users/${id}/department`, {
        method: 'PATCH', body: JSON.stringify({
          departmentId: draft.department.id, expectedDepartmentId: draft.original,
          expectedRevision: draft.accessRevision, expectedDepartmentRevision: draft.department.revision,
        }),
      });
      if (!mountedRef.current) return;
      setDepartmentDrafts(prev => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setNotice('Department saved. Operators whose department changed must sign in again.');
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Failed to assign department.');
    } finally {
      if (mountedRef.current) {
        await loadOverview();
        if (mountedRef.current) setAssigningDeptUserId(null);
      }
    }
  }

  function activationControl(operator: Operator) {
    const { id, active } = operator;
    if (id === currentUserId) return <span className="text-slate-600 dark:text-slate-400">Your account</span>;
    return (
      <button type="button" disabled={changingAccess}
        onClick={() => {
          if (active) setConfirmDeactivateUser(operator);
          else void setOperatorActive(operator, true);
        }}
        className={`min-h-6 text-xs font-medium hover:underline disabled:opacity-50 ${active
          ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}
      >
        {togglingUserId === id ? 'Updating...' : active ? 'Deactivate' : 'Activate'}
      </button>
    );
  }

  async function setOperatorActive({ id, username: targetUsername, accessRevision }: Operator, active: boolean) {
    if (changingAccess || id === currentUserId) return;
    setTogglingUserId(id);
    setNotice('');
    setErrorMsg('');
    try {
      const res = await apiFetch<{ active: boolean }>(`/api/v1/admin/users/${id}/toggle`, {
        method: 'PATCH', body: JSON.stringify({ active, expectedRevision: accessRevision }),
      });
      if (mountedRef.current) setNotice(`Operator "${targetUsername}" is now ${res.active ? 'active' : 'inactive'}.`);
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Failed to update operator status');
    } finally {
      if (mountedRef.current) {
        await loadOverview();
        if (mountedRef.current) {
          setTogglingUserId(null);
          setConfirmDeactivateUser(null);
        }
      }
    }
  }

  function closeReset() {
    setResetTarget(null);
    setResetNewPassword('');
    setResetConfirmPassword('');
    setShowResetPassword(false);
    setResetError('');
    setResetConflict(false);
  }

  function resetControl(operator: Operator) {
    return (
      <button
        type="button"
        aria-label={`Reset password for ${operator.username}`}
        aria-haspopup="dialog"
        disabled={changingAccess}
        onClick={() => {
          setResetTarget(operator);
          setErrorMsg('');
          setNotice('');
        }}
        className="min-h-6 inline-flex items-center gap-1 text-xs font-medium text-[var(--dashboard-accent)] hover:underline whitespace-nowrap"
      >
        <KeyRound aria-hidden="true" className="w-3 h-3" />
        Reset Password
      </button>
    );
  }

  async function handleResetUserPassword(e: FormEvent) {
    e.preventDefault();
    if (changingAccess || !resetTarget || resetSaving || resetConflict) return;
    setNotice('');
    setResetError('');
    if (resetNewPassword.length < 8) {
      setResetError('New password must be at least 8 characters.');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setResetError('Reset password and confirmation do not match.');
      return;
    }
    setResetSaving(true);
    try {
      const res = await apiFetch<{ ok: boolean; username: string; token?: string }>(
        `/api/v1/admin/users/${resetTarget.id}/reset-password`,
        {
          method: 'POST',
          body: JSON.stringify({ newPassword: resetNewPassword, expectedRevision: resetTarget.accessRevision }),
        }
      );
      if (res.token) {
        setAuthToken(res.token);
      }
      if (!mountedRef.current) return;
      setNotice(`Password reset for "${res.username}". All prior sessions for this operator have been revoked.`);
      // The modal can restore focus only once its trigger is enabled again.
      await loadOverview();
      if (mountedRef.current) closeReset();
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 409) {
        setResetConflict(true);
        setShowResetPassword(false);
        await loadOverview();
      }
      if (mountedRef.current) setResetError(err instanceof Error ? err.message : 'Failed to reset operator password');
    } finally {
      if (mountedRef.current) setResetSaving(false);
    }
  }

  function retentionPayload(policy: RetentionDraft) {
    return {
      enabled: policy.enabled,
      rawRecordsDays: Number(policy.rawRecordsDays),
      callRecordsDays: Number(policy.callRecordsDays),
      eventsAndAlertsDays: Number(policy.eventsAndAlertsDays),
      auditLogsDays: Number(policy.auditLogsDays),
      spoolRetentionDays: Number(policy.spoolRetentionDays),
      backupRetentionCount: Number(policy.backupRetentionCount),
      archiveBeforePurge: policy.archiveBeforePurge,
    };
  }

  async function retentionFailure(err: unknown, manualRun = false) {
    if (!mountedRef.current) return;
    setRetentionPreview(null);
    setConfirmRetentionRun(false);
    if (manualRun && (!(err instanceof ApiError) || err.status >= 500 || err.status === 408)) {
      setRetentionError('The manual run could not be confirmed. Check Last Run Summary and Audit Logs before running again.');
      await loadOverview();
      return;
    }
    setRetentionError(err instanceof Error ? err.message : 'Unable to complete the retention request.');
    if (err instanceof ApiError && err.status === 409) await loadOverview();
  }

  async function handlePreviewRetention(confirmRun = false) {
    if (blockRetention) return;
    setConfirmRetentionRun(false);
    setRetentionPreview(null);
    setRetentionLoading(true);
    setRetentionError('');
    setRetentionNotice('');
    setErrorMsg('');
    try {
      const preview = await apiFetch<DataRetentionPreview>('/api/v1/admin/retention/preview', {
        method: 'POST',
        body: JSON.stringify({ ...retentionPayload(retentionPolicy), expectedRevision: draftRevision }),
      });
      if (!mountedRef.current) return;
      setRetentionPreview(preview);
      setConfirmRetentionRun(confirmRun && Boolean(preview.previewId));
      if (confirmRun && !preview.previewId) setRetentionError('The server could not verify the preview. Refresh and try again.');
    } catch (err) {
      await retentionFailure(err);
    } finally {
      if (mountedRef.current) setRetentionLoading(false);
    }
  }

  async function handleSaveRetentionPolicy(e: FormEvent) {
    e.preventDefault();
    if (blockRetention || isAuditor) return;
    setConfirmRetentionRun(false);
    setRetentionError('');
    setRetentionNotice('');
    setRetentionSaving(true);
    try {
      const res = await apiFetch<{ policy: DataRetentionPolicy; preview: DataRetentionPreview; retentionRevision: string }>(
        '/api/v1/admin/retention',
        {
          method: 'PUT',
          body: JSON.stringify({ ...retentionPayload(retentionPolicy), expectedRevision: draftRevision }),
        }
      );
      if (!mountedRef.current) return;
      retentionRevision.current++;
      setData(prev => prev && ({ ...prev, retentionPolicy: res.policy, retentionRevision: res.retentionRevision }));
      setDraftRevision(res.retentionRevision);
      setRetentionEdited(false);
      setRetentionPolicy(res.policy);
      setRetentionPreview(res.preview);
      setRetentionNotice(res.policy.enabled ? 'Daily retention policy saved.' : 'Policy saved. Scheduled cleanup is off.');
    } catch (err) {
      await retentionFailure(err);
    } finally {
      if (mountedRef.current) setRetentionSaving(false);
    }
  }

  async function handleRunRetentionNow() {
    if (!confirmRetentionRun || !retentionPreview?.previewId || blockRetention || isAuditor) return;
    setConfirmRetentionRun(false);
    setRetentionRunning(true);
    setRetentionError('');
    restoreRunFocus.current = true;
    try {
      const res = await apiFetch<{
        result: { summary: string; warning?: string };
        policy: DataRetentionPolicy;
        archives?: ArchiveFileItem[];
        preview: DataRetentionPreview | null;
      }>('/api/v1/admin/retention/run', {
        method: 'POST',
        body: JSON.stringify({ ...retentionPayload(retentionPreview.policy), previewId: retentionPreview.previewId }),
      });
      if (!mountedRef.current) return;
      // Running a one-off selection updates history, never the saved schedule.
      setRetentionPolicy(prev => retentionEdited
        ? { ...prev, lastRunAt: res.policy.lastRunAt, lastRunSummary: res.policy.lastRunSummary }
        : res.policy);
      if (res.archives) setArchives(res.archives);
      setRetentionPreview(retentionEdited ? null : res.preview);
      setRetentionNotice(retentionEdited ? 'Manual run completed. Your draft is still unsaved.' : 'Manual run completed.');
      setRetentionError(res.result.warning ?? '');
      await loadOverview();
    } catch (err) {
      await retentionFailure(err, true);
    } finally {
      if (mountedRef.current) setRetentionRunning(false);
    }
  }

  useEffect(() => {
    if (subTab !== 'commissioning') {
      if (!savingChecklist) {
        setCommissioning(null);
        setChecklistError('');
      }
      return;
    }
    if (commissioning || checklistError || savingChecklist) return;
    const controller = new AbortController();
    apiFetch<CommissioningState>('/api/v1/admin/commissioning', { signal: controller.signal })
      .then(state => { if (!controller.signal.aborted) setCommissioning(state); })
      .catch(err => {
        if (!controller.signal.aborted) setChecklistError(err instanceof Error ? err.message : 'Unable to load checklist.');
      });
    return () => controller.abort();
  }, [subTab, commissioning, checklistError, savingChecklist]);

  async function toggleCommissioning(section: 'wizard' | 'acceptance', key: string) {
    if (isAuditor || !commissioning || savingChecklist || checklistError) return;
    setSavingChecklist(true);
    try {
      const saved = await apiFetch<CommissioningState>('/api/v1/admin/commissioning', {
        method: 'PATCH',
        body: JSON.stringify({ section, key, checked: !commissioning[section][key] }),
      });
      if (mountedRef.current) setCommissioning(saved);
    } catch (err) {
      // The write may have succeeded before the connection failed. Read back before retrying.
      if (mountedRef.current) setChecklistError(err instanceof Error ? err.message : 'Unable to confirm checklist update.');
    } finally {
      if (mountedRef.current) setSavingChecklist(false);
    }
  }

  const estimatedGiB = ((dailyRecords * 30 * retentionMonths * kbPerRecord * 1024) / 1073741824).toFixed(1);

  if (!data) return <ViewState title="Administration & Operations" loading="Loading administration panel…"
    error={overviewError} onRetry={loadOverview} busy={overviewLoading} />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            Administration &amp; Operations
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Users &amp; RBAC, glass interface theme, backups, system doctor diagnostics, and commissioning checklists
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isAuditor && (
            <button
              type="button"
              disabled={fileBusy || !!restoreTarget}
              onClick={() => void handleFileAction('create')}
              className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-[11px] whitespace-nowrap disabled:opacity-60"
            >
              <Database aria-hidden="true" className="w-3.5 h-3.5" />
              <span>{fileAction === 'create' ? 'Snapshotting...' : 'Snapshot DB'}</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Tabs<typeof subTab>
          idPrefix="admin"
          ariaLabel="Administration sections"
          value={subTab}
          onChange={setSubTab}
          items={[
            { id: 'users', label: 'Users & Access' },
            { id: 'system', label: 'System & Appearance' },
            { id: 'backups', label: 'Backups' },
            { id: 'commissioning', label: 'Commissioning' },
          ]}
        />
        <WorkspaceFeedback notice={notice} error={errorMsg}>
          {transferFailure && (
            <div role="alert" ref={transferErrorRef} tabIndex={-1}
              className="glass-notice scroll-mt-24 px-4 py-2.5 text-xs rounded-[14px] flex flex-wrap items-center gap-2">
              <span className="min-w-0">{transferFailure.message}</span>
              {transferFailure.retry && (
                <button type="button" disabled={fileBusy || !!restoreTarget}
                  onClick={() => transferFailure.retry && void handleFileAction(transferFailure.retry)}
                  className="glass-btn-secondary px-3 py-1.5 rounded-[9px]">
                  Retry download
                </button>
              )}
              <button type="button" className="underline" onClick={() => setTransferFailure(null)}>Dismiss</button>
            </div>
          )}
          {overviewError && (
            <div role="alert" className="glass-notice px-4 py-2.5 text-xs rounded-[14px] flex flex-wrap items-center gap-2">
              <span>Showing the last loaded account details. {overviewError}</span>
              <button ref={retryOverview} type="button" disabled={overviewLoading} onClick={loadOverview} className="glass-btn-secondary px-3 py-1.5 rounded-[11px]">
                {overviewLoading ? 'Refreshing…' : 'Retry overview'}
              </button>
            </div>
          )}
        </WorkspaceFeedback>
      </div>

      {subTab === 'users' && (
        <div {...tabPanelProps('admin', subTab)} className="space-y-5 ui-view-enter">
          <div className="glass-panel rounded-[18px] overflow-hidden @container">
            <div className="px-4 py-3 border-b border-[var(--glass-line)] text-sm font-semibold">
              Operator Accounts &amp; Roles
            </div>
            <div className="md:hidden divide-y divide-[var(--glass-line)] text-xs">
              {data.users.map((u) => (
                <div key={u.id} className="px-4 py-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {u.username}
                      </div>
                      <div className="text-slate-700 dark:text-slate-300 truncate">{u.full_name}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{u.role}</div>
                    </div>
                    <span
                      className={`text-xs font-medium shrink-0 ${
                        u.active ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {u.active ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                  {isDepartmentScopedRole(u.role) && (isSuperAdmin ? (
                    departmentForm(u)
                  ) : (
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                      Department: {departmentName(u.department_id)}
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums">Last login: {formatServerTime(u.last_login_at)}</span>
                    {isSuperAdmin && (
                      <div className="inline-flex items-center gap-3">
                        {activationControl(u)}
                        {resetControl(u)}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div tabIndex={0} role="region" aria-label="Operator accounts table" className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                  <tr>
                    <th className="text-left px-4 py-2 font-medium">Username</th>
                    <th className="text-left px-4 py-2 font-medium">Name</th>
                    <th className="text-left px-4 py-2 font-medium">Role</th>
                    <th className="text-left px-4 py-2 font-medium">Last Login</th>
                    <th className="text-left px-4 py-2 font-medium">Password Updated</th>
                    <th className="text-right px-4 py-2 font-medium">Status</th>
                    {isSuperAdmin && <th className="text-right px-4 py-2 font-medium">Credentials</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--glass-line)]">
                  {data.users.map((u) => (
                    <tr key={u.id} className="hover:bg-[var(--glass-hover)]">
                      <td className="px-4 py-2 font-mono font-semibold">{u.username}</td>
                      <td className="px-4 py-2">{u.full_name}</td>
                      <td className="px-4 py-2">
                        {u.role}
                        {isDepartmentScopedRole(u.role) && (isSuperAdmin ? (
                          departmentForm(u)
                        ) : (
                          <div>{departmentName(u.department_id)}</div>
                        ))}
                      </td>
                      <td className="px-4 py-2 font-mono text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap">
                        {formatServerTime(u.last_login_at)}
                      </td>
                      <td className="px-4 py-2 font-mono text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap">
                        {formatServerTime(u.password_changed_at)}
                      </td>
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        <span
                          className={`text-xs font-medium ${
                            u.active ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {u.active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      {isSuperAdmin && (
                        <td className="px-4 py-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-3">
                            {activationControl(u)}
                            {resetControl(u)}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {isSuperAdmin && (
              <form
                onSubmit={handleCreateUser}
                onChange={() => { if (createError) setCreateError(''); }}
                aria-label="Create operator account"
                className="p-4 border-t border-[var(--glass-line)] glass-subsurface grid grid-cols-1 @min-[440px]:grid-cols-2 @min-[680px]:grid-cols-3 gap-3 items-end text-xs"
              >
                <label className="grid min-w-0 gap-1">
                  Username
                  <input
                    type="text"
                    required
                    disabled={creatingUser}
                    minLength={3} maxLength={40}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="glass-input w-full min-w-0 px-2.5 py-1.5 rounded-[11px]"
                  />
                </label>
                <label className="grid min-w-0 gap-1">
                  Full name
                  <input
                    type="text"
                    required
                    disabled={creatingUser}
                    minLength={2} maxLength={80}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="glass-input w-full min-w-0 px-2.5 py-1.5 rounded-[11px]"
                  />
                </label>
                <label className="grid min-w-0 gap-1">
                  Email
                  <input
                    type="email"
                    required
                    disabled={creatingUser}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="glass-input w-full min-w-0 px-2.5 py-1.5 rounded-[11px]"
                  />
                </label>
                <label className="grid min-w-0 gap-1">
                  New user role
                  <select
                    disabled={creatingUser}
                    value={role}
                    onChange={(e) => { setRole(e.target.value as UserRole); setNewDepartment(undefined); }}
                    className="glass-input w-full min-w-0 px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="Super Administrator">Super Administrator</option>
                    <option value="System Administrator">System Administrator</option>
                    <option value="Billing Administrator">Billing Administrator</option>
                    <option value="Department Manager">Department Manager</option>
                    <option value="Supervisor">Supervisor</option>
                    <option value="Auditor">Auditor</option>
                    <option value="Report Viewer">Report Viewer</option>
                    <option value="Employee">Employee</option>
                  </select>
                </label>
                {isDepartmentScopedRole(role) && (
                  <label className="grid min-w-0 gap-1">
                    Assigned Department
                    <select
                      required
                      disabled={creatingUser}
                      value={newDepartmentStale ? '' : departmentId}
                      onChange={(e) => {
                        setNewDepartment(departmentsById.get(Number(e.target.value)));
                        setCreateError('');
                      }}
                      className="glass-input w-full min-w-0 px-2.5 py-1.5 rounded-[11px]"
                    >
                      <option value="">Select department</option>
                      {(data.departments ?? []).map((dept) => (
                        <option key={dept.id} value={String(dept.id)}>
                          {departmentLabel(dept)}
                        </option>
                      ))}
                    </select>
                    {newDepartmentStale && <span role="alert">Department changed. Select the department again.</span>}
                    {newDepartment && !newDepartmentStale && <span className="[overflow-wrap:anywhere]">{departmentLabel(newDepartment)}</span>}
                  </label>
                )}
                <label className="grid min-w-0 gap-1">
                  New user password (8–128 characters)
                  <input
                    type="password"
                    required
                    disabled={creatingUser}
                    minLength={8}
                    autoComplete="new-password"
                    maxLength={128}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="glass-input w-full min-w-0 px-2.5 py-1.5 rounded-[11px]"
                  />
                </label>
                <button
                  type="submit"
                  disabled={creatingUser || changingAccess || newDepartmentStale}
                  className="glass-btn-primary inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                >
                  <UserPlus aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>{creatingUser ? 'Creating...' : 'Create User'}</span>
                </button>
                {createError && <p role="alert" className="col-span-full text-red-700 dark:text-red-300">{createError}</p>}
              </form>
            )}
          </div>

          <div className="glass-panel rounded-[18px] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--glass-line)] text-sm font-semibold">
              Role Permissions Reference
            </div>
            <div tabIndex={0} role="region" aria-label="Role permissions reference table" className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                  <tr>
                    <th className="text-left px-4 py-2 font-medium">Role</th>
                    <th className="text-left px-4 py-2 font-medium">Call Records Scope</th>
                    <th className="text-left px-4 py-2 font-medium">Tariffs &amp; Accounting</th>
                    <th className="text-left px-4 py-2 font-medium">PBX &amp; Organization</th>
                    <th className="text-left px-4 py-2 font-medium">Administration</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--glass-line)]">
                  {RBAC_MATRIX.map((r) => (
                    <tr key={r.role} className="hover:bg-[var(--glass-hover)]">
                      <td className="px-4 py-2 font-semibold">{r.role}</td>
                      <td className="px-4 py-2 font-mono">{r.calls}</td>
                      <td className="px-4 py-2">{r.billing}</td>
                      <td className="px-4 py-2">{r.pbx}</td>
                      <td className="px-4 py-2">{r.admin}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'system' && (
        <div {...tabPanelProps('admin', subTab)} className="space-y-5 ui-view-enter">
          {/* Services Overview (from runtime services) */}
          <div className="glass-panel rounded-[18px] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Services</h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  If the API stops, collection keeps running. If the database is down, the collector writes to its local
                  spool.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                Disk Spool {(data.spoolSizeBytes / 1024).toFixed(1)} KiB
              </span>
            </div>
            <div tabIndex={0} role="region" aria-label="System services table" className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                  <tr>
                    <th className="text-left px-4 py-2 font-medium">Unit</th>
                    <th className="text-left px-4 py-2 font-medium">Function</th>
                    <th className="text-left px-4 py-2 font-medium">State</th>
                    <th className="text-left px-4 py-2 font-medium">Uptime &amp; Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--glass-line)]">
                  {(data.services ?? []).map((svc) => (
                    <tr key={svc.unit} className="hover:bg-[var(--glass-hover)]">
                      <td className="px-4 py-2 font-mono font-medium text-slate-900 dark:text-slate-100">{svc.unit}</td>
                      <td className="px-4 py-2 text-slate-700 dark:text-slate-300">{svc.fn}</td>
                      <td className="px-4 py-2">
                        <span
                          className={`font-medium ${
                            svc.state === 'active'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : svc.state === 'reconnecting'
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {svc.state}
                        </span>
                      </td>
                      <td className="px-4 py-2 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {svc.detail}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Live System Doctor */}
          <div className="glass-panel rounded-[18px] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity aria-hidden="true" className="w-4 h-4 text-[var(--dashboard-accent)]" />
                <div>
                  <h2 className="text-sm font-semibold">Live System Doctor &amp; Runtime Health</h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {doctor ? `Last verified ${formatServerTime(doctor.checkedAt)}` : 'Real-time checks across SQLite WAL, directories, collectors, and billing'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={doctorLoading}
                onClick={runDoctor}
                className="glass-btn-primary px-3.5 py-1.5 text-xs font-semibold rounded-[11px] disabled:opacity-60"
              >
                {doctorLoading ? 'Running Checks...' : 'Run System Check'}
              </button>
            </div>

            {doctor && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                {doctor.checks.map((chk) => (
                  <div
                    key={chk.name}
                    className="glass-subsurface border rounded-[12px] px-3.5 py-2.5 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{chk.name}</div>
                      <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 break-all">
                        {chk.detail}
                      </div>
                    </div>
                    <span
                      className={`font-mono font-semibold uppercase shrink-0 ${
                        chk.status === 'pass'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : chk.status === 'warn'
                            ? 'text-amber-700 dark:text-amber-300'
                            : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {chk.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {securitySummary && (
            <div className="glass-panel rounded-[18px] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck aria-hidden="true" className="w-4 h-4 text-[var(--dashboard-accent)]" />
                  <div>
                    <h2 className="text-sm font-semibold">Security Posture &amp; Recent Security Events</h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {securityLoading
                        ? 'Refreshing security summary...'
                        : `Updated ${formatServerTime(securitySummary.generatedAt)}`}
                    </p>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                <div className="glass-subsurface border rounded-[12px] p-3">
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Privileged MFA Coverage</div>
                  <div className="text-base font-bold font-mono tabular-nums mt-0.5 text-slate-900 dark:text-slate-100">
                    {securitySummary.privilegedAccounts.withMfa}/{securitySummary.privilegedAccounts.total}
                  </div>
                </div>
                <div className="glass-subsurface border rounded-[12px] p-3">
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Failed Auth Events (24h)</div>
                  <div className={`text-base font-bold font-mono tabular-nums mt-0.5 ${securitySummary.failedSecurityEvents24h > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400'}`}>
                    {securitySummary.failedSecurityEvents24h}
                  </div>
                </div>
                <div className="glass-subsurface border rounded-[12px] p-3">
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Session Lifetime / Idle</div>
                  <div className="text-base font-bold font-mono tabular-nums mt-0.5 text-slate-900 dark:text-slate-100">
                    {securitySummary.policies.sessionMaxAgeHours}h /{' '}
                    {securitySummary.policies.sessionIdleTimeoutMinutes > 0
                      ? `${securitySummary.policies.sessionIdleTimeoutMinutes}m`
                      : 'off'}
                  </div>
                </div>
                <div className="glass-subsurface border rounded-[12px] p-3">
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Min Password / Audit Retention</div>
                  <div className="text-base font-bold font-mono tabular-nums mt-0.5 text-slate-900 dark:text-slate-100">
                    {securitySummary.policies.minPasswordLength} ch /{' '}
                    {securitySummary.policies.auditRetentionDays === 0
                      ? 'Forever'
                      : `${securitySummary.policies.auditRetentionDays}d`}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[11px]">
                {[
                  { label: 'Setup Authorization Token', on: securitySummary.policies.bootstrapTokenRequired },
                  { label: 'Mandatory Admin MFA', on: securitySummary.policies.adminMfaRequired },
                  { label: 'Encrypted Backups', on: securitySummary.policies.backupEncryptionEnabled },
                  { label: 'Secrets Encryption Key', on: securitySummary.policies.secretsKeyConfigured },
                  { label: 'Secure Notification Transport', on: securitySummary.policies.secureNotificationsEnforced },
                  {
                    label: `Unsigned Active Webhooks: ${securitySummary.policies.unsignedActiveWebhooks}`,
                    on: securitySummary.policies.unsignedActiveWebhooks === 0,
                  },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="glass-subsurface border rounded-[10px] px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <span className="text-slate-700 dark:text-slate-300">{item.label}</span>
                    <span className={`font-mono font-semibold uppercase ${item.on ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'}`}>
                      {item.on ? 'ON' : 'OFF'}
                    </span>
                  </div>
                ))}
              </div>
              {securitySummary.recentEvents.length > 0 && (
                <div tabIndex={0} role="region" aria-label="Recent security events" className="overflow-x-auto border border-[var(--glass-line)] rounded-[12px]">
                  <table className="w-full text-xs">
                    <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium">Time</th>
                        <th className="text-left px-3 py-2 font-medium">Event</th>
                        <th className="text-left px-3 py-2 font-medium">Actor</th>
                        <th className="text-left px-3 py-2 font-medium">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--glass-line)]">
                      {securitySummary.recentEvents.slice(0, 8).map((ev) => (
                        <tr key={ev.id} className="hover:bg-[var(--glass-hover)]">
                          <td className="px-3 py-2 font-mono whitespace-nowrap tabular-nums text-slate-600 dark:text-slate-400">
                            {formatServerTime(ev.created_at)}
                          </td>
                          <td className="px-3 py-2 font-mono font-semibold whitespace-nowrap text-slate-900 dark:text-slate-100">
                            {ev.action}
                          </td>
                          <td className="px-3 py-2 font-mono whitespace-nowrap text-slate-700 dark:text-slate-300">
                            {ev.username}
                          </td>
                          <td className="px-3 py-2 text-slate-600 dark:text-slate-400 break-words">
                            {ev.details ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <div className="glass-panel rounded-[18px] p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--glass-line)] pb-3">
              <div className="flex items-center gap-2">
                <Sparkles aria-hidden="true" className="w-4 h-4 shrink-0 self-start mt-0.5 text-[var(--dashboard-accent)]" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Workspace appearance defaults
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Changes save automatically for accounts following the shared defaults. The sign-in phone also remembers preferences in each browser.
                  </p>
                </div>
              </div>

              {!isAuditor && (
                <button
                  type="button"
                  disabled={themeSaving}
                  onClick={() => persistTheme({
                    colorMode: uiTheme.colorMode, accentHue: uiTheme.accentHue,
                    glassBlurPx: uiTheme.glassBlurPx, glassTintPct: uiTheme.glassTintPct,
                    phoneSoundEnabled: uiTheme.phoneSoundEnabled,
                  })}
                  className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-[11px] whitespace-nowrap disabled:opacity-60"
                >
                  <Check aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>{themeSaving ? 'Saving...' : 'Save Theme to Server'}</span>
                </button>
              )}
            </div>

            {overrides.length > 0 && (
              <div className="glass-notice flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs">
                <span>Your personal settings override the shared {overrides.join(', ')}.</span>
                <button type="button" disabled={themeSaving} onClick={onPreviewDefaults}
                  className="glass-btn-secondary rounded-lg px-3 py-1.5 font-medium">
                  Preview workspace defaults
                </button>
              </div>
            )}
            <p role="status" className="text-xs app-muted">{refreshingTheme ? 'Reloading workspace defaults…' : themeSaving ? 'Saving workspace defaults…' : themeStatus}</p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div>
                <div className="text-slate-600 dark:text-slate-400 mb-1.5 font-medium">Default color mode</div>
                <div className="glass-seg w-full" role="group" aria-label="Default color mode">
                  {(
                    [
                      ['light', 'Light'],
                      ['dark', 'Dark'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={uiTheme.colorMode === id}
                      disabled={isAuditor || refreshingTheme}
                      onClick={() => persistTheme({ colorMode: id })}
                      className="glass-seg-btn flex-1 text-slate-700 dark:text-slate-300 disabled:opacity-60"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-slate-600 dark:text-slate-400 mb-1.5 font-medium">Default login phone sound</div>
                <div className="glass-seg w-full" role="group" aria-label="Default login phone sound">
                  {(
                    [
                      [true, 'On'],
                      [false, 'Muted'],
                    ] as const
                  ).map(([enabled, label]) => (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={uiTheme.phoneSoundEnabled === enabled}
                      disabled={isAuditor || refreshingTheme}
                      onClick={() => persistTheme({ phoneSoundEnabled: enabled })}
                      className="glass-seg-btn flex-1 text-slate-700 dark:text-slate-300 disabled:opacity-60"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="md:col-span-2">
                <div className="app-muted mb-1.5 font-medium">Default accent palette</div>
                <AccentPicker value={uiTheme.accentHue} disabled={isAuditor || refreshingTheme}
                  onChange={accentHue => persistTheme({ accentHue })} />
              </div>
            </div>
            <GlassControls theme={uiTheme} disabled={isAuditor || refreshingTheme}
              onChange={patch => persistTheme(patch, true)}
              onCommit={flushTheme} />
          </div>
        </div>
      )}

      {subTab === 'backups' && (
        <div {...tabPanelProps('admin', subTab)} className="space-y-5 ui-view-enter">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Backups Table + Download */}
            <div className="lg:col-span-7 glass-panel rounded-[18px] overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Backups</h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    {isSuperAdmin
                      ? 'Download Backup creates a new snapshot. To reuse an existing file, choose Download in its row.'
                      : 'You can create server-side snapshots here. Super Administrator permissions are required to download backup files.'}
                  </p>
                </div>
                {!isAuditor && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={fileBusy || !!restoreTarget}
                      onClick={() => void handleFileAction('create')}
                      className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px] whitespace-nowrap disabled:opacity-60"
                    >
                      <Database aria-hidden="true" className="w-3.5 h-3.5" />
                      <span>{fileAction === 'create' ? 'Snapshotting...' : 'Create Snapshot'}</span>
                    </button>
                    {isSuperAdmin && (
                      <button
                        type="button"
                        disabled={fileBusy || !!restoreTarget}
                        onClick={() => void handleFileAction('download-new')}
                        className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[11px] whitespace-nowrap disabled:opacity-60"
                      >
                        <Download aria-hidden="true" className="w-3.5 h-3.5" />
                        <span>{fileAction === 'download-new' ? 'Preparing...' : 'Download Backup'}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div tabIndex={0} role="region" aria-label="Backup snapshots table" className="overflow-x-auto max-h-96">
                <table className="w-full text-xs">
                  <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b sticky top-0">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium">When</th>
                      <th className="text-left px-4 py-2 font-medium">Contents</th>
                      <th className="text-right px-4 py-2 font-medium">Size</th>
                      <th className="text-left px-4 py-2 font-medium">Web restore</th>
                      {isSuperAdmin && <th className="text-right px-4 py-2 font-medium">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--glass-line)]">
                    {data.backups.length === 0 ? (
                      <tr>
                        <td colSpan={isSuperAdmin ? 5 : 4} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                          No snapshots created yet.
                        </td>
                      </tr>
                    ) : (
                      data.backups.map((b) => (
                        <tr key={b.fileName} className="hover:bg-[var(--glass-hover)]">
                          <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                            {formatServerTime(b.createdAt)}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-slate-900 dark:text-slate-100">
                              {b.contents || 'Database snapshot'}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[230px]">
                              {b.fileName}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                            {b.sizeBytes >= 1048576
                              ? `${(b.sizeBytes / 1048576).toFixed(2)} MiB`
                              : `${(b.sizeBytes / 1024).toFixed(1)} KiB`}
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`font-medium ${
                                b.status !== 'Check on upload'
                                  ? 'text-amber-700 dark:text-amber-300'
                                  : 'text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              {b.status || 'Not checked'}
                            </span>
                          </td>
                          {isSuperAdmin && (
                            <td className="px-4 py-2.5 text-right">
                              {downloadButton('backups', b.fileName, b.sizeBytes)}
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Restore by Upload + Storage Sizing Estimator */}
            <div className="lg:col-span-5 space-y-5">
              <div className="glass-panel rounded-[18px] p-5 space-y-3.5">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Restore Database from Backup
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    Upload a downloaded <span className="font-mono">.db</span> backup (up to 50 MiB) to restore call records,
                    tariffs, PBX setup, and settings. A safety checkpoint is saved automatically before replacement.
                  </p>
                </div>

                {!isSuperAdmin ? (
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Super Administrator permissions are required to upload and restore database backups.
                  </div>
                ) : (
                  <div className="space-y-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className={`glass-btn-secondary relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] focus-within:ring-2 focus-within:ring-[var(--dashboard-accent)] font-medium whitespace-nowrap ${restoring ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}>
                        <Upload aria-hidden="true" className="w-3.5 h-3.5" />
                        <span>Choose Backup File</span>
                        <input
                          ref={restoreInputRef}
                          type="file"
                          disabled={restoring}
                          accept=".db,.sqlite,.sqlite3"
                          className="sr-only"
                          onChange={(e) => {
                            const file = e.target.files?.[0] ?? null;
                            setRestoreTarget(null);
                            const error = !file ? '' : !file.size ? 'This file is empty. Choose a database backup.'
                              : file.size > BACKUP_LIMIT ? uploadLimitMessage(BACKUP_LIMIT)
                              : !/\.(db|sqlite|sqlite3)$/i.test(file.name) ? 'Choose a .db, .sqlite or .sqlite3 backup.' : '';
                            setFileError(error);
                            setSelectedBackupFile(error ? null : file);
                            if (error) e.target.value = '';
                          }}
                        />
                      </label>
                      {selectedBackupFile && (
                        <span className="font-mono text-slate-700 dark:text-slate-300 min-w-0 [overflow-wrap:anywhere]">
                          {selectedBackupFile.name} ({(selectedBackupFile.size / 1024).toFixed(1)} KiB)
                        </span>
                      )}
                    </div>

                    {fileError && <p role="alert" className="text-red-700 dark:text-red-300">{fileError}</p>}
                    {selectedBackupFile && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={fileBusy}
                          onClick={() => { setRestoreTarget(selectedBackupFile); setFileError(''); }}
                          className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[11px] font-semibold whitespace-nowrap"
                        >
                          <Upload aria-hidden="true" className="w-3.5 h-3.5" />
                          <span>Upload &amp; Restore</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedBackupFile(null);
                            setFileError('');
                            if (restoreInputRef.current) restoreInputRef.current.value = '';
                          }}
                          className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium"
                        >
                          Clear
                        </button>
                      </div>
                    )}

                    <Modal open={Boolean(restoreTarget)} size="sm" ariaLabelledBy="restore-title"
                      onClose={() => { if (!restoring) setRestoreTarget(null); }} panelClassName="p-5 space-y-3 text-sm">
                      <h3 id="restore-title" className="text-base font-semibold">Replace the active database?</h3>
                      <p className="font-mono text-xs [overflow-wrap:anywhere]">{restoreTarget?.name}</p>
                      <p>MiCAS saves a checkpoint before replacement. Collectors pause and everyone must sign in again.
                        Scheduled reports and pending notifications from the backup may resume.</p>
                      {restoring && <p role="status">Restoring the database. Keep this window open.</p>}
                      <div className="flex flex-wrap justify-end gap-2">
                        <button type="button" disabled={restoring} onClick={() => setRestoreTarget(null)}
                          className="glass-btn-secondary px-3 py-2 rounded-[11px]">Cancel</button>
                        <button type="button" disabled={restoring} onClick={handleRestoreBackupUpload}
                          className="bg-red-700 text-white px-3 py-2 rounded-[11px] font-semibold disabled:opacity-60">
                          {restoring ? 'Restoring…' : 'Confirm Restore'}
                        </button>
                      </div>
                    </Modal>
                  </div>
                )}
              </div>

              <div className="glass-panel rounded-[18px] p-5 space-y-4">
                <h2 className="text-sm font-semibold">Storage Sizing Estimator</h2>
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <label htmlFor="estimator-daily-records">SMDR Records / Day</label>
                    <span className="font-mono tabular-nums font-semibold">{dailyRecords.toLocaleString()}</span>
                  </div>
                  <input
                    id="estimator-daily-records"
                    type="range"
                    min={1000}
                    max={200000}
                    step={1000}
                    value={dailyRecords}
                    onChange={(e) => setDailyRecords(Number(e.target.value))}
                    className="w-full accent-[var(--accent-primary)]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <label htmlFor="estimator-retention-months" className="block text-slate-600 dark:text-slate-400 mb-1">Retention</label>
                    <select
                      id="estimator-retention-months"
                      value={retentionMonths}
                      onChange={(e) => setRetentionMonths(Number(e.target.value))}
                      className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                    >
                      <option value={6}>6 Months</option>
                      <option value={12}>1 Year</option>
                      <option value={36}>3 Years</option>
                      <option value={60}>5 Years</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="estimator-footprint-kb" className="block text-slate-600 dark:text-slate-400 mb-1">Footprint / Record</label>
                    <select
                      id="estimator-footprint-kb"
                      value={kbPerRecord}
                      onChange={(e) => setKbPerRecord(Number(e.target.value))}
                      className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                    >
                      <option value={2}>2 KiB (Compact)</option>
                      <option value={3}>3 KiB (Standard)</option>
                      <option value={5}>5 KiB (Full Metadata)</option>
                    </select>
                  </div>
                </div>
                <div className="pt-3 border-t border-[var(--glass-line)] flex justify-between items-baseline">
                  <span className="text-xs text-slate-600 dark:text-slate-400">Estimated Database Volume</span>
                  <span className="text-lg font-bold font-mono tabular-nums text-[var(--dashboard-accent)]">
                    {estimatedGiB} GiB
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Automated Data Retention & Archival + Archives Table */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <form
              aria-label="Data retention policy"
              aria-busy={retentionBusy}
              onSubmit={handleSaveRetentionPolicy}
              onChange={() => {
                retentionRevision.current++;
                setRetentionEdited(true);
                setRetentionNotice('');
                setConfirmRetentionRun(false);
                setRetentionError('');
                setRetentionPreview(null);
              }}
              className="lg:col-span-7 glass-panel rounded-[18px] p-5 space-y-4 text-xs"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--glass-line)] pb-3">
                <div className="flex items-start gap-2">
                  <Archive aria-hidden="true" className="w-4 h-4 text-[var(--dashboard-accent)] shrink-0 mt-0.5" />
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Automated Data Retention &amp; Archival
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      Archive aging records to compressed <span className="font-mono">.json.gz</span> bundles before purge. Calls in open billing periods are always protected.
                    </p>
                  </div>
                </div>
                {retentionPolicy.lastRunAt && (
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                    Last Run: {formatServerTime(retentionPolicy.lastRunAt)}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="glass-subsurface border rounded-[12px] p-3 flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={isAuditor || retentionBusy}
                    checked={retentionPolicy.enabled}
                    onChange={(e) =>
                      setRetentionPolicy((prev) => ({ ...prev, enabled: e.target.checked }))
                    }
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Enable Daily Automatic Retention
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">
                      Runs automatically once every 24 hours in the background.
                    </div>
                  </div>
                </label>

                <label className="glass-subsurface border rounded-[12px] p-3 flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={isAuditor || retentionBusy}
                    checked={retentionPolicy.archiveBeforePurge}
                    onChange={(e) =>
                      setRetentionPolicy((prev) => ({ ...prev, archiveBeforePurge: e.target.checked }))
                    }
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Archive to .json.gz Before Purge
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">
                      Writes verified gzipped JSON bundles before deleting rows.
                    </div>
                  </div>
                </label>
              </div>

              <p id="retention-unlimited" className="text-slate-600 dark:text-slate-300">
                Enter 0 to keep all records or files in that category indefinitely.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {retentionFields.map(({ key, id, label, min, max }) => {
                  const invalid = invalidRetentionValue(retentionPolicy[key], min, max);
                  return (
                    <div key={key} className="flex flex-col min-w-0">
                      <label htmlFor={`retention-${id}`} className="flex-1 text-slate-600 dark:text-slate-400 mb-1 font-medium">
                        {label}
                      </label>
                      <input
                        id={`retention-${id}`}
                        type="number"
                        required
                        min={0}
                        max={max}
                        disabled={isAuditor || retentionBusy}
                        aria-invalid={invalid}
                        aria-describedby={`retention-${id}-hint retention-unlimited`}
                        value={retentionPolicy[key]}
                        onChange={event => {
                          const value = event.target.value;
                          setRetentionPolicy(prev => ({ ...prev, [key]: value }));
                        }}
                        className="glass-input w-full min-w-0 px-2.5 py-1.5 font-mono tabular-nums"
                      />
                      <span id={`retention-${id}-hint`} className={`mt-1 text-[11px] ${invalid
                        ? 'text-red-700 dark:text-red-300' : 'text-slate-600 dark:text-slate-400'}`}>
                        {invalid ? `Enter 0 or a whole number from ${min} to ${max}.` : `0 or ${min}–${max}`}
                      </span>
                    </div>
                  );
                })}
              </div>

              {retentionConflict && (
                <div className="glass-notice p-3 rounded-[12px] space-y-2">
                  <p role="alert">The saved policy changed. Compare the latest settings with your draft above.</p>
                  <ul className="space-y-1">
                    <li>Daily cleanup {data.retentionPolicy.enabled ? 'on' : 'off'}</li>
                    <li>Archive before purge {data.retentionPolicy.archiveBeforePurge ? 'on' : 'off'}</li>
                    {retentionFields.map(({ key, label }) => (
                      <li key={key}>{label} · {data.retentionPolicy[key] || 'Unlimited'}</li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap gap-3">
                    <button type="button" disabled={retentionBusy} className="underline" onClick={restoreSavedRetention}>
                      Use saved policy
                    </button>
                    <button type="button" disabled={retentionBusy} className="underline" onClick={() => {
                      setDraftRevision(data.retentionRevision);
                      setRetentionPreview(null);
                      setConfirmRetentionRun(false);
                      setRetentionError('');
                      setRetentionNotice('Draft retained. Preview the impact before running or saving.');
                    }}>Keep my draft</button>
                  </div>
                </div>
              )}

              {retentionPreview && (
                <div className="glass-subsurface border rounded-[14px] p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      Dry-Run Retention Impact Preview
                    </span>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {retentionPreview.totalDatabaseRows.toLocaleString()} DB rows +{' '}
                      {retentionPreview.counts.backupsToPrune} backup(s) +{' '}
                      {retentionPreview.counts.spoolSegmentsToPrune ?? 0} spool segment(s) eligible
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono tabular-nums text-[11px] text-slate-700 dark:text-slate-300">
                    <div>Raw SMDR: {retentionPreview.counts.rawRecords.toLocaleString()}</div>
                    <div>
                      Calls / Legs: {retentionPreview.counts.callRecords.toLocaleString()} /{' '}
                      {retentionPreview.counts.callLegs.toLocaleString()}
                    </div>
                    <div>Resolved quarantine records: {retentionPreview.counts.parseErrors.toLocaleString()}</div>
                    <div>
                      Events &amp; Alerts:{' '}
                      {(
                        retentionPreview.counts.pbxEvents +
                        retentionPreview.counts.acknowledgedAlerts
                      ).toLocaleString()}
                    </div>
                    <div>Call Charges: {retentionPreview.counts.callCharges.toLocaleString()}</div>
                    <div>Audit Rows: {retentionPreview.counts.auditLogs.toLocaleString()}</div>
                    <div>Prune Backups: {retentionPreview.counts.backupsToPrune.toLocaleString()}</div>
                    <div>
                      Prune Spool: {(retentionPreview.counts.spoolSegmentsToPrune ?? 0).toLocaleString()} (
                      {((retentionPreview.counts.spoolBytesToPrune ?? 0) / 1024).toFixed(1)} KiB)
                    </div>
                    <div className="text-emerald-700 dark:text-emerald-400 font-semibold">
                      Open-Period Calls Protected: {retentionPreview.counts.skippedOpenPeriodCalls.toLocaleString()}
                    </div>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Resolved quarantine records follow the Alerts &amp; Events cutoff. Open entries keep their own captures and do not hold up cleanup of other matches.
                  </p>
                </div>
              )}

              {retentionNotice && <p role="status">{retentionNotice}</p>}
              {retentionError && !retentionConflict && (
                <p role="alert" className="text-red-700 dark:text-red-300">{retentionError}</p>
              )}
              {retentionPolicy.lastRunSummary && (
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">Last Run Summary: </span>
                  {retentionPolicy.lastRunSummary}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={blockRetention}
                  onClick={() => handlePreviewRetention()}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium disabled:opacity-60"
                >
                  <Search aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>{retentionLoading ? 'Calculating...' : 'Preview Impact'}</span>
                </button>

                {!isAuditor && (
                  <>
                    <button
                      type="submit"
                      disabled={blockRetention}
                      className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                    >
                      <Check aria-hidden="true" className="w-3.5 h-3.5" />
                      <span>{retentionSaving ? 'Saving...' : 'Save Retention Policy'}</span>
                    </button>

                    {!confirmRetentionRun || !retentionPreview ? (
                      <button
                        type="button"
                        disabled={blockRetention}
                        ref={runButton}
                        onClick={() => handlePreviewRetention(true)}
                        className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium"
                      >
                        <Play aria-hidden="true" className="w-3.5 h-3.5" />
                        <span>{retentionRunning ? 'Running…' : 'Run Archival & Purge Now'}</span>
                      </button>
                    ) : (
                      <div role="group" aria-labelledby="retention-review" className="flex flex-wrap items-center gap-2 glass-notice px-3 py-2 rounded-[11px]"
                        onKeyDown={event => {
                          if (event.key === 'Escape') {
                            restoreRunFocus.current = true;
                            setConfirmRetentionRun(false);
                          }
                        }}>
                        <span id="retention-review" className="font-medium text-slate-900 dark:text-slate-100">
                          {retentionEdited && 'This one-time run uses your draft and leaves the saved schedule unchanged. '}
                          Delete {retentionPreview.totalDatabaseRows.toLocaleString()} database row(s),{' '}
                          {retentionPreview.counts.backupsToPrune} backup(s) and{' '}
                          {retentionPreview.counts.spoolSegmentsToPrune ?? 0} spool segment(s)?{' '}
                          {retentionPreview.totalDatabaseRows > 0 && (retentionPreview.policy.archiveBeforePurge
                            ? 'Database rows will be archived first.'
                            : 'No archive will be created.')}
                        </span>
                        <button
                          type="button"
                          disabled={blockRetention}
                          onClick={handleRunRetentionNow}
                          className="glass-btn-primary px-2.5 py-1 rounded-[9px] font-semibold disabled:opacity-60"
                        >
                          {retentionRunning ? 'Running...' : 'Confirm Run'}
                        </button>
                        <button
                          type="button"
                          disabled={retentionBusy}
                          aria-describedby="retention-review"
                          ref={cancelRunButton}
                          onClick={() => {
                            restoreRunFocus.current = true;
                            setConfirmRetentionRun(false);
                          }}
                          className="glass-btn-secondary px-2.5 py-1 rounded-[9px] font-medium"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
              {retentionEdited && !retentionConflict && (
                <button type="button" className="underline" disabled={retentionBusy} onClick={restoreSavedRetention}>
                  Discard retention draft
                </button>
              )}
            </form>

            {/* Generated .json.gz Archives Table */}
            <div className="lg:col-span-5 glass-panel rounded-[18px] overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-[var(--glass-line)]">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Data Archives (.json.gz)
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Compressed historical records written before purge
                </p>
              </div>
              <div tabIndex={0} role="region" aria-label="Data archives table" className="overflow-x-auto max-h-96 flex-1">
                <table className="w-full text-xs">
                  <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b sticky top-0">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium">Archive File</th>
                      <th className="text-right px-4 py-2 font-medium">Size</th>
                      {!isAuditor && <th className="text-right px-4 py-2 font-medium">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--glass-line)]">
                    {archives.length === 0 ? (
                      <tr>
                        <td colSpan={isAuditor ? 2 : 3} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                          No archive bundles generated yet.
                        </td>
                      </tr>
                    ) : (
                      archives.map((a) => (
                        <tr key={a.fileName} className="hover:bg-[var(--glass-hover)]">
                          <td className="px-4 py-2.5">
                            <div className="font-mono text-[11px] font-medium text-slate-900 dark:text-slate-100 truncate max-w-[200px]">
                              {a.fileName}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {formatServerTime(a.createdAt)}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                            {a.sizeBytes >= 1048576
                              ? `${(a.sizeBytes / 1048576).toFixed(2)} MiB`
                              : `${(a.sizeBytes / 1024).toFixed(1)} KiB`}
                          </td>
                          {!isAuditor && (
                            <td className="px-4 py-2.5 text-right">
                              {downloadButton('archives', a.fileName, a.sizeBytes)}
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'commissioning' && (() => {
        const q = guidelineSearch.trim().toLowerCase();
        const filteredRules = MIVB_SMDR_GOLDEN_RULES.filter((row) => {
          if (guidelineFilter === 'required') {
            if (!row.requiredVal || row.requiredVal === 'No') return false;
          } else if (guidelineFilter === 'disable') {
            if (row.requiredVal !== 'No') return false;
          } else if (guidelineFilter === 'optional') {
            if (row.requiredVal !== '') return false;
          }
          if (!q) return true;
          return (
            row.field.toLowerCase().includes(q) ||
            row.requiredVal.toLowerCase().includes(q) ||
            row.notes.toLowerCase().includes(q)
          );
        });
        const requiredCount = MIVB_SMDR_GOLDEN_RULES.filter((r) => r.requiredVal && r.requiredVal !== 'No').length;
        const disableCount = MIVB_SMDR_GOLDEN_RULES.filter((r) => r.requiredVal === 'No').length;
        const optionalCount = MIVB_SMDR_GOLDEN_RULES.filter((r) => r.requiredVal === '').length;

        return (
          <div {...tabPanelProps('admin', subTab)} className="space-y-5 ui-view-enter">
            {checklistError ? (
              <div role="alert" className="glass-panel rounded-[18px] p-4 text-sm flex flex-wrap gap-3 items-center">
                <span>{checklistError}</span>
                <button type="button" className="glass-btn-secondary rounded-xl px-3 py-2" onClick={() => {
                  setCommissioning(null);
                  setChecklistError('');
                }}>Reload checklist</button>
              </div>
            ) : !commissioning ? (
              <p role="status" className="text-sm">Loading checklist…</p>
            ) : (
              <div aria-busy={savingChecklist}>
                <span role="status" className="sr-only">{savingChecklist ? 'Saving checklist…' : 'Checklist loaded'}</span>
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  <div className="lg:col-span-6 glass-panel rounded-[18px] p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ClipboardCheck className="w-4 h-4 text-[var(--dashboard-accent)]" />
                        <h2 className="text-sm font-semibold">First-Time Site Commissioning Wizard</h2>
                      </div>
                      <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {WIZARD_STEPS.filter((s) => commissioning.wizard[s.id]).length}/{WIZARD_STEPS.length} complete
                      </span>
                    </div>
                    <div className="space-y-2.5 text-xs">
                      {WIZARD_STEPS.map((step, idx) => {
                        const done = Boolean(commissioning.wizard[step.id]);
                        return (
                          <label
                            key={step.id}
                            className="glass-subsurface border rounded-[12px] p-3 flex items-start gap-3 cursor-pointer hover:bg-[var(--glass-hover)]"
                          >
                            <input
                              type="checkbox"
                              disabled={isAuditor} aria-disabled={isAuditor || savingChecklist}
                              checked={done}
                              onChange={() => toggleCommissioning('wizard', step.id)}
                              className="mt-0.5"
                            />
                            <div className="min-w-0">
                              <div className={`font-semibold ${done ? 'line-through text-slate-500' : 'text-slate-900 dark:text-slate-100'}`}>
                                {idx + 1}. {step.title}
                              </div>
                              <div className="text-slate-600 dark:text-slate-400 mt-0.5">{step.detail}</div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="lg:col-span-6 glass-panel rounded-[18px] p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        <h2 className="text-sm font-semibold">Production Cutover Acceptance Checklist</h2>
                      </div>
                      <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {ACCEPTANCE_ITEMS.filter((i) => commissioning.acceptance[i.id]).length}/{ACCEPTANCE_ITEMS.length} signed off
                      </span>
                    </div>
                    <div className="space-y-2.5 text-xs">
                      {ACCEPTANCE_ITEMS.map((item) => {
                        const done = Boolean(commissioning.acceptance[item.id]);
                        return (
                          <label
                            key={item.id}
                            className="glass-subsurface border rounded-[12px] p-3 flex items-center gap-3 cursor-pointer hover:bg-[var(--glass-hover)]"
                          >
                            <input
                              type="checkbox"
                              disabled={isAuditor} aria-disabled={isAuditor || savingChecklist}
                              checked={done}
                              onChange={() => toggleCommissioning('acceptance', item.id)}
                            />
                            <span className={done ? 'line-through text-slate-500' : 'text-slate-900 dark:text-slate-100'}>
                              {item.label}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                    {commissioning.updatedAt && (
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 pt-1">
                        Last saved {formatServerTime(commissioning.updatedAt)}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="glass-panel rounded-[18px] overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <FileText aria-hidden="true" className="w-4 h-4 text-[var(--dashboard-accent)] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      MiVoice Business SMDR Options Configuration Guidelines
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      MiVB Platform Golden Rules Settings · Document Version 1.0 · Complete 36-field SMDR Options baseline
                    </p>
                  </div>
                </div>

                <a
                  href="/api/v1/docs/smdr-options"
                  download="SMDR_Options_MIVB.pdf"
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px] whitespace-nowrap"
                >
                  <Download aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>Download Reference PDF</span>
                </a>
              </div>

              <div className="px-5 py-3 border-b border-[var(--glass-line)] glass-subsurface space-y-3">
                <div className="glass-notice px-3.5 py-2.5 rounded-[12px] text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                  <span className="font-semibold">Live TCP Collector Note:</span> When collecting real-time SMDR directly
                  over TCP port <span className="font-mono font-semibold">1752</span> with MiCAS, set{' '}
                  <span className="font-semibold">SMDR Real Time Reporting</span> to{' '}
                  <span className="font-semibold text-emerald-700 dark:text-emerald-300">Yes</span> alongside{' '}
                  <span className="font-semibold">SMDR Port Enabled = Yes</span> and{' '}
                  <span className="font-semibold">SMDR Extended Reporting Level 1 &amp; 2 = Yes</span>, and assign a
                  unique <span className="font-semibold">System Identification</span> (<span className="font-mono">0–999</span>).
                  Keep <span className="font-semibold">Report Meter Pulses</span> and{' '}
                  <span className="font-semibold">SMDR Meter Unit Per Station</span> disabled (<span className="font-semibold">No</span>)
                  to prevent trailing zeros or malformed fixed-width fields.
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
                  <div className="glass-seg" role="group" aria-label="Filter MiVB SMDR options">
                    {(
                      [
                        ['all', `All (${MIVB_SMDR_GOLDEN_RULES.length})`],
                        ['required', `Required / Conditional (${requiredCount})`],
                        ['disable', `Keep No (${disableCount})`],
                        ['optional', `Optional (${optionalCount})`],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={guidelineFilter === id}
                        onClick={() => setGuidelineFilter(id)}
                        className="glass-seg-btn text-slate-700 dark:text-slate-300"
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full sm:w-72">
                    <Search aria-hidden="true" className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={guidelineSearch}
                      onChange={(e) => setGuidelineSearch(e.target.value)}
                      placeholder="Filter field name or note..."
                      aria-label="Filter MiVB SMDR options"
                      className="glass-input w-full pl-8 pr-3 py-1.5 rounded-[11px] text-xs"
                    />
                  </div>
                </div>
              </div>

              <div tabIndex={0} role="region" aria-label="MiVoice Business SMDR options table" className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-medium w-10">#</th>
                      <th className="text-left px-4 py-2.5 font-medium min-w-[260px]">Field Name</th>
                      <th className="text-left px-4 py-2.5 font-medium whitespace-nowrap">Default Value</th>
                      <th className="text-left px-4 py-2.5 font-medium whitespace-nowrap">Required Value</th>
                      <th className="text-left px-4 py-2.5 font-medium min-w-[300px]">MCX Notes &amp; Guidance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--glass-line)]">
                    {filteredRules.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                          No MiVB SMDR options match the current filter.
                        </td>
                      </tr>
                    ) : (
                      filteredRules.map((row) => {
                        const rowNum = MIVB_SMDR_GOLDEN_RULES.indexOf(row) + 1;
                        const reqClass =
                          row.requiredVal === 'No'
                            ? 'text-amber-700 dark:text-amber-300 font-semibold'
                            : row.requiredVal === 'No/Yes'
                              ? 'text-sky-700 dark:text-sky-300 font-semibold'
                              : row.requiredVal
                                ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                : 'text-slate-400 dark:text-slate-500';
                        return (
                          <tr key={row.field} className="hover:bg-[var(--glass-hover)] align-top">
                            <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {rowNum}
                            </td>
                            <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-slate-100">
                              {row.field}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                              {row.defaultVal || '—'}
                            </td>
                            <td className={`px-4 py-2.5 font-mono whitespace-nowrap ${reqClass}`}>
                              {row.requiredVal || '—'}
                            </td>
                            <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300 leading-relaxed">
                              {row.notes || <span className="text-slate-400 dark:text-slate-500">—</span>}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        );
      })()}

      <Modal
        open={isSuperAdmin && resetTarget !== null}
        onClose={() => { if (!resetSaving) closeReset(); }}
        ariaLabelledBy="reset-password-title"
        size="sm"
        panelClassName="p-5"
      >
        <form onSubmit={handleResetUserPassword} className="space-y-3 text-xs" aria-busy={resetSaving}>
          <div>
            <h2 id="reset-password-title" className="text-sm font-semibold break-words">
              Reset password for {resetTarget?.username}
            </h2>
            <p className="mt-1.5 leading-relaxed text-slate-600 dark:text-slate-300">
              Saving immediately signs this operator out of all previous sessions.
            </p>
          </div>
          <div>
            <label htmlFor="reset-password" className="block mb-1">New password (8–128 characters)</label>
            <div className="relative">
              <input
                id="reset-password"
                type={showResetPassword ? 'text' : 'password'}
                required
                disabled={resetSaving || resetConflict}
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                value={resetNewPassword}
                onChange={event => { setResetNewPassword(event.target.value); setResetError(''); }}
                className="glass-input w-full pl-3 pr-10 py-2 rounded-[11px]"
              />
              <button
                type="button"
                disabled={resetSaving || resetConflict}
                onClick={() => setShowResetPassword(value => !value)}
                aria-label={showResetPassword ? 'Hide reset password' : 'Show reset password'}
                className="absolute right-0 top-1/2 -translate-y-1/2 p-2 disabled:opacity-50"
              >
                {showResetPassword ? <EyeOff aria-hidden="true" className="w-4 h-4" /> : <Eye aria-hidden="true" className="w-4 h-4" />}
              </button>
            </div>
          </div>
          <label className="block">
            Confirm new password
            <input
              type={showResetPassword ? 'text' : 'password'}
              required
              disabled={resetSaving || resetConflict}
              minLength={8}
              maxLength={128}
              autoComplete="new-password"
              value={resetConfirmPassword}
              onChange={event => { setResetConfirmPassword(event.target.value); setResetError(''); }}
              className="glass-input mt-1 w-full px-3 py-2 rounded-[11px]"
            />
          </label>
          {resetError && <p role="alert" className="text-red-700 dark:text-red-300">{resetError}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" disabled={resetSaving} onClick={closeReset}
              className="glass-btn-secondary px-3 py-2 rounded-[11px] font-medium">
              {resetConflict ? 'Close' : 'Cancel'}
            </button>
            <button type="submit" disabled={changingAccess || resetSaving || resetConflict}
              className="glass-btn-primary px-3 py-2 rounded-[11px] font-semibold disabled:opacity-60">
              {resetSaving ? 'Resetting...' : 'Apply Password Reset'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={confirmDeactivateUser !== null}
        onClose={() => { if (togglingUserId === null) setConfirmDeactivateUser(null); }}
        ariaLabelledBy="confirm-deactivate-user-title"
        size="sm"
        panelClassName="p-5 space-y-4"
      >
        <div>
          <h2 id="confirm-deactivate-user-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Deactivate operator account?
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
            Deactivate <strong>{confirmDeactivateUser?.full_name || confirmDeactivateUser?.username}</strong>{' '}
            (<span className="font-mono">{confirmDeactivateUser?.username}</span>)? They will lose access immediately
            until reactivated.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={togglingUserId !== null}
            onClick={() => setConfirmDeactivateUser(null)}
            className="glass-btn-secondary px-3 py-1.5 rounded-[10px] text-xs font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={changingAccess}
            onClick={() => {
              if (confirmDeactivateUser) void setOperatorActive(confirmDeactivateUser, false);
            }}
            className="px-3 py-1.5 rounded-[10px] text-xs font-medium bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
          >
            {togglingUserId !== null ? 'Deactivating...' : 'Deactivate user'}
          </button>
        </div>
      </Modal>
    </div>
  );
}
