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
  Sparkles,
  Upload,
  UserPlus,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiDownload, apiFetch, setAuthToken } from '../lib/api.ts';
import { formatServerTime } from '../lib/date.ts';
import { MIVB_SMDR_GOLDEN_RULES } from '../lib/mivbGuidelines.ts';
import { isDepartmentScopedRole } from '../lib/permissions.ts';
import { AccentPicker, GlassControls } from '../components/WorkspaceAppearance.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import { normalizeUiTheme } from '../lib/theme.ts';
import type { UiThemeSettings, UserAppearance, UserRole } from '../types/smdr.ts';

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

interface ArchiveFileItem {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
}

interface AdminOverview {
  users: Array<{
    id: number;
    username: string;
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
  }>;
  auditLogs: Array<{
    id: number;
    username: string;
    action: string;
    entity_type: string;
    details: string;
    created_at: string;
  }>;
  backups: Array<{
    fileName: string;
    sizeBytes: number;
    createdAt: string;
    contents?: string;
    status?: string;
  }>;
  archives?: ArchiveFileItem[];
  retentionPolicy?: DataRetentionPolicy;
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

const WIZARD_STEPS: Array<{ id: string; title: string; detail: string }> = [
  { id: 'site_area', title: 'Configure Enterprise Sites & PH Area Codes', detail: 'Tie every MiVB branch to its official NTC area code (02, 032, 082, etc.).' },
  { id: 'mivb_smdr', title: 'Enable MiVB SMDR TCP Output (Port 1752)', detail: 'Set Extended Level 2 reporting, External Callers, and Account Codes on MiVB.' },
  { id: 'tcp_probe', title: 'Verify Live TCP Connectivity', detail: 'Run Test TCP in PBX Systems and confirm records stream into SMDR Inspector.' },
  { id: 'tariff_assign', title: 'Assign Carrier-Neutral Tariff Plans', detail: 'Verify Local free/billed policy, NDD, Mobile, and IDD rules per controller or trunk.' },
  { id: 'dept_map', title: 'Map Extensions & Department Cost Centers', detail: 'Import employees and assign cost centers for clean monthly chargeback.' },
];

const ACCEPTANCE_ITEMS: Array<{ id: string; label: string }> = [
  { id: 'acc_parse', label: 'Sample SMDR capture parses with 0 unresolved quarantine records' },
  { id: 'acc_rate', label: 'Simulated 3m NDD/Mobile/IDD call matches carrier invoice to the centavo' },
  { id: 'acc_period', label: 'Open billing period reconciled and verified before month-end lock' },
  { id: 'acc_backup', label: 'Manual SQLite backup snapshot created and verified downloadable' },
  { id: 'acc_systemd', label: 'Systemd service & firewall allowlist documented for on-prem cutover' },
];

const preferenceLabels: Record<keyof UserAppearance, string> = {
  accentHue: 'accent', colorMode: 'color mode', glassBlurPx: 'blur', glassTintPct: 'opacity',
};

type DefaultChanges = UserAppearance & { phoneSoundEnabled?: boolean };

interface AdminLinuxViewProps {
  preferences: UserAppearance;
  onPreviewDefaults: () => void;
  uiTheme: UiThemeSettings;
  userRole?: UserRole;
  routeTab?: string;
  onRouteTabChange?: (tab: string) => void;
  onThemeChange: (next: UiThemeSettings) => void;
  onDatabaseRestored?: () => void | Promise<void>;
  onOpenAuditLogs?: () => void;
}

export function AdminLinuxView({
  preferences, onPreviewDefaults,
  uiTheme,
  userRole,
  routeTab,
  onRouteTabChange,
  onThemeChange,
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
  const [commissioning, setCommissioning] = useState<{
    wizard: Record<string, boolean>;
    acceptance: Record<string, boolean>;
    updatedAt?: string;
  }>({ wizard: {}, acceptance: {} });
  const [commissioningLoaded, setCommissioningLoaded] = useState(false);
  const [commissioningError, setCommissioningError] = useState('');
  const [commissioningSaving, setCommissioningSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [themeSaving, setThemeSaving] = useState(false);
  const [themeStatus, setThemeStatus] = useState('');
  const lastSavedTheme = useRef(uiTheme);
  const themeRevision = useRef(0);
  const themeWrites = useRef(Promise.resolve());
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
  const [departmentId, setDepartmentId] = useState('');
  const [password, setPassword] = useState('');

  // Backup & Restore state
  const [selectedBackupFile, setSelectedBackupFile] = useState<File | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [creatingUser, setCreatingUser] = useState(false);
  const [assigningDeptUserId, setAssigningDeptUserId] = useState<number | null>(null);
  const [togglingUserId, setTogglingUserId] = useState<number | null>(null);
  const [confirmDeactivateUser, setConfirmDeactivateUser] = useState<{ id: number; username: string; fullName: string } | null>(null);
  const [downloadingFreshBackup, setDownloadingFreshBackup] = useState(false);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  // Admin password reset state
  const [resetTarget, setResetTarget] = useState<{ id: number; username: string } | null>(null);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetSaving, setResetSaving] = useState(false);

  // Retention & archival state
  const [retentionPolicy, setRetentionPolicy] = useState<DataRetentionPolicy>(DEFAULT_RETENTION_POLICY);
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

  async function loadOverview() {
    const revision = themeRevision.current;
    try {
      const [res, comm, ret] = await Promise.all([
        apiFetch<AdminOverview>('/api/v1/admin/overview'),
        apiFetch<{ wizard: Record<string, boolean>; acceptance: Record<string, boolean>; updatedAt?: string }>(
          '/api/v1/admin/commissioning'
        ).catch(() => null),
        apiFetch<{
          policy: DataRetentionPolicy;
          archives: ArchiveFileItem[];
          preview: DataRetentionPreview;
        }>('/api/v1/admin/retention').catch(() => null),
      ]);
      setData(res);
      if (comm) {
        setCommissioning(comm);
        setCommissioningLoaded(true);
        setCommissioningError('');
      } else {
        setCommissioningError('Commissioning checklist unavailable. Retry before editing.');
      }
      setConfirmRetentionRun(false);
      if (ret) {
        setRetentionError('');
        setRetentionPolicy(ret.policy);
        setArchives(ret.archives ?? []);
        setRetentionPreview(ret.preview);
      } else {
        setRetentionPreview(null);
        setRetentionError('Retention preview unavailable. Retry Preview Impact before running a purge.');
        if (res.retentionPolicy) setRetentionPolicy(res.retentionPolicy);
        if (res.archives) setArchives(res.archives);
      }
      if (res.departments && res.departments.length > 0) {
        setDepartmentId((prev) => prev || String(res.departments![0].id));
      }
      if (res.uiTheme && revision === themeRevision.current && !themeSaving) {
        lastSavedTheme.current = normalizeUiTheme(res.uiTheme, uiTheme);
        onThemeChange(lastSavedTheme.current);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load administration panel');
    }
  }

  async function runDoctor() {
    setDoctorLoading(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ checkedAt: string; checks: DoctorCheck[] }>('/api/v1/admin/doctor');
      setDoctor(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to run system diagnostics');
    } finally {
      setDoctorLoading(false);
    }
  }

  useEffect(() => {
    loadOverview();
  }, []);

  useEffect(() => {
    if (subTab === 'system' && !doctor) {
      runDoctor();
    }
  }, [subTab]);

  // Keep the controls responsive while writing changes in input order. A slow response
  // must not roll back a newer edit or cause the focused slider to lose keyboard input.
  function persistTheme(changes: DefaultChanges) {
    const revision = ++themeRevision.current;
    setThemeSaving(true);
    setThemeStatus('');
    onThemeChange({ ...uiTheme, ...changes });
    themeWrites.current = themeWrites.current.then(async () => {
      try {
        const result = await apiFetch<{ uiTheme: UiThemeSettings }>('/api/v1/system/theme', {
          method: 'PUT', body: JSON.stringify(changes),
        });
        lastSavedTheme.current = normalizeUiTheme(result.uiTheme);
        if (themeRevision.current === revision) setThemeStatus('Workspace defaults saved.');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to save workspace defaults.');
        if (themeRevision.current === revision) setThemeStatus('Could not save. Previous defaults restored.');
      } finally {
        if (themeRevision.current === revision) {
          onThemeChange(lastSavedTheme.current);
          setThemeSaving(false);
        }
      }
    });
  }

  async function handleBackup() {
    if (creatingBackup) return;
    setCreatingBackup(true);
    setNotice('');
    setErrorMsg('');
    try {
      const res = await apiFetch<{ fileName: string }>('/api/v1/admin/backup', { method: 'POST' });
      setNotice(`Database backup snapshot created: ${res.fileName}`);
      void loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create database snapshot');
    } finally {
      setCreatingBackup(false);
    }
  }

  async function handleDownloadCurrentBackup() {
    if (downloadingFreshBackup) return;
    setDownloadingFreshBackup(true);
    setNotice('');
    setErrorMsg('');
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const suggestedName = `smdr-insight-backup-${stamp}.db`;
      await apiDownload('/api/v1/admin/backup/download', suggestedName);
      setNotice('Created and downloaded database backup snapshot.');
      void loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to download database backup');
    } finally {
      setDownloadingFreshBackup(false);
    }
  }

  async function handleRestoreBackupUpload() {
    if (!selectedBackupFile || restoring) return;
    setRestoring(true);
    setNotice('');
    setErrorMsg('');
    try {
      const fd = new FormData();
      fd.append('backup', selectedBackupFile);
      const res = await apiFetch<{
        ok: boolean;
        restoredFrom: string;
        preRestoreFileName: string;
        counts: { calls: number; pbxSystems: number; users: number };
      }>('/api/v1/admin/backups/restore', {
        method: 'POST',
        body: fd,
      });
      setSelectedBackupFile(null);
      setConfirmRestore(false);
      if (restoreInputRef.current) {
        restoreInputRef.current.value = '';
      }
      setNotice(
        `Database restored from "${res.restoredFrom}" (${res.counts.calls.toLocaleString()} call records, ${res.counts.pbxSystems} PBX systems, ${res.counts.users} users). Pre-restore checkpoint saved as ${res.preRestoreFileName}.`
      );
      await onDatabaseRestored?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Database backup restore failed');
    } finally {
      setRestoring(false);
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    if (creatingUser) return;
    setCreatingUser(true);
    setNotice('');
    setErrorMsg('');
    const requiresDepartment = isDepartmentScopedRole(role);
    try {
      await apiFetch('/api/v1/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username,
          fullName,
          email,
          role,
          departmentId: requiresDepartment && departmentId ? Number(departmentId) : null,
          password,
        }),
      });
      setUsername('');
      setFullName('');
      setEmail('');
      setPassword('');
      setDepartmentId('');
      setNotice('Operator account created.');
      void loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create operator account');
    } finally {
      setCreatingUser(false);
    }
  }

  async function assignDepartment(event: FormEvent<HTMLFormElement>, id: number) {
    event.preventDefault();
    if (assigningDeptUserId !== null) return;
    const departmentId = Number(new FormData(event.currentTarget).get('department'));
    setAssigningDeptUserId(id);
    setNotice('');
    setErrorMsg('');
    try {
      await apiFetch(`/api/v1/admin/users/${id}/department`, {
        method: 'PATCH', body: JSON.stringify({ departmentId }),
      });
      setNotice('Department saved. Operators whose department changed must sign in again.');
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to assign department.');
    } finally {
      setAssigningDeptUserId(null);
    }
  }

  async function handleToggleUser(id: number, targetUsername: string) {
    if (togglingUserId !== null) return;
    setTogglingUserId(id);
    setNotice('');
    setErrorMsg('');
    try {
      const res = await apiFetch<{ active: boolean }>(`/api/v1/admin/users/${id}/toggle`, { method: 'PATCH' });
      setNotice(`Operator "${targetUsername}" is now ${res.active ? 'active' : 'inactive'}.`);
      setConfirmDeactivateUser(null);
      loadOverview();
    } catch (err) {
      setConfirmDeactivateUser(null);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update operator status');
    } finally {
      setTogglingUserId(null);
    }
  }

  async function handleResetUserPassword(e: FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    setNotice('');
    setErrorMsg('');
    if (resetNewPassword.length < 8) {
      setErrorMsg('New password must be at least 8 characters.');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setErrorMsg('Reset password and confirmation do not match.');
      return;
    }
    setResetSaving(true);
    try {
      const res = await apiFetch<{ ok: boolean; username: string; token?: string }>(
        `/api/v1/admin/users/${resetTarget.id}/reset-password`,
        {
          method: 'POST',
          body: JSON.stringify({ newPassword: resetNewPassword }),
        }
      );
      if (res.token) {
        setAuthToken(res.token);
      }
      setNotice(`Password reset for "${res.username}". All prior sessions for this operator have been revoked.`);
      setResetTarget(null);
      setResetNewPassword('');
      setResetConfirmPassword('');
      setShowResetPassword(false);
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reset operator password');
    } finally {
      setResetSaving(false);
    }
  }

  function retentionPayload(policy: DataRetentionPolicy) {
    return {
      enabled: policy.enabled,
      rawRecordsDays: policy.rawRecordsDays,
      callRecordsDays: policy.callRecordsDays,
      eventsAndAlertsDays: policy.eventsAndAlertsDays,
      auditLogsDays: policy.auditLogsDays,
      spoolRetentionDays: policy.spoolRetentionDays,
      backupRetentionCount: policy.backupRetentionCount,
      archiveBeforePurge: policy.archiveBeforePurge,
    };
  }

  async function handlePreviewRetention(confirmRun = false) {
    setConfirmRetentionRun(false);
    setRetentionPreview(null);
    setRetentionLoading(true);
    setRetentionError('');
    setErrorMsg('');
    try {
      const preview = await apiFetch<DataRetentionPreview>('/api/v1/admin/retention/preview', {
        method: 'POST',
        body: JSON.stringify(retentionPayload(retentionPolicy)),
      });
      setRetentionPreview(preview);
      setConfirmRetentionRun(confirmRun && Boolean(preview.previewId));
      if (confirmRun && !preview.previewId) setRetentionError('The server could not verify the preview. Refresh and try again.');
    } catch (err) {
      setRetentionError(err instanceof Error ? err.message : 'Failed to preview data retention impact');
    } finally {
      setRetentionLoading(false);
    }
  }

  async function handleSaveRetentionPolicy(e: FormEvent) {
    e.preventDefault();
    setNotice('');
    setErrorMsg('');
    setRetentionSaving(true);
    try {
      const res = await apiFetch<{ policy: DataRetentionPolicy; preview: DataRetentionPreview }>(
        '/api/v1/admin/retention',
        {
          method: 'PUT',
          body: JSON.stringify(retentionPayload(retentionPolicy)),
        }
      );
      setRetentionPolicy(res.policy);
      setRetentionPreview(res.preview);
      setConfirmRetentionRun(false);
      setNotice(
        res.policy.enabled
          ? 'Saved automatic daily data retention & archival policy.'
          : 'Saved data retention policy (scheduled daily cleanup disabled).'
      );
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save retention policy');
    } finally {
      setRetentionSaving(false);
    }
  }

  async function handleRunRetentionNow() {
    if (!confirmRetentionRun || !retentionPreview?.previewId || retentionBusy) return;
    setConfirmRetentionRun(false);
    setNotice('');
    setErrorMsg('');
    setRetentionRunning(true);
    setRetentionError('');
    try {
      const res = await apiFetch<{
        result: { summary: string; archiveFileName: string | null };
        policy: DataRetentionPolicy;
        archives: ArchiveFileItem[];
        preview: DataRetentionPreview;
      }>('/api/v1/admin/retention/run', {
        method: 'POST',
        body: JSON.stringify({ ...retentionPayload(retentionPreview.policy), previewId: retentionPreview.previewId }),
      });
      setRetentionPolicy(res.policy);
      setArchives(res.archives ?? []);
      setRetentionPreview(res.preview);
      setNotice(res.result.summary);
      await loadOverview();
    } catch (err) {
      setRetentionPreview(null);
      setRetentionError(err instanceof Error ? err.message : 'Data retention archival run failed');
    } finally {
      setRetentionRunning(false);
    }
  }

  async function toggleCommissioning(kind: 'wizard' | 'acceptance', key: string) {
    if (isAuditor || !commissioningLoaded || commissioningSaving) return;
    setErrorMsg('');
    setCommissioningError('');
    setCommissioningSaving(true);
    const previousCommissioning = commissioning;
    const nextState = {
      wizard: kind === 'wizard' ? { ...commissioning.wizard, [key]: !commissioning.wizard[key] } : commissioning.wizard,
      acceptance:
        kind === 'acceptance'
          ? { ...commissioning.acceptance, [key]: !commissioning.acceptance[key] }
          : commissioning.acceptance,
    };
    setCommissioning((prev) => ({ ...prev, ...nextState }));
    try {
      const saved = await apiFetch<typeof commissioning>('/api/v1/admin/commissioning', {
        method: 'PUT',
        body: JSON.stringify(nextState),
      });
      setCommissioning(saved);
    } catch (err) {
      setCommissioning(previousCommissioning);
      setCommissioningError(err instanceof Error ? err.message : 'Unable to save commissioning checklist');
    } finally {
      setCommissioningSaving(false);
    }
  }

  const estimatedGiB = ((dailyRecords * 30 * retentionMonths * kbPerRecord * 1024) / 1073741824).toFixed(1);

  if (!data && errorMsg) {
    return (
      <div role="alert" className="glass-panel rounded-[18px] p-6 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-4">
        <span>{errorMsg}</span>
        <button
          type="button"
          onClick={loadOverview}
          className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap text-slate-900 dark:text-slate-100"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!data) return <div className="text-xs text-slate-600 dark:text-slate-400">Loading administration panel...</div>;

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
          <div className="glass-seg" role="tablist" aria-label="Administration sections">
            {(
              [
                ['users', 'Users & Access'],
                ['system', 'System & Appearance'],
                ['backups', 'Backups'],
                ['commissioning', 'Commissioning'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={subTab === id}
                onClick={() => setSubTab(id)}
                className="glass-seg-btn text-slate-700 dark:text-slate-300"
              >
                {label}
              </button>
            ))}
          </div>

          {!isAuditor && (
            <button
              type="button"
              disabled={creatingBackup}
              onClick={handleBackup}
              className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-[11px] whitespace-nowrap disabled:opacity-60"
            >
              <Database aria-hidden="true" className="w-3.5 h-3.5" />
              <span>{creatingBackup ? 'Snapshotting...' : 'Snapshot DB'}</span>
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div role="status" className="glass-notice px-4 py-2.5 text-xs rounded-[14px] text-slate-900 dark:text-slate-100">
          {notice}
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="px-4 py-2.5 text-xs rounded-[14px] border border-red-400/40 bg-red-500/15 backdrop-blur-sm text-red-900 dark:text-red-200">
          {errorMsg}
        </div>
      )}

      {subTab === 'users' && (
        <div className="space-y-5 ui-view-enter">
          <div className="glass-panel rounded-[18px] overflow-hidden">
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
                    <form
                      key={u.department_id ?? 'unassigned'}
                      onSubmit={(e) => assignDepartment(e, u.id)}
                      className="flex items-center gap-2"
                    >
                      <select
                        required
                        name="department"
                        disabled={assigningDeptUserId === u.id}
                        defaultValue={u.department_id ?? ''}
                        aria-label={`Department for ${u.username}`}
                        className="glass-input rounded-lg px-2 py-1 flex-1 min-w-0"
                      >
                        <option value="">Assign department</option>
                        {data.departments?.map((dept) => (
                          <option key={dept.id} value={dept.id}>{dept.name}</option>
                        ))}
                      </select>
                      <button type="submit" disabled={assigningDeptUserId === u.id} className="text-[var(--dashboard-accent)] hover:underline shrink-0 disabled:opacity-50">
                        {assigningDeptUserId === u.id ? 'Saving...' : 'Save'}
                      </button>
                    </form>
                  ) : (
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                      Department: {data.departments?.find((d) => d.id === u.department_id)?.name ?? 'Unassigned'}
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums">Last login: {formatServerTime(u.last_login_at)}</span>
                    {isSuperAdmin && (
                      <div className="inline-flex items-center gap-3">
                        <button
                          type="button"
                          disabled={togglingUserId === u.id}
                          onClick={() => {
                            if (u.active) {
                              setConfirmDeactivateUser({ id: u.id, username: u.username, fullName: u.full_name });
                            } else {
                              void handleToggleUser(u.id, u.username);
                            }
                          }}
                          className={`text-xs font-medium hover:underline disabled:opacity-50 ${
                            u.active
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {togglingUserId === u.id ? 'Updating...' : u.active ? 'Deactivate' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setResetTarget({ id: u.id, username: u.username });
                            setResetNewPassword('');
                            setResetConfirmPassword('');
                            setShowResetPassword(false);
                            setErrorMsg('');
                            setNotice('');
                          }}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[var(--dashboard-accent)] hover:underline whitespace-nowrap"
                        >
                          <KeyRound aria-hidden="true" className="w-3 h-3" />
                          <span>Reset Password</span>
                        </button>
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
                          <form key={u.department_id ?? 'unassigned'} onSubmit={(e) => assignDepartment(e, u.id)}
                            className="mt-1 flex items-center gap-2">
                            <select required name="department" disabled={assigningDeptUserId === u.id} defaultValue={u.department_id ?? ''}
                              aria-label={`Department for ${u.username}`} className="glass-input rounded-lg px-2 py-1 max-w-44">
                              <option value="">Assign department</option>
                              {data.departments?.map((dept) => (
                                <option key={dept.id} value={dept.id}>{dept.name}</option>
                              ))}
                            </select>
                            <button type="submit" disabled={assigningDeptUserId === u.id} className="text-[var(--dashboard-accent)] hover:underline disabled:opacity-50">
                              {assigningDeptUserId === u.id ? 'Saving...' : 'Save'}
                            </button>
                          </form>
                        ) : (
                          <div>{data.departments?.find((d) => d.id === u.department_id)?.name ?? 'Unassigned'}</div>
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
                            <button
                              type="button"
                              disabled={togglingUserId === u.id}
                              onClick={() => {
                                if (u.active) {
                                  setConfirmDeactivateUser({ id: u.id, username: u.username, fullName: u.full_name });
                                } else {
                                  void handleToggleUser(u.id, u.username);
                                }
                              }}
                              className={`text-xs font-medium hover:underline disabled:opacity-50 ${
                                u.active
                                  ? 'text-red-700 dark:text-red-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {togglingUserId === u.id ? 'Updating...' : u.active ? 'Deactivate' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setResetTarget({ id: u.id, username: u.username });
                                setResetNewPassword('');
                                setResetConfirmPassword('');
                                setShowResetPassword(false);
                                setErrorMsg('');
                                setNotice('');
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--dashboard-accent)] hover:underline whitespace-nowrap"
                            >
                              <KeyRound aria-hidden="true" className="w-3 h-3" />
                              <span>Reset Password</span>
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {isSuperAdmin && resetTarget && (
              <form
                onSubmit={handleResetUserPassword}
                className="p-4 border-t border-[var(--glass-line)] glass-notice space-y-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Admin Password Reset for <span className="font-mono">{resetTarget.username}</span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-300">
                      Saving sets a new password and immediately revokes all existing sessions for this operator.
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 items-center">
                  <div className="relative">
                    <input
                      type={showResetPassword ? 'text' : 'password'}
                      required
                      disabled={resetSaving}
                      minLength={8}
                      maxLength={128}
                      autoComplete="new-password"
                      placeholder="New Password (8+ chars)"
                      value={resetNewPassword}
                      onChange={(e) => setResetNewPassword(e.target.value)}
                      className="glass-input w-full pl-3 pr-8 py-1.5 rounded-[11px]"
                    />
                    <button
                      type="button"
                      disabled={resetSaving}
                      onClick={() => setShowResetPassword((v) => !v)}
                      aria-label={showResetPassword ? 'Hide reset password' : 'Show reset password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 disabled:opacity-50"
                    >
                      {showResetPassword ? <EyeOff aria-hidden="true" className="w-3.5 h-3.5" /> : <Eye aria-hidden="true" className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  <input
                    type={showResetPassword ? 'text' : 'password'}
                    required
                    disabled={resetSaving}
                    minLength={8}
                    maxLength={128}
                    autoComplete="new-password"
                    placeholder="Confirm New Password"
                    value={resetConfirmPassword}
                    onChange={(e) => setResetConfirmPassword(e.target.value)}
                    className="glass-input w-full px-3 py-1.5 rounded-[11px]"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={resetSaving}
                      className="glass-btn-primary px-3.5 py-1.5 rounded-[11px] font-semibold whitespace-nowrap disabled:opacity-60"
                    >
                      {resetSaving ? 'Resetting...' : 'Apply Password Reset'}
                    </button>
                    <button
                      type="button"
                      disabled={resetSaving}
                      onClick={() => {
                        setResetTarget(null);
                        setResetNewPassword('');
                        setResetConfirmPassword('');
                      }}
                      className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </form>
            )}

            {isSuperAdmin && (
              <form
                onSubmit={handleCreateUser}
                className="p-4 border-t border-[var(--glass-line)] glass-subsurface grid grid-cols-2 md:grid-cols-3 gap-2 text-xs"
              >
                <input
                  type="text"
                  required
                  disabled={creatingUser}
                  aria-label="Username"
                  placeholder="Username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[11px]"
                />
                <input
                  type="text"
                  required
                  disabled={creatingUser}
                  aria-label="Full name"
                  placeholder="Full Name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[11px]"
                />
                <input
                  type="email"
                  required
                  disabled={creatingUser}
                  aria-label="Email"
                  placeholder="Email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[11px]"
                />
                <select
                  aria-label="New user role"
                  disabled={creatingUser}
                  value={role}
                  onChange={(e) => { setRole(e.target.value as UserRole); setDepartmentId(''); }}
                  className="glass-input px-2.5 py-1.5 rounded-[11px]"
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
                {isDepartmentScopedRole(role) && (
                  <select
                    required
                    disabled={creatingUser}
                    value={departmentId}
                    onChange={(e) => setDepartmentId(e.target.value)}
                    aria-label="Assigned Department"
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="">Select department</option>
                    {(data.departments ?? []).map((dept) => (
                      <option key={dept.id} value={String(dept.id)}>
                        {dept.name}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  type="password"
                  required
                  disabled={creatingUser}
                  minLength={8}
                  autoComplete="new-password"
                  aria-label="New user password"
                  placeholder="Password (8+ chars)"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[11px]"
                />
                <button
                  type="submit"
                  disabled={creatingUser}
                  className="glass-btn-primary inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                >
                  <UserPlus aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>{creatingUser ? 'Creating...' : 'Create User'}</span>
                </button>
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
        <div className="space-y-5 ui-view-enter">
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
            <p role="status" className="text-xs app-muted">{themeSaving ? 'Saving workspace defaults…' : themeStatus}</p>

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
                      disabled={isAuditor}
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
                      disabled={isAuditor}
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
                <AccentPicker value={uiTheme.accentHue} disabled={isAuditor}
                  onChange={accentHue => persistTheme({ accentHue })} />
              </div>
            </div>
            <GlassControls theme={uiTheme} disabled={isAuditor}
              onChange={patch => onThemeChange({ ...uiTheme, ...patch })}
              onCommit={persistTheme} />
          </div>
        </div>
      )}

      {subTab === 'backups' && (
        <div className="space-y-5 ui-view-enter">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Backups Table + Download */}
            <div className="lg:col-span-7 glass-panel rounded-[18px] overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Backups</h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    Verified SQLite snapshots stored on disk · Pre-restore checkpoints preserved automatically
                  </p>
                </div>
                {!isAuditor && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={creatingBackup}
                      onClick={handleBackup}
                      className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px] whitespace-nowrap disabled:opacity-60"
                    >
                      <Database aria-hidden="true" className="w-3.5 h-3.5" />
                      <span>{creatingBackup ? 'Snapshotting...' : 'Create Snapshot'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={downloadingFreshBackup}
                      onClick={handleDownloadCurrentBackup}
                      className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[11px] whitespace-nowrap disabled:opacity-60"
                    >
                      <Download aria-hidden="true" className="w-3.5 h-3.5" />
                      <span>{downloadingFreshBackup ? 'Preparing...' : 'Download Backup'}</span>
                    </button>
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
                      <th className="text-left px-4 py-2 font-medium">Result</th>
                      {!isAuditor && <th className="text-right px-4 py-2 font-medium">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--glass-line)]">
                    {data.backups.length === 0 ? (
                      <tr>
                        <td colSpan={isAuditor ? 4 : 5} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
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
                                b.status === 'WARN'
                                  ? 'text-amber-700 dark:text-amber-300'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {b.status || 'OK'}
                            </span>
                          </td>
                          {!isAuditor && (
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  apiDownload(`/api/v1/admin/backups/${encodeURIComponent(b.fileName)}`, b.fileName).catch(
                                    (err) => setErrorMsg(err instanceof Error ? err.message : 'Backup download failed')
                                  )
                                }
                                className="inline-flex items-center gap-1 text-[var(--dashboard-accent)] font-medium hover:underline whitespace-nowrap"
                              >
                                <Download aria-hidden="true" className="w-3.5 h-3.5" />
                                <span>Download</span>
                              </button>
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
                    Upload a downloaded <span className="font-mono">.db</span> backup file to restore call records,
                    tariffs, PBX setup, and settings. A safety checkpoint is saved automatically before replacement.
                  </p>
                </div>

                {isAuditor ? (
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    System Administrator permissions are required to upload and restore database backups.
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
                            setSelectedBackupFile(file);
                            setConfirmRestore(false);
                          }}
                        />
                      </label>
                      {selectedBackupFile && (
                        <span className="font-mono text-slate-700 dark:text-slate-300 truncate max-w-[230px]">
                          {selectedBackupFile.name} ({(selectedBackupFile.size / 1024).toFixed(1)} KiB)
                        </span>
                      )}
                    </div>

                    {selectedBackupFile && !confirmRestore && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmRestore(true)}
                          className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[11px] font-semibold whitespace-nowrap"
                        >
                          <Upload aria-hidden="true" className="w-3.5 h-3.5" />
                          <span>Upload &amp; Restore</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedBackupFile(null);
                            if (restoreInputRef.current) restoreInputRef.current.value = '';
                          }}
                          className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium"
                        >
                          Clear
                        </button>
                      </div>
                    )}

                    {selectedBackupFile && confirmRestore && (
                      <div className="glass-subsurface border rounded-[12px] p-3 space-y-2.5">
                        <div className="text-amber-800 dark:text-amber-200 font-medium">
                          Replace the active database with <span className="font-mono">{selectedBackupFile.name}</span>?
                          Collectors pause briefly. All users will need to sign in again with accounts from the backup.
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={restoring}
                            onClick={handleRestoreBackupUpload}
                            className="glass-btn-primary px-3 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                          >
                            {restoring ? 'Restoring...' : 'Confirm Restore'}
                          </button>
                          <button
                            type="button"
                            disabled={restoring}
                            onClick={() => setConfirmRestore(false)}
                            className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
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
              onSubmit={handleSaveRetentionPolicy}
              onChange={() => {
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

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                <div>
                  <label htmlFor="retention-raw-days" className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                    Raw SMDR (Days)
                  </label>
                  <input
                    id="retention-raw-days"
                    type="number"
                    min={0}
                    max={3650}
                    disabled={isAuditor || retentionBusy}
                    value={retentionPolicy.rawRecordsDays}
                    onChange={(e) => {
                      const next = Math.max(0, Math.min(3650, Number(e.target.value) || 0));
                      setRetentionPolicy((prev) => ({ ...prev, rawRecordsDays: next }));
                    }}
                    className="glass-input w-full px-2.5 py-1.5 font-mono tabular-nums"
                  />
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">0 = Forever · min 7d</div>
                </div>

                <div>
                  <label htmlFor="retention-call-days" className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                    Call Records (Days)
                  </label>
                  <input
                    id="retention-call-days"
                    type="number"
                    min={0}
                    max={3650}
                    disabled={isAuditor || retentionBusy}
                    value={retentionPolicy.callRecordsDays}
                    onChange={(e) => {
                      const next = Math.max(0, Math.min(3650, Number(e.target.value) || 0));
                      setRetentionPolicy((prev) => ({ ...prev, callRecordsDays: next }));
                    }}
                    className="glass-input w-full px-2.5 py-1.5 font-mono tabular-nums"
                  />
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">0 = Forever · min 30d</div>
                </div>

                <div>
                  <label htmlFor="retention-events-days" className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                    Alerts &amp; Events (Days)
                  </label>
                  <input
                    id="retention-events-days"
                    type="number"
                    min={0}
                    max={3650}
                    disabled={isAuditor || retentionBusy}
                    value={retentionPolicy.eventsAndAlertsDays}
                    onChange={(e) => {
                      const next = Math.max(0, Math.min(3650, Number(e.target.value) || 0));
                      setRetentionPolicy((prev) => ({ ...prev, eventsAndAlertsDays: next }));
                    }}
                    className="glass-input w-full px-2.5 py-1.5 font-mono tabular-nums"
                  />
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">0 = Forever · min 7d</div>
                </div>

                <div>
                  <label htmlFor="retention-audit-days" className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                    Audit Logs (Days)
                  </label>
                  <input
                    id="retention-audit-days"
                    type="number"
                    min={0}
                    max={3650}
                    disabled={isAuditor || retentionBusy}
                    value={retentionPolicy.auditLogsDays}
                    onChange={(e) => {
                      const next = Math.max(0, Math.min(3650, Number(e.target.value) || 0));
                      setRetentionPolicy((prev) => ({ ...prev, auditLogsDays: next }));
                    }}
                    className="glass-input w-full px-2.5 py-1.5 font-mono tabular-nums"
                  />
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">0 = Forever · min 90d</div>
                </div>

                <div>
                  <label htmlFor="retention-spool-days" className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                    Disk Spool (Days)
                  </label>
                  <input
                    id="retention-spool-days"
                    type="number"
                    min={0}
                    max={3650}
                    disabled={isAuditor || retentionBusy}
                    value={retentionPolicy.spoolRetentionDays}
                    onChange={(e) => {
                      const next = Math.max(0, Math.min(3650, Number(e.target.value) || 0));
                      setRetentionPolicy((prev) => ({ ...prev, spoolRetentionDays: next }));
                    }}
                    className="glass-input w-full px-2.5 py-1.5 font-mono tabular-nums"
                  />
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">0 = Forever · min 1d</div>
                </div>

                <div>
                  <label htmlFor="retention-backup-count" className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                    Keep DB Backups
                  </label>
                  <input
                    id="retention-backup-count"
                    type="number"
                    min={0}
                    max={365}
                    disabled={isAuditor || retentionBusy}
                    value={retentionPolicy.backupRetentionCount}
                    onChange={(e) => {
                      const next = Math.max(0, Math.min(365, Number(e.target.value) || 0));
                      setRetentionPolicy((prev) => ({ ...prev, backupRetentionCount: next }));
                    }}
                    className="glass-input w-full px-2.5 py-1.5 font-mono tabular-nums"
                  />
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">0 = Unlimited · min 3</div>
                </div>
              </div>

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
                    <div>
                      Events &amp; Alerts:{' '}
                      {(
                        retentionPreview.counts.parseErrors +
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
                </div>
              )}

              {retentionError && (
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
                  disabled={retentionBusy}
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
                      disabled={retentionBusy}
                      className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                    >
                      <Check aria-hidden="true" className="w-3.5 h-3.5" />
                      <span>{retentionSaving ? 'Saving...' : 'Save Retention Policy'}</span>
                    </button>

                    {!confirmRetentionRun || !retentionPreview ? (
                      <button
                        type="button"
                        disabled={retentionBusy}
                        onClick={() => handlePreviewRetention(true)}
                        className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium"
                      >
                        <Play aria-hidden="true" className="w-3.5 h-3.5" />
                        <span>Run Archival &amp; Purge Now</span>
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2 glass-notice px-3 py-1.5 rounded-[11px]">
                        <span className="font-medium text-slate-900 dark:text-slate-100">
                          Delete {retentionPreview.totalDatabaseRows.toLocaleString()} database row(s),{' '}
                          {retentionPreview.counts.backupsToPrune} backup(s) and{' '}
                          {retentionPreview.counts.spoolSegmentsToPrune ?? 0} spool segment(s)?{' '}
                          {retentionPreview.policy.archiveBeforePurge
                            ? 'Database rows will be archived first.'
                            : 'No archive will be created.'}
                        </span>
                        <button
                          type="button"
                          disabled={retentionBusy}
                          onClick={handleRunRetentionNow}
                          className="glass-btn-primary px-2.5 py-1 rounded-[9px] font-semibold disabled:opacity-60"
                        >
                          {retentionRunning ? 'Running...' : 'Confirm Run'}
                        </button>
                        <button
                          type="button"
                          disabled={retentionBusy}
                          onClick={() => setConfirmRetentionRun(false)}
                          className="glass-btn-secondary px-2.5 py-1 rounded-[9px] font-medium"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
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
                              <button
                                type="button"
                                onClick={() =>
                                  apiDownload(`/api/v1/admin/archives/${encodeURIComponent(a.fileName)}`, a.fileName).catch(
                                    (err) => setErrorMsg(err instanceof Error ? err.message : 'Archive download failed')
                                  )
                                }
                                className="inline-flex items-center gap-1 text-[var(--dashboard-accent)] font-medium hover:underline whitespace-nowrap"
                              >
                                <Download aria-hidden="true" className="w-3.5 h-3.5" />
                                <span>Download</span>
                              </button>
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
          <div className="space-y-5 ui-view-enter">
            {commissioningError && (
              <div role="alert" className="glass-panel rounded-[14px] px-4 py-3 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
                <span>{commissioningError}</span>
                <button
                  type="button"
                  onClick={loadOverview}
                  className="glass-btn-secondary px-3 py-1 rounded-[10px] font-medium whitespace-nowrap text-slate-900 dark:text-slate-100"
                >
                  Retry
                </button>
              </div>
            )}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-6 glass-panel rounded-[18px] p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ClipboardCheck className="w-4 h-4 text-[var(--dashboard-accent)]" aria-hidden="true" />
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
                          disabled={isAuditor || !commissioningLoaded || commissioningSaving}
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
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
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
                          disabled={isAuditor || !commissioningLoaded || commissioningSaving}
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
                    Saved to SQLite system_settings at {formatServerTime(commissioning.updatedAt)}
                  </div>
                )}
              </div>
            </div>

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
            Deactivate <strong>{confirmDeactivateUser?.fullName || confirmDeactivateUser?.username}</strong>{' '}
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
            disabled={togglingUserId !== null}
            onClick={() => {
              if (confirmDeactivateUser) void handleToggleUser(confirmDeactivateUser.id, confirmDeactivateUser.username);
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
