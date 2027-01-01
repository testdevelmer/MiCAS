import { useRerate } from '../lib/useRerate.ts';
import { WorkspaceFeedback } from '../components/ui/WorkspaceFeedback.tsx';
import { ViewState } from '../components/ui/ViewState.tsx';
import { useClipboardFeedback } from '../lib/useClipboardFeedback.ts';
import { PbxCoverage, type CoverageDay } from '../components/PbxCoverage.tsx';
import { Tabs, tabPanelProps } from '../components/ui/Tabs.tsx';
import { ExtensionHistory } from '../components/ExtensionHistory.tsx';
import { isDepartmentScopedRole } from '../lib/permissions.ts';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Modal } from '../components/ui/Modal.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import { formatServerTime, parseServerUtcDate } from '../lib/date.ts';
import { formatEmployeeExtension } from '../lib/formatEmployeeExtension.ts';
import { useConfirmUnsavedChanges, useUnsavedChanges } from '../lib/unsavedChanges.tsx';
import type { UserRole } from '../types/smdr.ts';

const emptySite = { name: '', siteCode: '', homeAreaCode: '02', timezone: 'Asia/Manila' };

const newControllerDefaults = {
  siteName: '',
  siteCode: '',
  pbxName: '',
  ipAddress: '192.168.20.10',
  smdrPort: '1752',
  systemId: '002',
  softwareVersion: '10.6',
  parserProfile: 'auto',
  timezone: 'Asia/Manila',
  homeAreaCode: '02',
  trunkAccessCode: '9',
  digitInputMode: 'smdr' as 'user' | 'smdr',
};

interface PbxController {
  configRevision: string;
  probeCommand: string | null;
  id: number;
  site_id: number;
  site_name: string;
  site_code?: string;
  site_home_area_code?: string;
  site_timezone?: string;
  name: string;
  ip_address: string;
  smdr_port: number;
  system_id: string;
  software_version: string;
  parser_profile: string;
  last_detected_profile?: string | null;
  home_area_code: string;
  home_area_name?: string | null;
  home_area_region?: string | null;
  trunk_access_code: string;
  digit_input_mode: 'user' | 'smdr';
  initial_reconnect_sec: number;
  max_reconnect_sec: number;
  default_tariff_plan_id: number | null;
  tariff_plan_name: string | null;
  collection_enabled: number;
  status: string;
  records_received: number;
  error_count: number;
  last_record_at: string | null;
  last_connected_at?: string | null;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatSinceShort(iso?: string | null): string {
  const dt = parseServerUtcDate(iso);
  if (!dt) return '';
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  let tz = '';
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(dt);
    tz = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
  } catch {
    tz = '';
  }
  const base = `${dt.getDate()} ${SHORT_MONTHS[dt.getMonth()]} ${hh}:${mm}`;
  return tz ? `${base} ${tz}` : base;
}

interface ProfileOption {
  code: string;
  name: string;
  recordLength: number;
}

interface TariffPlanOption {
  id: number;
  name: string;
  is_default: number;
}

interface EmployeeImportResult {
  imported: number;
  skipped: number;
  errors: string[];
  retryText: string;
}

export interface OrgData {
  asOf?: string;
  assignmentTimeZone: string;
  enterprise: { name: string; currency: string; timezone: string; revision?: string };
  sites: Array<{
    id: number; name: string; site_code: string; home_area_code: string; timezone: string;
    revision?: string;
    hasAreaOverrides?: boolean;
    removal?: { departmentCount: number; centerCount: number; employeeCount: number; revision: string };
  }>;
  departments: Array<{
    id: number;
    revision?: string;
    cost_center_count?: number;
    site_id: number;
    name: string;
    division: string;
    manager_name: string | null;
    site_name: string | null;
    cost_center_code?: string | null;
  }>;
  employees: Array<{
    id: number;
    revision?: string;
    employee_code: string;
    full_name: string;
    email: string | null;
    department_id?: number | null;
    cost_center_id?: number | null;
    site_id?: number | null;
    department_name: string | null;
    site_name: string | null;
    active_extension_id?: number | null;
    active_extension?: string | null;
    active_pbx_id?: number | null;
    active_effective_from?: string | null;
  }>;
  extensions: Array<{
    id: number;
    revision?: string;
    pbx_id?: number;
    extension_number: string;
    label?: string | null;
    extension_type?: string;
    pbx_name: string;
    site_name: string;
    assigned_employee: string | null;
    assigned_employee_id?: number | null;
    effective_from?: string | null;
    assignment_id?: number | null;
    effective_to?: string | null;
    next_employee?: string | null;
    next_effective_from?: string | null;
    history_count?: number;
    previous_employee?: string | null;
    previous_effective_to?: string | null;
  }>;
  costCenters?: Array<{
    id: number;
    revision?: string;
    code: string;
    name: string;
    department_id?: number | null;
    department_name?: string | null;
  }>;
  trunkGroups: Array<{
    id: number;
    revision?: string;
    pbx_id: number;
    group_code: string;
    name: string;
    pbx_name: string;
    trunk_type: 'public' | 'private';
    tariff_plan_id: number | null;
    tariff_plan_name: string | null;
    sip_host?: string;
    pilot_did?: string;
    channel_count?: number;
    transport?: 'UDP' | 'TCP' | 'TLS' | 'PRI';
    notes?: string;
    trunk_count?: number;
  }>;
  trunks?: Array<{
    id: number;
    revision?: string;
    pbx_id: number;
    pbx_name: string;
    trunk_group_id: number | null;
    trunk_group_code?: string | null;
    trunk_group_name?: string | null;
    trunk_type?: string | null;
    trunk_identifier: string;
    description: string | null;
  }>;
  unmappedTrunks?: Array<{
    pbx_id: number;
    pbx_name: string;
    trunk_identifier: string;
    call_count: number;
    last_seen_at: string;
  }>;
  areaCodes: Array<{ id: number; area_code: string; area_name: string; region: string; subscriber_length: number; status: string }>;
  accountCodes?: Array<{
    id: number;
    revision?: string;
    code: string;
    description: string;
    cost_center_id: number | null;
    billable: number;
    cost_center_code?: string | null;
    cost_center_name?: string | null;
  }>;
  unmappedAccountCodes?: Array<{
    code: string;
    call_count: number;
    last_seen_at: string;
  }>;
}

interface PbxOrganizationViewProps {
  mode: 'pbx' | 'organization';
  userRole?: UserRole;
  routeTab?: string;
  onRouteTabChange?: (tab: string) => void;
  onSitesChanged?: () => void;
  onEnterpriseUpdated?: (name: string) => void;
}

type TrunkGroup = OrgData['trunkGroups'][number];
type Trunk = NonNullable<OrgData['trunks']>[number];
type AccountCode = NonNullable<OrgData['accountCodes']>[number];

// Pin the reviewed row until the operator explicitly replaces the draft.
// A topology refresh can update the list while another editor is still open.
function useMappingDraft<Row extends { id: number; revision?: string }, Form extends Record<string, string | boolean>>(
  rows: Row[] | undefined, toForm: (row: Row | null) => Form,
) {
  const [original, setOriginal] = useState<Row | null>(null);
  const [form, setForm] = useState(() => toForm(null));
  const [error, setError] = useState('');
  const baseline = toForm(original);
  const dirty = Object.keys(baseline).some(key => baseline[key] !== form[key]);
  const latest = original && rows?.find(row => row.id === original.id);
  const changed = !!original && (!latest || latest.revision !== original.revision);
  function open(row: Row | null, defaults?: Partial<Form>) {
    setOriginal(row);
    setForm({ ...toForm(row), ...defaults });
    setError('');
  }
  const message = changed
    ? latest ? 'This record changed. Your draft is still here. Review the saved values in the table before reloading.'
      : 'This record was deleted. Copy any details you need before canceling the edit.'
    : error;
  return { form, setForm, open, dirty, changed, latest, message, setError, id: original?.id, revision: original?.revision };
}

function DirectoryFeedback({ message, reload, kind, busy }: {
  message: string; reload?: () => void; kind: 'department' | 'cost center' | 'employee' | 'extension' | 'trunk group' | 'trunk' | 'account code'; busy: boolean;
}) {
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (busy || !message || document.activeElement !== document.body) return;
    feedback.current?.focus({ preventScroll: true });
    feedback.current?.scrollIntoView({ block: 'nearest' });
  }, [busy, message]);
  if (!message) return null;
  return (
    <div ref={feedback} role="alert" tabIndex={-1}
      className="glass-notice flex flex-wrap items-center gap-2 rounded-xl p-3 scroll-mt-24 [overflow-wrap:anywhere]">
      <span className="min-w-0">{message}</span>
      {reload && <button type="button" disabled={busy} className="glass-btn-secondary px-3 py-2"
        onClick={reload}>Load latest {kind}</button>}
    </div>
  );
}

function DirectorySearch({ label, placeholder, value, onChange, count, total }: {
  label: string; placeholder: string; value: string; onChange: (query: string) => void; count: number; total: number;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-xs border-b border-[var(--glass-line)]">
      <input type="search" aria-label={label} placeholder={placeholder} value={value}
        onChange={event => onChange(event.target.value)} className="glass-input flex-1 min-w-0 basis-56 max-w-md px-3 py-2" />
      <span role="status" className="tabular-nums">{count.toLocaleString()} of {total.toLocaleString()}</span>
      {value && <button type="button" className="glass-btn-secondary px-3 py-1.5" onClick={() => onChange('')}>Clear search</button>}
    </div>
  );
}

export function PbxOrganizationView({ mode, userRole, routeTab, onRouteTabChange, onSitesChanged, onEnterpriseUpdated }: PbxOrganizationViewProps) {
  const canManageInfra = !userRole || userRole === 'Super Administrator' || userRole === 'System Administrator';
  const canAssignTariffs = canManageInfra || userRole === 'Billing Administrator';
  const canManageAccountCodes = canManageInfra || userRole === 'Billing Administrator';
  const [pbxData, setPbxData] = useState<{
    controllers: PbxController[];
    events: Array<{ id: number; pbx_name: string; event_type: string; message: string; occurred_at: string }>;
    coverage?: Record<number, CoverageDay[]>;
    profiles?: ProfileOption[];
    recommendedOptions: Array<{ option: string; recommended: string; rationale: string }>;
  } | null>(null);
  const [orgData, setOrgData] = useState<OrgData | null>(null);
  const [tariffPlans, setTariffPlans] = useState<TariffPlanOption[]>([]);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // PBX master-detail selection & live connection test result
  const [selectedPbxId, setSelectedPbxId] = useState<number | null>(null);
  const [deletingPbx, setDeletingPbx] = useState(false);
  const [removalBlocked, setRemovalBlocked] = useState(false);
  const testRequest = useRef<AbortController | null>(null);
  const [testingConnection, setTestingConnection] = useState(false);
  const [lastTest, setLastTest] = useState<{
    endpoint: string;
    pbxId: number;
    reachable: boolean;
    latencyMs: number;
    message: string;
    checkedAt: string;
  } | null>(null);
  const orgDataRef = useRef<OrgData | null>(null);
  const addSiteRef = useRef<HTMLButtonElement>(null);
  const departmentNameRef = useRef<HTMLInputElement>(null);
  const centerNameRef = useRef<HTMLInputElement>(null);
  const [siteToRemove, setSiteToRemove] = useState<OrgData['sites'][number] | null>(null);
  const [removeError, setRemoveError] = useState('');
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [savingEnterprise, setSavingEnterprise] = useState(false);
  const [savingDept, setSavingDept] = useState(false);
  const [savingAreaCode, setSavingAreaCode] = useState(false);

  // Organization sub-tab
  type OrgTabId = 'structure' | 'employees' | 'extensions' | 'numbering' | 'trunks';
  const resolveOrgTab = (raw?: string): OrgTabId =>
    raw === 'employees' || raw === 'extensions' || raw === 'numbering' || raw === 'trunks'
      ? raw
      : 'structure';
  const [orgTab, setOrgTabState] = useState<OrgTabId>(() => resolveOrgTab(routeTab));
  useEffect(() => {
    if (mode !== 'organization') return;
    setOrgTabState(resolveOrgTab(routeTab));
  }, [mode, routeTab]);
  const setOrgTab = (next: OrgTabId) => {
    if (mode === 'organization' && onRouteTabChange) {
      onRouteTabChange(next);
    } else {
      setOrgTabState(next);
    }
  };

  // Enterprise profile editor
  const [companyDraft, setCompanyDraft] = useState<OrgData['enterprise'] | null>(null);


  // Add / edit department & cost center state
  const [deptSiteId, setDeptSiteId] = useState('');
  const [deptName, setDeptName] = useState('');
  const [deptDivision, setDeptDivision] = useState('Operations');
  const [deptManager, setDeptManager] = useState('');
  const [deptCostCenter, setDeptCostCenter] = useState('');
  const [savedEditDept, setSavedEditDept] = useState<OrgData['departments'][number] | null>(null);
  const editingDeptId = savedEditDept?.id ?? null;
  const multipleCenters = (savedEditDept?.cost_center_count ?? 0) > 1;
  const [confirmDeleteDeptId, setConfirmDeleteDeptId] = useState<number | null>(null);

  const [savedEditCc, setSavedEditCc] = useState<NonNullable<OrgData['costCenters']>[number] | null>(null);
  const editingCostCenterId = savedEditCc?.id ?? null;
  const [confirmDeleteCcId, setConfirmDeleteCcId] = useState<number | null>(null);
  const [savingCostCenter, setSavingCostCenter] = useState(false);
  const [ccForm, setCcForm] = useState({
    code: '',
    name: '',
    departmentId: '',
  });

  // Add / edit employee & extension form + bulk import
  const [empCode, setEmpCode] = useState('');
  const [empName, setEmpName] = useState('');
  const [empEmail, setEmpEmail] = useState('');
  const [empDeptId, setEmpDeptId] = useState('');
  const [empSiteId, setEmpSiteId] = useState('');
  const [empPbxId, setEmpPbxId] = useState('');
  const [empExtension, setEmpExtension] = useState('');
  const [originalEmployee, setOriginalEmployee] = useState<(OrgData['employees'][number] & { assignmentId: number | null }) | null>(null);
  const [discardDraft, setDiscardDraft] = useState<{ name: string; proceed: () => void } | null>(null);
  const editingEmployeeId = originalEmployee?.id ?? null;
  const [confirmDeleteEmployeeId, setConfirmDeleteEmployeeId] = useState<number | null>(null);
  const [employeeError, setEmployeeError] = useState('');
  const [extensionError, setExtensionError] = useState('');
  const [savingEmployee, setSavingEmployee] = useState(false);
  const [employeeQuery, setEmployeeQuery] = useState('');
  const [extensionQuery, setExtensionQuery] = useState('');
  const mountedRef = useRef(true);
  const savingSiteRef = useRef(false);
  const groupCodeRef = useRef<HTMLInputElement>(null);
  const trunkGroupRef = useRef<HTMLSelectElement>(null);
  const accountCenterRef = useRef<HTMLSelectElement>(null);
  const employeeCodeRef = useRef<HTMLInputElement>(null);
  const extensionNumberRef = useRef<HTMLInputElement>(null);
  const [bulkSite, setBulkSite] = useState('');
  const [bulkController, setBulkController] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [importResult, setImportResult] = useState<EmployeeImportResult | null>(null);
  const [bulkRowsText, setBulkRowsText] = useState('');
  const [showBulkImport, setShowBulkImport] = useState(false);

  // Add / edit standalone extension & assignment state
  const [newExtPbxId, setNewExtPbxId] = useState('');
  const [newExtNumber, setNewExtNumber] = useState('');
  const [newExtLabel, setNewExtLabel] = useState('');
  const [newExtType, setNewExtType] = useState<'station' | 'hunt' | 'fax' | 'conference' | 'hotdesk'>('station');
  const [extEmployeeId, setExtEmployeeId] = useState('');
  const [extEffectiveFrom, setExtEffectiveFrom] = useState('');
  const [confirmDeleteExtId, setConfirmDeleteExtId] = useState<number | null>(null);
  const [savingExt, setSavingExt] = useState(false);
  const [historyExt, setHistoryExt] = useState<OrgData['extensions'][number] | null>(null);
  const [originalExtension, setOriginalExtension] = useState<OrgData['extensions'][number] | null>(null);
  const editingExtId = originalExtension?.id ?? null;
  const canReadHistory = !isDepartmentScopedRole(userRole);

  // Run after the discard dialog restores its trigger, without deferring focus
  // to a later frame where it could redirect typing from another field.
  useEffect(() => {
    if (originalEmployee && document.activeElement?.matches('body, button')) employeeCodeRef.current?.focus();
  }, [originalEmployee]);
  useEffect(() => {
    if (originalExtension && document.activeElement?.matches('body, button')) extensionNumberRef.current?.focus();
  }, [originalExtension]);

  // Inline PBX configuration editor state (synced when selected controller changes)
  const [pbxForm, setPbxForm] = useState({
    name: '',
    siteName: '',
    ipAddress: '',
    smdrPort: '1752',
    systemId: '001',
    softwareVersion: '10.6',
    parserProfile: 'auto',
    timezone: 'Asia/Manila',
    homeAreaCode: '02',
    trunkAccessCode: '9',
    digitInputMode: 'smdr' as 'user' | 'smdr',
    initialReconnectSec: '5',
    maxReconnectSec: '60',
    defaultTariffPlanId: '',
    collectionEnabled: true,
  });
  const [savingPbx, setSavingPbx] = useState(false);
  const [confirmRemovePbxId, setConfirmRemovePbxId] = useState<number | null>(null);

  // "Add a site" multi-site deployment form inside PBX view
  const [showAddPbxSite, setShowAddPbxSite] = useState(false);
  const [newSitePbxForm, setNewSitePbxForm] = useState(newControllerDefaults);
  const [newSiteEdited, setNewSiteEdited] = useState(false);
  const [loadingTopology, setLoadingTopology] = useState(false);
  const { confirmLeave } = useConfirmUnsavedChanges();
  const [creatingSitePbx, setCreatingSitePbx] = useState(false);

  // Add / Edit Site form state
  const [siteEditorOpen, setSiteEditorOpen] = useState(false);
  const [siteForm, setSiteForm] = useState(emptySite);
  const [savingSite, setSavingSite] = useState(false);
  const siteTrigger = useRef<HTMLButtonElement | null>(null);
  const siteNameRef = useRef<HTMLInputElement>(null);
  const [siteOriginal, setSiteOriginal] = useState<OrgData['sites'][number] | null>(null);
  const editingSiteId = siteOriginal?.id ?? null;
  const [syncControllers, setSyncControllers] = useState(false);

  // Interactive Dialing Classifier Tester
  const [testHomeArea, setTestHomeArea] = useState('');
  const [testDigitMode, setTestDigitMode] = useState<'user' | 'smdr'>('user');
  const [testDialed, setTestDialed] = useState<string | null>(null);
  const [testError, setTestError] = useState('');
  const [testVersion, setTestVersion] = useState(0);
  const [testPbxId, setTestPbxId] = useState<number>();
  const testController = pbxData?.controllers.find(pbx => pbx.id === testPbxId) ?? pbxData?.controllers[0];
  const testAccess = testController?.trunk_access_code ?? '9';
  const testPrefix = testDigitMode === 'user' ? testAccess : '';
  const dialedNumber = testDialed ?? testPrefix + '0321234567';
  const [testResult, setTestResult] = useState<{
    destinationType: string;
    normalizedDigits: string;
    matchedAreaCode: string | null;
    reason: string;
  } | null>(null);

  // Add area code form & search
  const [areaFilter, setAreaFilter] = useState('');
  const [newAreaCode, setNewAreaCode] = useState('');
  const [newAreaName, setNewAreaName] = useState('');
  const [newAreaLen, setNewAreaLen] = useState('7');

  // SIP Trunk Groups CRUD state
  const [showTrunkGroupForm, setShowTrunkGroupForm] = useState(false);
  const defaultPbx = String(pbxData?.controllers[0]?.id ?? '');
  const groupDraft = useMappingDraft(orgData?.trunkGroups, (tg: TrunkGroup | null) => ({
    pbxId: tg ? String(tg.pbx_id) : defaultPbx,
    groupCode: tg?.group_code ?? '',
    name: tg?.name ?? '',
    trunkType: tg?.trunk_type ?? 'public',
    tariffPlanId: String(tg?.tariff_plan_id ?? ''),
    sipHost: tg?.sip_host ?? '',
    pilotDid: tg?.pilot_did ?? '',
    channelCount: String(tg?.channel_count ?? 30),
    transport: tg?.transport || 'UDP',
    notes: tg?.notes ?? '',
  }));
  const { id: editingTrunkGroupId, form: tgForm, setForm: setTgForm } = groupDraft;
  const [savingTrunkGroup, setSavingTrunkGroup] = useState(false);
  const [confirmDeleteTgId, setConfirmDeleteTgId] = useState<number | null>(null);

  // Individual Trunks / SMDR Channel Mapping CRUD state
  const trunkDraft = useMappingDraft(orgData?.trunks, (t: Trunk | null) => ({
    pbxId: t ? String(t.pbx_id) : defaultPbx,
    trunkGroupId: String(t?.trunk_group_id ?? ''),
    trunkIdentifier: t?.trunk_identifier ?? '',
    description: t?.description ?? '',
  }));
  const { id: editingTrunkId, form: trunkForm, setForm: setTrunkForm } = trunkDraft;
  const [savingTrunk, setSavingTrunk] = useState(false);
  const [confirmDeleteTrunkId, setConfirmDeleteTrunkId] = useState<number | null>(null);
  const [confirmRerate, setConfirmRerate] = useState(false);
  const [reratingCalls, setReratingCalls] = useState(false);

  // Project & Account Codes CRUD state
  const accountDraft = useMappingDraft(orgData?.accountCodes, (ac: AccountCode | null) => ({
    code: ac?.code ?? '',
    description: ac?.description ?? '',
    costCenterId: String(ac?.cost_center_id ?? ''),
    billable: ac ? Boolean(ac.billable) : true,
  }));
  const { id: editingAccountCodeId, form: acForm, setForm: setAcForm } = accountDraft;
  const [savingAccountCode, setSavingAccountCode] = useState(false);
  const [confirmDeleteAcId, setConfirmDeleteAcId] = useState<number | null>(null);

  function syncPbxFormFromController(pbx: PbxController) {
    setPbxForm({
      name: pbx.name,
      siteName: pbx.site_name,
      ipAddress: pbx.ip_address,
      smdrPort: String(pbx.smdr_port),
      systemId: pbx.system_id,
      softwareVersion: pbx.software_version,
      parserProfile: pbx.parser_profile,
      timezone: pbx.site_timezone || 'Asia/Manila',
      homeAreaCode: pbx.home_area_code,
      trunkAccessCode: pbx.trunk_access_code,
      digitInputMode: pbx.digit_input_mode,
      initialReconnectSec: String(pbx.initial_reconnect_sec ?? 5),
      maxReconnectSec: String(pbx.max_reconnect_sec ?? 60),
      defaultTariffPlanId: pbx.default_tariff_plan_id ? String(pbx.default_tariff_plan_id) : '',
      collectionEnabled: Boolean(pbx.collection_enabled),
    });
  }

  const suggestedSystemId = String(1 + (pbxData?.controllers ?? []).reduce((max, c) =>
    Math.max(max, Number.parseInt(c.system_id, 10) || 0), 0)).padStart(3, '0');

  const selectedSavedPbx =
    mode === 'pbx' && selectedPbxId !== null
      ? pbxData?.controllers.find((c) => c.id === selectedPbxId) ?? null
      : null;

  const { copied: copiedProbe, copy: copyProbe } = useClipboardFeedback(
    selectedSavedPbx, `${pbxForm.ipAddress}:${pbxForm.smdrPort}`
  );

  const pbxFormDirty = Boolean(
    canManageInfra &&
    selectedSavedPbx &&
    (
      pbxForm.name !== selectedSavedPbx.name ||
      pbxForm.siteName !== selectedSavedPbx.site_name ||
      pbxForm.ipAddress !== selectedSavedPbx.ip_address ||
      pbxForm.smdrPort !== String(selectedSavedPbx.smdr_port) ||
      pbxForm.systemId !== selectedSavedPbx.system_id ||
      pbxForm.softwareVersion !== selectedSavedPbx.software_version ||
      pbxForm.parserProfile !== selectedSavedPbx.parser_profile ||
      pbxForm.timezone !== (selectedSavedPbx.site_timezone || 'Asia/Manila') ||
      pbxForm.homeAreaCode !== selectedSavedPbx.home_area_code ||
      pbxForm.trunkAccessCode !== selectedSavedPbx.trunk_access_code ||
      pbxForm.digitInputMode !== selectedSavedPbx.digit_input_mode ||
      pbxForm.initialReconnectSec !== String(selectedSavedPbx.initial_reconnect_sec ?? 5) ||
      pbxForm.maxReconnectSec !== String(selectedSavedPbx.max_reconnect_sec ?? 60) ||
      pbxForm.defaultTariffPlanId !== (selectedSavedPbx.default_tariff_plan_id ? String(selectedSavedPbx.default_tariff_plan_id) : '') ||
      pbxForm.collectionEnabled !== Boolean(selectedSavedPbx.collection_enabled)
    )
  );

  const company = companyDraft ?? orgData?.enterprise;
  const enterpriseChanged = !!companyDraft && companyDraft.revision !== orgData?.enterprise.revision;
  function updateCompany(patch: Partial<OrgData['enterprise']>) {
    if (!company) return;
    const next = { ...company, ...patch };
    const saved = orgData?.enterprise;
    setCompanyDraft(saved && next.name === saved.name && next.currency === saved.currency &&
      next.timezone === saved.timezone ? null : next);
  }

  const latestSite = orgData?.sites.find(site => site.id === editingSiteId);
  const siteChanged = !!siteOriginal && (!latestSite || siteOriginal.revision !== latestSite.revision);
  const siteDirty = siteEditorOpen && (
    siteForm.name !== (siteOriginal?.name ?? emptySite.name) ||
    siteForm.siteCode !== (siteOriginal?.site_code ?? emptySite.siteCode) ||
    siteForm.homeAreaCode !== (siteOriginal?.home_area_code ?? emptySite.homeAreaCode) ||
    siteForm.timezone !== (siteOriginal?.timezone ?? emptySite.timezone) ||
    (!!siteOriginal && syncControllers !== !siteOriginal.hasAreaOverrides)
  );

  const latestDept = savedEditDept && orgData?.departments.find(row => row.id === savedEditDept.id);
  const latestCc = savedEditCc && orgData?.costCenters?.find(row => row.id === savedEditCc.id);
  const deptChanged = !!savedEditDept && (!latestDept || savedEditDept.revision !== latestDept.revision);
  const ccChanged = !!savedEditCc && (!latestCc || savedEditCc.revision !== latestCc.revision);
  const deptEditDirty = canManageInfra && mode === 'organization' && (
    deptName !== (savedEditDept?.name ?? '') ||
    deptDivision !== (savedEditDept?.division ?? 'Operations') ||
    deptManager !== (savedEditDept?.manager_name ?? '') ||
    deptCostCenter !== (savedEditDept?.cost_center_code ?? '') ||
    deptSiteId !== String(savedEditDept?.site_id ?? orgData?.sites[0]?.id ?? '')
  );
  const ccEditDirty = canManageAccountCodes && mode === 'organization' && (
    ccForm.code !== (savedEditCc?.code ?? '') || ccForm.name !== (savedEditCc?.name ?? '') ||
    ccForm.departmentId !== String(savedEditCc?.department_id ?? '')
  );

  const [assigning, setAssigning] = useState(false);
  const mappingBusy = savingTrunkGroup || savingTrunk || savingAccountCode || assigning || reratingCalls;
  const directoryBusy = savingEnterprise || savingSite || savingDept || savingCostCenter || mappingBusy || savingEmployee || savingExt || importing || deletingKey !== null || loadingTopology;
  const routingDirty = (showTrunkGroupForm && groupDraft.dirty) || trunkDraft.dirty;
  const latestEmployee = originalEmployee && orgData?.employees.find(e => e.id === originalEmployee.id);
  const latestExtension = originalExtension && orgData?.extensions.find(e => e.id === originalExtension.id);
  const employeeChanged = !!originalEmployee && (!latestEmployee || latestEmployee.revision !== originalEmployee.revision);
  const extensionChanged = !!originalExtension && (!latestExtension || latestExtension.revision !== originalExtension.revision);
  const employeeDirty = originalEmployee
    ? empCode !== originalEmployee.employee_code || empName !== originalEmployee.full_name ||
      empEmail !== (originalEmployee.email ?? '') || empDeptId !== String(originalEmployee.department_id ?? '') ||
      empSiteId !== String(originalEmployee.site_id ?? '') ||
      empExtension !== (originalEmployee.active_extension ?? '') ||
      empPbxId !== String(originalEmployee.active_pbx_id ?? pbxData?.controllers[0]?.id ?? '')
    : Boolean(empCode || empName || empEmail || empExtension);
  const extensionDirty = originalExtension
    ? newExtNumber !== originalExtension.extension_number || newExtLabel !== (originalExtension.label ?? '') ||
      newExtPbxId !== String(originalExtension.pbx_id ?? '') || newExtType !== originalExtension.extension_type ||
      extEmployeeId !== String(originalExtension.assigned_employee_id ?? '') ||
      extEffectiveFrom !== (originalExtension.effective_from ?? '')
    : Boolean(newExtNumber || newExtLabel || extEmployeeId || extEffectiveFrom || newExtType !== 'station');

  // Switching records replaces one editor, so preserve unrelated drafts
  // and their navigation guards, including rejected rows waiting for retry.
  function replaceDraft(name: string, dirty: boolean, proceed: () => void) {
    if (directoryBusy) return;
    if (dirty) setDiscardDraft({ name, proceed });
    else proceed();
  }

  useUnsavedChanges(
    (mode === 'organization' && (
      (canManageInfra && (employeeDirty || extensionDirty || !!bulkRowsText || (showTrunkGroupForm && groupDraft.dirty) || trunkDraft.dirty)) ||
      (canManageAccountCodes && accountDraft.dirty)
    )) ||
    pbxFormDirty || newSiteEdited || !!companyDraft || siteDirty || deptEditDirty || ccEditDirty,
    `pbx-org-${mode}`,
  );

  const pbxBusy = loadingTopology || savingPbx || creatingSitePbx || deletingPbx;

  function clearConnectionTest() {
    testRequest.current?.abort();
    testRequest.current = null;
    setTestingConnection(false);
    setLastTest(null);
  }

  function leavePbxEditor(action: () => void) {
    if (pbxBusy) return;
    confirmLeave(() => {
      clearConnectionTest();
      setErrorMsg('');
      setNotice('');
      setConfirmRemovePbxId(null);
      if (selectedSavedPbx) syncPbxFormFromController(selectedSavedPbx);
      if (newSiteEdited) {
        setNewSitePbxForm({ ...newControllerDefaults, systemId: suggestedSystemId });
        setNewSiteEdited(false);
      }
      action();
    });
  }

  const topologyRequest = useRef<AbortController | null>(null);
  const [topologyError, setTopologyError] = useState('');

  async function loadAll(preferredPbxId?: number | null) {
    topologyRequest.current?.abort();
    const controller = new AbortController();
    topologyRequest.current = controller;
    const { signal } = controller;
    setTopologyError('');
    setLoadingTopology(true);
    try {
      const [p, o, t] = await Promise.all([
        apiFetch<NonNullable<typeof pbxData>>('/api/v1/pbx', { signal }),
        apiFetch<OrgData>('/api/v1/organization', { signal }),
        apiFetch<{ plans: TariffPlanOption[] }>('/api/v1/tariffs', { signal }),
      ]);
      if (signal.aborted) return;
      const previousOrgData = orgDataRef.current;
      // A confirmation is only valid for the rows displayed when it opened.
      setSiteToRemove(null);
      setConfirmDeleteDeptId(null);
      setConfirmDeleteCcId(null);
      setConfirmDeleteEmployeeId(null);
      setConfirmDeleteExtId(null);
      setConfirmDeleteTgId(null);
      setConfirmDeleteTrunkId(null);
      setConfirmDeleteAcId(null);
      orgDataRef.current = o;
      setPbxData(p);
      setOrgData(o);
      setTariffPlans(t.plans);
      if (p.controllers.length > 0) {
        const resolvedId =
          (preferredPbxId && p.controllers.some((c) => c.id === preferredPbxId) ? preferredPbxId : null) ??
          (selectedPbxId && p.controllers.some((c) => c.id === selectedPbxId) ? selectedPbxId : null) ??
          p.controllers[0].id;
        setSelectedPbxId(resolvedId);
        const chosen = p.controllers.find((c) => c.id === resolvedId) ?? p.controllers[0];
        syncPbxFormFromController(chosen);
        setTestHomeArea(prev => prev || chosen.home_area_code || '02');
      }
      if (!previousOrgData) {
        const first = o.sites[0];
        setEmpSiteId(String(first?.id ?? ''));
        setBulkSite(String(first?.id ?? ''));
        setBulkController(String(p.controllers.find(c => c.site_id === first?.id)?.id ?? ''));
      }
      if (!deptSiteId && o.sites.length > 0) setDeptSiteId(String(o.sites[0].id));
      if (!previousOrgData && o.departments.length > 0) setEmpDeptId(String(o.departments[0].id));
      if (!empPbxId && p.controllers.length > 0) setEmpPbxId(String(p.controllers[0].id));
      if (!newExtPbxId && p.controllers.length > 0) setNewExtPbxId(String(p.controllers[0].id));
      if (!tgForm.pbxId && p.controllers.length > 0) {
        setTgForm((prev) => ({ ...prev, pbxId: String(p.controllers[0].id) }));
      }
      if (!trunkForm.pbxId && p.controllers.length > 0) {
        const defaultPbxId = p.controllers[0].id;
        setTrunkForm((prev) => ({
          ...prev,
          pbxId: String(defaultPbxId),
        }));
      }
    } catch (err) {
      if (signal.aborted) return;
      // A completed mutation invalidates the old controller and its revision.
      // Do not let a failed read pair that form with another controller.
      if (mode === 'pbx' && preferredPbxId !== undefined) {
        setSelectedPbxId(preferredPbxId);
        setPbxData(null);
      }
      setTopologyError(err instanceof Error ? err.message : 'Unable to load topology and organization data');
      controller.abort();
    } finally {
      if (topologyRequest.current === controller) {
        topologyRequest.current = null;
        setLoadingTopology(false);
      }
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    void loadAll();
    return () => {
      mountedRef.current = false;
      topologyRequest.current?.abort();
      topologyRequest.current = null;
      testRequest.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (mode !== 'organization' || orgTab !== 'numbering' || !orgData) return;
    setTestResult(null);
    setTestError('');
    if (!dialedNumber.trim()) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const result = await apiFetch<NonNullable<typeof testResult>>('/api/v1/classification/test', {
          method: 'POST', signal,
          body: JSON.stringify({
            homeAreaCode: testHomeArea || '02', trunkAccessCode: testAccess, digitInputMode: testDigitMode, dialedNumber,
          }),
        });
        if (!signal.aborted) setTestResult(result);
      } catch (err) {
        if (!signal.aborted) setTestError(err instanceof Error ? err.message : 'Unable to classify the number.');
      }
    }, 150);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [mode, orgTab, orgData, testHomeArea, testAccess, testDigitMode, dialedNumber, testVersion]);

  async function handleSavePbxInline(pbx: PbxController) {
    if (savingPbx) return;
    setErrorMsg('');
    setNotice('');
    const port = Number(pbxForm.smdrPort);
    const initial = Number(pbxForm.initialReconnectSec);
    const maximum = Number(pbxForm.maxReconnectSec);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setErrorMsg('Enter an SMDR port between 1 and 65535.');
      return;
    }
    if (!Number.isInteger(initial) || initial < 1 || initial > 300 ||
        !Number.isInteger(maximum) || maximum < 5 || maximum > 3600 || maximum < initial) {
      setErrorMsg('Use whole seconds for reconnect intervals. Initial must be 1–300 and maximum must be 5–3600 and at least the initial interval.');
      return;
    }
    setSavingPbx(true);
    try {
      await apiFetch(`/api/v1/pbx/${pbx.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          expectedRevision: pbx.configRevision,
          name: pbxForm.name.trim(),
          siteName: pbxForm.siteName === pbx.site_name ? undefined : pbxForm.siteName.trim(),
          ipAddress: pbxForm.ipAddress.trim(),
          smdrPort: port,
          systemId: pbxForm.systemId.trim(),
          softwareVersion: pbxForm.softwareVersion.trim(),
          parserProfile: pbxForm.parserProfile,
          timezone: pbxForm.timezone === pbx.site_timezone ? undefined : pbxForm.timezone.trim(),
          homeAreaCode: pbxForm.homeAreaCode,
          trunkAccessCode: pbxForm.trunkAccessCode.trim(),
          digitInputMode: pbxForm.digitInputMode,
          initialReconnectSec: initial,
          maxReconnectSec: maximum,
          defaultTariffPlanId: pbxForm.defaultTariffPlanId ? Number(pbxForm.defaultTariffPlanId) : null,
          collectionEnabled: pbxForm.collectionEnabled,
        }),
      });
      if (!mountedRef.current) return;
      setNotice(`Saved settings for ${pbxForm.name.trim()} (${pbxForm.ipAddress.trim()}:${pbxForm.smdrPort}).`);
      onSitesChanged?.();
      await loadAll(pbx.id);
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to save PBX configuration.');
    } finally {
      if (mountedRef.current) setSavingPbx(false);
    }
  }

  async function handleCreateSiteWithPbx(e: FormEvent) {
    e.preventDefault();
    if (creatingSitePbx) return;
    setErrorMsg('');
    setNotice('');
    setCreatingSitePbx(true);
    try {
      const res = await apiFetch<{ siteId: number; pbxId: number }>('/api/v1/pbx/sites', {
        method: 'POST',
        body: JSON.stringify({
          siteName: newSitePbxForm.siteName.trim(),
          siteCode: newSitePbxForm.siteCode.trim().toUpperCase(),
          pbxName: newSitePbxForm.pbxName.trim(),
          ipAddress: newSitePbxForm.ipAddress.trim(),
          smdrPort: Number(newSitePbxForm.smdrPort),
          systemId: newSitePbxForm.systemId.trim(),
          softwareVersion: newSitePbxForm.softwareVersion.trim(),
          parserProfile: newSitePbxForm.parserProfile,
          timezone: newSitePbxForm.timezone.trim(),
          homeAreaCode: newSitePbxForm.homeAreaCode,
          trunkAccessCode: newSitePbxForm.trunkAccessCode.trim(),
          digitInputMode: newSitePbxForm.digitInputMode,
        }),
      });
      if (!mountedRef.current) return;
      setShowAddPbxSite(false);
      setNewSiteEdited(false);
      setNewSitePbxForm(newControllerDefaults);
      setNotice(`Added site ${newSitePbxForm.siteName.trim()} and controller ${newSitePbxForm.pbxName.trim()}.`);
      onSitesChanged?.();
      await loadAll(res.pbxId);
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to add site and PBX controller.');
    } finally {
      if (mountedRef.current) setCreatingSitePbx(false);
    }
  }

  async function handleDeletePbx({ id, name, configRevision }: PbxController) {
    if (deletingPbx || removalBlocked) return;
    setDeletingPbx(true);
    setNotice('');
    setErrorMsg('');
    try {
      await apiFetch(`/api/v1/pbx/${id}`, {
        method: 'DELETE', body: JSON.stringify({ expectedRevision: configRevision }),
      });
      if (!mountedRef.current) return;
      setConfirmRemovePbxId(null);
      setNotice(`Removed PBX controller ${name}.`);
      setSelectedPbxId(null);
      await loadAll(null);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) setRemovalBlocked(true);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete PBX controller.');
    } finally {
      if (mountedRef.current) setDeletingPbx(false);
    }
  }

  // After saving, both launch buttons stay disabled until the directory reload finishes.
  useEffect(() => {
    if (siteEditorOpen || directoryBusy || !siteTrigger.current) return;
    const trigger = siteTrigger.current;
    siteTrigger.current = null;
    if (document.activeElement === document.body) {
      (trigger.isConnected ? trigger : addSiteRef.current)?.focus();
    }
  }, [siteEditorOpen, directoryBusy]);

  function closeSiteEditor() {
    setSiteEditorOpen(false);
    setSiteOriginal(null);
    setSiteForm(emptySite);
  }

  function startSiteEditor(trigger: HTMLButtonElement, site?: OrgData['sites'][number]) {
    if (directoryBusy) return;
    const focus = () => requestAnimationFrame(() => siteNameRef.current?.focus());
    if (siteEditorOpen && site?.id === siteOriginal?.id) {
      focus();
      return;
    }
    replaceDraft('site edits', siteDirty, () => {
      siteTrigger.current = trigger;
      setErrorMsg('');
      setNotice('');
      setSiteEditorOpen(true);
      setSiteOriginal(site ?? null);
      setSiteForm(site ? {
        name: site.name,
        siteCode: site.site_code,
        homeAreaCode: site.home_area_code,
        timezone: site.timezone,
      } : emptySite);
      setSyncControllers(!!site && !site.hasAreaOverrides);
      focus();
    });
  }

  async function handleCreateSite(e: FormEvent) {
    e.preventDefault();
    if (savingSiteRef.current) return;
    if (directoryBusy || topologyError) return;
    savingSiteRef.current = true;
    setSavingSite(true);
    setErrorMsg('');
    try {
      await apiFetch('/api/v1/organization/sites', {
        method: 'POST',
        body: JSON.stringify(siteForm),
      });
      if (!mountedRef.current) return;
      closeSiteEditor();
      setNotice(`Added site ${siteForm.name} (${siteForm.siteCode.toUpperCase()} · Area ${siteForm.homeAreaCode}).`);
      onSitesChanged?.();
      await loadAll();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to create site.');
    } finally {
      savingSiteRef.current = false;
      if (mountedRef.current) setSavingSite(false);
    }
  }

  async function handleSaveSiteEdit(e: FormEvent) {
    e.preventDefault();
    if (!siteOriginal || savingSiteRef.current || directoryBusy || siteChanged || topologyError) return;
    savingSiteRef.current = true;
    setSavingSite(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; syncedControllers: number }>(
        `/api/v1/organization/sites/${editingSiteId}`,
        {
          method: 'PUT',
          body: JSON.stringify({ ...siteForm, syncControllers, expectedRevision: siteOriginal.revision }),
        }
      );
      if (!mountedRef.current) return;
      closeSiteEditor();
      setNotice(
        `Updated site ${siteForm.name} (${siteForm.siteCode.toUpperCase()} · Area ${siteForm.homeAreaCode})${
          syncControllers ? ` and synced ${res.syncedControllers} MiVB controller(s)` : ''
        }.`
      );
      onSitesChanged?.();
      await loadAll();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to update site.');
      if (mountedRef.current && err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
    } finally {
      savingSiteRef.current = false;
      if (mountedRef.current) setSavingSite(false);
    }
  }

  async function handleDeleteSite() {
    if (directoryBusy || !siteToRemove?.removal) return;
    const { id, name, removal } = siteToRemove;
    setErrorMsg('');
    setDeletingKey(`site:${id}`);
    try {
      await apiFetch(`/api/v1/organization/sites/${id}`, {
        method: 'DELETE', body: JSON.stringify({ expectedRevision: removal.revision }),
      });
      if (!mountedRef.current) return;
      setSiteToRemove(null);
      setNotice(`Removed site ${name}.`);
      onSitesChanged?.();
      await loadAll();
      requestAnimationFrame(() => addSiteRef.current?.focus());
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status < 500 && ![404, 408, 409].includes(err.status)) {
        setRemoveError(err.message);
      } else {
        setSiteToRemove(null);
        setErrorMsg(err instanceof ApiError && [404, 409].includes(err.status) ? err.message
          : 'Site removal could not be confirmed. Check the refreshed site list and Audit Logs before retrying.');
        onSitesChanged?.();
        await loadAll();
      }
    } finally {
      if (mountedRef.current) setDeletingKey(null);
    }
  }

  async function handleSaveEnterprise(e: FormEvent) {
    e.preventDefault();
    if (directoryBusy || !company || enterpriseChanged || topologyError) return;
    setErrorMsg('');
    setNotice('');
    setSavingEnterprise(true);
    try {
      const res = await apiFetch<{ enterprise: OrgData['enterprise'] }>(
        '/api/v1/organization/enterprise',
        {
          method: 'PUT',
          body: JSON.stringify({
            name: company.name,
            currency: company.currency,
            timezone: company.timezone,
            expectedRevision: company.revision,
          }),
        }
      );
      if (!mountedRef.current) return;
      setCompanyDraft(null);
      setOrgData(prev => prev && ({ ...prev, enterprise: res.enterprise }));
      onEnterpriseUpdated?.(res.enterprise.name);
      setNotice(`Saved enterprise profile for "${res.enterprise.name}".`);
      await loadAll();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to update enterprise profile.');
      if (mountedRef.current && err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
    } finally {
      if (mountedRef.current) setSavingEnterprise(false);
    }
  }

  function resetDepartmentForm() {
    setSavedEditDept(null);
    setDeptSiteId(orgData?.sites[0] ? String(orgData.sites[0].id) : '');
    setDeptName('');
    setDeptDivision('Operations');
    setDeptManager('');
    setDeptCostCenter('');
  }

  function startEditDepartment(d: OrgData['departments'][number]) {
    requestAnimationFrame(() => departmentNameRef.current?.focus());
    setErrorMsg('');
    setSavedEditDept(d);
    setConfirmDeleteDeptId(null);
    setDeptSiteId(String(d.site_id || orgData?.sites[0]?.id || ''));
    setDeptName(d.name);
    setDeptDivision(d.division);
    setDeptManager(d.manager_name ?? '');
    setDeptCostCenter(d.cost_center_code ?? '');
  }

  async function handleSaveDepartment(e: FormEvent) {
    e.preventDefault();
    if (directoryBusy || deptChanged) return;
    setErrorMsg('');
    setNotice('');
    setSavingDept(true);
    try {
      const payload = {
        siteId: Number(deptSiteId),
        name: deptName.trim(),
        division: deptDivision.trim(),
        managerName: deptManager.trim(),
        costCenterCode: multipleCenters ? undefined : deptCostCenter.trim(),
        expectedRevision: savedEditDept?.revision,
      };
      if (editingDeptId) {
        await apiFetch(`/api/v1/organization/departments/${editingDeptId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(`Updated department "${payload.name}".`);
      } else {
        await apiFetch('/api/v1/organization/departments', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(`Added department "${payload.name}".`);
      }
      resetDepartmentForm();
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save department.');
      if (editingDeptId && err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
    } finally {
      if (mountedRef.current) setSavingDept(false);
    }
  }

  async function handleDeleteDepartment(id: number, name: string) {
    if (directoryBusy || (editingDeptId === id && deptEditDirty)) return;
    setErrorMsg('');
    setNotice('');
    setDeletingKey(`dept:${id}`);
    try {
      await apiFetch(`/api/v1/organization/departments/${id}`, { method: 'DELETE',
        body: JSON.stringify({ expectedRevision: orgData?.departments?.find(row => row.id === id)?.revision }) });
      if (!mountedRef.current) return;
      setConfirmDeleteDeptId(null);
      if (editingDeptId === id) resetDepartmentForm();
      setNotice(`Removed department "${name}".`);
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete department.');
      if (err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
    } finally {
      if (mountedRef.current) setDeletingKey(null);
    }
  }

  function resetCostCenterForm() {
    setSavedEditCc(null);
    setCcForm({ code: '', name: '', departmentId: '' });
  }

  function startEditCostCenter(cc: NonNullable<OrgData['costCenters']>[number]) {
    requestAnimationFrame(() => centerNameRef.current?.focus());
    setErrorMsg('');
    setSavedEditCc(cc);
    setConfirmDeleteCcId(null);
    setCcForm({
      code: cc.code,
      name: cc.name,
      departmentId: cc.department_id ? String(cc.department_id) : '',
    });
  }

  async function handleSaveCostCenter(e: FormEvent) {
    e.preventDefault();
    if (savingCostCenter) return;
    if (directoryBusy || ccChanged) return;
    setErrorMsg('');
    setNotice('');
    setSavingCostCenter(true);
    try {
      const payload = {
        code: ccForm.code.trim().toUpperCase(),
        expectedRevision: savedEditCc?.revision,
        name: ccForm.name.trim(),
        departmentId: ccForm.departmentId ? Number(ccForm.departmentId) : null,
      };
      if (editingCostCenterId) {
        await apiFetch(`/api/v1/organization/cost-centers/${editingCostCenterId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(`Updated cost center ${payload.code} (${payload.name}).`);
      } else {
        await apiFetch('/api/v1/organization/cost-centers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(`Added cost center ${payload.code} (${payload.name}).`);
      }
      resetCostCenterForm();
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save cost center.');
      if (editingCostCenterId && err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
    } finally {
      if (mountedRef.current) setSavingCostCenter(false);
    }
  }

  async function handleDeleteCostCenter(id: number, code: string) {
    if (directoryBusy || (editingCostCenterId === id && ccEditDirty)) return;
    setErrorMsg('');
    setNotice('');
    setDeletingKey(`cc:${id}`);
    try {
      await apiFetch(`/api/v1/organization/cost-centers/${id}`, { method: 'DELETE',
        body: JSON.stringify({ expectedRevision: orgData?.costCenters?.find(row => row.id === id)?.revision }) });
      if (!mountedRef.current) return;
      setConfirmDeleteCcId(null);
      if (editingCostCenterId === id) resetCostCenterForm();
      setNotice(`Removed cost center ${code}.`);
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete cost center.');
      if (err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
    } finally {
      if (mountedRef.current) setDeletingKey(null);
    }
  }

  function resetEmployeeForm() {
    setEmployeeError('');
    setErrorMsg('');
    setOriginalEmployee(null);
    setEmpCode('');
    setEmpName('');
    setEmpEmail('');
    setEmpDeptId(orgData?.departments[0] ? String(orgData.departments[0].id) : '');
    setEmpSiteId(orgData?.sites[0] ? String(orgData.sites[0].id) : '');
    setEmpPbxId(pbxData?.controllers[0] ? String(pbxData.controllers[0].id) : '');
    setEmpExtension('');
  }

  function startEditEmployee(emp: OrgData['employees'][number]) {
    replaceDraft('employee edits', employeeDirty, () => editEmployee(emp));
  }

  function editEmployee(emp: OrgData['employees'][number]) {
    setEmployeeError('');
    setErrorMsg('');
    setConfirmDeleteEmployeeId(null);
    setEmpCode(emp.employee_code);
    setEmpName(emp.full_name);
    setEmpEmail(emp.email ?? '');
    setEmpDeptId(emp.department_id ? String(emp.department_id) : '');
    setEmpSiteId(String(emp.site_id ?? ''));
    setEmpPbxId(emp.active_pbx_id ? String(emp.active_pbx_id) : pbxData?.controllers[0] ? String(pbxData.controllers[0].id) : '');
    const assignmentId = orgData?.extensions.find(ext => ext.id === emp.active_extension_id)?.assignment_id ?? null;
    setOriginalEmployee({ ...emp, assignmentId });
    setEmpExtension(emp.active_extension ?? '');
  }

  async function handleSaveEmployee(e: FormEvent) {
    e.preventDefault();
    if (directoryBusy || employeeChanged || occupiedDesk) return;
    setEmployeeError('');
    setErrorMsg('');
    setNotice('');
    setSavingEmployee(true);
    try {
      const trimmedExt = empExtension.trim();
      if (originalEmployee) {
        // A profile edit must not reclaim a number reassigned since the form opened.
        const changeAssignment = !multipleExtensions && (trimmedExt !== (originalEmployee.active_extension ?? '') ||
          (trimmedExt !== '' && empPbxId !== String(originalEmployee.active_pbx_id ?? '')));
        await apiFetch(`/api/v1/organization/employees/${originalEmployee.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            employeeCode: empCode.trim(),
            fullName: empName.trim(),
            email: empEmail.trim(),
            departmentId: empDeptId ? Number(empDeptId) : null,
            siteId: empSiteId ? Number(empSiteId) : null,
            pbxId: changeAssignment && empPbxId ? Number(empPbxId) : undefined,
            expectedRevision: originalEmployee.revision,
            expectedAssignmentId: changeAssignment ? originalEmployee.assignmentId : undefined,
            extensionNumber: changeAssignment ? trimmedExt : undefined,
          }),
        });
        if (!mountedRef.current) return;
        setNotice(`Updated employee "${empName.trim()}".`);
      } else {
        await apiFetch('/api/v1/organization/employees', {
          method: 'POST',
          body: JSON.stringify({
            employeeCode: empCode.trim(),
            fullName: empName.trim(),
            email: empEmail.trim(),
            departmentId: empDeptId ? Number(empDeptId) : null,
            siteId: Number(empSiteId),
            pbxId: empPbxId && trimmedExt ? Number(empPbxId) : undefined,
            extensionNumber: trimmedExt || undefined,
          }),
        });
        if (!mountedRef.current) return;
        setNotice(trimmedExt ? 'Employee and extension assignment saved.' : 'Employee saved.');
      }
      resetEmployeeForm();
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setEmployeeError(err instanceof Error ? err.message : 'Unable to save employee.');
      if (originalEmployee && err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
    } finally {
      if (mountedRef.current) setSavingEmployee(false);
    }
  }

  async function handleDeleteEmployee({ id, revision, full_name: fullName }: OrgData['employees'][number]) {
    if (deletingKey !== null) return;
    setErrorMsg('');
    setNotice('');
    setDeletingKey(`emp:${id}`);
    try {
      await apiFetch(`/api/v1/organization/employees/${id}`, {
        method: 'DELETE', body: JSON.stringify({ expectedRevision: revision }),
      });
      if (!mountedRef.current) return;
      setConfirmDeleteEmployeeId(null);
      if (editingEmployeeId === id) resetEmployeeForm();
      setNotice(`Removed employee "${fullName}".`);
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setConfirmDeleteEmployeeId(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete employee.');
      if (err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
    } finally {
      if (mountedRef.current) setDeletingKey(null);
    }
  }

  const importSiteId = orgData?.sites.find(site => String(site.id) === bulkSite)?.id;
  const siteControllers = pbxData?.controllers.filter(pbx => pbx.site_id === importSiteId) ?? [];
  const importPbxId = siteControllers.find(pbx => String(pbx.id) === bulkController)?.id;
  const importStale = !importSiteId || (!!bulkController && !importPbxId);

  async function handleBulkImport(e: FormEvent) {
    e.preventDefault();
    if (directoryBusy || importStale || topologyError) return;
    setImporting(true);
    setImportError('');
    setImportResult(null);
    setNotice('');
    setErrorMsg('');
    try {
      const result = await apiFetch<EmployeeImportResult>(
        '/api/v1/organization/employees/import', {
          method: 'POST',
          body: JSON.stringify({ rowsText: bulkRowsText, siteId: importSiteId, pbxId: importPbxId }),
        }
      );
      if (!mountedRef.current) return;
      setImportResult(result);
      setBulkRowsText(result.retryText);
      if (result.imported) await loadAll();
    } catch (err) {
      if (mountedRef.current) setImportError(err instanceof Error ? err.message : 'Bulk employee import failed.');
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  }

  function resetExtensionForm() {
    setExtensionError('');
    setErrorMsg('');
    setOriginalExtension(null);
    setNewExtPbxId(pbxData?.controllers[0] ? String(pbxData.controllers[0].id) : '');
    setNewExtNumber('');
    setNewExtLabel('');
    setNewExtType('station');
    setExtEmployeeId('');
    setExtEffectiveFrom('');
  }

  function startEditExtension(ext: OrgData['extensions'][number]) {
    replaceDraft('extension edits', extensionDirty, () => editExtension(ext));
  }

  function editExtension(ext: OrgData['extensions'][number]) {
    setOriginalExtension({ ...ext });
    setExtensionError('');
    setErrorMsg('');
    setConfirmDeleteExtId(null);
    setNewExtPbxId(ext.pbx_id ? String(ext.pbx_id) : pbxData?.controllers[0] ? String(pbxData.controllers[0].id) : '');
    setNewExtNumber(ext.extension_number);
    setNewExtLabel(ext.label ?? '');
    const allowedType = ext.extension_type as typeof newExtType | undefined;
    setNewExtType(
      allowedType && ['station', 'hunt', 'fax', 'conference', 'hotdesk'].includes(allowedType) ? allowedType : 'station'
    );
    setExtEmployeeId(ext.assigned_employee_id ? String(ext.assigned_employee_id) : '');
    setExtEffectiveFrom(ext.effective_from ?? '');
  }

  async function handleSaveExtension(e: FormEvent) {
    e.preventDefault();
    setExtensionError('');
    setErrorMsg('');
    setNotice('');
    if (directoryBusy || extensionChanged) return;
    setSavingExt(true);
    try {
      const original = originalExtension;
      const changed = !original || String(original.assigned_employee_id ?? '') !== extEmployeeId ||
        (original.effective_from ?? '') !== extEffectiveFrom;
      const payload = {
        pbxId: Number(newExtPbxId),
        extensionNumber: newExtNumber.trim(),
        label: newExtLabel.trim(),
        extensionType: newExtType,
        expectedRevision: original?.revision,
        expectedAssignmentId: original ? original.assignment_id ?? null : undefined,
        employeeId: changed ? (extEmployeeId ? Number(extEmployeeId) : null) : undefined,
        effectiveFrom: changed && extEmployeeId && extEffectiveFrom ? extEffectiveFrom : undefined,
      };
      if (editingExtId) {
        await apiFetch(`/api/v1/organization/extensions/${editingExtId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(`Updated extension ${payload.extensionNumber}.`);
      } else {
        await apiFetch('/api/v1/organization/extensions', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(`Added extension ${payload.extensionNumber}.`);
      }
      resetExtensionForm();
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setExtensionError(err instanceof Error ? err.message : 'Unable to save extension.');
      if (originalExtension && err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
    } finally {
      if (mountedRef.current) setSavingExt(false);
    }
  }

  async function handleDeleteExtension({ id, revision, extension_number: extNumber }: OrgData['extensions'][number]) {
    if (deletingKey !== null) return;
    setErrorMsg('');
    setNotice('');
    setDeletingKey(`ext:${id}`);
    try {
      await apiFetch(`/api/v1/organization/extensions/${id}`, {
        method: 'DELETE', body: JSON.stringify({ expectedRevision: revision }),
      });
      if (!mountedRef.current) return;
      setConfirmDeleteExtId(null);
      if (editingExtId === id) resetExtensionForm();
      setNotice(`Removed extension ${extNumber}.`);
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setConfirmDeleteExtId(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete extension.');
      if (err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
    } finally {
      if (mountedRef.current) setDeletingKey(null);
    }
  }

  async function handleTestConnectivity({ id, name, configRevision }: PbxController, endpoint: string) {
    testRequest.current?.abort();
    const controller = new AbortController();
    testRequest.current = controller;
    setTestingConnection(true);
    setLastTest(null);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ reachable: boolean; latencyMs: number; message: string }>(`/api/v1/pbx/${id}/test`, {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({ expectedRevision: configRevision }),
      });
      if (controller.signal.aborted) return;
      setLastTest({ pbxId: id, endpoint, ...res, checkedAt: new Date().toISOString() });
    } catch (err) {
      if (!controller.signal.aborted) {
        setErrorMsg(err instanceof Error ? err.message : `Connectivity test failed for ${name}`);
      }
    } finally {
      if (testRequest.current === controller) {
        testRequest.current = null;
        setTestingConnection(false);
      }
    }
  }

  async function handleAssignControllerTariffPlan(pbxId: number, tariffPlanId: number | null) {
    if (savingPbx) return;
    setSavingPbx(true);
    setErrorMsg('');
    setNotice('');
    try {
      await apiFetch(`/api/v1/pbx/${pbxId}/tariff-plan`, {
        method: 'PUT',
        body: JSON.stringify({ tariffPlanId, expectedPlanId: selectedSavedPbx?.default_tariff_plan_id ?? null }),
      });
      if (mountedRef.current) setNotice('Updated default tariff plan for PBX controller.');
    } catch (err) {
      if (!mountedRef.current) return;
      const savedController = pbxData?.controllers.find((c) => c.id === pbxId);
      if (savedController) {
        setPbxForm((prev) => ({
          ...prev,
          defaultTariffPlanId: savedController.default_tariff_plan_id
            ? String(savedController.default_tariff_plan_id)
            : '',
        }));
      }
      setErrorMsg(err instanceof Error ? err.message : 'Unable to assign controller tariff plan');
    } finally {
      if (mountedRef.current) {
        await loadAll(pbxId);
        if (mountedRef.current) setSavingPbx(false);
      }
    }
  }

  async function mappingFailure(err: unknown, fallback: string, report: (message: string) => void = setErrorMsg) {
    if (!mountedRef.current) return;
    report(err instanceof Error ? err.message : fallback);
    if (err instanceof ApiError && [404, 409].includes(err.status)) await loadAll();
  }

  async function handleAssignTrunkPlan({ id: trunkGroupId, revision }: TrunkGroup, tariffPlanId: number | null) {
    if (directoryBusy) return;
    setAssigning(true);
    setErrorMsg('');
    setNotice('');
    try {
      await apiFetch(`/api/v1/organization/trunk-groups/${trunkGroupId}/tariff-plan`, {
        method: 'PUT',
        body: JSON.stringify({ tariffPlanId, expectedRevision: revision }),
      });
      if (!mountedRef.current) return;
      setNotice('Updated tariff plan assignment for trunk group.');
      await loadAll();
    } catch (err) {
      await mappingFailure(err, 'Unable to assign trunk group tariff plan');
    } finally {
      if (mountedRef.current) setAssigning(false);
    }
  }

  function resetTrunkGroupForm() {
    groupDraft.open(null);
    setShowTrunkGroupForm(false);
  }

  function startEditTrunkGroup(tg: TrunkGroup) {
    groupDraft.open(tg);
    setShowTrunkGroupForm(true);
    setConfirmDeleteTgId(null);
  }

  useEffect(() => {
    if (showTrunkGroupForm) groupCodeRef.current?.focus();
  }, [showTrunkGroupForm, editingTrunkGroupId, groupDraft.revision]);

  async function handleSaveTrunkGroup(e: FormEvent) {
    e.preventDefault();
    if (directoryBusy || groupDraft.changed) return;
    groupDraft.setError('');
    setErrorMsg('');
    setNotice('');
    setSavingTrunkGroup(true);
    try {
      const payload = {
        expectedRevision: groupDraft.revision,
        pbxId: Number(tgForm.pbxId),
        groupCode: tgForm.groupCode.trim().toUpperCase(),
        name: tgForm.name.trim(),
        trunkType: tgForm.trunkType,
        tariffPlanId: tgForm.trunkType === 'private' || !tgForm.tariffPlanId ? null : Number(tgForm.tariffPlanId),
        sipHost: tgForm.sipHost.trim(),
        pilotDid: tgForm.pilotDid.trim(),
        channelCount: Math.max(0, Number(tgForm.channelCount) || 0),
        transport: tgForm.transport,
        notes: tgForm.notes.trim(),
      };
      if (editingTrunkGroupId) {
        await apiFetch(`/api/v1/organization/trunk-groups/${editingTrunkGroupId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(`Updated SIP trunk group ${payload.groupCode} (${payload.name}).`);
      } else {
        await apiFetch('/api/v1/organization/trunk-groups', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(`Added SIP trunk group ${payload.groupCode} (${payload.name}).`);
      }
      resetTrunkGroupForm();
      await loadAll();
    } catch (err) {
      await mappingFailure(err, 'Unable to save trunk group configuration', groupDraft.setError);
    } finally {
      if (mountedRef.current) setSavingTrunkGroup(false);
    }
  }

  async function handleDeleteTrunkGroup({ id, revision, group_code: label }: TrunkGroup) {
    if (directoryBusy || (editingTrunkGroupId === id && groupDraft.dirty)) return;
    setErrorMsg('');
    setNotice('');
    setDeletingKey(`tg:${id}`);
    try {
      await apiFetch(`/api/v1/organization/trunk-groups/${id}`, {
        method: 'DELETE', body: JSON.stringify({ expectedRevision: revision }),
      });
      if (!mountedRef.current) return;
      setConfirmDeleteTgId(null);
      if (editingTrunkGroupId === id) resetTrunkGroupForm();
      setNotice(`Removed trunk group ${label}. Mapped trunk channels and historical calls were unlinked safely.`);
      await loadAll();
    } catch (err) {
      await mappingFailure(err, 'Unable to delete trunk group');
    } finally {
      if (mountedRef.current) setDeletingKey(null);
    }
  }

  function resetTrunkForm() {
    trunkDraft.open(null);
  }

  function startEditTrunk(t: Trunk) {
    trunkDraft.open(t);
    setConfirmDeleteTrunkId(null);
    requestAnimationFrame(() => trunkGroupRef.current?.focus());
  }

  function prefillUnmappedTrunk(u: NonNullable<OrgData['unmappedTrunks']>[number]) {
    trunkDraft.open(null, {
      pbxId: String(u.pbx_id), trunkIdentifier: u.trunk_identifier, description: `SIP Trunk ${u.trunk_identifier}`,
    });
    requestAnimationFrame(() => trunkGroupRef.current?.focus());
  }

  async function handleSaveTrunk(e: FormEvent) {
    e.preventDefault();
    if (directoryBusy || trunkDraft.changed) return;
    trunkDraft.setError('');
    setErrorMsg('');
    setNotice('');
    setSavingTrunk(true);
    try {
      const payload = {
        expectedRevision: trunkDraft.revision,
        pbxId: Number(trunkForm.pbxId),
        trunkGroupId: trunkForm.trunkGroupId ? Number(trunkForm.trunkGroupId) : null,
        trunkIdentifier: trunkForm.trunkIdentifier.trim().toUpperCase(),
        description: trunkForm.description.trim(),
      };
      if (editingTrunkId) {
        const res = await apiFetch<{ syncedCalls: number }>(`/api/v1/organization/trunks/${editingTrunkId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(
          `Updated SMDR trunk ${payload.trunkIdentifier}${res.syncedCalls > 0 ? ` (${res.syncedCalls} open call(s) synced)` : ''}.`
        );
      } else {
        const res = await apiFetch<{ syncedCalls: number }>('/api/v1/organization/trunks', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(
          `Mapped SMDR trunk ${payload.trunkIdentifier}${res.syncedCalls > 0 ? ` (${res.syncedCalls} open call(s) linked)` : ''}.`
        );
      }
      resetTrunkForm();
      await loadAll();
    } catch (err) {
      await mappingFailure(err, 'Unable to save trunk channel mapping', trunkDraft.setError);
    } finally {
      if (mountedRef.current) setSavingTrunk(false);
    }
  }

  async function handleDeleteTrunk({ id, revision, trunk_identifier: identifier }: Trunk) {
    if (directoryBusy || (editingTrunkId === id && trunkDraft.dirty)) return;
    setErrorMsg('');
    setNotice('');
    setDeletingKey(`trunk:${id}`);
    try {
      await apiFetch(`/api/v1/organization/trunks/${id}`, {
        method: 'DELETE', body: JSON.stringify({ expectedRevision: revision }),
      });
      if (!mountedRef.current) return;
      setConfirmDeleteTrunkId(null);
      if (editingTrunkId === id) resetTrunkForm();
      setNotice(`Removed SMDR trunk mapping ${identifier}.`);
      await loadAll();
    } catch (err) {
      await mappingFailure(err, 'Unable to delete trunk mapping');
    } finally {
      if (mountedRef.current) setDeletingKey(null);
    }
  }

  const rerate = useRerate();

  async function handleRerateOpenCallsForTrunks() {
    if (directoryBusy) return;
    if (routingDirty) return;
    setErrorMsg('');
    setNotice('');
    setReratingCalls(true);
    try {
      const res = await rerate();
      if (!mountedRef.current) return;
      setNotice(res.replayed
        ? `Previous re-rate confirmed for ${res.rerated} call(s). No charges were recalculated on retry.`
        : `Synced trunk group assignments and re-rated ${res.rerated} open-period call record(s).`);
      await loadAll();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to re-rate open calls');
    } finally {
      if (mountedRef.current) {
        setReratingCalls(false);
        setConfirmRerate(false);
      }
    }
  }

  async function handleQuickAssignTrunkGroup(
    t: NonNullable<OrgData['trunks']>[number],
    trunkGroupIdValue: string
  ) {
    if (directoryBusy) return;
    setAssigning(true);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ syncedCalls: number }>(`/api/v1/organization/trunks/${t.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          expectedRevision: t.revision,
          pbxId: t.pbx_id,
          trunkGroupId: trunkGroupIdValue ? Number(trunkGroupIdValue) : null,
          trunkIdentifier: t.trunk_identifier,
          description: t.description ?? '',
        }),
      });
      if (!mountedRef.current) return;
      setNotice(
        `Assigned SMDR trunk ${t.trunk_identifier}${res.syncedCalls > 0 ? ` (${res.syncedCalls} open call(s) synced)` : ''}.`
      );
      await loadAll();
    } catch (err) {
      await mappingFailure(err, 'Unable to assign trunk group');
    } finally {
      if (mountedRef.current) setAssigning(false);
    }
  }

  function resetAccountCodeForm() {
    accountDraft.open(null);
  }

  function startEditAccountCode(ac: AccountCode) {
    accountDraft.open(ac);
    setConfirmDeleteAcId(null);
    requestAnimationFrame(() => accountCenterRef.current?.focus());
  }

  function prefillUnmappedAccountCode(u: NonNullable<OrgData['unmappedAccountCodes']>[number]) {
    accountDraft.open(null, { code: u.code, description: `Account ${u.code}` });
    requestAnimationFrame(() => accountCenterRef.current?.focus());
  }

  async function handleQuickAssignAccountCodeCostCenter(
    ac: NonNullable<OrgData['accountCodes']>[number],
    costCenterIdValue: string
  ) {
    if (directoryBusy) return;
    setAssigning(true);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ syncedCalls?: number }>(`/api/v1/organization/account-codes/${ac.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          expectedRevision: ac.revision,
          code: ac.code,
          description: ac.description,
          costCenterId: costCenterIdValue ? Number(costCenterIdValue) : null,
          billable: Boolean(ac.billable),
        }),
      });
      if (!mountedRef.current) return;
      setNotice(
        `Updated cost center for account code ${ac.code}${
          (res.syncedCalls ?? 0) > 0 ? ` (${res.syncedCalls} open call(s) synced)` : ''
        }.`
      );
      await loadAll();
    } catch (err) {
      await mappingFailure(err, 'Unable to assign cost center to account code');
    } finally {
      if (mountedRef.current) setAssigning(false);
    }
  }

  async function handleSaveAccountCode(e: FormEvent) {
    e.preventDefault();
    if (directoryBusy || accountDraft.changed) return;
    accountDraft.setError('');
    setErrorMsg('');
    setNotice('');
    setSavingAccountCode(true);
    try {
      const payload = {
        expectedRevision: accountDraft.revision,
        code: acForm.code.trim(),
        description: acForm.description.trim(),
        costCenterId: acForm.costCenterId ? Number(acForm.costCenterId) : null,
        billable: acForm.billable,
      };
      if (editingAccountCodeId) {
        const res = await apiFetch<{ syncedCalls?: number }>(`/api/v1/organization/account-codes/${editingAccountCodeId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(
          `Updated account code ${payload.code} (${payload.description})${
            (res.syncedCalls ?? 0) > 0 ? ` · synced ${res.syncedCalls} open call(s)` : ''
          }.`
        );
      } else {
        const res = await apiFetch<{ syncedCalls?: number }>('/api/v1/organization/account-codes', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (!mountedRef.current) return;
        setNotice(
          `Configured account code ${payload.code} (${payload.description})${
            (res.syncedCalls ?? 0) > 0 ? ` · synced ${res.syncedCalls} open call(s)` : ''
          }.`
        );
      }
      resetAccountCodeForm();
      await loadAll();
    } catch (err) {
      await mappingFailure(err, 'Unable to save account code', accountDraft.setError);
    } finally {
      if (mountedRef.current) setSavingAccountCode(false);
    }
  }

  async function handleDeleteAccountCode({ id, revision, code }: AccountCode) {
    if (directoryBusy || (editingAccountCodeId === id && accountDraft.dirty)) return;
    setErrorMsg('');
    setNotice('');
    setDeletingKey(`ac:${id}`);
    try {
      const { syncedCalls } = await apiFetch<{ syncedCalls: number }>(`/api/v1/organization/account-codes/${id}`, {
        method: 'DELETE', body: JSON.stringify({ expectedRevision: revision }),
      });
      if (!mountedRef.current) return;
      setConfirmDeleteAcId(null);
      if (editingAccountCodeId === id) resetAccountCodeForm();
      setNotice(`Removed account code ${code}. Updated ${syncedCalls} open calls. Recorded codes are unchanged.`);
      await loadAll();
    } catch (err) {
      await mappingFailure(err, 'Unable to delete account code');
    } finally {
      if (mountedRef.current) setDeletingKey(null);
    }
  }

  async function handleAddAreaCode(e: FormEvent) {
    e.preventDefault();
    if (savingAreaCode) return;
    setErrorMsg('');
    setSavingAreaCode(true);
    try {
      await apiFetch('/api/v1/organization/area-codes', {
        method: 'POST',
        body: JSON.stringify({
          areaCode: newAreaCode,
          areaName: newAreaName,
          region: newAreaName,
          subscriberLength: Number(newAreaLen),
        }),
      });
      if (!mountedRef.current) return;
      setNewAreaCode('');
      setNewAreaName('');
      setNotice('Area code added to Philippine numbering directory.');
      await loadAll();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to add area code');
    } finally {
      if (mountedRef.current) setSavingAreaCode(false);
    }
  }

  const holders = useMemo(() => {
    const byEmployee = new Map<number, string[]>();
    for (const ext of orgData?.extensions ?? []) {
      if (!ext.assigned_employee_id) continue;
      const numbers = byEmployee.get(ext.assigned_employee_id) ?? [];
      numbers.push(ext.extension_number);
      byEmployee.set(ext.assigned_employee_id, numbers);
    }
    return byEmployee;
  }, [orgData]);
  const multipleExtensions = editingEmployeeId !== null && (holders.get(editingEmployeeId)?.length ?? 0) > 1;
  const occupiedDesk = !multipleExtensions && empExtension.trim() &&
    (!originalEmployee || empExtension.trim() !== originalEmployee.active_extension || Number(empPbxId) !== originalEmployee.active_pbx_id)
    ? orgData?.extensions.find(ext => ext.pbx_id === Number(empPbxId) && ext.extension_number.trim() === empExtension.trim()
        && ext.assigned_employee_id && ext.assigned_employee_id !== editingEmployeeId)
    : undefined;
  const employees = useMemo(() => {
    const query = employeeQuery.trim().toLowerCase();
    return (orgData?.employees ?? []).filter(e => !query || [
      e.full_name, e.employee_code, e.email, e.department_name, e.site_name, ...(holders.get(e.id) ?? []),
    ].some(value => value?.toLowerCase().includes(query)));
  }, [orgData, holders, employeeQuery]);
  const extensions = useMemo(() => {
    const query = extensionQuery.trim().toLowerCase();
    return (orgData?.extensions ?? []).filter(e => !query || [
      e.extension_number, e.label, e.pbx_name, e.site_name, e.assigned_employee, e.previous_employee, e.next_employee, e.extension_type,
    ].some(value => value?.toLowerCase().includes(query)));
  }, [orgData, extensionQuery]);

  const directoryAlert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mode === 'organization' && errorMsg && !directoryBusy && document.activeElement === document.body) {
      directoryAlert.current?.focus();
    }
  }, [mode, errorMsg, directoryBusy]);

  function refreshTopology() {
    if (mode === 'organization') setErrorMsg('');
    if (mode !== 'pbx' || !pbxData) {
      void loadAll();
      return;
    }
    leavePbxEditor(() => {
      setShowAddPbxSite(false);
      void loadAll();
    });
  }

  const topologyFailure = topologyError && (
    <div role="alert" className="glass-panel rounded-[18px] p-4 text-xs text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-3">
      <span className="[overflow-wrap:anywhere]">{topologyError}</span>
      <button type="button" onClick={refreshTopology} disabled={mode === 'pbx' ? pbxBusy : directoryBusy}
        className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium text-strong">
        Retry
      </button>
    </div>
  );

  const feedback = (
    <WorkspaceFeedback notice={notice} error={confirmRemovePbxId === null ? errorMsg : undefined} errorRef={directoryAlert}>
      {topologyFailure}
    </WorkspaceFeedback>
  );

  const title = mode === 'pbx' ? 'PBX Systems' : 'Enterprise Organization & Philippine Numbering';
  if (!pbxData || !orgData) return <ViewState title={title} loading="Loading topology and directory…"
    error={topologyError || errorMsg} onRetry={refreshTopology} busy={mode === 'pbx' ? pbxBusy : directoryBusy} />;

  const { departmentCount = 0, centerCount = 0, employeeCount = 0 } = siteToRemove?.removal ?? {};

  const profileOptions = pbxData.profiles ?? [
    { code: 'auto', name: 'Auto-Detect (90–207 chars)', recordLength: 0 },
    { code: 'mivb_level2_207', name: 'MiVB Native Extended Level 2 (207 chars)', recordLength: 207 },
    { code: 'level2_207', name: 'Extended Reporting Level 2 (207 chars)', recordLength: 207 },
    { code: 'level1_169', name: 'Extended Reporting Level 1 (169 chars)', recordLength: 169 },
    { code: 'mivb_standard_90', name: 'MiVB Native Standard (90 chars)', recordLength: 90 },
    { code: 'standard_90', name: 'Standard SMDR (90 chars)', recordLength: 90 },
  ];

  const selectedPbx = selectedSavedPbx;

  const endpoint = selectedPbx ? `${selectedPbx.ip_address}:${selectedPbx.smdr_port}` : '';
  const endpointChanged = endpoint !== `${pbxForm.ipAddress.trim()}:${pbxForm.smdrPort}`;

  const siteFormCard = siteEditorOpen && (
    <form aria-label={siteOriginal ? 'Edit enterprise site' : 'Add enterprise site'}
      onSubmit={siteOriginal ? handleSaveSiteEdit : handleCreateSite} className="glass-panel rounded-[18px] p-5">
      <fieldset disabled={directoryBusy} className="min-w-0 space-y-4">
        {siteChanged && (
          <p role="alert" className="text-xs break-words">
            {latestSite
              ? `Site or controller settings changed. Saved site is ${latestSite.name} · ${latestSite.site_code} · ${latestSite.home_area_code} · ${latestSite.timezone}. Cancel and reopen to review.`
              : 'This site was removed. Copy any changes before closing the editor.'}
          </p>
        )}
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">{siteOriginal ? 'Edit Site Location & PH Area Code' : 'Add Enterprise Site / Branch'}</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Choose the site’s local area code and business timezone.
            </p>
          </div>
          <button
            type="button"
            onClick={() => replaceDraft('site edits', siteDirty, closeSiteEditor)}
            className="text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
          >
            Cancel
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
          <div>
            <label htmlFor="org-siteForm-name" className="block text-slate-600 dark:text-slate-400 mb-1">Site Name</label>
            <input
              ref={siteNameRef} id="org-siteForm-name"
              type="text"
              required
              placeholder="e.g. Makati Satellite Office"
              value={siteForm.name}
              onChange={(e) => setSiteForm({ ...siteForm, name: e.target.value })}
              className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
            />
          </div>
          <div>
            <label htmlFor="org-siteForm-siteCode" className="block text-slate-600 dark:text-slate-400 mb-1">Site Code</label>
            <input
              id="org-siteForm-siteCode"
              type="text"
              required
              placeholder="e.g. MKT-SAT"
              value={siteForm.siteCode}
              onChange={(e) => setSiteForm({ ...siteForm, siteCode: e.target.value.toUpperCase() })}
              className="glass-input w-full px-2.5 py-1.5 rounded-[11px] font-mono uppercase"
            />
          </div>
          <div>
            <label htmlFor="org-siteForm-homeAreaCode" className="block text-slate-600 dark:text-slate-400 mb-1">Home Area Code (PH NTC)</label>
            <select
              id="org-siteForm-homeAreaCode"
              value={siteForm.homeAreaCode}
              onChange={(e) => setSiteForm({ ...siteForm, homeAreaCode: e.target.value })}
              className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
            >
              {orgData.areaCodes.map((a) => (
                <option key={a.area_code} value={a.area_code}>
                  {a.area_code} — {a.area_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="org-siteForm-timezone" className="block text-slate-600 dark:text-slate-400 mb-1">Timezone</label>
            <input
              id="org-siteForm-timezone"
              type="text"
              required
              value={siteForm.timezone}
              onChange={(e) => setSiteForm({ ...siteForm, timezone: e.target.value })}
              className="glass-input w-full px-2.5 py-1.5 rounded-[11px] font-mono"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          {siteOriginal && (
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={syncControllers}
                onChange={(e) => setSyncControllers(e.target.checked)}
              />
              <span>
                Sync assigned MiVoice Business controllers at this site to area {siteForm.homeAreaCode}
                {siteOriginal.hasAreaOverrides && <span className="block font-medium">Syncing replaces individual controller area codes.</span>}
              </span>
            </label>
          )}
          <button type="submit" disabled={!!topologyError || siteChanged} className="glass-btn-primary ml-auto px-4 py-1.5 text-xs font-semibold rounded-[11px]">
            {savingSite ? 'Saving…' : siteOriginal ? 'Save Site Location' : 'Save Site'}
          </button>
        </div>
      </fieldset>
    </form>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            {title}
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            {mode === 'pbx'
              ? pbxData.controllers.length > 1
                ? 'Each MiVoice Business controller has its own connection profile, dialing context and parser profile.'
                : 'Start with one site. Add more controllers when the deployment grows.'
              : 'Sites, departments, effective-dated extensions, NTC Philippine area codes, and trunk group tariffs'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={mode === 'pbx' ? pbxBusy : directoryBusy}
            onClick={refreshTopology}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px] whitespace-nowrap"
            title="Reload topology and collector status"
          >
            <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" />
            <span>{loadingTopology ? 'Refreshing…' : 'Refresh'}</span>
          </button>

          {mode === 'organization' && canManageInfra && (
            <button
              type="button"
              disabled={directoryBusy}
              onClick={e => startSiteEditor(e.currentTarget)}
              aria-expanded={siteEditorOpen && !siteOriginal}
              className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px] whitespace-nowrap"
            >
              <Plus aria-hidden="true" className="w-3.5 h-3.5" />
              <span>Add Site</span>
            </button>
          )}
        </div>
      </div>

      {mode === 'pbx' && feedback}

      <Modal open={!!siteToRemove} size="sm" ariaLabelledBy="remove-site-title"
        onClose={() => { if (!deletingKey) setSiteToRemove(null); }} panelClassName="p-5 space-y-4">
        <h2 id="remove-site-title" className="font-semibold break-words">Remove {siteToRemove?.name}?</h2>
        <p className="text-sm">This permanently deletes {departmentCount} {departmentCount === 1 ? 'department' : 'departments'},
          {' '}{centerCount} {centerCount === 1 ? 'cost center' : 'cost centers'} and {employeeCount} {employeeCount === 1 ? 'employee' : 'employees'},
          including their extension assignments.</p>
        <p className="text-xs text-muted">Linked account codes will lose their cost center. Operators assigned to these
          departments will be unassigned and signed out. This cannot be undone.</p>
        {removeError && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{removeError}</p>}
        <div className="flex flex-wrap justify-end gap-2 text-xs">
          <button type="button" autoFocus disabled={!!deletingKey} className="glass-btn-secondary px-3 py-2"
            onClick={() => setSiteToRemove(null)}>Cancel</button>
          <button type="button" disabled={directoryBusy} className="rounded-[10px] bg-red-700 text-white px-3 py-2 disabled:opacity-60"
            onClick={() => void handleDeleteSite()}>
            {deletingKey ? 'Removing…' : 'Remove site'}
          </button>
        </div>
      </Modal>

      <Modal open={confirmRerate} onClose={() => { if (!reratingCalls) setConfirmRerate(false); }}
        ariaLabelledBy="confirm-trunk-rerate" size="sm" panelClassName="p-5 space-y-4">
        <h2 id="confirm-trunk-rerate" className="font-semibold">Re-rate all open calls?</h2>
        <p className="text-sm app-muted">This uses saved trunk mappings across all sites and tariff plans. It can add or remove charges in every open billing period. Locked periods stay unchanged.</p>
        <div className="flex flex-wrap justify-end gap-2 text-xs">
          <button type="button" autoFocus disabled={reratingCalls} className="glass-btn-secondary px-3 py-2" onClick={() => setConfirmRerate(false)}>Cancel</button>
          <button type="button" className="glass-btn-primary px-3 py-2" disabled={directoryBusy || routingDirty}
            onClick={handleRerateOpenCallsForTrunks}>{reratingCalls ? 'Re-rating…' : 'Re-rate all open calls'}</button>
        </div>
      </Modal>

      <Modal open={!!discardDraft} onClose={() => setDiscardDraft(null)}
        ariaLabelledBy="directory-discard-title" size="sm" panelClassName="p-5 space-y-4">
        <h2 id="directory-discard-title" className="font-semibold">Discard {discardDraft?.name}?</h2>
        <p className="text-xs app-muted">Other unfinished changes will stay in place.</p>
        <div className="flex flex-wrap justify-end gap-2 text-xs">
          <button type="button" autoFocus onClick={() => setDiscardDraft(null)} className="glass-btn-secondary px-3 py-2">Keep editing</button>
          <button type="button" className="rounded-[11px] bg-red-700 px-3 py-2 text-white"
            onClick={() => { setDiscardDraft(null); discardDraft?.proceed(); }}>Discard changes</button>
        </div>
      </Modal>

      {mode === 'organization' && canManageInfra && siteFormCard}

      {mode === 'pbx' ? (
        <div className="space-y-5">
          {/* Top Horizontal Site / Controller Selector Strip */}
          <section className="glass-panel rounded-[18px] p-2">
            <div className="flex flex-wrap items-stretch gap-2">
              {pbxData.controllers.map((pbx) => {
                const isSelected = selectedPbx?.id === pbx.id && !showAddPbxSite;
                const dotColor =
                  pbx.status === 'connected'
                    ? 'bg-emerald-500'
                    : pbx.status === 'disabled'
                      ? 'bg-slate-400'
                      : 'bg-amber-500';
                return (
                  <button
                    key={pbx.id}
                    type="button"
                    aria-pressed={isSelected}
                    disabled={pbxBusy}
                    onClick={() => {
                      if (isSelected) return;
                      leavePbxEditor(() => {
                        setShowAddPbxSite(false);
                        setSelectedPbxId(pbx.id);
                        syncPbxFormFromController(pbx);
                      });
                    }}
                    style={
                      isSelected
                        ? {
                            backgroundColor: 'var(--accent-soft)',
                            borderColor: 'var(--accent-soft-border)',
                          }
                        : undefined
                    }
                    className={`flex items-center gap-2.5 px-3 py-2 rounded-[12px] text-left border transition-colors min-w-[200px] flex-[0_1_240px] ${
                      isSelected ? 'border' : 'border-transparent hover:bg-[var(--glass-hover)]'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {pbx.name}
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {pbx.site_name}, {pbx.ip_address}
                      </span>
                    </span>
                  </button>
                );
              })}

              {canManageInfra && (
                <button
                  type="button"
                  aria-pressed={showAddPbxSite}
                  disabled={pbxBusy}
                  onClick={() => {
                    if (showAddPbxSite) return;
                    leavePbxEditor(() => {
                      setNewSitePbxForm({ ...newControllerDefaults, systemId: suggestedSystemId });
                      setShowAddPbxSite(true);
                    });
                  }}
                  style={
                    showAddPbxSite
                      ? {
                          backgroundColor: 'var(--accent-soft)',
                          borderColor: 'var(--accent-soft-border)',
                        }
                      : undefined
                  }
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-[12px] text-left border transition-colors min-w-[200px] flex-[0_1_240px] ${
                    showAddPbxSite ? 'border' : 'border-transparent hover:bg-[var(--glass-hover)]'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0 border-[1.5px] border-dashed border-slate-400 dark:border-slate-500"
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Add a site
                    </span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      For a multi-site deployment
                    </span>
                  </span>
                </button>
              )}
            </div>
          </section>

          {/* Main Workspace: either "Add a site" form or Selected Controller Configuration + Coverage */}
          {showAddPbxSite && canManageInfra ? (
            <form onSubmit={handleCreateSiteWithPbx} onChange={() => setNewSiteEdited(true)} inert={creatingSitePbx} className="glass-panel rounded-[18px] overflow-hidden ui-view-enter">
              <div className="px-5 py-4 border-b border-[var(--glass-line)]">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Add a site</h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  One site is one MiVoice Business controller or cluster. Give every controller its own system ID so call identifiers never collide.
                </p>
              </div>
              <div className="p-5 space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">Site name</span>
                    <input
                      type="text"
                      required
                      placeholder="Cebu Branch"
                      value={newSitePbxForm.siteName}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, siteName: e.target.value })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">Site code (2 to 5 letters)</span>
                    <input
                      type="text"
                      required
                      placeholder="CEB"
                      value={newSitePbxForm.siteCode}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, siteCode: e.target.value.toUpperCase() })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono uppercase"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">PBX name</span>
                    <input
                      type="text"
                      required
                      placeholder="MiVB-CEB"
                      value={newSitePbxForm.pbxName}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, pbxName: e.target.value })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">IP address or FQDN</span>
                    <input
                      type="text"
                      required
                      placeholder="192.168.20.10"
                      value={newSitePbxForm.ipAddress}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, ipAddress: e.target.value })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">SMDR port</span>
                    <input
                      type="number"
                      required
                      min={1}
                      max={65535}
                      value={newSitePbxForm.smdrPort}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, smdrPort: e.target.value })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">PBX system identifier</span>
                    <input
                      type="text"
                      required
                      value={newSitePbxForm.systemId}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, systemId: e.target.value })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">PBX software version</span>
                    <input
                      type="text"
                      required
                      value={newSitePbxForm.softwareVersion}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, softwareVersion: e.target.value })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">Parser profile</span>
                    <select
                      value={newSitePbxForm.parserProfile}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, parserProfile: e.target.value })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px]"
                    >
                      {profileOptions.map((pr) => (
                        <option key={pr.code} value={pr.code}>
                          {pr.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">Time zone</span>
                    <input
                      type="text"
                      required
                      value={newSitePbxForm.timezone}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, timezone: e.target.value })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px]"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">Home area code</span>
                    <select
                      value={newSitePbxForm.homeAreaCode}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, homeAreaCode: e.target.value })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px]"
                    >
                      {orgData.areaCodes.map((a) => (
                        <option key={a.area_code} value={a.area_code}>
                          {a.area_name} ({a.area_code})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">Trunk access code</span>
                    <input
                      type="text"
                      value={newSitePbxForm.trunkAccessCode}
                      onChange={(e) => setNewSitePbxForm({ ...newSitePbxForm, trunkAccessCode: e.target.value })}
                      className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">SMDR digit input mode</span>
                    <select
                      value={newSitePbxForm.digitInputMode}
                      onChange={(e) =>
                        setNewSitePbxForm({ ...newSitePbxForm, digitInputMode: e.target.value as 'user' | 'smdr' })
                      }
                      className="glass-input px-2.5 py-1.5 rounded-[11px]"
                    >
                      <option value="smdr">Post-ARS trunk digits</option>
                      <option value="user">User-dialed digits</option>
                    </select>
                  </label>
                </div>

                <div className="glass-notice px-3.5 py-2.5 rounded-[12px] text-slate-700 dark:text-slate-300">
                  The new site has no data until its controller connects. Test the connection after you add it. Each site keeps its own home area code, so local and national calls are classified correctly per site.
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={creatingSitePbx}
                    className="glass-btn-primary px-4 py-2 rounded-[11px] font-semibold whitespace-nowrap disabled:opacity-50"
                  >
                    {creatingSitePbx ? 'Adding site...' : 'Add site'}
                  </button>
                  <button
                    type="button"
                    onClick={() => leavePbxEditor(() => setShowAddPbxSite(false))}
                    className="glass-btn-secondary px-4 py-2 rounded-[11px] font-medium whitespace-nowrap"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </form>
          ) : (
            selectedPbx && (
              <div key={selectedPbx.id} className="space-y-5 ui-view-enter">
                {/* Main Controller Settings Card */}
                <section className="glass-panel rounded-[18px] overflow-hidden">
                  <div className="px-5 py-4 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{selectedPbx.name}</h2>
                      <div className="text-xs flex flex-wrap items-center gap-1.5 mt-0.5 text-slate-600 dark:text-slate-400">
                        <span
                          className={`inline-flex items-center gap-1.5 font-semibold ${
                            selectedPbx.status === 'connected'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : selectedPbx.status === 'disabled'
                                ? 'text-slate-500 dark:text-slate-400'
                                : 'text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          <span
                            className={`w-2 h-2 rounded-full ${
                              selectedPbx.status === 'connected'
                                ? 'bg-emerald-500'
                                : selectedPbx.status === 'disabled'
                                  ? 'bg-slate-400'
                                  : 'bg-amber-500'
                            }`}
                            aria-hidden="true"
                          />
                          <span>
                            {selectedPbx.status === 'connected'
                              ? 'Connected'
                              : selectedPbx.status === 'disabled'
                                ? 'Disabled'
                                : 'Disconnected'}
                          </span>
                        </span>
                        {(selectedPbx.last_connected_at || selectedPbx.last_record_at) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              since {formatSinceShort(selectedPbx.last_connected_at || selectedPbx.last_record_at)}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{selectedPbx.site_name}</span>
                        {selectedPbx.last_detected_profile && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">detected {selectedPbx.last_detected_profile}</span>
                          </>
                        )}
                      </div>
                    </div>

                    {canManageInfra && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={endpointChanged || testingConnection || pbxBusy || !selectedPbx.probeCommand}
                          onClick={() => handleTestConnectivity(selectedPbx, endpoint)}
                          className="glass-btn-secondary px-3.5 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap"
                        >
                          {testingConnection ? 'Testing…' : 'Test connection'}
                        </button>
                        <button
                          type="button"
                          disabled={pbxBusy || testingConnection}
                          onClick={() => handleSavePbxInline(selectedPbx)}
                          className="glass-btn-primary px-3.5 py-2 text-xs font-semibold rounded-[11px] whitespace-nowrap disabled:opacity-50"
                        >
                          {savingPbx ? 'Saving...' : 'Save changes'}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="p-5 space-y-4 text-xs">
                    {!selectedPbx.probeCommand && (
                      <p role="alert">The saved endpoint is invalid. Save a valid IP address or hostname and port before testing.</p>
                    )}
                    {testingConnection && <p role="status">Testing the saved connection for {selectedPbx.name}…</p>}
                    {/* Live TCP probe result */}
                    {endpointChanged && canManageInfra && (
                      <p role="status">Save the address and port before testing this connection.</p>
                    )}
                    {!endpointChanged && lastTest?.pbxId === selectedPbx.id && lastTest.endpoint === endpoint && (
                      <div role="status" className="glass-subsurface border rounded-[14px] p-3.5 space-y-2 [overflow-wrap:anywhere]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            TCP test · {endpoint} · {formatServerTime(lastTest.checkedAt)}
                          </span>
                          <span
                            className={`font-semibold tabular-nums ${
                              lastTest.reachable
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {lastTest.reachable ? 'Reachable' : 'Unreachable'} · {lastTest.latencyMs} ms
                          </span>
                        </div>
                        <div className="text-slate-600 dark:text-slate-300">{lastTest.message}</div>
                      </div>
                    )}

                    <fieldset disabled={pbxBusy} className="min-w-0 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-x-4 gap-y-4">
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">PBX name</span>
                        <input
                          type="text"
                          disabled={!canManageInfra}
                          value={pbxForm.name}
                          onChange={(e) => setPbxForm({ ...pbxForm, name: e.target.value })}
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Site name</span>
                        <input
                          type="text"
                          disabled={!canManageInfra}
                          value={pbxForm.siteName}
                          onChange={(e) => setPbxForm({ ...pbxForm, siteName: e.target.value })}
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">IP address or FQDN</span>
                        <input
                          type="text"
                          disabled={!canManageInfra}
                          value={pbxForm.ipAddress}
                          onChange={(e) => { clearConnectionTest(); setPbxForm({ ...pbxForm, ipAddress: e.target.value }); }}
                          className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">SMDR port</span>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          disabled={!canManageInfra}
                          value={pbxForm.smdrPort}
                          onChange={(e) => { clearConnectionTest(); setPbxForm({ ...pbxForm, smdrPort: e.target.value }); }}
                          className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">PBX system identifier</span>
                        <input
                          type="text"
                          disabled={!canManageInfra}
                          value={pbxForm.systemId}
                          onChange={(e) => setPbxForm({ ...pbxForm, systemId: e.target.value })}
                          className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">PBX software version</span>
                        <input
                          type="text"
                          disabled={!canManageInfra}
                          value={pbxForm.softwareVersion}
                          onChange={(e) => setPbxForm({ ...pbxForm, softwareVersion: e.target.value })}
                          className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                        />
                      </label>

                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Parser profile</span>
                        <select
                          disabled={!canManageInfra}
                          value={pbxForm.parserProfile}
                          onChange={(e) => setPbxForm({ ...pbxForm, parserProfile: e.target.value })}
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        >
                          {profileOptions.map((pr) => (
                            <option key={pr.code} value={pr.code}>
                              {pr.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Time zone</span>
                        <input
                          type="text"
                          disabled={!canManageInfra}
                          value={pbxForm.timezone}
                          onChange={(e) => setPbxForm({ ...pbxForm, timezone: e.target.value })}
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Home area code</span>
                        <select
                          disabled={!canManageInfra}
                          value={pbxForm.homeAreaCode}
                          onChange={(e) => setPbxForm({ ...pbxForm, homeAreaCode: e.target.value })}
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        >
                          {orgData.areaCodes.map((a) => (
                            <option key={a.area_code} value={a.area_code}>
                              {a.area_name} ({a.area_code})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Trunk access code</span>
                        <input
                          type="text"
                          disabled={!canManageInfra}
                          value={pbxForm.trunkAccessCode}
                          onChange={(e) => setPbxForm({ ...pbxForm, trunkAccessCode: e.target.value })}
                          className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">SMDR digit input mode</span>
                        <select
                          disabled={!canManageInfra}
                          value={pbxForm.digitInputMode}
                          onChange={(e) =>
                            setPbxForm({ ...pbxForm, digitInputMode: e.target.value as 'user' | 'smdr' })
                          }
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        >
                          <option value="smdr">Post-ARS trunk digits</option>
                          <option value="user">User-dialed digits</option>
                        </select>
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Initial reconnect interval</span>
                        <div className="relative">
                          <input
                            type="number"
                            min={1}
                            max={300}
                            disabled={!canManageInfra}
                            value={pbxForm.initialReconnectSec}
                            onChange={(e) => setPbxForm({ ...pbxForm, initialReconnectSec: e.target.value })}
                            className="glass-input w-full px-2.5 pr-7 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400">
                            s
                          </span>
                        </div>
                      </label>

                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Maximum reconnect interval</span>
                        <div className="relative">
                          <input
                            type="number"
                            min={5}
                            max={3600}
                            disabled={!canManageInfra}
                            value={pbxForm.maxReconnectSec}
                            onChange={(e) => setPbxForm({ ...pbxForm, maxReconnectSec: e.target.value })}
                            className="glass-input w-full px-2.5 pr-7 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400">
                            s
                          </span>
                        </div>
                      </label>
                      <div className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Collection</span>
                        <div className="h-[34px] flex items-center gap-2.5">
                          <button
                            type="button"
                            role="switch"
                            aria-label="PBX collection"
                            aria-checked={pbxForm.collectionEnabled}
                            disabled={!canManageInfra}
                            onClick={() =>
                              setPbxForm((prev) => ({ ...prev, collectionEnabled: !prev.collectionEnabled }))
                            }
                            className={`relative inline-flex items-center h-6 w-10 shrink-0 cursor-pointer rounded-full transition-colors disabled:opacity-50 ${
                              pbxForm.collectionEnabled
                                ? 'bg-[var(--accent-primary)]'
                                : 'bg-slate-300 dark:bg-slate-700'
                            }`}
                          >
                            <span
                              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                                pbxForm.collectionEnabled ? 'translate-x-5' : 'translate-x-1'
                              }`}
                            />
                          </button>
                          <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                            {pbxForm.collectionEnabled ? 'Enabled' : 'Disabled'}
                          </span>
                        </div>
                      </div>
                      <label className="flex flex-col gap-1 sm:col-span-2">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">
                          Default tariff plan{!canManageInfra && canAssignTariffs ? ' (saves immediately)' : ''}
                        </span>
                        <select
                          disabled={!canAssignTariffs}
                          value={pbxForm.defaultTariffPlanId}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            setPbxForm({ ...pbxForm, defaultTariffPlanId: nextVal });
                            if (!canManageInfra && canAssignTariffs) {
                              void handleAssignControllerTariffPlan(
                                selectedPbx.id,
                                nextVal ? Number(nextVal) : null
                              );
                            }
                          }}
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        >
                          <option value="">System Default Plan</option>
                          {tariffPlans.map((tp) => (
                            <option key={tp.id} value={tp.id}>
                              {tp.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </fieldset>

                    {/* Controller removal leaves the enterprise site in place. */}
                    {canManageInfra && pbxData.controllers.length > 1 && (
                      <div className="pt-2 border-t border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
                        {!endpointChanged && selectedPbx.probeCommand && (
                          <div className="flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
                            <code className="font-mono break-all">
                              {selectedPbx.probeCommand}
                            </code>
                            <button
                              type="button"
                              onClick={() => {
                                if (selectedPbx.probeCommand) {
                                  void copyProbe(selectedPbx.probeCommand, () =>
                                    setErrorMsg('Clipboard unavailable. Select and copy the command manually.'));
                                }
                              }}
                              className="glass-btn-secondary px-2 py-1 rounded-[8px] inline-flex items-center gap-1"
                            >
                              {copiedProbe ? (
                                <Check aria-hidden="true" className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy aria-hidden="true" className="w-3 h-3" />
                              )}
                              <span aria-live="polite">{copiedProbe ? 'Copied' : 'Copy'}</span>
                            </button>
                          </div>
                        )}

                        <button type="button" disabled={pbxBusy} onClick={() => {
                          setErrorMsg('');
                          clearConnectionTest();
                          setRemovalBlocked(false);
                          setConfirmRemovePbxId(selectedPbx.id);
                        }} className="glass-btn-secondary px-3 py-2 rounded-[9px] text-red-700 dark:text-red-300">
                          Remove controller
                        </button>
                        <Modal open={confirmRemovePbxId === selectedPbx.id} ariaLabelledBy="remove-pbx-title"
                          panelClassName="p-5 space-y-4 text-sm overflow-y-auto [overflow-wrap:anywhere]"
                          onClose={() => { if (!deletingPbx) setConfirmRemovePbxId(null); }}>
                          <h2 id="remove-pbx-title" className="text-base font-bold break-words">Remove {selectedPbx.name}?</h2>
                          <p className="text-xs text-muted">{selectedPbx.site_name} · {endpoint}</p>
                          <p>This permanently deletes the controller, its call records and charges, raw SMDR data,
                            alerts, connection logs, trunks, extensions and assignment history. The enterprise site will remain.</p>
                          <p>To stop receiving calls and keep the history, disable collection instead.</p>
                          {errorMsg && <p role="alert" className="text-red-700 dark:text-red-300">{errorMsg}</p>}
                          <div className="flex flex-wrap justify-end gap-2">
                            <button type="button" autoFocus disabled={deletingPbx} onClick={() => setConfirmRemovePbxId(null)}
                              className="glass-btn-secondary px-3 py-2">Cancel</button>
                            <button type="button" disabled={deletingPbx || removalBlocked}
                              onClick={() => handleDeletePbx(selectedPbx)}
                              className="rounded-xl bg-red-700 text-white font-semibold px-3 py-2 disabled:opacity-60">
                              {deletingPbx ? 'Removing…' : 'Delete controller and data'}
                            </button>
                          </div>
                        </Modal>
                      </div>
                    )}
                  </div>
                </section>

                {pbxData.coverage?.[selectedPbx.id] && (
                  <PbxCoverage days={pbxData.coverage[selectedPbx.id]} />
                )}
              </div>
            )
          )}

          {/* Retained Cards: Recommended MiVoice Business SMDR Options & Collector Connection History */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            <section className="lg:col-span-7 glass-panel rounded-[18px] overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-[var(--glass-line)] flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Recommended MiVoice Business SMDR Options
                </h2>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {pbxData.recommendedOptions.length} settings
                </span>
              </div>
              <div
                tabIndex={0}
                role="region"
                aria-label="Recommended MiVoice Business SMDR options"
                className="max-h-80 overflow-y-auto divide-y divide-[var(--glass-line)] text-xs flex-1"
              >
                {pbxData.recommendedOptions.map((o) => (
                  <div key={o.option} className="px-4 py-2.5 flex items-start justify-between gap-4">
                    <div>
                      <div className="font-medium text-slate-900 dark:text-slate-100">{o.option}</div>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5">{o.rationale}</div>
                    </div>
                    <span className="font-mono font-semibold text-[var(--dashboard-accent)] shrink-0">
                      {o.recommended}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            <section className="lg:col-span-5 glass-panel rounded-[18px] overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-[var(--glass-line)] flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Collector Connection History
                </h2>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {pbxData.events.length} events
                </span>
              </div>
              <div
                tabIndex={0}
                role="region"
                aria-label="Collector connection history"
                className="max-h-80 overflow-y-auto divide-y divide-[var(--glass-line)] text-xs flex-1"
              >
                {pbxData.events.length === 0 ? (
                  <div className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                    No collector connection events recorded yet.
                  </div>
                ) : (
                  pbxData.events.map((ev) => (
                    <div key={ev.id} className="px-4 py-2.5 flex items-start gap-2.5">
                      {ev.event_type === 'connected' ? (
                        <CheckCircle2 aria-hidden="true" className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                      ) : (
                        <XCircle aria-hidden="true" className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="font-medium tabular-nums">
                          {ev.pbx_name} · {formatServerTime(ev.occurred_at)}
                        </div>
                        <div className="text-slate-600 dark:text-slate-400 break-words">{ev.message}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <Tabs<typeof orgTab>
              idPrefix="organization"
              ariaLabel="Organization workspace tabs"
              value={orgTab}
              onChange={setOrgTab}
              items={[
                { id: 'structure', label: 'Structure & Sites' },
                { id: 'employees', label: canManageInfra ? 'Employees & Import' : 'Employees' },
                { id: 'extensions', label: 'Extensions & History' },
                { id: 'numbering', label: 'PH Numbering & Classifier' },
                { id: 'trunks', label: 'Trunks & Account Codes' },
              ]}
            />
            {feedback}
          </div>

          <div {...tabPanelProps('organization', orgTab)} key={orgTab} className="ui-view-enter">
            {orgTab === 'structure' && (
            <div className="space-y-5">
              {/* Enterprise Profile Configuration */}
              <form aria-label="Company profile" onSubmit={handleSaveEnterprise} className="glass-panel rounded-[18px] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold">Enterprise Company Profile</h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Displayed across the header bar, PDF accounting statements, and multi-site rollups
                    </p>
                  </div>
                  {canManageInfra && (
                    <button type="submit" disabled={directoryBusy || enterpriseChanged || !!topologyError} className="glass-btn-primary px-3.5 py-1.5 text-xs font-semibold rounded-[11px] whitespace-nowrap disabled:opacity-50">
                      {savingEnterprise ? 'Saving…' : 'Save Company Profile'}
                    </button>
                  )}
                </div>
                {enterpriseChanged && (
                  <div role="alert" className="text-xs break-words">
                    Company profile changed. Saved values are {orgData.enterprise.name} · {orgData.enterprise.currency} · {orgData.enterprise.timezone}.{' '}
                    <button type="button" disabled={directoryBusy} className="underline"
                      onClick={() => setCompanyDraft(null)}>Discard draft and load saved profile</button>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
                  <div className="sm:col-span-2">
                    <label htmlFor="org-entName" className="block text-slate-600 dark:text-slate-400 mb-1">Company Name</label>
                    <input
                      id="org-entName"
                      type="text"
                      required
                      disabled={!canManageInfra || savingEnterprise}
                      value={company?.name ?? ''}
                      onChange={(e) => updateCompany({ name: e.target.value })}
                      className="glass-input w-full px-2.5 py-1.5 rounded-[11px] disabled:opacity-70"
                    />
                  </div>
                  <div>
                    <label htmlFor="org-entCurrency" className="block text-slate-600 dark:text-slate-400 mb-1">Currency</label>
                    <input
                      id="org-entCurrency"
                      type="text"
                      required
                      maxLength={6}
                      disabled={!canManageInfra || savingEnterprise}
                      value={company?.currency ?? ''}
                      onChange={(e) => updateCompany({ currency: e.target.value.toUpperCase() })}
                      className="glass-input w-full px-2.5 py-1.5 rounded-[11px] font-mono uppercase disabled:opacity-70"
                    />
                  </div>
                  <div>
                    <label htmlFor="org-entTimezone" className="block text-slate-600 dark:text-slate-400 mb-1">Timezone</label>
                    <input
                      id="org-entTimezone"
                      type="text"
                      required
                      disabled={!canManageInfra || savingEnterprise}
                      value={company?.timezone ?? ''}
                      onChange={(e) => updateCompany({ timezone: e.target.value })}
                      className="glass-input w-full px-2.5 py-1.5 rounded-[11px] font-mono disabled:opacity-70"
                    />
                  </div>
                </div>
              </form>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Enterprise Sites */}
                <div className="lg:col-span-6 glass-panel rounded-[18px] overflow-hidden">
                  <div className="px-4 py-3 border-b border-[var(--glass-line)] flex items-center justify-between">
                    <h2 className="text-sm font-semibold">Enterprise Sites ({orgData.sites.length})</h2>
                    {canManageInfra && (
                      <button
                        type="button"
                        ref={addSiteRef} disabled={directoryBusy} onClick={e => startSiteEditor(e.currentTarget)}
                        className="glass-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-[11px]"
                      >
                        <Plus aria-hidden="true" className="w-3 h-3" />
                        <span>Add Site</span>
                      </button>
                    )}
                  </div>
                  <div tabIndex={0} role="region" aria-label="Enterprise sites table" className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                        <tr>
                          <th className="text-left px-4 py-2 font-medium">Code</th>
                          <th className="text-left px-4 py-2 font-medium">Site Name</th>
                          <th className="text-left px-4 py-2 font-medium">Area</th>
                          {canManageInfra && <th className="text-right px-4 py-2 font-medium">Action</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--glass-line)]">
                        {orgData.sites.map((site) => (
                          <tr key={site.id} className="hover:bg-[var(--glass-hover)]">
                            <td className="px-4 py-2.5 font-mono font-semibold">{site.site_code}</td>
                            <td className="px-4 py-2.5 font-medium">{site.name}</td>
                            <td className="px-4 py-2.5 font-mono">{site.home_area_code}</td>
                            {canManageInfra && (
                              <td className="px-4 py-2.5 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  aria-label={`Edit site ${site.name}`} disabled={directoryBusy}
                                  onClick={e => startSiteEditor(e.currentTarget, site)}
                                  className="text-[var(--dashboard-accent)] hover:underline mr-3"
                                >
                                  Edit
                                </button>
                                {orgData.sites.length > 1 && (
                                  <button
                                    type="button"
                                    disabled={directoryBusy || editingSiteId === site.id || !site.removal?.revision || !!topologyError}
                                    aria-haspopup="dialog"
                                    aria-label={`Remove site ${site.name}`}
                                    onClick={() => { setRemoveError(''); setSiteToRemove(site); }}
                                    className="text-red-600 dark:text-red-400 hover:underline disabled:opacity-50"
                                  >
                                    {deletingKey === `site:${site.id}` ? 'Removing…' : 'Remove'}
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Departments & Cost Centers */}
                <div className="lg:col-span-6 glass-panel rounded-[18px] overflow-hidden flex flex-col">
                  <div className="px-4 py-3 border-b border-[var(--glass-line)] flex items-center justify-between">
                    <h2 className="text-sm font-semibold">Departments ({orgData.departments.length})</h2>
                  </div>
                  <div tabIndex={0} role="region" aria-label="Departments table" className="overflow-x-auto flex-1 max-h-64">
                    <table className="w-full text-xs">
                      <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                        <tr>
                          <th className="text-left px-4 py-2 font-medium">Department</th>
                          <th className="text-left px-4 py-2 font-medium">Division</th>
                          <th className="text-left px-4 py-2 font-medium">Cost Center</th>
                          <th className="text-left px-4 py-2 font-medium">Site</th>
                          {canManageInfra && <th className="text-right px-4 py-2 font-medium">Actions</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--glass-line)]">
                        {orgData.departments.length === 0 ? (
                          <tr>
                            <td colSpan={canManageInfra ? 5 : 4} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                              No departments configured yet. Add a department below to begin chargeback grouping.
                            </td>
                          </tr>
                        ) : (
                          orgData.departments.map((d) => (
                            <tr key={d.id} className="hover:bg-[var(--glass-hover)]">
                              <td className="px-4 py-2 font-medium">{d.name}</td>
                              <td className="px-4 py-2 text-slate-600 dark:text-slate-400">{d.division}</td>
                              <td className="px-4 py-2 font-mono">{(d.cost_center_count ?? 0) > 1 ? `${d.cost_center_count} centers` : d.cost_center_code || '—'}</td>
                              <td className="px-4 py-2">{d.site_name || '—'}</td>
                              {canManageInfra && (
                                <td className="px-4 py-2 text-right whitespace-nowrap">
                                  {confirmDeleteDeptId === d.id ? (
                                    <span className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={directoryBusy || (editingDeptId === d.id && deptEditDirty)}
                                        onClick={() => handleDeleteDepartment(d.id, d.name)}
                                        className="px-2 py-0.5 rounded-[9px] bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50"
                                      >
                                        {deletingKey === `dept:${d.id}` ? 'Removing…' : 'Confirm'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteDeptId(null)}
                                        className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                                      >
                                        Cancel
                                      </button>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        title="Edit Department"
                                        aria-label={`Edit department ${d.name}`}
                                        disabled={directoryBusy}
                                        onClick={() => replaceDraft('department edits', deptEditDirty, () => startEditDepartment(d))}
                                        className="glass-btn-secondary p-1 rounded-[8px] text-slate-700 dark:text-slate-200"
                                      >
                                        <Pencil className="w-3 h-3" aria-hidden="true" />
                                      </button>
                                      <button
                                        type="button"
                                        title="Delete Department"
                                        aria-label={`Delete department ${d.name}`}
                                        disabled={directoryBusy || (editingDeptId === d.id && deptEditDirty)}
                                        onClick={() => setConfirmDeleteDeptId(d.id)}
                                        className="glass-btn-secondary p-1 rounded-[8px] text-red-600 dark:text-red-400"
                                      >
                                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                                      </button>
                                    </span>
                                  )}
                                </td>
                              )}
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  {canManageInfra && (
                    <form onSubmit={handleSaveDepartment} className="p-3 border-t border-[var(--glass-line)] glass-subsurface text-xs">
                      {deptChanged && <DirectoryFeedback kind="department" busy={directoryBusy}
                        message={latestDept ? 'Saved values changed. Your draft is still here.' : 'This department was deleted. Copy your changes before canceling.'}
                        reload={latestDept ? () => replaceDraft('department edits', deptEditDirty, () => startEditDepartment(latestDept)) : undefined} />}
                      <fieldset disabled={directoryBusy} className="min-w-0 space-y-2">
                        {editingDeptId && (
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              Editing Department: {deptName}
                            </span>
                            <button
                              type="button"
                              onClick={() => replaceDraft('department edits', deptEditDirty, resetDepartmentForm)}
                              className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                            >
                              Cancel Edit
                            </button>
                          </div>
                        )}
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                          <select
                            aria-label="Department site"
                            value={deptSiteId}
                            onChange={(e) => setDeptSiteId(e.target.value)}
                            className="glass-input px-2 py-1.5 rounded-[11px]"
                          >
                            {orgData.sites.map((s) => (
                              <option key={s.id} value={String(s.id)}>
                                {s.site_code}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            required
                            ref={departmentNameRef} aria-label="Department name"
                            placeholder="Dept Name"
                            value={deptName}
                            onChange={(e) => setDeptName(e.target.value)}
                            className="glass-input px-2 py-1.5 rounded-[11px]"
                          />
                          <input
                            type="text"
                            required
                            aria-label="Division"
                            placeholder="Division"
                            value={deptDivision}
                            onChange={(e) => setDeptDivision(e.target.value)}
                            className="glass-input px-2 py-1.5 rounded-[11px]"
                          />
                          <input
                            type="text"
                            aria-label="Department cost center"
                            disabled={multipleCenters}
                            placeholder={multipleCenters ? 'Multiple centers' : 'Cost Center (CC-10)'}
                            value={multipleCenters ? '' : deptCostCenter}
                            onChange={(e) => setDeptCostCenter(e.target.value.toUpperCase())}
                            className="glass-input px-2 py-1.5 rounded-[11px] font-mono uppercase"
                          />
                          <button type="submit" disabled={deptChanged} className="glass-btn-primary px-3 py-1.5 rounded-[11px] font-semibold disabled:opacity-50">
                            {savingDept ? 'Saving…' : editingDeptId ? 'Save Dept' : 'Add Dept'}
                          </button>
                        </div>
                        {multipleCenters && <p className="text-muted">This department has multiple cost centers. Manage each link under Cost Centers.</p>}
                      </fieldset>
                    </form>
                  )}
                </div>
              </div>

              {/* Standalone Cost Centers Registry */}
              <div className="glass-panel rounded-[18px] overflow-hidden flex flex-col">
                <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold">Cost Centers ({(orgData.costCenters ?? []).length})</h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Link billing cost centers to departments and SMDR project account codes
                    </p>
                  </div>
                </div>
                <div tabIndex={0} role="region" aria-label="Cost centers table" className="overflow-x-auto max-h-60">
                  <table className="w-full text-xs">
                    <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                      <tr>
                        <th className="text-left px-4 py-2 font-medium">Cost Center Code</th>
                        <th className="text-left px-4 py-2 font-medium">Name / Label</th>
                        <th className="text-left px-4 py-2 font-medium">Linked Department</th>
                        {canManageAccountCodes && <th className="text-right px-4 py-2 font-medium">Actions</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--glass-line)]">
                      {(orgData.costCenters ?? []).length === 0 ? (
                        <tr>
                          <td
                            colSpan={canManageAccountCodes ? 4 : 3}
                            className="px-4 py-6 text-center text-slate-500 dark:text-slate-400"
                          >
                            No cost centers configured yet. Create one below or enter a cost center code when adding a department.
                          </td>
                        </tr>
                      ) : (
                        (orgData.costCenters ?? []).map((cc) => (
                          <tr key={cc.id} className="hover:bg-[var(--glass-hover)]">
                            <td className="px-4 py-2 font-mono font-semibold whitespace-nowrap">{cc.code}</td>
                            <td className="px-4 py-2 font-medium">{cc.name}</td>
                            <td className="px-4 py-2 text-slate-600 dark:text-slate-400">{cc.department_name || 'Unlinked'}</td>
                            {canManageAccountCodes && (
                              <td className="px-4 py-2 text-right whitespace-nowrap">
                                {confirmDeleteCcId === cc.id ? (
                                  <span className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={directoryBusy || (editingCostCenterId === cc.id && ccEditDirty)}
                                      onClick={() => handleDeleteCostCenter(cc.id, cc.code)}
                                      className="px-2 py-0.5 rounded-[9px] bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50"
                                    >
                                      {deletingKey === `cc:${cc.id}` ? 'Removing…' : 'Confirm'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteCcId(null)}
                                      className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      title="Edit Cost Center"
                                      aria-label={`Edit cost center ${cc.code}`}
                                      disabled={directoryBusy}
                                      onClick={() => replaceDraft('cost center edits', ccEditDirty, () => startEditCostCenter(cc))}
                                      className="glass-btn-secondary p-1 rounded-[8px] text-slate-700 dark:text-slate-200"
                                    >
                                      <Pencil className="w-3 h-3" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      title="Delete Cost Center"
                                      aria-label={`Delete cost center ${cc.code}`}
                                      disabled={directoryBusy || (editingCostCenterId === cc.id && ccEditDirty)}
                                      onClick={() => setConfirmDeleteCcId(cc.id)}
                                      className="glass-btn-secondary p-1 rounded-[8px] text-red-600 dark:text-red-400"
                                    >
                                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                                    </button>
                                  </span>
                                )}
                              </td>
                            )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {canManageAccountCodes && (
                  <form onSubmit={handleSaveCostCenter} className="p-3 border-t border-[var(--glass-line)] glass-subsurface text-xs">
                    {ccChanged && <DirectoryFeedback kind="cost center" busy={directoryBusy}
                      message={latestCc ? 'Saved values changed. Your draft is still here.' : 'This cost center was deleted. Copy your changes before canceling.'}
                      reload={latestCc ? () => replaceDraft('cost center edits', ccEditDirty, () => startEditCostCenter(latestCc)) : undefined} />}
                    <fieldset disabled={directoryBusy} className="min-w-0 space-y-2">
                      {editingCostCenterId && (
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            Editing Cost Center: {ccForm.code}
                          </span>
                          <button
                            type="button"
                            onClick={() => replaceDraft('cost center edits', ccEditDirty, resetCostCenterForm)}
                            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                          >
                            Cancel Edit
                          </button>
                        </div>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                        <input
                          type="text"
                          required
                          aria-label="Cost center code"
                          placeholder="Code (e.g. CC-100)"
                          value={ccForm.code}
                          onChange={(e) => setCcForm({ ...ccForm, code: e.target.value.toUpperCase() })}
                          className="glass-input sm:col-span-3 px-2.5 py-1.5 rounded-[11px] font-mono uppercase"
                        />
                        <input
                          type="text"
                          required
                          ref={centerNameRef} aria-label="Cost center name"
                          placeholder="Cost Center Name"
                          value={ccForm.name}
                          onChange={(e) => setCcForm({ ...ccForm, name: e.target.value })}
                          className="glass-input sm:col-span-4 px-2.5 py-1.5 rounded-[11px]"
                        />
                        <select
                          aria-label="Linked department"
                          value={ccForm.departmentId}
                          onChange={(e) => setCcForm({ ...ccForm, departmentId: e.target.value })}
                          className="glass-input sm:col-span-3 px-2.5 py-1.5 rounded-[11px]"
                        >
                          <option value="">No Department Link</option>
                          {orgData.departments.map((d) => (
                            <option key={d.id} value={String(d.id)}>
                              {d.name} ({d.division})
                            </option>
                          ))}
                        </select>
                        <button
                          type="submit"
                          disabled={ccChanged}
                          className="glass-btn-primary sm:col-span-2 px-3 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                        >
                          {savingCostCenter ? 'Saving...' : editingCostCenterId ? 'Save Center' : 'Add Center'}
                        </button>
                      </div>
                    </fieldset>
                  </form>
                )}
              </div>
            </div>
          )}

          {orgTab === 'employees' && (
            <div className="glass-panel rounded-[18px] overflow-hidden">
              <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">Employee Directory ({orgData.employees.length})</h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Manage employees and their assigned extensions.
                  </p>
                </div>
                {canManageInfra && (
                  <button
                    type="button"
                    aria-expanded={showBulkImport}
                    onClick={() => setShowBulkImport((v) => !v)}
                    className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px]"
                  >
                    <Upload aria-hidden="true" className="w-3.5 h-3.5" />
                    <span>{showBulkImport ? 'Hide CSV Import' : 'Bulk CSV Import'}</span>
                  </button>
                )}
              </div>

              {showBulkImport && canManageInfra && (
                <form onSubmit={handleBulkImport} className="p-4 border-b border-[var(--glass-line)] glass-subsurface space-y-3 text-xs">
                  <fieldset disabled={directoryBusy} className="space-y-3 min-w-0">
                    <legend className="font-semibold">Import employees from CSV or TSV</legend>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="grid gap-1 min-w-0">
                        Import site
                        <select aria-label="Import site" value={importSiteId ?? ''}
                          onChange={e => {
                            const id = e.target.value;
                            setBulkSite(id);
                            setBulkController(String(pbxData.controllers.find(c => String(c.site_id) === id)?.id ?? ''));
                          }}
                          className="glass-input w-full px-3 py-2">
                          {!importSiteId && <option value="" disabled>Choose a site</option>}
                          {orgData.sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
                        </select>
                      </label>
                      <label className="grid gap-1 min-w-0">
                        PBX for extensions
                        <select aria-label="Import PBX" value={importPbxId ?? (bulkController ? 'missing' : '')}
                          disabled={!importSiteId || (!siteControllers.length && !bulkController)}
                          onChange={e => setBulkController(e.target.value)} className="glass-input w-full px-3 py-2">
                          {!!bulkController && !importPbxId && <option disabled value="missing">Choose a controller</option>}
                          <option value="">No controller selected</option>
                          {siteControllers.map(pbx => <option key={pbx.id} value={pbx.id}>{pbx.name}</option>)}
                        </select>
                      </label>
                    </div>
                    {importStale && <p role="alert" className="text-xs">
                      The import destination is unavailable. Choose a site and review the controller before importing.
                    </p>}
                    <label className="grid gap-1">
                      Paste employee rows
                      <textarea rows={5} required value={bulkRowsText} aria-describedby="import-format"
                        onChange={e => { setBulkRowsText(e.target.value); setImportError(''); setImportResult(null); }}
                        placeholder={'employeeCode,fullName,email,department,extension\nEMP-101,"Santos, Maria",maria@example.com,Finance,2045'}
                        className="glass-input w-full px-3 py-2 font-mono rounded-[11px]" />
                    </label>
                    <p id="import-format" className="text-slate-600 dark:text-slate-400">
                      Use employeeCode, fullName, email, department, extension. The header is optional.
                      New departments are created at the selected site. Rows with occupied extensions are skipped.
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="tabular-nums">{bulkRowsText.length.toLocaleString()} / 200,000 characters</span>
                      {bulkRowsText && (
                        <button type="button" className="glass-btn-secondary px-3 py-2"
                          onClick={() => replaceDraft('pasted rows', true, () => {
                            setBulkRowsText(''); setImportError(''); setImportResult(null);
                          })}>Clear rows</button>
                      )}
                      <button type="submit" disabled={importStale || !!topologyError || !bulkRowsText.trim() || bulkRowsText.length > 200000}
                        className="glass-btn-primary px-4 py-2 rounded-[11px] font-semibold disabled:opacity-50">
                        {importing ? 'Importing…' : 'Import Employee Rows'}
                      </button>
                    </div>
                  </fieldset>
                  {importError && <p role="alert" className="text-red-700 dark:text-red-300">{importError}</p>}
                  {importResult && (
                    <div role="status" className="glass-notice rounded-xl p-3 space-y-1">
                      <p className="font-semibold">{importResult.imported} imported, {importResult.skipped} skipped.</p>
                      {importResult.skipped > 0 && <>
                        <p>Only skipped rows remain above. Correct them and import again. Line numbers refer to the original paste.</p>
                        <ul className="list-disc pl-4 max-h-40 overflow-auto break-words">
                          {importResult.errors.map(error => <li key={error}>{error}</li>)}
                        </ul>
                        {importResult.skipped > importResult.errors.length && <p>Showing the first {importResult.errors.length} errors.</p>}
                      </>}
                    </div>
                  )}
                </form>
              )}

              <DirectorySearch label="Search employees" placeholder="Find a name, code or extension"
                value={employeeQuery} onChange={setEmployeeQuery} count={employees.length} total={orgData.employees.length} />
              <div tabIndex={0} role="region" aria-label="Employee directory table" className="@container overflow-auto max-h-[480px]">
                <table aria-label="Employee directory" className="w-full text-xs @max-[920px]:block [overflow-wrap:anywhere]">
                  <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b sticky top-0 @max-[920px]:sr-only">
                    <tr>
                      <th scope="col" className="text-left px-4 py-2 font-medium">Code</th>
                      <th scope="col" className="text-left px-4 py-2 font-medium">Full Name</th>
                      <th scope="col" className="text-left px-4 py-2 font-medium">Extension</th>
                      <th scope="col" className="text-left px-4 py-2 font-medium">Email</th>
                      <th scope="col" className="text-left px-4 py-2 font-medium">Department</th>
                      <th scope="col" className="text-left px-4 py-2 font-medium">Site</th>
                      {canManageInfra && <th scope="col" className="text-right px-4 py-2 font-medium">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--glass-line)] @max-[920px]:block">
                    {employees.length === 0 ? (
                      <tr>
                        <td
                          colSpan={canManageInfra ? 7 : 6}
                          className="px-4 py-8 text-center text-slate-500 dark:text-slate-400"
                        >
                          {orgData.employees.length ? 'No employees match your search.' : 'No employees configured yet.'}
                        </td>
                      </tr>
                    ) : (
                      employees.map((e) => (
                        <tr key={e.id} className="hover:bg-[var(--glass-hover)] @max-[920px]:grid @max-[920px]:grid-cols-2 @max-[920px]:gap-3 @max-[920px]:p-4 @max-[920px]:[&>td]:p-0">
                          <td className="px-4 py-2 font-mono font-semibold">
                            <span aria-hidden="true" className="hidden @max-[920px]:block app-muted font-sans font-normal text-[11px]">Code</span>{e.employee_code}</td>
                          <td className="px-4 py-2 font-medium">
                            <span aria-hidden="true" className="hidden @max-[920px]:block app-muted font-sans font-normal text-[11px]">Full name</span>
                            {canManageInfra ? (
                              <button type="button" disabled={directoryBusy} onClick={() => startEditEmployee(e)} className="text-left hover:underline"
                                aria-label={`Edit ${e.full_name} (${e.employee_code})`}>
                                {e.full_name} <Pencil aria-hidden="true" className="inline size-3 opacity-60 @min-[920px]:hidden" />
                              </button>
                            ) : e.full_name}
                          </td>
                          <td className="px-4 py-2 font-mono">
                            <span aria-hidden="true" className="hidden @max-[920px]:block app-muted font-sans font-normal text-[11px]">Extension</span>
                            {e.active_extension ? (
                              <span className="font-semibold text-slate-900 dark:text-slate-100">{holders.get(e.id)?.join(', ') || e.active_extension}</span>
                            ) : (
                              <span className="font-sans text-slate-500 dark:text-slate-400">Unassigned</span>
                            )}
                          </td>
                          <td className="px-4 py-2 text-slate-600 dark:text-slate-400">
                            <span aria-hidden="true" className="hidden @max-[920px]:block app-muted font-sans font-normal text-[11px]">Email</span>{e.email || '—'}</td>
                          <td className="px-4 py-2">
                            <span aria-hidden="true" className="hidden @max-[920px]:block app-muted font-sans font-normal text-[11px]">Department</span>{e.department_name || '—'}</td>
                          <td className="px-4 py-2">
                            <span aria-hidden="true" className="hidden @max-[920px]:block app-muted font-sans font-normal text-[11px]">Site</span>{e.site_name || '—'}{e.site_name && e.site_id === null && ' (department)'}</td>
                          {canManageInfra && (
                            <td className="px-4 py-2 text-right @max-[920px]:col-span-2">
                              {confirmDeleteEmployeeId === e.id ? (
                                <span className="inline-flex flex-wrap items-center gap-1.5">
                                  <span>Delete {e.employee_code} and their assignments?</span>
                                  <button
                                    type="button"
                                    disabled={directoryBusy}
                                    onClick={() => handleDeleteEmployee(e)}
                                    className="px-2 py-0.5 rounded-[9px] bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50"
                                  >
                                    {deletingKey === `emp:${e.id}` ? 'Removing…' : 'Confirm'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteEmployeeId(null)}
                                    className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    title="Edit Employee"
                                    aria-label={`Edit employee ${e.full_name} (${e.employee_code})`}
                                    disabled={directoryBusy} onClick={() => startEditEmployee(e)}
                                    className="hidden @min-[920px]:inline-flex glass-btn-secondary p-1 rounded-[8px] text-slate-700 dark:text-slate-200"
                                  >
                                    <Pencil className="w-3 h-3" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    title="Delete Employee"
                                    aria-label={`Delete employee ${e.full_name} (${e.employee_code})`}
                                    disabled={directoryBusy} onClick={() => setConfirmDeleteEmployeeId(e.id)}
                                    className="glass-btn-secondary p-1 @max-[920px]:px-3 @max-[920px]:py-2 rounded-[8px] text-red-600 dark:text-red-400"
                                  >
                                    <Trash2 className="inline w-3 h-3" aria-hidden="true" />
                                    <span className="@min-[920px]:hidden"> Delete</span>
                                  </button>
                                </span>
                              )}
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {canManageInfra && (
                <form
                  onSubmit={handleSaveEmployee}
                  onChange={() => setEmployeeError('')}
                  className="p-4 border-t border-[var(--glass-line)] glass-subsurface space-y-2 text-xs"
                >
                  <DirectoryFeedback kind="employee" busy={directoryBusy}
                    message={employeeChanged ? latestEmployee
                      ? `Employee or assignments changed. Saved profile · ${latestEmployee.full_name} (${latestEmployee.employee_code}) · ${latestEmployee.email || 'No email'} · ${latestEmployee.department_name || 'No department'} · ${latestEmployee.site_name || 'No site'} · ${holders.get(latestEmployee.id)?.join(', ') || 'Unassigned'}. Your draft is preserved.`
                      : 'This employee was removed. Your draft is preserved. Cancel the edit to start again.'
                      : employeeError}
                    reload={employeeChanged && latestEmployee ? () => startEditEmployee(latestEmployee) : undefined} />
                  <fieldset disabled={directoryBusy} className="min-w-0 space-y-2" aria-label="Employee details">
                    {(editingEmployeeId || employeeDirty) && (
                      <div className="flex flex-wrap items-center justify-between gap-2 [overflow-wrap:anywhere]">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {editingEmployeeId ? `Editing Employee: ${empName || empCode}` : 'New employee'}
                        </span>
                        <button
                          type="button"
                          onClick={() => replaceDraft('employee edits', employeeDirty, resetEmployeeForm)}
                          className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                        >
                          Cancel Edit
                        </button>
                      </div>
                    )}
                    {multipleExtensions && <p>Manage this employee’s multiple assignments in Extensions &amp; History.</p>}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                      <input
                        type="text"
                        required
                        ref={employeeCodeRef}
                        aria-label="Employee code"
                        placeholder="Emp Code (EMP-01)"
                        value={empCode}
                        onChange={(e) => setEmpCode(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono"
                      />
                      <input
                        type="text"
                        required
                        aria-label="Employee full name"
                        placeholder="Full Name"
                        value={empName}
                        onChange={(e) => setEmpName(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      />
                      <input
                        type="email"
                        aria-label="Employee email"
                        placeholder="Email (optional)"
                        value={empEmail}
                        onChange={(e) => setEmpEmail(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      />
                      <select
                        aria-label="Employee Department"
                        value={empDeptId}
                        onChange={(e) => setEmpDeptId(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      >
                        <option value="">No Department</option>
                        {orgData.departments.map((d) => (
                          <option key={d.id} value={String(d.id)}>
                            {d.name}{d.site_name ? ` · ${d.site_name}` : ''}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Employee Site"
                        value={empSiteId}
                        onChange={(e) => setEmpSiteId(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      >
                        {originalEmployee && originalEmployee.site_id === null &&
                          <option value="">Use department site when available</option>}
                        {orgData.sites.map((s) => (
                          <option key={s.id} value={String(s.id)}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Employee PBX Controller"
                        disabled={multipleExtensions}
                        value={empPbxId}
                        onChange={(e) => setEmpPbxId(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      >
                        {pbxData.controllers.map((c) => (
                          <option key={c.id} value={String(c.id)}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        aria-label="Employee extension"
                        aria-invalid={!!occupiedDesk}
                        aria-describedby={occupiedDesk ? 'employee-desk-conflict' : undefined}
                        disabled={multipleExtensions}
                        placeholder="Ext # (e.g. 3400)"
                        value={empExtension}
                        onChange={(e) => setEmpExtension(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono"
                      />
                      <button
                        type="submit"
                        disabled={directoryBusy || employeeChanged || !!occupiedDesk}
                        className="glass-btn-primary inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-[11px] font-semibold whitespace-nowrap disabled:opacity-60"
                      >
                        {!editingEmployeeId && <Plus aria-hidden="true" className="w-3.5 h-3.5" />}
                        <span>{savingEmployee ? 'Saving...' : editingEmployeeId ? 'Save Employee' : 'Add Employee'}</span>
                      </button>
                    </div>
                    {occupiedDesk && (
                      <p id="employee-desk-conflict" role="alert" className="text-red-700 dark:text-red-300 [overflow-wrap:anywhere]">
                        Extension {occupiedDesk.extension_number} belongs to {occupiedDesk.assigned_employee}. Choose another number or use Extensions &amp; History to change the holder.
                      </p>
                    )}
                  </fieldset>
                </form>
              )}
            </div>
          )}

          {orgTab === 'extensions' && (
            <div className="glass-panel rounded-[18px] overflow-hidden">
              <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Directory Extensions &amp; Assignment History</h2>
                <span className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                  {orgData.extensions.length} extensions · As of {orgData.asOf} ({orgData.assignmentTimeZone})
                </span>
              </div>
              <DirectorySearch label="Search extensions" placeholder="Number, label, holder, PBX or site"
                value={extensionQuery} onChange={setExtensionQuery} count={extensions.length} total={orgData.extensions.length} />
              <div className="@container overflow-auto max-h-[480px]">
                <table aria-label="Extension directory" className="w-full text-xs @max-[920px]:block [overflow-wrap:anywhere]">
                  <thead className="glass-subsurface app-muted border-b sticky top-0 @max-[920px]:sr-only">
                    <tr>
                      {['Extension', 'PBX controller', 'Current holder', 'Other assignments'].map(title =>
                        <th key={title} scope="col" className="text-left px-4 py-2 font-medium">{title}</th>)}
                      {canManageInfra && <th scope="col" className="text-right px-4 py-2 font-medium">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--glass-line)] @max-[920px]:block">
                    {!extensions.length ? (
                      <tr>
                        <td colSpan={canManageInfra ? 5 : 4} className="px-4 py-8 text-center app-muted">
                          {orgData.extensions.length ? 'No extensions match your search.' : 'No extensions configured yet.'}
                        </td>
                      </tr>
                    ) : extensions.map(ext => (
                      <tr key={ext.id} className="hover:bg-[var(--glass-hover)] @max-[920px]:grid @max-[920px]:grid-cols-2 @max-[920px]:p-4 @max-[920px]:gap-3 @max-[920px]:[&>td]:p-0">
                        <td className="px-4 py-3">
                          <div className="font-mono font-semibold">
                            {canManageInfra ? (
                              <button type="button" className="underline underline-offset-2" disabled={directoryBusy}
                                onClick={() => startEditExtension(ext)} aria-label={`Edit extension ${ext.extension_number} on ${ext.pbx_name}`}>
                                {ext.extension_number}
                              </button>
                            ) : ext.extension_number}
                          </div>
                          {ext.label && ext.label !== ext.extension_number && ext.label !== ext.assigned_employee && <div>{ext.label}</div>}
                          <div className="app-muted capitalize">{ext.extension_type || 'station'}</div>
                        </td>
                        <td className="px-4 py-3">{ext.pbx_name}<div className="app-muted">{ext.site_name}</div></td>
                        <td className="px-4 py-3">
                          <span aria-hidden="true" className="hidden @max-[920px]:block app-muted text-[11px]">Current holder</span>
                          <strong>{ext.assigned_employee || 'Unassigned'}</strong>
                          {ext.effective_from && <div className="app-muted tabular-nums">From {ext.effective_from}</div>}
                          {ext.effective_to && <div className="app-muted tabular-nums">Through {ext.effective_to}</div>}
                        </td>
                        <td className="px-4 py-3">
                          {canReadHistory ? (
                            <>
                              {ext.next_employee && <div className="mb-1">
                                <strong>Next · {ext.next_employee}</strong>
                                <div className="app-muted tabular-nums">From {ext.next_effective_from}</div>
                              </div>}
                              {ext.previous_employee && <div className="app-muted">Previous · {ext.previous_employee}</div>}
                              {ext.assigned_employee || ext.next_employee || ext.previous_employee ? (
                                <button type="button" className="py-1 font-semibold underline underline-offset-2 text-[var(--dashboard-accent)]"
                                  aria-label={`View history for ${ext.extension_number} on ${ext.pbx_name}`} onClick={() => setHistoryExt(ext)}>
                                  View history
                                </button>
                              ) : <span className="app-muted">No assignments</span>}
                            </>
                          ) : <span className="app-muted">History restricted</span>}
                        </td>
                        {canManageInfra && (
                          <td className="px-4 py-3 text-right @max-[920px]:col-span-2">
                            <div className="flex items-center flex-wrap gap-2 justify-end">
                              {confirmDeleteExtId === ext.id ? (
                                <>
                                  <span>Delete {ext.extension_number} and its history?</span>
                                  <button type="button" disabled={directoryBusy} onClick={() => handleDeleteExtension(ext)}
                                    className="px-3 py-2 rounded-[9px] bg-red-700 text-white font-semibold disabled:opacity-50">{deletingKey === `ext:${ext.id}` ? 'Removing…' : 'Confirm'}</button>
                                  <button type="button" onClick={() => setConfirmDeleteExtId(null)} className="glass-btn-secondary px-3 py-2">Cancel</button>
                                </>
                              ) : (
                                <>
                                  <button type="button" disabled={directoryBusy} onClick={() => startEditExtension(ext)}
                                    aria-label={`${ext.assigned_employee ? 'Edit / reassign' : 'Edit / assign'} extension ${ext.extension_number} on ${ext.pbx_name}`}
                                    className="glass-btn-secondary inline-flex items-center gap-1 px-3 py-2">
                                    <Pencil aria-hidden="true" className="size-3" />{ext.assigned_employee ? 'Edit / reassign' : 'Edit / assign'}
                                  </button>
                                  <button type="button" disabled={directoryBusy} aria-label={`Delete extension ${ext.extension_number} on ${ext.pbx_name}`}
                                    onClick={() => setConfirmDeleteExtId(ext.id)} className="glass-btn-secondary p-2 text-red-700 dark:text-red-400">
                                    <Trash2 aria-hidden="true" className="size-4" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {canReadHistory && historyExt && (
                <ExtensionHistory id={historyExt.id} number={historyExt.extension_number} controller={historyExt.pbx_name}
                  onClose={() => setHistoryExt(null)} />
              )}
              {canManageInfra && (
                <form
                  onSubmit={handleSaveExtension}
                  onChange={() => setExtensionError('')}
                  className="p-4 border-t border-[var(--glass-line)] glass-subsurface space-y-2 text-xs"
                >
                  {(editingExtId || extensionDirty) && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {editingExtId ? `Editing Extension: ${newExtNumber}` : 'New extension'}
                      </span>
                      <button
                        type="button"
                        disabled={directoryBusy}
                        onClick={() => replaceDraft('extension edits', extensionDirty, resetExtensionForm)}
                        className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                      >
                        Cancel Edit
                      </button>
                    </div>
                  )}
                  <DirectoryFeedback kind="extension" busy={directoryBusy}
                    message={extensionChanged ? latestExtension
                      ? `Extension or assignments changed. Saved extension · ${latestExtension.extension_number} on ${latestExtension.pbx_name} · ${latestExtension.label || 'No label'} · ${latestExtension.assigned_employee || 'Unassigned'}${latestExtension.next_employee ? ' · Next ' + latestExtension.next_employee + ' from ' + latestExtension.next_effective_from : ''}. Your draft is preserved.`
                      : 'This extension was removed. Your draft is preserved. Cancel the edit to start again.'
                      : extensionError}
                    reload={extensionChanged && latestExtension ? () => startEditExtension(latestExtension) : undefined} />
                  {!extensionChanged && originalExtension?.next_effective_from && (
                    <p className="glass-notice rounded-xl p-3">
                      {originalExtension.next_employee} is scheduled from {originalExtension.next_effective_from}.
                      An earlier assignment will end before this handoff.
                    </p>
                  )}
                  <fieldset disabled={directoryBusy} className="grid min-w-0 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-end [&_select]:min-w-0 [&_input]:min-w-0">
                    <label className="grid min-w-0 gap-1">Extension PBX Controller
                      <select
                        aria-label="Extension PBX Controller"
                        value={newExtPbxId}
                        onChange={(e) => setNewExtPbxId(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      >
                        {pbxData.controllers.map((c) => (
                          <option key={c.id} value={String(c.id)}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid min-w-0 gap-1">Extension number
                      <input
                        type="text"
                        required
                        ref={extensionNumberRef}
                        aria-label="Extension number"
                        placeholder="Extension # (e.g. 3400)"
                        value={newExtNumber}
                        onChange={(e) => setNewExtNumber(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono"
                      />
                    </label>
                    <label className="grid min-w-0 gap-1">Extension label
                      <input
                        type="text"
                        aria-label="Extension label"
                        placeholder="Label (e.g. Receptionist)"
                        value={newExtLabel}
                        onChange={(e) => setNewExtLabel(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      />
                    </label>
                    <label className="grid min-w-0 gap-1">Extension Type
                      <select
                        aria-label="Extension Type"
                        value={newExtType}
                        onChange={(e) => setNewExtType(e.target.value as typeof newExtType)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      >
                        <option value="station">Station</option>
                        <option value="hunt">Hunt Group</option>
                        <option value="conference">Conference</option>
                        <option value="hotdesk">Hot Desk</option>
                        <option value="fax">Fax / Analog</option>
                      </select>
                    </label>
                    <label className="grid min-w-0 gap-1">Assigned Employee
                      <select
                        aria-label="Assigned Employee"
                        value={extEmployeeId}
                        onChange={e => {
                          const employee = e.target.value;
                          const original = originalExtension;
                          setExtEmployeeId(employee);
                          setExtEffectiveFrom(original?.assigned_employee_id === Number(employee) ? original.effective_from ?? '' : '');
                          if (original?.assigned_employee && newExtLabel === original.assigned_employee) setNewExtLabel('');
                        }}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      >
                        <option value="">Unassigned</option>
                        {orgData.employees.map((emp) => (
                          <option key={emp.id} value={String(emp.id)}>
                            {formatEmployeeExtension(emp.full_name, emp.active_extension)} · {emp.employee_code}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid min-w-0 gap-1">Assignment Effective From
                      <input
                        type="date"
                        aria-label="Assignment Effective From"
                        title="Assignment Effective From (optional)"
                        value={extEffectiveFrom}
                        disabled={!extEmployeeId}
                        onChange={(e) => setExtEffectiveFrom(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono disabled:opacity-50"
                      />
                    </label>
                  </fieldset>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="app-muted flex-1 min-w-[12rem]">
                      {editingExtId && originalExtension?.assigned_employee_id && !extEmployeeId
                        ? 'Saving ends the current assignment today. Scheduled handoffs stay in place.'
                        : 'With no date, a first assignment starts on the earliest open call date or today, whichever comes first. Reassignments start today.'}
                    </p>
                    <button
                      type="submit"
                      disabled={directoryBusy || extensionChanged}
                      className="glass-btn-primary px-3 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                    >
                      {savingExt ? 'Saving...' : editingExtId ? 'Save Extension' : 'Add Extension'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {orgTab === 'numbering' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-5 glass-panel rounded-[18px] p-5 space-y-4">
                <div>
                  <h2 className="text-sm font-semibold">Interactive Philippine Dialing Classifier</h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Verify site-specific home area context in user-dialed vs. post-ARS SMDR digit modes
                  </p>
                </div>

                <label className="grid gap-1 text-xs">
                  Dialing profile
                  <select aria-label="Dialing profile" className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                    value={testController?.id ?? ''} onChange={event => {
                      const pbx = pbxData.controllers.find(c => c.id === Number(event.target.value));
                      if (pbx) {
                        setTestPbxId(pbx.id);
                        setTestHomeArea(pbx.home_area_code);
                        setTestDigitMode(pbx.digit_input_mode);
                      }
                    }}>
                    {pbxData.controllers.map(pbx => <option key={pbx.id} value={pbx.id}>{pbx.name} · {pbx.site_name}</option>)}
                  </select>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label htmlFor="org-testHomeArea" className="block text-slate-600 dark:text-slate-400 mb-1">PBX Home Area</label>
                    <select
                      id="org-testHomeArea"
                      value={testHomeArea}
                      onChange={(e) => setTestHomeArea(e.target.value)}
                      className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                    >
                      {orgData.areaCodes.map((a) => (
                        <option key={a.area_code} value={a.area_code}>
                          {a.area_code} — {a.area_name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="org-testDigitMode" className="block text-slate-600 dark:text-slate-400 mb-1">Input Digit Source</label>
                    <select
                      id="org-testDigitMode"
                      value={testDigitMode}
                      onChange={(e) => setTestDigitMode(e.target.value as 'user' | 'smdr')}
                      className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                    >
                      <option value="user">User-dialed {testAccess ? `(prefix ${testAccess})` : '(no prefix)'}</option>
                      <option value="smdr">SMDR trunk digits</option>
                    </select>
                  </div>
                </div>

                <div className="text-xs">
                  <label htmlFor="org-testDialed" className="block text-slate-600 dark:text-slate-400 mb-1">Dialed Number</label>
                  <input
                    id="org-testDialed"
                    type="text"
                    value={dialedNumber}
                    onChange={(e) => setTestDialed(e.target.value)}
                    className="glass-input w-full px-3 py-2 rounded-[11px] font-mono"
                  />
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {[
                      ['Manila', '12345678'],
                      ['Cebu NDD', '0321234567'],
                      ['Mobile', '09989448018'],
                      ['IDD', '0012121234567'],
                    ].map(([label, num]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => setTestDialed(testPrefix + num)}
                        className="glass-btn-secondary px-2 py-1 text-xs rounded-[11px]"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {testError ? (
                  <div role="alert" className="flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
                    {testError}
                    <button type="button" className="glass-btn-secondary px-3 py-1.5"
                      onClick={() => setTestVersion(version => version + 1)}>Retry</button>
                  </div>
                ) : !testResult && dialedNumber.trim() && <p role="status" className="text-xs">Classifying…</p>}
                {testResult && (
                  <div className="border-t border-[var(--glass-line)] pt-3">
                    <div className="text-xs text-slate-600 dark:text-slate-400">Classification Result</div>
                    <div
                      className={`text-xl font-bold font-mono mt-0.5 ${
                        testResult.destinationType === 'INVALID'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-[var(--dashboard-accent)]'
                      }`}
                    >
                      {testResult.destinationType}
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">{testResult.reason}</div>
                    <div className="text-xs text-slate-600 dark:text-slate-400 font-mono mt-1">
                      Normalized: {testResult.normalizedDigits || '—'}
                    </div>
                  </div>
                )}
              </div>

              <div className="lg:col-span-7 glass-panel rounded-[18px] overflow-hidden flex flex-col">
                <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold">Philippine NTC Area Code Directory</h2>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {orgData.areaCodes.length} codes
                    </span>
                  </div>
                  <input
                    type="text"
                    value={areaFilter}
                    onChange={(e) => setAreaFilter(e.target.value)}
                    aria-label="Filter area codes"
                    placeholder="Filter code, province, region..."
                    className="glass-input px-2.5 py-1 text-xs rounded-[11px] w-48 sm:w-56"
                  />
                </div>
                <div tabIndex={0} role="region" aria-label="Philippine area codes" className="max-h-80 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b sticky top-0 z-10">
                      <tr>
                        <th className="text-left px-4 py-2 font-medium">Code</th>
                        <th className="text-left px-4 py-2 font-medium">Area / Coverage</th>
                        <th className="text-left px-4 py-2 font-medium">Region</th>
                        <th className="text-right px-4 py-2 font-medium">Digits</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--glass-line)]">
                      {orgData.areaCodes
                        .filter((a) => {
                          const q = areaFilter.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            a.area_code.toLowerCase().includes(q) ||
                            a.area_name.toLowerCase().includes(q) ||
                            (a.region || '').toLowerCase().includes(q)
                          );
                        })
                        .map((a) => (
                          <tr key={a.id} className="hover:bg-[var(--glass-hover)]">
                            <td className="px-4 py-2 font-mono font-semibold whitespace-nowrap">{a.area_code}</td>
                            <td className="px-4 py-2">{a.area_name}</td>
                            <td className="px-4 py-2 text-slate-600 dark:text-slate-400">{a.region}</td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums">{a.subscriber_length}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
                {canManageInfra && (
                  <form
                    onSubmit={handleAddAreaCode}
                    className="p-3 border-t border-[var(--glass-line)] flex flex-wrap gap-2 text-xs glass-subsurface"
                  >
                    <input
                      type="text"
                      required
                      aria-label="Area code"
                      placeholder="038"
                      value={newAreaCode}
                      onChange={(e) => setNewAreaCode(e.target.value)}
                      className="glass-input w-20 px-2.5 py-1.5 rounded-[11px] font-mono"
                    />
                    <input
                      type="text"
                      required
                      aria-label="Province"
                      placeholder="Bohol"
                      value={newAreaName}
                      onChange={(e) => setNewAreaName(e.target.value)}
                      className="glass-input flex-1 min-w-[140px] px-2.5 py-1.5 rounded-[11px]"
                    />
                    <input
                      type="number"
                      min={5}
                      max={9}
                      aria-label="Local subscriber number length"
                      value={newAreaLen}
                      onChange={(e) => setNewAreaLen(e.target.value)}
                      className="glass-input w-16 px-2.5 py-1.5 rounded-[11px] font-mono"
                    />
                    <button
                      type="submit"
                      disabled={savingAreaCode}
                      className="glass-btn-primary inline-flex items-center gap-1 px-3 py-1.5 rounded-[11px] font-semibold disabled:opacity-50"
                    >
                      <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                      <span>{savingAreaCode ? 'Adding…' : 'Add Area Code'}</span>
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}

          {orgTab === 'trunks' && (
            <fieldset disabled={directoryBusy} aria-label="Trunk and account mappings" aria-busy={directoryBusy}
              className="space-y-5 min-w-0">
              {assigning && <span role="status" className="sr-only">Saving assignment…</span>}
              {/* 1. SIP Trunk Groups & Routing Configuration */}
              <div className="glass-panel rounded-[18px] overflow-hidden">
                <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold">SIP Trunk Groups &amp; Routing Configuration</h2>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {orgData.trunkGroups.length} group{orgData.trunkGroups.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Map inter-PBX links as private and provider trunks as public. Extension calls are free. Calls routed from a private trunk to a public trunk use the outgoing carrier tariff.
                    </p>
                    {routingDirty && canAssignTariffs && <p role="status" className="text-xs text-muted">Save or discard trunk edits before re-rating.</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canAssignTariffs && (
                      <button
                        type="button"
                        disabled={directoryBusy || routingDirty}
                        aria-haspopup="dialog"
                        onClick={() => setConfirmRerate(true)}
                        className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] text-xs font-medium disabled:opacity-60"
                      >
                        <RefreshCw aria-hidden="true" className={`w-3.5 h-3.5 ${reratingCalls ? 'animate-spin' : ''}`} />
                        <span>{reratingCalls ? 'Syncing & Re-rating...' : 'Sync & Re-rate Open Calls'}</span>
                      </button>
                    )}
                    {canManageInfra && (
                      <button
                        type="button"
                        onClick={() => replaceDraft('trunk group edits', groupDraft.dirty, () => {
                          groupDraft.open(null);
                          setShowTrunkGroupForm(!showTrunkGroupForm || !!editingTrunkGroupId);
                        })}
                        className="glass-btn-primary inline-flex items-center gap-1 px-3 py-1.5 rounded-[11px] text-xs font-semibold"
                      >
                        <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                        <span>{showTrunkGroupForm && !editingTrunkGroupId ? 'Close Form' : 'Add Trunk Group'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {canManageInfra && showTrunkGroupForm && (
                  <form
                    onSubmit={handleSaveTrunkGroup}
                    onChange={() => groupDraft.setError('')}
                    className="p-4 border-b border-[var(--glass-line)] glass-subsurface space-y-3 text-xs"
                  >
                    <DirectoryFeedback kind="trunk group" busy={directoryBusy} message={groupDraft.message}
                      reload={groupDraft.changed && groupDraft.latest ? () => replaceDraft('trunk group edits', groupDraft.dirty, () => startEditTrunkGroup(groupDraft.latest!)) : undefined} />
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {editingTrunkGroupId ? 'Edit SIP Trunk Group' : 'New SIP Trunk Group'}
                      </span>
                      <button
                        type="button"
                        onClick={() => replaceDraft('trunk group edits', groupDraft.dirty, resetTrunkGroupForm)}
                        className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                      >
                        Cancel
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                      <div>
                        <label htmlFor="org-tgForm-pbxId" className="block text-slate-600 dark:text-slate-400 mb-1">PBX Controller</label>
                        <select
                          id="org-tgForm-pbxId"
                          required
                          value={tgForm.pbxId}
                          onChange={(e) => setTgForm({ ...tgForm, pbxId: e.target.value })}
                          className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                        >
                          {pbxData.controllers.map((c) => (
                            <option key={c.id} value={String(c.id)}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="org-tgForm-groupCode" className="block text-slate-600 dark:text-slate-400 mb-1">Group Code</label>
                        <input
                          id="org-tgForm-groupCode" ref={groupCodeRef} maxLength={20}
                          type="text"
                          required
                          placeholder="e.g. TG1 or SIP1"
                          value={tgForm.groupCode}
                          onChange={(e) => setTgForm({ ...tgForm, groupCode: e.target.value.toUpperCase() })}
                          className="glass-input w-full px-2.5 py-1.5 rounded-[11px] font-mono uppercase"
                        />
                      </div>
                      <div className="lg:col-span-2">
                        <label htmlFor="org-tgForm-name" className="block text-slate-600 dark:text-slate-400 mb-1">Trunk Group Name</label>
                        <input
                          id="org-tgForm-name" minLength={2} maxLength={100}
                          type="text"
                          required
                          placeholder="e.g. Primary SIP Trunk (Carrier SBC)"
                          value={tgForm.name}
                          onChange={(e) => setTgForm({ ...tgForm, name: e.target.value })}
                          className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                        />
                      </div>
                      <div>
                        <label htmlFor="org-tgForm-trunkType" className="block text-slate-600 dark:text-slate-400 mb-1">Trunk Classification</label>
                        <select
                          id="org-tgForm-trunkType"
                          value={tgForm.trunkType}
                          onChange={(e) => {
                            const nextType = e.target.value as 'public' | 'private';
                            setTgForm({
                              ...tgForm,
                              trunkType: nextType,
                              tariffPlanId: nextType === 'private' ? '' : tgForm.tariffPlanId,
                            });
                          }}
                          className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                        >
                          <option value="public">Public PSTN / SIP Carrier</option>
                          <option value="private">Private Inter-PBX Tie Trunk</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                      <div>
                        <label htmlFor="org-tgForm-transport" className="block text-slate-600 dark:text-slate-400 mb-1">Signaling / Transport</label>
                        <select
                          id="org-tgForm-transport"
                          value={tgForm.transport}
                          onChange={(e) =>
                            setTgForm({ ...tgForm, transport: e.target.value as 'UDP' | 'TCP' | 'TLS' | 'PRI' })
                          }
                          className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                        >
                          <option value="UDP">SIP / UDP</option>
                          <option value="TCP">SIP / TCP</option>
                          <option value="TLS">SIP / TLS (Encrypted)</option>
                          <option value="PRI">ISDN PRI / E1</option>
                        </select>
                      </div>
                      <div className="lg:col-span-2">
                        <label htmlFor="org-tgForm-sipHost" className="block text-slate-600 dark:text-slate-400 mb-1">SIP Proxy / SBC Endpoint</label>
                        <input
                          id="org-tgForm-sipHost" maxLength={120}
                          type="text"
                          placeholder="e.g. 10.20.1.10:5060 or sbc.carrier.ph"
                          value={tgForm.sipHost}
                          onChange={(e) => setTgForm({ ...tgForm, sipHost: e.target.value })}
                          className="glass-input w-full px-2.5 py-1.5 rounded-[11px] font-mono"
                        />
                      </div>
                      <div>
                        <label htmlFor="org-tgForm-pilotDid" className="block text-slate-600 dark:text-slate-400 mb-1">Pilot / Main DID</label>
                        <input
                          id="org-tgForm-pilotDid" maxLength={40}
                          type="text"
                          placeholder="e.g. 0288102000"
                          value={tgForm.pilotDid}
                          onChange={(e) => setTgForm({ ...tgForm, pilotDid: e.target.value })}
                          className="glass-input w-full px-2.5 py-1.5 rounded-[11px] font-mono"
                        />
                      </div>
                      <div>
                        <label htmlFor="org-tgForm-channelCount" className="block text-slate-600 dark:text-slate-400 mb-1">SIP Channels</label>
                        <input
                          id="org-tgForm-channelCount"
                          type="number"
                          min={0}
                          max={5000}
                          value={tgForm.channelCount}
                          onChange={(e) => setTgForm({ ...tgForm, channelCount: e.target.value })}
                          className="glass-input w-full px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="org-tariffPlanId" className="block text-slate-600 dark:text-slate-400 mb-1">Tariff Plan</label>
                        <select
                          id="org-tariffPlanId"
                          disabled={tgForm.trunkType === 'private'}
                          value={tgForm.trunkType === 'private' ? '' : tgForm.tariffPlanId}
                          onChange={(e) => setTgForm({ ...tgForm, tariffPlanId: e.target.value })}
                          className="glass-input w-full px-2.5 py-1.5 rounded-[11px] disabled:opacity-60"
                        >
                          <option value="">
                            {tgForm.trunkType === 'private' ? 'Zero-Rated Tie Trunk' : 'Inherit Controller Plan'}
                          </option>
                          {tariffPlans.map((tp) => (
                            <option key={tp.id} value={String(tp.id)}>
                              {tp.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-end gap-3">
                      <div className="flex-1 min-w-[220px]">
                        <label htmlFor="org-tgForm-notes" className="block text-slate-600 dark:text-slate-400 mb-1">Route / ARS Notes (Optional)</label>
                        <input
                          id="org-tgForm-notes" maxLength={240}
                          type="text"
                          placeholder="e.g. ARS Route 1 — Outbound NDD/IDD via Carrier SBC"
                          value={tgForm.notes}
                          onChange={(e) => setTgForm({ ...tgForm, notes: e.target.value })}
                          className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={savingTrunkGroup || groupDraft.changed}
                        className="glass-btn-primary px-4 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                      >
                        {savingTrunkGroup
                          ? 'Saving...'
                          : editingTrunkGroupId
                          ? 'Update Trunk Group'
                          : 'Create Trunk Group'}
                      </button>
                    </div>
                  </form>
                )}

                <div tabIndex={0} role="region" aria-label="SIP trunk groups table" className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                      <tr>
                        <th className="text-left px-3.5 py-2 font-medium">Code</th>
                        <th className="text-left px-3.5 py-2 font-medium">Trunk Group</th>
                        <th className="text-left px-3.5 py-2 font-medium">Controller</th>
                        <th className="text-left px-3.5 py-2 font-medium">SIP Endpoint &amp; Capacity</th>
                        <th className="text-left px-3.5 py-2 font-medium">Type</th>
                        <th className="text-right px-3.5 py-2 font-medium">Mapped IDs</th>
                        <th className="text-left px-3.5 py-2 font-medium">Tariff Plan</th>
                        {canManageInfra && <th className="text-right px-3.5 py-2 font-medium">Actions</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--glass-line)]">
                      {orgData.trunkGroups.length === 0 ? (
                        <tr>
                          <td colSpan={canManageInfra ? 8 : 7} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                            No SIP trunk groups configured yet.
                          </td>
                        </tr>
                      ) : (
                        orgData.trunkGroups.map((tg) => (
                          <tr key={tg.id} className="hover:bg-[var(--glass-hover)]">
                            <td className="px-3.5 py-2.5 font-mono font-semibold whitespace-nowrap">{tg.group_code}</td>
                            <td className="px-3.5 py-2.5">
                              <div className="font-medium text-slate-900 dark:text-slate-100">{tg.name}</div>
                              {tg.notes && (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[240px]">
                                  {tg.notes}
                                </div>
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {tg.pbx_name}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-[11px]">
                              <div className="text-slate-800 dark:text-slate-200">
                                {tg.transport || 'UDP'} · {tg.sip_host || 'No SBC host set'}
                              </div>
                              <div className="text-slate-500 dark:text-slate-400 tabular-nums">
                                {tg.channel_count ?? 30} ch{tg.pilot_did ? ` · DID ${tg.pilot_did}` : ''}
                              </div>
                            </td>
                            <td className="px-3.5 py-2.5 whitespace-nowrap">
                              <span
                                className={
                                  tg.trunk_type === 'private'
                                    ? 'text-slate-600 dark:text-slate-300 font-medium'
                                    : 'text-[var(--dashboard-accent)] font-medium'
                                }
                              >
                                {tg.trunk_type === 'private' ? 'Private Tie' : 'Public SIP'}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono tabular-nums">
                              {tg.trunk_count ?? 0}
                            </td>
                            <td className="px-3.5 py-2.5">
                              {tg.trunk_type === 'private' ? (
                                <span className="text-slate-500 dark:text-slate-400">Zero-Rated Tie Trunk</span>
                              ) : canAssignTariffs ? (
                                <select
                                  disabled={editingTrunkGroupId === tg.id}
                                  aria-label={`Tariff plan for trunk group ${tg.group_code}`}
                                  value={tg.tariff_plan_id ?? ''}
                                  onChange={(e) =>
                                    handleAssignTrunkPlan(tg, e.target.value ? Number(e.target.value) : null)
                                  }
                                  className="glass-input w-full max-w-[200px] px-2 py-1 rounded-[11px]"
                                >
                                  <option value="">Inherit Controller Plan</option>
                                  {tariffPlans.map((tp) => (
                                    <option key={tp.id} value={tp.id}>
                                      {tp.name}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <span>{tg.tariff_plan_name || 'Inherit Controller Plan'}</span>
                              )}
                            </td>
                            {canManageInfra && (
                              <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                                {confirmDeleteTgId === tg.id ? (
                                  <span className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={editingTrunkGroupId === tg.id && groupDraft.dirty}
                                      onClick={() => handleDeleteTrunkGroup(tg)}
                                      className="px-2 py-0.5 rounded-[9px] bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50"
                                    >
                                      {deletingKey === `tg:${tg.id}` ? 'Removing…' : 'Confirm'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteTgId(null)}
                                      className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      title="Edit SIP Trunk Group"
                                      aria-label={`Edit trunk group ${tg.group_code}`}
                                      onClick={() => replaceDraft('trunk group edits', groupDraft.dirty, () => startEditTrunkGroup(tg))}
                                      className="glass-btn-secondary p-1.5 rounded-[9px] text-slate-700 dark:text-slate-200"
                                    >
                                      <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      title="Delete Trunk Group"
                                      aria-label={`Delete trunk group ${tg.group_code}`}
                                      disabled={editingTrunkGroupId === tg.id && groupDraft.dirty}
                                      onClick={() => setConfirmDeleteTgId(tg.id)}
                                      className="glass-btn-secondary p-1.5 rounded-[9px] text-red-600 dark:text-red-400"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                    </button>
                                  </span>
                                )}
                              </td>
                            )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* 2. Configured Trunks / SMDR Trunk Identifier Mapping */}
                <div className="lg:col-span-7 glass-panel rounded-[18px] overflow-hidden flex flex-col">
                  <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold">Configured Trunks &amp; SMDR Identifier Mapping</h2>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        Maps MiVoice Business SMDR trunk identifiers (e.g. <span className="font-mono">T001</span>,{' '}
                        <span className="font-mono">X010</span>) to their SIP trunk group
                      </p>
                    </div>
                    <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {(orgData.trunks ?? []).length} trunk{(orgData.trunks ?? []).length === 1 ? '' : 's'}
                    </span>
                  </div>

                  {(orgData.unmappedTrunks ?? []).length > 0 && (
                    <div className="px-4 py-2.5 border-b border-[var(--glass-line)] bg-amber-500/10 text-xs flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
                        <AlertTriangle aria-hidden="true" className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Unmapped SMDR trunk identifier{(orgData.unmappedTrunks ?? []).length === 1 ? '' : 's'} detected in calls:
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(orgData.unmappedTrunks ?? []).map((u) => (
                          <button
                            key={`${u.pbx_id}:${u.trunk_identifier}`}
                            type="button"
                            disabled={!canManageInfra}
                            onClick={() => replaceDraft('trunk edits', trunkDraft.dirty, () => prefillUnmappedTrunk(u))}
                            className="glass-btn-secondary min-h-6 px-2 py-0.5 rounded-[9px] font-mono text-[11px] text-amber-800 dark:text-amber-200 disabled:opacity-70"
                            title={`Map ${u.trunk_identifier} (${u.call_count} call(s) on ${u.pbx_name})`}
                          >
                            + Map {u.trunk_identifier} · {u.pbx_name} ({u.call_count})
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div tabIndex={0} role="region" aria-label="Configured trunks table" className="overflow-x-auto flex-1">
                    <table className="w-full text-xs">
                      <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                        <tr>
                          <th className="text-left px-3.5 py-2 font-medium">SMDR Trunk ID</th>
                          <th className="text-left px-3.5 py-2 font-medium">Controller</th>
                          <th className="text-left px-3.5 py-2 font-medium">Assigned Trunk Group</th>
                          <th className="text-left px-3.5 py-2 font-medium">Description</th>
                          {canManageInfra && <th className="text-right px-3.5 py-2 font-medium">Actions</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--glass-line)]">
                        {(orgData.trunks ?? []).length === 0 ? (
                          <tr>
                            <td colSpan={canManageInfra ? 5 : 4} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                              No SMDR trunk identifiers mapped yet.
                            </td>
                          </tr>
                        ) : (
                          (orgData.trunks ?? []).map((t) => (
                            <tr key={t.id} className="hover:bg-[var(--glass-hover)]">
                              <td className="px-3.5 py-2.5 font-mono font-semibold whitespace-nowrap">
                                {t.trunk_identifier}
                              </td>
                              <td className="px-3.5 py-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                {t.pbx_name}
                              </td>
                              <td className="px-3.5 py-2.5">
                                {canManageInfra ? (
                                  <select
                                    disabled={editingTrunkId === t.id}
                                    aria-label={`Assign trunk group for ${t.trunk_identifier}`}
                                    value={t.trunk_group_id ? String(t.trunk_group_id) : ''}
                                    onChange={(e) => handleQuickAssignTrunkGroup(t, e.target.value)}
                                    className="glass-input px-2 py-1 rounded-[9px] text-xs w-full max-w-[230px]"
                                  >
                                    <option value="">Unassigned (Controller Default)</option>
                                    {orgData.trunkGroups
                                      .filter((tg) => tg.pbx_id === t.pbx_id)
                                      .map((tg) => (
                                        <option key={tg.id} value={String(tg.id)}>
                                          {tg.group_code} — {tg.name}
                                        </option>
                                      ))}
                                  </select>
                                ) : t.trunk_group_code ? (
                                  <span>
                                    <span className="font-mono font-semibold">{t.trunk_group_code}</span>
                                    <span className="text-slate-600 dark:text-slate-300 ml-1.5">
                                      — {t.trunk_group_name}
                                    </span>
                                  </span>
                                ) : (
                                  <span className="text-amber-700 dark:text-amber-400">Unassigned (Controller Default)</span>
                                )}
                              </td>
                              <td className="px-3.5 py-2.5 text-slate-600 dark:text-slate-400">
                                {t.description || '—'}
                              </td>
                              {canManageInfra && (
                                <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                                  {confirmDeleteTrunkId === t.id ? (
                                    <span className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={editingTrunkId === t.id && trunkDraft.dirty}
                                        onClick={() => handleDeleteTrunk(t)}
                                        className="px-2 py-0.5 rounded-[9px] bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50"
                                      >
                                        {deletingKey === `trunk:${t.id}` ? 'Removing…' : 'Confirm'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteTrunkId(null)}
                                        className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                                      >
                                        Cancel
                                      </button>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        title="Edit Trunk Mapping"
                                        aria-label={`Edit trunk mapping ${t.trunk_identifier}`}
                                        onClick={() => replaceDraft('trunk edits', trunkDraft.dirty, () => startEditTrunk(t))}
                                        className="glass-btn-secondary p-1.5 rounded-[9px] text-slate-700 dark:text-slate-200"
                                      >
                                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                      </button>
                                      <button
                                        type="button"
                                        title="Delete Trunk Mapping"
                                        aria-label={`Delete trunk mapping ${t.trunk_identifier}`}
                                        disabled={editingTrunkId === t.id && trunkDraft.dirty}
                                        onClick={() => setConfirmDeleteTrunkId(t.id)}
                                        className="glass-btn-secondary p-1.5 rounded-[9px] text-red-600 dark:text-red-400"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                      </button>
                                    </span>
                                  )}
                                </td>
                              )}
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  {canManageInfra && (
                    <form
                      onSubmit={handleSaveTrunk}
                      onChange={() => trunkDraft.setError('')}
                      className="p-3.5 border-t border-[var(--glass-line)] glass-subsurface space-y-2 text-xs"
                    >
                      <DirectoryFeedback kind="trunk" busy={directoryBusy} message={trunkDraft.message}
                        reload={trunkDraft.changed && trunkDraft.latest ? () => replaceDraft('trunk edits', trunkDraft.dirty, () => startEditTrunk(trunkDraft.latest!)) : undefined} />
                      <div className="flex items-center justify-between">
                        <span className="min-w-0 [overflow-wrap:anywhere] font-semibold text-slate-800 dark:text-slate-200">
                          {editingTrunkId ? `Edit Trunk ${trunkForm.trunkIdentifier}` : 'Map SMDR Trunk Identifier'}
                        </span>
                        {(editingTrunkId || trunkDraft.dirty) && (
                          <button
                            type="button"
                            onClick={() => replaceDraft('trunk edits', trunkDraft.dirty, resetTrunkForm)}
                            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                          >
                            Cancel Edit
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                        <select
                          required
                          aria-label="Trunk PBX"
                          value={trunkForm.pbxId}
                          onChange={(e) => {
                            const nextPbxId = e.target.value;
                            setTrunkForm({
                              ...trunkForm,
                              pbxId: nextPbxId,
                              trunkGroupId: '',
                            });
                          }}
                          className="glass-input w-full min-w-0 sm:col-span-3 px-2.5 py-1.5 rounded-[11px]"
                        >
                          {pbxData.controllers.map((c) => (
                            <option key={c.id} value={String(c.id)}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          required
                          aria-label="Trunk ID" maxLength={20}
                          placeholder="Trunk ID (e.g. T004)"
                          value={trunkForm.trunkIdentifier}
                          onChange={(e) =>
                            setTrunkForm({ ...trunkForm, trunkIdentifier: e.target.value.toUpperCase() })
                          }
                          className="glass-input w-full min-w-0 sm:col-span-2 px-2.5 py-1.5 rounded-[11px] font-mono uppercase"
                        />
                        <select
                          ref={trunkGroupRef} aria-label="Trunk group"
                          value={trunkForm.trunkGroupId}
                          onChange={(e) => setTrunkForm({ ...trunkForm, trunkGroupId: e.target.value })}
                          className="glass-input w-full min-w-0 sm:col-span-3 px-2.5 py-1.5 rounded-[11px]"
                        >
                          <option value="">Unassigned</option>
                          {orgData.trunkGroups
                            .filter((tg) => !trunkForm.pbxId || String(tg.pbx_id) === trunkForm.pbxId)
                            .map((tg) => (
                              <option key={tg.id} value={String(tg.id)}>
                                {tg.group_code} — {tg.name}
                              </option>
                            ))}
                        </select>
                        <input
                          type="text"
                          aria-label="Trunk description" maxLength={120}
                          placeholder="Description (e.g. Carrier SIP Ch 3)"
                          value={trunkForm.description}
                          onChange={(e) => setTrunkForm({ ...trunkForm, description: e.target.value })}
                          className="glass-input w-full min-w-0 sm:col-span-2 px-2.5 py-1.5 rounded-[11px]"
                        />
                        <button
                          type="submit"
                          disabled={savingTrunk || trunkDraft.changed}
                          className="glass-btn-primary sm:col-span-2 px-3 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                        >
                          {savingTrunk ? 'Saving...' : editingTrunkId ? 'Save Trunk' : 'Add Trunk'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                {/* 3. Project & Account Codes */}
                <div className="lg:col-span-5 glass-panel rounded-[18px] overflow-hidden flex flex-col">
                  <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold">Project &amp; Account Codes</h2>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        Account codes dialed in MiVB SMDR for chargeback &amp; reporting
                      </p>
                    </div>
                    <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {(orgData.accountCodes ?? []).length} code{(orgData.accountCodes ?? []).length === 1 ? '' : 's'}
                    </span>
                  </div>

                  {(orgData.unmappedAccountCodes ?? []).length > 0 && (
                    <div className="px-4 py-2.5 border-b border-[var(--glass-line)] bg-amber-500/10 text-xs flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
                        <AlertTriangle aria-hidden="true" className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Detected SMDR account code{(orgData.unmappedAccountCodes ?? []).length === 1 ? '' : 's'} in calls:
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(orgData.unmappedAccountCodes ?? []).map((u) => (
                          <button
                            key={u.code}
                            type="button"
                            disabled={!canManageAccountCodes}
                            onClick={() => replaceDraft('account code edits', accountDraft.dirty, () => prefillUnmappedAccountCode(u))}
                            className="glass-btn-secondary min-h-6 px-2 py-0.5 rounded-[9px] font-mono text-[11px] text-amber-800 dark:text-amber-200 disabled:opacity-70"
                            title={`Configure account code ${u.code} (${u.call_count} call(s))`}
                          >
                            + Configure {u.code} ({u.call_count})
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div tabIndex={0} role="region" aria-label="Project and account codes table" className="overflow-x-auto flex-1">
                    <table className="w-full text-xs">
                      <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                        <tr>
                          <th className="text-left px-3.5 py-2 font-medium">Code</th>
                          <th className="text-left px-3.5 py-2 font-medium">Project / Label</th>
                          <th className="text-left px-3.5 py-2 font-medium">Cost Center</th>
                          <th className="text-left px-3.5 py-2 font-medium">Billing</th>
                          {canManageAccountCodes && <th className="text-right px-3.5 py-2 font-medium">Actions</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--glass-line)]">
                        {(orgData.accountCodes ?? []).length === 0 ? (
                          <tr>
                            <td
                              colSpan={canManageAccountCodes ? 5 : 4}
                              className="px-4 py-6 text-center text-slate-500 dark:text-slate-400"
                            >
                              No project account codes configured.
                            </td>
                          </tr>
                        ) : (
                          (orgData.accountCodes ?? []).map((ac) => (
                            <tr key={ac.id} className="hover:bg-[var(--glass-hover)]">
                              <td className="px-3.5 py-2.5 font-mono font-semibold whitespace-nowrap">{ac.code}</td>
                              <td className="px-3.5 py-2.5">{ac.description}</td>
                              <td className="px-3.5 py-2.5 whitespace-nowrap">
                                {canManageAccountCodes ? (
                                  <select
                                    disabled={editingAccountCodeId === ac.id}
                                    aria-label={`Assign cost center for account code ${ac.code}`}
                                    value={ac.cost_center_id ? String(ac.cost_center_id) : ''}
                                    onChange={(e) => handleQuickAssignAccountCodeCostCenter(ac, e.target.value)}
                                    className="glass-input px-2 py-1 rounded-[9px] text-xs font-mono max-w-[160px]"
                                  >
                                    <option value="">None</option>
                                    {(orgData.costCenters ?? []).map((cc) => (
                                      <option key={cc.id} value={String(cc.id)}>
                                        {cc.code} — {cc.name}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <span className="font-mono text-slate-600 dark:text-slate-400">
                                    {ac.cost_center_code || '—'}
                                  </span>
                                )}
                              </td>
                              <td className="px-3.5 py-2.5 whitespace-nowrap">
                                <span
                                  className={
                                    ac.billable
                                      ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }
                                >
                                  {ac.billable ? 'Billable' : 'Non-Billable'}
                                </span>
                              </td>
                              {canManageAccountCodes && (
                                <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                                  {confirmDeleteAcId === ac.id ? (
                                    <span className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={editingAccountCodeId === ac.id && accountDraft.dirty}
                                        onClick={() => handleDeleteAccountCode(ac)}
                                        className="px-2 py-0.5 rounded-[9px] bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50"
                                      >
                                        {deletingKey === `ac:${ac.id}` ? 'Removing…' : 'Confirm'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteAcId(null)}
                                        className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                                      >
                                        Cancel
                                      </button>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        title="Edit Account Code"
                                        aria-label={`Edit account code ${ac.code}`}
                                        onClick={() => replaceDraft('account code edits', accountDraft.dirty, () => startEditAccountCode(ac))}
                                        className="glass-btn-secondary p-1.5 rounded-[9px] text-slate-700 dark:text-slate-200"
                                      >
                                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                      </button>
                                      <button
                                        type="button"
                                        title="Delete Account Code"
                                        aria-label={`Delete account code ${ac.code}`}
                                        disabled={editingAccountCodeId === ac.id && accountDraft.dirty}
                                        onClick={() => setConfirmDeleteAcId(ac.id)}
                                        className="glass-btn-secondary p-1.5 rounded-[9px] text-red-600 dark:text-red-400"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                      </button>
                                    </span>
                                  )}
                                </td>
                              )}
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  {canManageAccountCodes && (
                    <form
                      onSubmit={handleSaveAccountCode}
                      onChange={() => accountDraft.setError('')}
                      className="p-3.5 border-t border-[var(--glass-line)] glass-subsurface space-y-2 text-xs"
                    >
                      <DirectoryFeedback kind="account code" busy={directoryBusy} message={accountDraft.message}
                        reload={accountDraft.changed && accountDraft.latest ? () => replaceDraft('account code edits', accountDraft.dirty, () => startEditAccountCode(accountDraft.latest!)) : undefined} />
                      <div className="flex items-center justify-between">
                        <span className="min-w-0 [overflow-wrap:anywhere] font-semibold text-slate-800 dark:text-slate-200">
                          {editingAccountCodeId ? `Edit Account Code ${acForm.code}` : 'Add Account Code'}
                        </span>
                        {(editingAccountCodeId || accountDraft.dirty) && (
                          <button
                            type="button"
                            onClick={() => replaceDraft('account code edits', accountDraft.dirty, resetAccountCodeForm)}
                            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                          >
                            Cancel Edit
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                        <input
                          type="text"
                          required
                          aria-label="Account code" maxLength={30}
                          placeholder="Code (e.g. 4001)"
                          value={acForm.code}
                          onChange={(e) => setAcForm({ ...acForm, code: e.target.value })}
                          className="glass-input w-full min-w-0 sm:col-span-3 px-2.5 py-1.5 rounded-[11px] font-mono"
                        />
                        <input
                          type="text"
                          required
                          aria-label="Account description" minLength={2} maxLength={120}
                          placeholder="Project / Client Description"
                          value={acForm.description}
                          onChange={(e) => setAcForm({ ...acForm, description: e.target.value })}
                          className="glass-input w-full min-w-0 sm:col-span-5 px-2.5 py-1.5 rounded-[11px]"
                        />
                        <select
                          ref={accountCenterRef} aria-label="Account cost center"
                          value={acForm.costCenterId}
                          onChange={(e) => setAcForm({ ...acForm, costCenterId: e.target.value })}
                          className="glass-input w-full min-w-0 sm:col-span-4 px-2.5 py-1.5 rounded-[11px]"
                        >
                          <option value="">No Cost Center</option>
                          {(orgData.costCenters ?? []).map((cc) => (
                            <option key={cc.id} value={String(cc.id)}>
                              {cc.code} — {cc.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={acForm.billable}
                            onChange={(e) => setAcForm({ ...acForm, billable: e.target.checked })}
                            className="rounded border-slate-400"
                          />
                          <span>Billable to Client / Cost Center</span>
                        </label>
                        <button
                          type="submit"
                          disabled={savingAccountCode || accountDraft.changed}
                          className="glass-btn-primary px-3.5 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                        >
                          {savingAccountCode
                            ? 'Saving...'
                            : editingAccountCodeId
                            ? 'Save Code'
                            : 'Add Account Code'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </div>
            </fieldset>
          )}
          </div>
        </div>
      )}
    </div>
  );
}
