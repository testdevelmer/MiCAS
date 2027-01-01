import { useRerate } from '../lib/useRerate.ts';
import { WorkspaceFeedback } from '../components/ui/WorkspaceFeedback.tsx';
import { ViewState } from '../components/ui/ViewState.tsx';
import { Tabs, tabPanelProps } from '../components/ui/Tabs.tsx';
import { calculateChargeFromRule, safeTariffAmounts } from '../lib/charge.ts';
import { phpToCentavos } from '../lib/money.ts';
import {
  Check,
  ExternalLink,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { SegmentedControl } from '../components/ui/SegmentedControl.tsx';
import { useId, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiFetch, formatPhp, newRequestKey } from '../lib/api.ts';
import { parseServerUtcDate } from '../lib/date.ts';
import type { CallFilterPreset, UserRole } from '../types/smdr.ts';
import {
  CarrierReconciliationPanel,
  invoiceCoverageWarning,
  type CarrierInvoiceSummary,
} from '../components/CarrierReconciliationPanel.tsx';
import { CallVolumeTrendsPanel } from '../components/CallVolumeTrendsPanel.tsx';
import { EChartPanel } from '../components/EChartPanel.tsx';
import { formatChartTooltipHtml } from '../components/charts/TelemetryCharts.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import { getChartTheme, rgbaFromHex, useDocumentTheme } from '../lib/chart-theme.ts';
import { IDD_COUNTRIES } from '../lib/idd-countries.ts';
import { isSafeRegexPattern } from '../lib/regex-safety.ts';
import { useConfirmUnsavedChanges, useUnsavedChanges } from '../lib/unsavedChanges.tsx';

interface TariffPlan {
  revision?: string;
  assignedControllers?: number;
  assignedTrunks?: number;
  id: number;
  name: string;
  description: string;
  currency: string;
  is_default: number;
  local_calls_free: number;
  tax_percent: number;
}

interface RateVersion {
  id: number;
  tariff_plan_id: number;
  version_name: string;
  effective_from: string;
  effective_to?: string | null;
  status?: 'draft' | 'published';
  draftRevision?: string;
  is_active: number;
  note?: string;
  created_by?: string;
  created_at?: string;
}

interface VersionFields {
  from: string;
  to: string;
  note: string;
  revision?: string;
}

interface TariffImpact {
  closedPeriod: boolean;
  lockedUntil: string | null;
  changedCalls: number;
  deltaTotalCentavos: number;
  privateCallsCredited: number;
  privateCreditCentavos: number;
}

interface TariffPattern {
  id: number;
  rate_version_id: number;
  rate_name: string;
  call_type: 'LOCAL' | 'NDD' | 'MOBILE' | 'IDD' | 'TOLL_FREE';
  pattern: string;
  priority: number;
  initial_charge_centavos: number;
  initial_interval_sec: number;
  subsequent_charge_centavos: number;
  subsequent_interval_sec: number;
  connection_fee_centavos: number;
  minimum_charge_centavos?: number;
  min_duration_sec: number;
  subscriber_markup_pct: number;
  fixed_fee_centavos?: number;
  rounding_mode: 'ceil' | 'proportional';
  tax_percent: number;
  enabled: number;
}

interface DraftTariffRule {
  draftKey: string;
  rate_name: string;
  call_type: 'LOCAL' | 'NDD' | 'MOBILE' | 'IDD' | 'TOLL_FREE';
  pattern: string;
  priority: number;
  initial_charge_centavos: number;
  initial_interval_sec: number;
  subsequent_charge_centavos: number;
  subsequent_interval_sec: number;
  connection_fee_centavos: number;
  minimum_charge_centavos: number;
  min_duration_sec: number;
  subscriber_markup_pct: number;
  fixed_fee_centavos: number;
  rounding_mode: 'ceil' | 'proportional';
  tax_percent: number;
  enabled: boolean;
}

interface AreaCodeEntry {
  id?: number;
  country?: string;
  country_code: string;
  area_code: string;
  area_name: string;
  region: string;
  subscriber_length: number;
  verified?: number;
  source_reference?: string;
  status: string;
}

interface BillingPeriod {
  id: number;
  period_code: string;
  start_date: string;
  end_date: string;
  status: string;
  locked_at: string | null;
  locked_by: string | null;
}

interface BillingAdjustment {
  id: number;
  billing_period_id?: number;
  period_code: string;
  department_id?: number | null;
  department_name: string | null;
  amount_centavos: number;
  reason: string;
  created_by: string;
  created_at?: string;
}

interface TariffData {
  calendar: { asOf: string; timeZone: string };
  departments: DepartmentOption[];
  plans: TariffPlan[];
  versions: RateVersion[];
  patterns: TariffPattern[];
  periods: BillingPeriod[];
  adjustments: BillingAdjustment[];
  areaCodes?: AreaCodeEntry[];
  pbxDefaults?: {
    home_area_code: string;
    trunk_access_code: string;
    digit_input_mode: 'user' | 'smdr';
  };
  ratedCallCounts?: Record<string, number>;
}

interface ChargebackCategoryRow {
  callType: string;
  calls: number;
  durationSec: number;
  baseCostCentavos: number;
  subscriberChargeCentavos: number;
  taxCentavos: number;
}

interface ChargebackRow {
  departmentId: number | 'unassigned';
  departmentName: string;
  division: string;
  costCenterCode: string | null;
  totalCalls: number;
  billableCalls: number;
  durationSec: number;
  totalDurationSec?: number;
  baseCostCentavos: number;
  subscriberChargeCentavos: number;
  taxCentavos: number;
  localCentavos: number;
  nddCentavos: number;
  mobileCentavos: number;
  iddCentavos: number;
  adjustmentCentavos: number;
  totalDueCentavos: number;
  categories?: ChargebackCategoryRow[];
}

interface ChargebackResponse {
  revision: string;
  period: BillingPeriod | null;
  rows: ChargebackRow[];
  adjustments?: BillingAdjustment[];
  unallocatedAdjustmentCentavos: number;
  totals: {
    totalCalls: number;
    billableCalls: number;
    durationSec: number;
    baseCostCentavos: number;
    subscriberChargeCentavos: number;
    taxCentavos: number;
    adjustmentCentavos: number;
    totalDueCentavos: number;
  } | null;
}

interface MarkupPreviewResponse {
  periodId: number;
  periodCode: string;
  periodStatus: string;
  callType: 'LOCAL' | 'NDD' | 'MOBILE' | 'IDD';
  callCount: number;
  rulesToChange: number;
  rulesRevision: string;
  activeMarkups: number[];
  newMarkupPct: number;
  currentSubtotalCentavos: number;
  currentTaxCentavos: number;
  currentTotalCentavos: number;
  projectedSubtotalCentavos: number;
  projectedTaxCentavos: number;
  projectedTotalCentavos: number;
  deltaSubtotalCentavos: number;
  deltaTotalCentavos: number;
}

interface DepartmentOption {
  id: number;
  name: string;
}

type TariffSubTab = 'rates' | 'cls' | 'sim';
type TariffClassType = 'LOCAL' | 'NDD' | 'MOBILE' | 'IDD' | 'TOLL_FREE';

const TARIFF_CLASS_ORDER: TariffClassType[] = ['LOCAL', 'NDD', 'MOBILE', 'IDD', 'TOLL_FREE'];

const DEFAULT_DRAFT_TEMPLATES: DraftTariffRule[] = [
  {
    draftKey: 'default-LOCAL',
    rate_name: 'Local Landline (Optional)',
    call_type: 'LOCAL',
    pattern: '*',
    priority: 10,
    initial_charge_centavos: 200,
    initial_interval_sec: 180,
    subsequent_charge_centavos: 100,
    subsequent_interval_sec: 60,
    connection_fee_centavos: 0,
    minimum_charge_centavos: 0,
    min_duration_sec: 0,
    subscriber_markup_pct: 15,
    fixed_fee_centavos: 0,
    rounding_mode: 'ceil',
    tax_percent: 12,
    enabled: true,
  },
  {
    draftKey: 'default-NDD',
    rate_name: 'Domestic Long Distance (NDD)',
    call_type: 'NDD',
    pattern: '^0[2-8]',
    priority: 20,
    initial_charge_centavos: 500,
    initial_interval_sec: 60,
    subsequent_charge_centavos: 500,
    subsequent_interval_sec: 60,
    connection_fee_centavos: 0,
    minimum_charge_centavos: 0,
    min_duration_sec: 0,
    subscriber_markup_pct: 15,
    fixed_fee_centavos: 0,
    rounding_mode: 'ceil',
    tax_percent: 12,
    enabled: true,
  },
  {
    draftKey: 'default-MOBILE',
    rate_name: 'Philippine Mobile Outbound',
    call_type: 'MOBILE',
    pattern: '^09',
    priority: 30,
    initial_charge_centavos: 650,
    initial_interval_sec: 60,
    subsequent_charge_centavos: 650,
    subsequent_interval_sec: 60,
    connection_fee_centavos: 0,
    minimum_charge_centavos: 0,
    min_duration_sec: 0,
    subscriber_markup_pct: 20,
    fixed_fee_centavos: 0,
    rounding_mode: 'ceil',
    tax_percent: 12,
    enabled: true,
  },
  {
    draftKey: 'default-IDD',
    rate_name: 'International IDD Standard',
    call_type: 'IDD',
    pattern: '^00',
    priority: 35,
    initial_charge_centavos: 2000,
    initial_interval_sec: 60,
    subsequent_charge_centavos: 2000,
    subsequent_interval_sec: 60,
    connection_fee_centavos: 0,
    minimum_charge_centavos: 0,
    min_duration_sec: 0,
    subscriber_markup_pct: 20,
    fixed_fee_centavos: 0,
    rounding_mode: 'ceil',
    tax_percent: 12,
    enabled: true,
  },
  {
    draftKey: 'default-TOLL_FREE',
    rate_name: 'Toll-free 1800 Outbound',
    call_type: 'TOLL_FREE',
    pattern: '^1800',
    priority: 15,
    initial_charge_centavos: 0,
    initial_interval_sec: 60,
    subsequent_charge_centavos: 0,
    subsequent_interval_sec: 60,
    connection_fee_centavos: 0,
    minimum_charge_centavos: 0,
    min_duration_sec: 0,
    subscriber_markup_pct: 0,
    fixed_fee_centavos: 0,
    rounding_mode: 'ceil',
    tax_percent: 0,
    enabled: true,
  },
];

const MATRIX_DURATIONS: Array<{ label: string; sec: number }> = [
  { label: '00:30', sec: 30 },
  { label: '01:00', sec: 60 },
  { label: '03:00', sec: 180 },
  { label: '10:00', sec: 600 },
  { label: '30:00', sec: 1800 },
];

function patternToDraft(p: TariffPattern): DraftTariffRule {
  return {
    draftKey: `pat-${p.id}`,
    rate_name: p.rate_name,
    call_type: p.call_type,
    pattern: p.pattern,
    priority: p.priority,
    initial_charge_centavos: p.initial_charge_centavos,
    initial_interval_sec: p.initial_interval_sec,
    subsequent_charge_centavos: p.subsequent_charge_centavos,
    subsequent_interval_sec: p.subsequent_interval_sec,
    connection_fee_centavos: p.connection_fee_centavos ?? 0,
    minimum_charge_centavos: p.minimum_charge_centavos ?? 0,
    min_duration_sec: p.min_duration_sec ?? 0,
    subscriber_markup_pct: p.subscriber_markup_pct ?? 0,
    fixed_fee_centavos: p.fixed_fee_centavos ?? 0,
    rounding_mode: p.rounding_mode,
    tax_percent: p.tax_percent ?? 12,
    enabled: Boolean(p.enabled),
  };
}

function versionRule(p: DraftTariffRule) {
  return {
    rateName: p.rate_name,
    callType: p.call_type,
    pattern: p.pattern,
    priority: p.priority,
    initialChargeCentavos: p.initial_charge_centavos,
    initialIntervalSec: p.initial_interval_sec,
    subsequentChargeCentavos: p.subsequent_charge_centavos,
    subsequentIntervalSec: p.subsequent_interval_sec,
    connectionFeeCentavos: p.connection_fee_centavos,
    minimumChargeCentavos: p.minimum_charge_centavos,
    minDurationSec: p.min_duration_sec,
    subscriberMarkupPct: p.subscriber_markup_pct,
    fixedFeeCentavos: p.fixed_fee_centavos,
    roundingMode: p.rounding_mode,
    taxPercent: p.tax_percent,
    enabled: p.enabled,
  };
}

function freeReason(rule: DraftTariffRule | undefined, localFree: boolean) {
  if (rule?.call_type === 'LOCAL' && localFree) return 'Local calls are included in this plan.';
  if (rule?.call_type === 'TOLL_FREE') return 'Toll-free calls have no charge.';
  return null;
}

function computeDraftRuleSample(rule: DraftTariffRule, durationSec: number, localFree: boolean) {
  if (freeReason(rule, localFree)) {
    return { baseCostCentavos: 0, markupTotalCentavos: 0, taxCentavos: 0, totalCentavos: 0 };
  }
  const price = calculateChargeFromRule({
    durationSec,
    initialChargeCentavos: rule.initial_charge_centavos,
    initialIntervalSec: rule.initial_interval_sec,
    subsequentChargeCentavos: rule.subsequent_charge_centavos,
    subsequentIntervalSec: rule.subsequent_interval_sec,
    connectionFeeCentavos: rule.connection_fee_centavos,
    minimumChargeCentavos: rule.minimum_charge_centavos,
    minDurationSec: rule.min_duration_sec,
    subscriberMarkupPct: rule.subscriber_markup_pct,
    fixedFeeCentavos: rule.fixed_fee_centavos,
    roundingMode: rule.rounding_mode,
    taxPercent: rule.tax_percent,
  });
  return {
    baseCostCentavos: price.baseCostCentavos,
    markupTotalCentavos: price.markupAmountCentavos + price.fixedFeeCentavos,
    taxCentavos: price.taxCentavos,
    totalCentavos: price.subscriberChargeCentavos + price.taxCentavos,
  };
}

function formatDurationCompact(sec: number) {
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  return `${mins}m ${String(s).padStart(2, '0')}s`;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatPeriodLabel(periodCode: string): string {
  const [y, m] = periodCode.split('-');
  const idx = Number(m) - 1;
  if (Number.isFinite(idx) && idx >= 0 && idx < 12 && y) {
    return `${MONTH_NAMES[idx]} ${y}`;
  }
  return periodCode;
}

function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = parseServerUtcDate(iso);
  if (!d) return iso.slice(0, 10);
  return `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function formatSignedPhp(centavos: number): string {
  if (centavos < 0) return `-${formatPhp(Math.abs(centavos))}`;
  return formatPhp(centavos);
}

const CALL_TYPE_LABELS: Record<string, string> = {
  LOCAL: 'Local',
  NDD: 'NDD',
  MOBILE: 'Mobile',
  IDD: 'IDD',
  TOLL_FREE: 'Toll-free',
};

function parseTariffAmount(text: string): number | null {
  const amount = text.trim() ? Number(text) : NaN;
  if (!Number.isFinite(amount) || amount < 0) return null;
  const cents = phpToCentavos(amount);
  return Number.isSafeInteger(cents) && cents / 100 === amount ? cents : null;
}

function CentavosInput({
  centavos,
  disabled,
  onChangeCentavos,
  className,
}: {
  centavos: number;
  disabled?: boolean;
  onChangeCentavos: (next: number) => void;
  className?: string;
}) {
  const initial = useRef(centavos);
  const hintId = useId();
  const [hint, setHint] = useState('');
  const [text, setText] = useState(() => (centavos / 100).toFixed(2));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (disabled && focused) {
      setFocused(false);
    }
    if (!focused || disabled) {
      setText((centavos / 100).toFixed(2));
    }
  }, [centavos, focused, disabled]);

  return (
    <>
      <input
        type="number"
        min={0}
        step="0.01"
        disabled={disabled}
        value={text}
        aria-invalid={focused && parseTariffAmount(text) === null}
        aria-describedby={hint ? hintId : undefined}
        onFocus={() => { initial.current = centavos; setFocused(true); }}
        onBlur={() => {
          setFocused(false);
          const parsed = parseTariffAmount(text);
          const next = parsed ?? initial.current;
          if (next !== centavos) onChangeCentavos(next);
          setText((next / 100).toFixed(2));
          setHint(parsed === null
            ? 'Previous amount restored. Enter 0 or a positive amount with up to two decimal places.' : '');
        }}
        onChange={(e) => {
          const nextText = e.target.value;
          setHint('');
          setText(nextText);
          const next = parseTariffAmount(nextText);
          if (next !== null && next !== centavos) onChangeCentavos(next);
        }}
        className={className}
      />
      <span id={hintId} role="status" className="text-[11px] text-muted empty:hidden">{hint}</span>
    </>
  );
}

function DraftNumberInput({
  value,
  min,
  max,
  step = 1,
  integer = false,
  disabled,
  onChangeValue,
  className,
}: {
  value: number;
  min: number;
  max?: number;
  step?: number | string;
  integer?: boolean;
  disabled?: boolean;
  onChangeValue: (next: number) => void;
  className?: string;
}) {
  const initial = useRef(value);
  const hintId = useId();
  const [hint, setHint] = useState('');
  const [text, setText] = useState(() => String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (disabled && focused) {
      setFocused(false);
    }
    if (!focused || disabled) {
      setText(String(value));
    }
  }, [value, focused, disabled]);

  return (
    <>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={text}
        aria-invalid={focused && (text === '' || Number(text) < min || (max !== undefined && Number(text) > max) || (integer && !Number.isInteger(Number(text))))}
        aria-describedby={hint ? hintId : undefined}
        onFocus={() => { initial.current = value; setFocused(true); }}
        onBlur={() => {
          setFocused(false);
          const parsed = text.trim() ? Number(text) : NaN;
          const rounded = integer ? Math.round(parsed) : parsed;
          const next = Number.isFinite(parsed)
            ? Math.min(max ?? Infinity, Math.max(min, rounded)) : initial.current;
          if (next !== value) onChangeValue(next);
          setText(String(next));
          setHint(!Number.isFinite(parsed) ? 'Previous value restored. Enter a number.'
            : parsed < min ? `Minimum is ${min}. Value adjusted.`
            : max !== undefined && parsed > max ? `Maximum is ${max}. Value adjusted.`
            : parsed !== next ? `Rounded to ${next}. Enter a whole number.` : '');
        }}
        onChange={(e) => {
          const nextText = e.target.value;
          setHint('');
          setText(nextText);
          if (nextText === '' || nextText === '.' || nextText === '-') return;
          const parsed = Number(nextText);
          if (!Number.isFinite(parsed)) return;
          const candidate = integer ? Math.round(parsed) : parsed;
          if (candidate < min) return;
          if (max !== undefined && candidate > max) return;
          onChangeValue(candidate);
        }}
        className={className}
      />
      <span id={hintId} role="status" className="text-[11px] text-muted empty:hidden">{hint}</span>
    </>
  );
}

export interface AccountingTariffsViewProps {
  mode: 'accounting' | 'tariffs';
  userRole?: UserRole;
  routeTab?: string;
  onRouteTabChange?: (tab: string) => void;
  onNavigateCalls?: (preset: CallFilterPreset) => void;
}

export function AccountingTariffsView({
  mode,
  userRole,
  routeTab,
  onRouteTabChange,
  onNavigateCalls,
}: AccountingTariffsViewProps) {
  const canManageTariffs = !userRole || userRole === 'Super Administrator' || userRole === 'Billing Administrator';
  const canManageAreas = canManageTariffs || userRole === 'System Administrator';
  const canRerate = canManageTariffs || userRole === 'System Administrator';
  const canViewReconciliation =
    !userRole ||
    userRole === 'Super Administrator' ||
    userRole === 'Billing Administrator' ||
    userRole === 'System Administrator' ||
    userRole === 'Auditor';
  const [data, setData] = useState<TariffData | null>(null);
  const billingRequest = useRef<AbortController | null>(null);
  const [confirmDeletePlan, setConfirmDeletePlan] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [periodToRerate, setPeriodToRerate] = useState<BillingPeriod | null>(null);
  const [rerating, setRerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Tariffs page sub-tabs ("Rates and markup" | "Dialing classifier" | "Costing simulator")
  const resolveTariffTab = (raw?: string): TariffSubTab =>
    raw === 'cls' || raw === 'sim' ? raw : 'rates';
  const [tariffTab, setTariffTabState] = useState<TariffSubTab>(() => resolveTariffTab(routeTab));
  useEffect(() => {
    if (mode !== 'tariffs') return;
    setTariffTabState(resolveTariffTab(routeTab));
  }, [mode, routeTab]);
  const setTariffTab = (next: TariffSubTab) => {
    if (mode === 'tariffs' && onRouteTabChange) {
      onRouteTabChange(next);
    } else {
      setTariffTabState(next);
    }
  };
  const [baseVersionId, setBaseVersionId] = useState<number | null>(null);
  const [draftPatterns, setDraftPatterns] = useState<DraftTariffRule[]>([]);
  const [selectedDraftKey, setSelectedDraftKey] = useState<string>('');
  const [versionEffectiveFrom, setVersionEffectiveFrom] = useState('');
  const [versionEffectiveTo, setVersionEffectiveTo] = useState('');
  const [versionNote, setVersionNote] = useState('');
  const [savingVersion, setSavingVersion] = useState(false);
  const [initialFields, setInitialFields] = useState<VersionFields>({ from: versionEffectiveFrom, to: '', note: '' });
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const [versionError, setVersionError] = useState('');
  const [showSaveTariffModal, setShowSaveTariffModal] = useState(false);
  const [showAddIddPanel, setShowAddIddPanel] = useState(false);
  const [iddDraftTemplateKey, setIddDraftTemplateKey] = useState('JP');
  const [iddDraftName, setIddDraftName] = useState('IDD Japan');
  const [iddDraftPattern, setIddDraftPattern] = useState('^0081');
  const [iddDraftCostPhp, setIddDraftCostPhp] = useState('20.00');
  const [iddDraftMarkupPct, setIddDraftMarkupPct] = useState('20');
  const [iddDraftError, setIddDraftError] = useState('');
  const documentTheme = useDocumentTheme();
  const chartTheme = getChartTheme(documentTheme.dark, documentTheme.accentHue);
  const planDrafts = useRef(new Map<number, {
    patterns: DraftTariffRule[];
    key: string;
    versionId: number | null;
    initial: VersionFields;
    from: string;
    to: string;
    note: string;
  }>());
  const [impactRetry, setImpactRetry] = useState(0);

  // Dialing classifier tab state
  const [clsHomeArea, setClsHomeArea] = useState('');
  const [clsInputMode, setClsInputMode] = useState<'user' | 'smdr'>('user');
  const accessCode = data?.pbxDefaults?.trunk_access_code ?? '9';
  const [clsInput, setClsDialedNumber] = useState<string | null>(null);
  const clsDialedNumber = clsInput ?? accessCode + '0321234567';
  const [clsRetry, setClsRetry] = useState(0);
  const [clsError, setClsError] = useState('');
  const [clsResult, setClsResult] = useState<{
    destinationType: string;
    normalizedDigits: string;
    matchedAreaCode: string | null;
    matchedAreaName: string | null;
    reason: string;
  } | null>(null);
  const [areaSearch, setAreaSearch] = useState('');
  const [newAreaCode, setNewAreaCode] = useState('');
  const [newAreaName, setNewAreaName] = useState('');
  const [newAreaDigits, setNewAreaDigits] = useState('7');

  // Accounting period, chargeback, statement, adjustments & markup preview state
  const [selectedPeriodId, setSelectedPeriodId] = useState<number | null>(null);
  const [lockReview, setLockReview] = useState<{ chargeback: string; reconciliation: string } | null>(null);
  const [locking, setLocking] = useState(false);
  const { confirmLeave } = useConfirmUnsavedChanges();
  const [chargebackRetry, setChargebackRetry] = useState(0);
  const [reviewRefresh, setReviewRefresh] = useState(0);
  const [chargebackError, setChargebackError] = useState('');
  const [creatingPeriod, setCreatingPeriod] = useState(false);
  const [showOpenMonthForm, setShowOpenMonthForm] = useState(false);
  const [chargebackResult, setChargeback] = useState<ChargebackResponse | null>(null);
  const [statementDeptId, setStatementDeptId] = useState<ChargebackRow['departmentId'] | null>(null);
  const [reconSummary, setReconSummary] = useState<CarrierInvoiceSummary | null>(null);

  // Markup change preview state (for Call Accounting page)
  const [markupCallType, setMarkupCallType] = useState<'LOCAL' | 'NDD' | 'MOBILE' | 'IDD'>('MOBILE');
  const [markupPct, setMarkupPct] = useState('');
  const [markupError, setMarkupError] = useState('');
  const [markupRetry, setMarkupRetry] = useState(0);
  const [previewResult, setMarkupPreview] = useState<MarkupPreviewResponse | null>(null);
  const [markupReview, setMarkupReview] = useState<MarkupPreviewResponse | null>(null);
  const [refreshingBilling, setRefreshingBilling] = useState(false);
  const [applyingMarkup, setApplyingMarkup] = useState(false);

  // Costing simulator sub-tab state
  // Keep a snapshot with the editable simulator inputs. Tax must not change
  // independently when a different tab edits the underlying tariff.
  const [simSource, setSimSource] = useState<DraftTariffRule>();
  const [simDuration, setSimDuration] = useState(135);
  const [simConnFee, setSimConnFee] = useState('0.00');
  const [simMinCharge, setSimMinCharge] = useState('0.00');
  const [simInitCharge, setSimInitCharge] = useState('6.50');
  const [simInitInt, setSimInitInt] = useState('60');
  const [simNextCharge, setSimNextCharge] = useState('6.50');
  const [simNextInt, setSimNextInt] = useState('60');
  const [simMarkup, setSimMarkup] = useState('20');
  const [simFixedFee, setSimFixedFee] = useState('0.00');
  const [simRounding, setSimRounding] = useState<'ceil' | 'proportional'>('ceil');
  const [simVat, setSimVat] = useState(true);
  const [simFreeBelow, setSimFreeBelow] = useState('0');
  const [simRetry, setSimRetry] = useState(0);

  // New Tariff Plan form state
  const [showNewPlanForm, setShowNewPlanForm] = useState(false);
  const [planAction, setPlanAction] = useState('');
  const mountedRef = useRef(true);
  const planWrite = useRef(false);
  const [refreshFailure, setRefreshFailure] = useState<{
    message: string; planId?: number | null; versionId?: number;
  } | null>(null);
  const [planName, setPlanName] = useState('');
  const [planDesc, setPlanDesc] = useState('');
  const [planTax, setPlanTax] = useState('12');
  const [planLocalFree, setPlanLocalFree] = useState(true);
  const [planDefault, setPlanDefault] = useState(false);

  // Billing adjustments & periods form state
  const [newPeriodCode, setNewPeriodCode] = useState('');
  const [adjustmentDrafts, setAdjustmentDrafts] = useState<Record<number, {
    departmentId: string; amount: string; reason: string;
  }>>({});
  const adjustmentRetries = useRef(new Map<number, { payload: string; key: string }>());
  const adjustmentBusy = useRef(false);
  const adjustmentAmount = useRef<HTMLInputElement>(null);
  const [adjustmentError, setAdjustmentError] = useState<{ period: number; message: string } | null>(null);
  useUnsavedChanges(mode === 'accounting' && Object.values(adjustmentDrafts).some(draft =>
    !!(draft.amount || draft.reason)), 'billing-adjustments');
  const [savingAdjustment, setSavingAdjustment] = useState(false);
  const [trendsVersion, setTrendsVersion] = useState(0);

  function applyDraftRuleToSimulator(rule: DraftTariffRule) {
    setSimSource(rule);
    setSimConnFee((rule.connection_fee_centavos / 100).toFixed(2));
    setSimMinCharge((rule.minimum_charge_centavos / 100).toFixed(2));
    setSimInitCharge((rule.initial_charge_centavos / 100).toFixed(2));
    setSimInitInt(String(rule.initial_interval_sec));
    setSimNextCharge((rule.subsequent_charge_centavos / 100).toFixed(2));
    setSimNextInt(String(rule.subsequent_interval_sec));
    setSimMarkup(String(rule.subscriber_markup_pct));
    setSimFixedFee((rule.fixed_fee_centavos / 100).toFixed(2));
    setSimRounding(rule.rounding_mode);
    setSimVat(rule.tax_percent > 0);
    setSimFreeBelow(String(rule.min_duration_sec));
  }

  function restoreFields(fields: VersionFields) {
    setVersionEffectiveFrom(fields.from);
    setVersionEffectiveTo(fields.to);
    setVersionNote(fields.note);
    setVersionError('');
  }

  function hydrateDraftFromVersion(res: TariffData, planId: number | null, versionId?: number) {
    const targetPlan = res.plans.find((p) => p.id === planId) ?? res.plans[0];
    if (!targetPlan) return;
    setSimSource(undefined);
    const planVersions = res.versions.filter((v) => v.tariff_plan_id === targetPlan.id);
    const chosenVer =
      (versionId ? planVersions.find((v) => v.id === versionId) : undefined) ??
      planVersions.find((v) => v.is_active) ??
      planVersions[0];
    const useSavedFields = versionId !== undefined || chosenVer?.status === 'draft';
    const initial = {
      from: useSavedFields && chosenVer ? chosenVer.effective_from : res.calendar.asOf,
      to: useSavedFields ? chosenVer?.effective_to ?? '' : '',
      note: useSavedFields ? chosenVer?.note ?? '' : '',
      revision: chosenVer?.draftRevision,
    };
    setInitialFields(initial);
    restoreFields(initial);
    if (!chosenVer) {
      setBaseVersionId(null);
      setDraftPatterns([]);
      setSelectedDraftKey('');
      return;
    }
    const pats = res.patterns.filter((p) => p.rate_version_id === chosenVer.id).map(patternToDraft);
    setBaseVersionId(chosenVer.id);
    setDraftPatterns(pats);
    const first = pats[0]?.call_type === 'IDD'
      ? pats.find((p) => p.call_type === 'IDD' && p.pattern === '^00') ?? pats[0]
      : pats[0];
    // Re-saving assigns new pattern IDs. Keep the reviewed country or class selected.
    const previous = versionId && draftPatterns.find(p => p.draftKey === selectedDraftKey);
    const match = previous && pats.find(p => p.call_type === previous.call_type && p.pattern === previous.pattern && p.rate_name === previous.rate_name);
    setSelectedDraftKey(match ? match.draftKey : first?.draftKey ?? '');
  }

  // One percentage is applied across all active plans and country profiles.
  // A mixed set has no safe default. Require an explicit value in that case.
  const activeVersions = new Set(data?.versions.filter(v => v.is_active && v.status !== 'draft').map(v => v.id));
  const currentMarkups = [...new Set(data?.patterns.filter(p =>
    p.enabled && p.call_type === markupCallType && activeVersions.has(p.rate_version_id)
  ).map(p => p.subscriber_markup_pct))].sort((a, b) => a - b);
  const baseVersionPatterns = data?.patterns.filter(p => p.rate_version_id === baseVersionId).map(patternToDraft) ?? [];
  const tarDirty = JSON.stringify(draftPatterns.map(versionRule)) !== JSON.stringify(baseVersionPatterns.map(versionRule))
    || versionEffectiveFrom !== initialFields.from || versionEffectiveTo !== initialFields.to || versionNote !== initialFields.note;
  const otherDraftDirty = data?.plans.some(plan => planDrafts.current.has(plan.id)) ?? false;
  const newPlanDirty = Boolean(planName || planDesc || planTax !== '12' || !planLocalFree || planDefault);
  useUnsavedChanges(mode === 'tariffs' && canManageTariffs && (tarDirty || otherDraftDirty || newPlanDirty), 'tariff-draft-editor');


  // Keep unfinished edits scoped to this plan while navigating the tariff editor.
  function switchPlan(res: TariffData, id: number | null) {
    if (tarDirty && selectedPlanId && res.plans.some(plan => plan.id === selectedPlanId)) {
      planDrafts.current.set(selectedPlanId, {
        patterns: draftPatterns, key: selectedDraftKey, versionId: baseVersionId, initial: initialFields,
        from: versionEffectiveFrom, to: versionEffectiveTo, note: versionNote,
      });
    }
    const draft = id ? planDrafts.current.get(id) : undefined;
    setConfirmDeletePlan(false);
    setSelectedPlanId(id);
    if (draft && id) {
      setInitialFields(draft.initial);
      restoreFields(draft);
      planDrafts.current.delete(id);
      setDraftPatterns(draft.patterns);
      setSelectedDraftKey(draft.key);
      setBaseVersionId(draft.versionId);
      setSimSource(undefined);
    } else {
      hydrateDraftFromVersion(res, id);
    }
  }

  async function loadData(preferredPlanId?: number | null, reloadVersion?: number) {
    billingRequest.current?.abort();
    const controller = new AbortController();
    billingRequest.current = controller;
    try {
      const res = await apiFetch<TariffData>('/api/v1/tariffs', { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!Array.isArray(res.departments)) throw new Error('Department choices unavailable. Refresh billing data to continue.');
      if (!data) setNewPeriodCode(res.calendar.asOf.slice(0, 7));
      setRefreshFailure(null);
      setData(res);
      setTrendsVersion(version => version + 1);
      if (mode === 'accounting' && data) setReviewRefresh(v => v + 1);
      const resolvedPlanId =
        (preferredPlanId && res.plans.some((p) => p.id === preferredPlanId) ? preferredPlanId : null) ??
        (selectedPlanId && res.plans.some((p) => p.id === selectedPlanId) ? selectedPlanId : null) ??
        res.plans.find((p) => p.is_default)?.id ??
        res.plans[0]?.id ??
        null;
      if (resolvedPlanId !== selectedPlanId) {
        switchPlan(res, resolvedPlanId);
      } else if (reloadVersion) {
        hydrateDraftFromVersion(res, resolvedPlanId, reloadVersion);
      } else if (mode === 'tariffs' && !tarDirty && baseVersionId) {
        // Keep the selected class on a routine refresh. Re-read changed prices
        // only if the operator has no edits of their own.
        const latest = res.versions.find(v => v.id === baseVersionId);
        const rules = res.patterns.filter(p => p.rate_version_id === baseVersionId).map(patternToDraft);
        if (!latest || latest.draftRevision !== initialFields.revision
          || JSON.stringify(rules.map(versionRule)) !== JSON.stringify(baseVersionPatterns.map(versionRule))) {
          hydrateDraftFromVersion(res, resolvedPlanId, baseVersionId);
        }
      }

      setClsHomeArea((prev) => prev || res.pbxDefaults?.home_area_code || '02');

      const defaultPeriod = res.periods.find((p) => p.status === 'open') ?? res.periods[0] ?? null;
      setSelectedPeriodId((prev) => {
        if (prev && res.periods.some((p) => p.id === prev)) return prev;
        return defaultPeriod?.id ?? null;
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : 'Unable to load tariff and billing configuration';
      if (data) setRefreshFailure({ message, planId: preferredPlanId, versionId: reloadVersion });
      else setErrorMsg(message);
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    void loadData();
    return () => {
      mountedRef.current = false;
      billingRequest.current?.abort();
    };
  }, []);

  useEffect(() => {
    setChargeback(null);
    setChargebackError('');
    setLockReview(null);
    if (mode !== 'accounting' || !data || !selectedPeriodId) return;
    const controller = new AbortController();
    const { signal } = controller;
    apiFetch<ChargebackResponse>(`/api/v1/accounting/chargeback?periodId=${selectedPeriodId}`, { signal })
      .then(result => { if (!signal.aborted) setChargeback(result); })
      .catch(err => {
        if (!signal.aborted) setChargebackError(err instanceof Error ? err.message : 'Failed to load chargebacks.');
      });
    return () => controller.abort();
  }, [mode, selectedPeriodId, data, reviewRefresh, chargebackRetry]);

  // Sync default markup percentage when data loads or call type changes
  useEffect(() => {
    if (!data) return;
    setMarkupPct(currentMarkups.length === 1 ? String(currentMarkups[0]) : '');
  }, [data, markupCallType]);

  // Live backend preview for Markup Change Preview (Call Accounting)
  useEffect(() => {
    setMarkupPreview(null);
    setMarkupError('');
    if (mode !== 'accounting' || !data || !selectedPeriodId || !markupPct.trim()) return;
    const pctNum = Number(markupPct);
    if (!Number.isFinite(pctNum) || pctNum < 0 || pctNum > 300) {
      setMarkupError('Enter a markup from 0% to 300%.');
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      apiFetch<MarkupPreviewResponse>('/api/v1/accounting/markup-preview', {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({
          periodId: selectedPeriodId ?? undefined,
          callType: markupCallType,
          newMarkupPct: pctNum,
        }),
      })
        .then((res) => {
          if (!controller.signal.aborted) setMarkupPreview(res);
        })
        .catch((err) => {
          if (!controller.signal.aborted) setMarkupError(err instanceof Error ? err.message : 'Unable to preview markup.');
        });
    }, 150);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [mode, data, selectedPeriodId, markupCallType, markupPct, markupRetry]);

  // Only the save dialog uses this potentially expensive check. A result
  // belongs to one opening and one set of inputs, even before effect cleanup.
  const impactRequest = useMemo(() => {
    if (!showSaveTariffModal || mode !== 'tariffs' || tariffTab !== 'rates' || !selectedPlanId || !draftPatterns.length) return null;
    if (draftPatterns.some(rule => !safeTariffAmounts(versionRule(rule)))) {
      return { error: 'Charges are too large to calculate safely. Reduce the rate or increase the interval.' };
    }
    const from = versionEffectiveFrom.trim();
    const to = versionEffectiveTo.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return null;
    if (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) return { error: 'Enter an end date as YYYY-MM-DD or leave it blank.' };
    if (to && to < from) return { error: 'The end date must be on or after the start date.' };
    return { body: JSON.stringify({
      tariffPlanId: selectedPlanId, effectiveFrom: from, effectiveTo: to || null, patterns: draftPatterns.map(versionRule),
    }) };
  }, [showSaveTariffModal, mode, tariffTab, selectedPlanId, versionEffectiveFrom, versionEffectiveTo, draftPatterns, data?.plans, impactRetry]);
  const [checkedImpact, setCheckedImpact] = useState<{
    request: typeof impactRequest; impact?: TariffImpact; error?: string;
  }>();
  const currentImpact = checkedImpact?.request === impactRequest ? checkedImpact : undefined;
  const tarImpact = currentImpact?.impact;
  const impactError = impactRequest?.error || currentImpact?.error;
  useEffect(() => {
    if (!impactRequest?.body) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const impact = await apiFetch<TariffImpact>('/api/v1/tariffs/impact-preview', {
          method: 'POST', body: impactRequest.body, signal,
        });
        if (!signal.aborted) setCheckedImpact({ request: impactRequest, impact });
      } catch (err) {
        if (!signal.aborted) setCheckedImpact({
          request: impactRequest, error: err instanceof Error ? err.message : 'Price impact unavailable.',
        });
      }
    }, 150);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [impactRequest]);

  // Cancel pending requests when the input, PBX or active tab changes.
  useEffect(() => {
    setClsResult(null);
    setClsError('');
    if (mode !== 'tariffs' || tariffTab !== 'cls' || !clsDialedNumber.trim()) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await apiFetch<NonNullable<typeof clsResult>>('/api/v1/classification/test', {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({
            homeAreaCode: clsHomeArea || '02', trunkAccessCode: accessCode,
            digitInputMode: clsInputMode, dialedNumber: clsDialedNumber,
          }),
        });
        if (!controller.signal.aborted) setClsResult(result);
      } catch (err) {
        if (!controller.signal.aborted) setClsError(err instanceof Error ? err.message : 'Classification unavailable.');
      }
    }, 100);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [mode, tariffTab, clsHomeArea, clsInputMode, clsDialedNumber, accessCode, clsRetry, data?.areaCodes]);

  // Sync Costing simulator calculations with the backend rating engine.
  // Each response is matched to the exact serialized input payload so stale replies never render.
  const simPlan = data ? (data.plans.find((p) => p.id === selectedPlanId) ?? data.plans[0] ?? null) : null;
  const currentDraft = simSource && draftPatterns.find(rule => rule.draftKey === simSource.draftKey);
  const simDraftChanged = simSource && currentDraft &&
    JSON.stringify(versionRule(simSource)) !== JSON.stringify(versionRule(currentDraft));
  const simTax = simSource?.tax_percent ?? simPlan?.tax_percent ?? 12;
  const simFreeReason = freeReason(simSource, Boolean(simPlan?.local_calls_free));
  const validSimulator =
    Number.isInteger(simDuration) && simDuration >= 0 && simDuration <= 86400
    && [simConnFee, simMinCharge, simInitCharge, simNextCharge, simFixedFee]
      .every(value => parseTariffAmount(value) !== null)
    && simMarkup.trim() !== '' && Number(simMarkup) >= 0 && Number(simMarkup) <= 300
    && [simInitInt, simNextInt].every(value => Number.isSafeInteger(Number(value)) && Number(value) >= 1)
    && simFreeBelow.trim() !== '' && Number.isSafeInteger(Number(simFreeBelow)) && Number(simFreeBelow) >= 0;
  const simRequest = useMemo(() => {
    if (mode !== 'tariffs' || tariffTab !== 'sim' || !data || simFreeReason || !validSimulator) return null;
    const body = JSON.stringify({
      durationSec: simDuration,
      initialChargePhp: Number(simInitCharge),
      initialIntervalSec: Number(simInitInt),
      subsequentChargePhp: Number(simNextCharge),
      subsequentIntervalSec: Number(simNextInt),
      connectionFeePhp: Number(simConnFee),
      minimumChargePhp: Number(simMinCharge),
      minDurationSec: Number(simFreeBelow),
      subscriberMarkupPct: Number(simMarkup),
      fixedFeePhp: Number(simFixedFee),
      roundingMode: simRounding,
      taxPercent: simVat && simTax > 0 ? simTax : 0,
    });
    return { body, retry: simRetry };
  }, [
    mode, tariffTab, data, simFreeReason, validSimulator,
    simDuration, simInitCharge, simInitInt, simNextCharge, simNextInt,
    simConnFee, simMinCharge, simFreeBelow, simMarkup, simFixedFee,
    simRounding, simVat, simTax, simRetry,
  ]);
  const [checkedSimPreview, setCheckedSimPreview] = useState<{
    request: typeof simRequest;
    result?: ReturnType<typeof calculateChargeFromRule>;
    error?: string;
  }>();
  const currentSimPreview = checkedSimPreview?.request === simRequest ? checkedSimPreview : undefined;
  const simError = currentSimPreview?.error ?? '';
  const simLoading = Boolean(simRequest && !currentSimPreview);
  useEffect(() => {
    if (!simRequest) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const result = await apiFetch<ReturnType<typeof calculateChargeFromRule>>('/api/v1/rating/preview', {
          method: 'POST', body: simRequest.body, signal,
        });
        if (!signal.aborted) setCheckedSimPreview({ request: simRequest, result });
      } catch (err) {
        if (!signal.aborted) {
          setCheckedSimPreview({
            request: simRequest,
            error: err instanceof Error ? err.message : 'Server rating preview unavailable.',
          });
        }
      }
    }, 80);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [simRequest]);

  const rerate = useRerate();

  async function handleRerate(period: BillingPeriod) {
    if (rerating || period.status !== 'open') return;
    setRerating(true);
    setNotice('');
    setErrorMsg('');
    try {
      const res = await rerate(period.id);
      if (!mountedRef.current) return;
      setNotice(res.replayed
        ? `Previous re-rate confirmed for ${res.rerated} call(s). No charges were recalculated on retry.`
        : `Re-rated ${res.rerated} call(s) for ${formatPeriodLabel(period.period_code)}.`);
      await loadData();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Re-rating failed');
    } finally {
      if (mountedRef.current) {
        setRerating(false);
        setPeriodToRerate(null);
      }
    }
  }

  function switchPeriod(id: number) {
    if (id === selectedPeriodId) return;
    confirmLeave(() => {
      setSelectedPeriodId(id);
      setLockReview(null);
      setStatementDeptId(null);
      setReconSummary(null);
    }, { preservedId: 'billing-adjustments' });
  }

  async function handleCreatePeriod(e: FormEvent) {
    e.preventDefault();
    if (creatingPeriod) return;
    setCreatingPeriod(true);
    setNotice('');
    setErrorMsg('');
    try {
      const res = await apiFetch<{ id: number; periodCode: string }>('/api/v1/accounting/periods', {
        method: 'POST',
        body: JSON.stringify({ periodCode: newPeriodCode.trim() }),
      });
      if (!mountedRef.current) return;
      switchPeriod(res.id);
      setShowOpenMonthForm(false);
      setNotice(`Opened new monthly billing period ${formatPeriodLabel(res.periodCode)}.`);
      await loadData();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Failed to open billing period');
    } finally {
      if (mountedRef.current) setCreatingPeriod(false);
    }
  }

  async function handleLockPeriod(periodId: number) {
    if (!lockReview || !reviewCurrent || lockDisabled) return;
    setLocking(true);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ locked: boolean; reconciliationSummary?: CarrierInvoiceSummary }>(
        `/api/v1/accounting/periods/${periodId}/lock`,
        { method: 'POST', body: JSON.stringify({ expectedReview: lockReview }) }
      );
      if (!mountedRef.current) return;
      setData(prev => prev && ({ ...prev, periods: prev.periods.map(p =>
        p.id === periodId ? { ...p, status: 'locked' } : p) }));
      const rs = res.reconciliationSummary;
      const warnText = rs?.unreconciledPeriod
        ? ' Note: locked without a carrier invoice reconciliation batch.'
        : rs && (rs.openDiscrepancyCount > 0 || rs.disputedCount > 0)
          ? ` Note: locked with ${rs.openDiscrepancyCount} open and ${rs.disputedCount} disputed reconciliation item(s).`
          : '';
      const coverage = rs && invoiceCoverageWarning(rs);
      setNotice(`Billing period locked. Historical rates and finalized charges are now read-only.${warnText}${coverage ? ' ' + coverage : ''}`);
      await loadData();
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Failed to lock billing period');
      setReconSummary(null);
      await loadData();
    } finally {
      if (mountedRef.current) {
        setLockReview(null);
        setLocking(false);
      }
    }
  }

  function updateAdjustment(field: 'departmentId' | 'amount' | 'reason', value: string) {
    if (!currentPeriod) return;
    const id = currentPeriod.id;
    setAdjustmentError(null);
    setLockReview(null);
    setAdjustmentDrafts(prev => ({ ...prev, [id]: { ...(prev[id] ?? adjustment), [field]: value } }));
  }

  async function handleCreateAdjustment(e: FormEvent) {
    e.preventDefault();
    if (!currentPeriod || periodLocked || locking || adjustmentBusy.current || missingDepartment) return;
    const id = currentPeriod.id;
    const amountPhp = Number(adjustment.amount);
    const reason = adjustment.reason.trim();
    if (!amountPhp || phpToCentavos(amountPhp) / 100 !== amountPhp) {
      setAdjustmentError({ period: id, message: 'Enter a non-zero amount with at most two decimal places.' });
      return;
    }
    if (reason.length < 3) {
      setAdjustmentError({ period: id, message: 'Enter at least three characters for the reason, excluding surrounding spaces.' });
      return;
    }
    adjustmentBusy.current = true;
    setSavingAdjustment(true);
    setAdjustmentError(null);
    setNotice('');
    setErrorMsg('');
    try {
      const data = { billingPeriodId: id, departmentId: adjustment.departmentId ? Number(adjustment.departmentId) : null,
        amountPhp, reason };
      const payload = JSON.stringify(data);
      const prior = adjustmentRetries.current.get(id);
      // Keep the same key until the server confirms this draft, even across period switches.
      const requestKey = prior?.payload === payload ? prior.key : newRequestKey();
      adjustmentRetries.current.set(id, { payload, key: requestKey });
      const receipt = await apiFetch<{ replayed?: boolean }>('/api/v1/accounting/adjustments', {
        method: 'POST', body: JSON.stringify({ ...data, requestKey }),
      });
      adjustmentRetries.current.delete(id);
      if (!mountedRef.current) return;
      setAdjustmentDrafts(prev => ({ ...prev, [id]: { ...adjustment, amount: '', reason: '' } }));
      setNotice(receipt.replayed ? 'Adjustment already recorded. No duplicate was added.' :
        `Billing adjustment added to ${formatPeriodLabel(currentPeriod.period_code)}.`);
      await loadData();
    } catch (err) {
      if (mountedRef.current) {
        setAdjustmentError({ period: id, message: err instanceof ApiError && err.status < 500 ? err.message :
          'Could not confirm this adjustment. Retry without changing the fields to avoid a duplicate.' });
      }
    } finally {
      adjustmentBusy.current = false;
      if (mountedRef.current) setSavingAdjustment(false);
    }
  }

  async function handleApplyMarkup() {
    if (applyingMarkup || !currentPeriod || periodLocked || !markupPreview?.rulesToChange ||
        markupReview !== markupPreview || refreshFailure) return;
    const pctNum = Number(markupPct);
    if (!Number.isFinite(pctNum) || pctNum < 0 || pctNum > 300) {
      setErrorMsg('Markup percentage must be between 0 and 300.');
      return;
    }
    setNotice('');
    setErrorMsg('');
    setApplyingMarkup(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        callType: string;
        newMarkupPct: number;
        patternsUpdated: number;
        rerated: number;
      }>('/api/v1/accounting/apply-markup', {
        method: 'POST',
        body: JSON.stringify({
          periodId: currentPeriod.id,
          expectedRulesRevision: markupPreview.rulesRevision,
          callType: markupCallType,
          newMarkupPct: pctNum,
        }),
      });
      if (!mountedRef.current) return;
      setNotice(
        `Applied ${res.newMarkupPct}% markup to ${CALL_TYPE_LABELS[res.callType] || res.callType}: updated ${res.patternsUpdated} tariff rule(s) and re-rated ${res.rerated} open-period call(s).`
      );
      await loadData();
    } catch (err) {
      if (!mountedRef.current) return;
      setMarkupPreview(null);
      setMarkupError(err instanceof Error ? err.message : 'Failed to apply markup');
    } finally {
      if (mountedRef.current) {
        setApplyingMarkup(false);
        setMarkupReview(null);
      }
    }
  }

  function resetNewPlan() {
    setPlanName('');
    setPlanDesc('');
    setPlanTax('12');
    setPlanLocalFree(true);
    setPlanDefault(false);
    setShowNewPlanForm(false);
  }

  async function runPlanAction(label: string, action: () => Promise<void>) {
    if (planWrite.current || savingVersion || rerating) return;
    planWrite.current = true;
    setPlanAction(label);
    setNotice('');
    setErrorMsg('');
    try {
      await action();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to update tariff plans.');
    } finally {
      planWrite.current = false;
      if (mountedRef.current) setPlanAction('');
    }
  }

  function handleCreatePlan(e: FormEvent) {
    e.preventDefault();
    if (planName.trim().length < 2) {
      setErrorMsg('Enter a tariff plan name with at least two characters.');
      document.getElementById('new-plan-name')?.focus();
      return;
    }
    void runPlanAction('Creating tariff plan…', async () => {
      const res = await apiFetch<{ id: number }>('/api/v1/tariffs/plans', {
        method: 'POST',
        body: JSON.stringify({
          name: planName.trim(), description: planDesc.trim(), taxPercent: Number(planTax),
          localCallsFree: planLocalFree, isDefault: planDefault, seedDefaultRules: true,
        }),
      });
      if (!mountedRef.current) return;
      resetNewPlan();
      setNotice('Tariff plan created with starter NDD, Mobile, IDD and Local rules.');
      await loadData(res.id);
    });
  }

  function changePlan(plan: TariffPlan, update: { localCallsFree: boolean } | { isDefault: true } | 'delete') {
    if (update !== 'delete' && 'localCallsFree' in update && Boolean(plan.local_calls_free) === update.localCallsFree) return;
    setConfirmDeletePlan(false);
    void runPlanAction(update === 'delete' ? 'Deleting tariff plan…' : 'Updating tariff plan…', async () => {
      if (!plan.revision) throw new Error('Reload Tariff Plans to review the current plan before changing it.');
      try {
        await apiFetch(`/api/v1/tariffs/plans/${plan.id}`, {
          method: update === 'delete' ? 'DELETE' : 'PUT',
          body: JSON.stringify({ expectedRevision: plan.revision, ...(update === 'delete' ? {} : update) }),
        });
      } catch (err) {
        if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
          if (mountedRef.current) setRefreshFailure({ message: err.message, planId: plan.id });
          return;
        }
        throw err;
      }
      if (!mountedRef.current) return;
      if (update === 'delete') setNotice(`Deleted tariff plan “${plan.name}”.`);
      else if ('isDefault' in update) setNotice(`“${plan.name}” is now the enterprise default.`);
      else {
        setData(prev => prev && ({
          ...prev,
          plans: prev.plans.map(p => (p.id === plan.id ? { ...p, local_calls_free: update.localCallsFree ? 1 : 0 } : p)),
        }));
        setNotice(update.localCallsFree
          ? `“${plan.name}” set to Local: Free (₱0.00). Saved local rates are preserved.`
          : `“${plan.name}” set to Local: Billed using active Local tariff rules.`);
      }
      await loadData(update === 'delete' ? null : plan.id);
    });
  }

  async function handleSaveNewVersion(versionStatus: 'published' | 'draft' = 'published') {
    if (savingVersion || planWrite.current || !selectedPlan || draftPatterns.length === 0) return;
    setNotice('');
    setErrorMsg('');
    const effFrom = versionEffectiveFrom.trim();
    const effTo = versionEffectiveTo.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effFrom)) {
      setVersionError('Enter the effective-from date as YYYY-MM-DD.');
      return;
    }
    if (effTo && !/^\d{4}-\d{2}-\d{2}$/.test(effTo)) {
      setVersionError('Enter the effective-to date as YYYY-MM-DD.');
      return;
    }
    if (effTo && effTo < effFrom) {
      setVersionError('Effective-to date must be on or after effective-from date.');
      return;
    }
    setVersionError('');
    setSavingVersion(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        versionId: number;
        versionName: string;
        status: string;
        replaced: boolean;
        rerated: number;
      }>('/api/v1/tariffs/versions', {
        method: 'POST',
        body: JSON.stringify({
          tariffPlanId: selectedPlan.id,
          effectiveFrom: effFrom,
          effectiveTo: effTo || null,
          status: versionStatus,
          expectedDraftRevision: versionStatus === 'draft' ? (editingDraft ? initialFields.revision : null) : undefined,
          note: versionNote.trim(),
          patterns: draftPatterns.map(versionRule),
        }),
      });
      if (!mountedRef.current) return;
      setNotice(
        versionStatus === 'draft'
          ? `${res.versionName} saved as draft (not active for call rating until published).`
          : `${res.versionName} ${res.replaced ? 'updated' : 'saved'}, effective ${effFrom}${effTo ? `..${effTo}` : ''}. ${res.rerated} open-period call(s) evaluated.`
      );
      setShowSaveTariffModal(false);
      await loadData(selectedPlan.id, res.versionId);
    } catch (err) {
      if (mountedRef.current) setVersionError(err instanceof Error ? err.message : 'Failed to save tariff version');
    } finally {
      if (mountedRef.current) setSavingVersion(false);
    }
  }

  async function handlePublishDraftVersion(version: RateVersion) {
    if (savingVersion || planWrite.current || !selectedPlan || !initialFields.revision || tarDirty || !editingDraft) return;
    setVersionError('');
    setNotice('');
    setErrorMsg('');
    setSavingVersion(true);
    try {
      const res = await apiFetch<{ ok: boolean; versionId: number; rerated: number }>(
        `/api/v1/tariffs/versions/${version.id}/publish`,
        { method: 'POST', body: JSON.stringify({ expectedDraftRevision: initialFields.revision }) }
      );
      if (!mountedRef.current) return;
      setShowSaveTariffModal(false);
      setNotice(`Published ${version.version_name} (eff. ${version.effective_from}). ${res.rerated} open-period call(s) evaluated.`);
      await loadData(selectedPlan.id, res.versionId);
    } catch (err) {
      if (mountedRef.current) setVersionError(err instanceof Error ? err.message : 'Failed to publish draft version');
    } finally {
      if (mountedRef.current) setSavingVersion(false);
    }
  }

  async function handleAddAreaCode(e: FormEvent) {
    e.preventDefault();
    setNotice('');
    setErrorMsg('');
    const code = newAreaCode.trim();
    const name = newAreaName.trim();
    const dg = Number(newAreaDigits);
    if (!/^0\d{1,3}$/.test(code) || name.length < 2 || !(dg >= 6 && dg <= 8)) {
      setErrorMsg('Enter a code starting with 0, an area name, and 6 to 8 subscriber digits.');
      return;
    }
    await runPlanAction('Saving area code…', async () => {
      await apiFetch('/api/v1/organization/area-codes', {
        method: 'POST',
        body: JSON.stringify({
          areaCode: code,
          areaName: name,
          region: name,
          subscriberLength: dg,
        }),
      });
      if (!mountedRef.current) return;
      setNewAreaCode('');
      setNewAreaName('');
      setAreaSearch('');
      setNotice(`Added Philippine area code ${code} (${name}) to database.`);
      await loadData(selectedPlanId);
    });
  }

  function updateDraftRule(draftKey: string, patch: Partial<DraftTariffRule>) {
    const activePlan = data?.plans.find((p) => p.id === selectedPlanId) ?? data?.plans[0] ?? null;
    setDraftPatterns((prev) =>
      prev.map((r) => {
        if (r.draftKey !== draftKey) return r;
        if (r.call_type === 'LOCAL' && activePlan?.local_calls_free) return r;
        return { ...r, ...patch };
      })
    );
  }

  // A successful write must never be retried just because the subsequent GET failed.
  if (refreshFailure && mode === 'tariffs') {
    return (
      <section className="glass-panel rounded-[18px] p-5 space-y-3 text-sm break-words">
        <h1 className="font-semibold">Refresh tariff plans to continue</h1>
        {notice && <p role="status">{notice}</p>}
        <p role="alert" className="text-red-800 dark:text-red-200">{refreshFailure.message}</p>
        <button type="button" className="glass-btn-secondary px-3 py-2" disabled={Boolean(planAction)}
          onClick={() => void runPlanAction('Refreshing…', async () => {
            setNotice(notice);
            await loadData(refreshFailure.planId, refreshFailure.versionId);
          })}>
          {planAction || 'Refresh tariff plans'}
        </button>
      </section>
    );
  }

  const title = mode === 'accounting' ? 'Call Accounting' : 'Tariff Plans';
  if (!data) return <ViewState title={title} loading="Loading billing and tariff configuration…"
    error={errorMsg} onRetry={() => { setErrorMsg(''); void loadData(); }} />;

  const selectedPlan = data.plans.find((p) => p.id === selectedPlanId) ?? data.plans[0] ?? null;
  const simResult = tariffTab !== 'sim' ? null : simFreeReason ? {
    baseCostCentavos: 0, subscriberChargeCentavos: 0, taxCentavos: 0,
    traceSteps: [[simFreeReason, formatPhp(0)] as [string, string]],
  } : currentSimPreview?.result ?? null;
  const planVersions = selectedPlan ? data.versions.filter((v) => v.tariff_plan_id === selectedPlan.id) : [];
  const activeVersion = selectedPlan
    ? planVersions.find((v) => v.is_active && v.status !== 'draft') ?? null
    : null;
  const baseVersion = (baseVersionId ? planVersions.find((v) => v.id === baseVersionId) : null) ?? activeVersion ?? planVersions[0] ?? null;
  const todayIso = data.calendar.asOf;
  const supersededDraft = (v: RateVersion) => v.status === 'draft' && planVersions.some(other =>
    other.status !== 'draft' && other.effective_from === v.effective_from && other.id > v.id);
  const draftOnDate = planVersions.find(v => v.status === 'draft' && v.effective_from === versionEffectiveFrom.trim() && !supersededDraft(v));
  const editingDraft = Boolean(draftOnDate && baseVersion?.id === draftOnDate.id && initialFields.revision);
  const canCopyVersion = Boolean(baseVersion && (supersededDraft(baseVersion)
    || (baseVersion.status !== 'draft' && !baseVersion.is_active && baseVersion.effective_from < todayIso)));
  const staleDraft = Boolean(initialFields.revision && baseVersion?.draftRevision !== initialFields.revision);
  const canPublish = tarImpact && !tarImpact.closedPeriod && !impactError && !savingVersion && !staleDraft
    && (editingDraft ? !tarDirty : tarDirty || canCopyVersion);

  const selectedDraftRule =
    draftPatterns.find((r) => r.draftKey === selectedDraftKey) ?? draftPatterns[0] ?? null;
  const isSelectedLocalFree =
    selectedDraftRule?.call_type === 'LOCAL' && Boolean(selectedPlan?.local_calls_free);
  const tariffFieldsDisabled = !canManageTariffs || isSelectedLocalFree;

  const iddProfiles = draftPatterns.filter((r) => r.call_type === 'IDD');
  const iddDefault = iddProfiles.find((r) => r.pattern === '^00') ?? iddProfiles.find((r) => r.pattern === '*');
  const iddOverview = iddDefault ?? iddProfiles[0];
  const iddTemplate = DEFAULT_DRAFT_TEMPLATES.find((r) => r.call_type === 'IDD')!;

  function openAddIddPanel() {
    const template = iddDefault ?? iddTemplate;
    const usedPatterns = new Set(iddProfiles.map((r) => r.pattern));
    const preferred =
      IDD_COUNTRIES.find((c) => c.key === 'JP' && !usedPatterns.has(c.pattern)) ??
      IDD_COUNTRIES.find((c) => !usedPatterns.has(c.pattern)) ??
      IDD_COUNTRIES[0];
    setIddDraftTemplateKey(preferred.key);
    setIddDraftName(`IDD ${preferred.name}`);
    setIddDraftPattern(preferred.pattern);
    setIddDraftCostPhp((template.initial_charge_centavos / 100).toFixed(2));
    setIddDraftMarkupPct(String(template.subscriber_markup_pct));
    setIddDraftError('');
    setShowAddIddPanel(true);
  }

  function handleSelectIddTemplate(key: string) {
    setIddDraftTemplateKey(key);
    setIddDraftError('');
    if (key === 'custom') {
      setIddDraftName('');
      setIddDraftPattern('^00');
      return;
    }
    const country = IDD_COUNTRIES.find((c) => c.key === key);
    if (!country) return;
    setIddDraftName(`IDD ${country.name}`);
    setIddDraftPattern(country.pattern);
  }

  function addIddCountry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIddDraftError('');
    const name = iddDraftName.trim();
    const pattern = iddDraftPattern.trim();
    if (!name) {
      setIddDraftError('Enter a profile name.');
      return;
    }
    const regexCheck = isSafeRegexPattern(pattern);
    if (!regexCheck.ok) {
      setIddDraftError(regexCheck.error || 'Enter a valid prefix or regular expression (e.g. ^0081).');
      return;
    }
    if (/^\^?0063(?:$|\D)/.test(pattern) || pattern === '^0063') {
      setIddDraftError('Philippine calls use domestic rates.');
      return;
    }
    if (iddProfiles.some((r) => r.pattern.trim() === pattern)) {
      setIddDraftError('This prefix / regex already has a profile.');
      return;
    }
    const costValue = Number(iddDraftCostPhp);
    const markupValue = Number(iddDraftMarkupPct);
    if (!Number.isFinite(costValue) || costValue < 0) {
      setIddDraftError('Cost per minute must be 0 or higher.');
      return;
    }
    if (!Number.isFinite(markupValue) || markupValue < 0 || markupValue > 300) {
      setIddDraftError('Markup must be between 0% and 300%.');
      return;
    }
    const costCentavos = phpToCentavos(costValue);
    const template = iddDefault ?? iddTemplate;
    const baseKey =
      'idd-' +
      pattern
        .replace(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .toLowerCase();
    const existingKeys = new Set(draftPatterns.map((r) => r.draftKey));
    const draftKey = existingKeys.has(baseKey) ? `${baseKey}-${Date.now()}` : baseKey || `idd-${Date.now()}`;
    const profile: DraftTariffRule = {
      ...template,
      draftKey,
      rate_name: name,
      call_type: 'IDD',
      pattern,
      priority: Math.min(999, Math.max(template.priority + 1, 40)),
      initial_charge_centavos: costCentavos,
      initial_interval_sec: 60,
      subsequent_charge_centavos: costCentavos,
      subsequent_interval_sec: 60,
      subscriber_markup_pct: markupValue,
      enabled: true,
    };
    setDraftPatterns((rules) => [...rules, profile]);
    setSelectedDraftKey(profile.draftKey);
    setIddDraftError('');
    setShowAddIddPanel(false);
  }

  const currentPeriod = data.periods.find((p) => p.id === selectedPeriodId) ?? data.periods[0] ?? null;
  const openPeriod = data.periods.find((p) => p.status === 'open') ?? currentPeriod;

  const filteredAreas = (data.areaCodes ?? []).filter((a) => {
    const q = areaSearch.trim().toLowerCase();
    if (!q) return true;
    return `${a.area_code} ${a.area_name} ${a.region}`.toLowerCase().includes(q);
  });

  // Never show the last response under a different month or proposal.
  const chargeback = chargebackResult?.period?.id === currentPeriod?.id ? chargebackResult : null;
  const markupPreview = previewResult && previewResult.periodId === currentPeriod?.id &&
    previewResult.callType === markupCallType && markupPct.trim() && previewResult.newMarkupPct === Number(markupPct)
    ? previewResult : null;
  const shownMarkups = markupPreview?.activeMarkups ?? currentMarkups;
  const periodLocked = currentPeriod?.status === 'locked' || chargeback?.period?.status === 'locked'
    || markupPreview?.periodStatus === 'locked';
  const previewPending = Boolean(markupPct.trim() && Number(markupPct) >= 0 && Number(markupPct) <= 300
    && !markupError && !markupPreview && !applyingMarkup);
  const review = chargeback?.revision && reconSummary?.revision && reconSummary.billingPeriodId === currentPeriod?.id
    ? { chargeback: chargeback.revision, reconciliation: reconSummary.revision } : null;
  const reviewCurrent = review && lockReview && review.chargeback === lockReview.chargeback &&
    review.reconciliation === lockReview.reconciliation;
  const adjustment = (currentPeriod && adjustmentDrafts[currentPeriod.id]) ?? { departmentId: '', amount: '', reason: '' };
  const unfinishedAdjustment = Boolean(adjustment.amount || adjustment.reason);
  const lockDisabled = !review || locking || unfinishedAdjustment || savingAdjustment || applyingMarkup || rerating;
  const chargebackState = chargeback ? 'No department chargeback activity recorded for this billing period.'
    : chargebackError ? <div role="alert" className="flex flex-wrap items-center justify-center gap-2 text-red-700 dark:text-red-300">
        {chargebackError}
        <button type="button" className="glass-btn-secondary px-3 py-2" onClick={() => setChargebackRetry(v => v + 1)}>
          Retry chargeback
        </button>
      </div> : <span role="status">Loading chargeback…</span>;
  const { departments } = data;
  const missingDepartment = adjustment.departmentId !== '' &&
    !departments.some(d => String(d.id) === adjustment.departmentId);
  const periodAdjustments = chargeback?.adjustments ?? data.adjustments.filter((a) => !currentPeriod || a.period_code === currentPeriod.period_code);
  const statementRow =
    statementDeptId !== null && chargeback
      ? chargeback.rows.find((r) => r.departmentId === statementDeptId) ?? null
      : null;
  const statementAdjustments = statementRow
    ? periodAdjustments.filter((a) => a.department_id === statementRow.departmentId)
    : [];
  const hasLockedPeriodActivity = Boolean(
    chargeback &&
      (chargeback.rows.some((r) => r.totalCalls > 0 || r.adjustmentCentavos !== 0) ||
        chargeback.unallocatedAdjustmentCentavos !== 0 ||
        periodAdjustments.length > 0)
  );

  const busy = savingVersion || locking || Boolean(planAction) || (mode === 'tariffs' && rerating);
  return (
    <>
    <Modal open={!!markupReview && (applyingMarkup || (markupReview === markupPreview && !periodLocked))}
      onClose={() => { if (!applyingMarkup) setMarkupReview(null); }}
      ariaLabelledBy="markup-review-title" size="sm" panelClassName="p-5 space-y-4">
      {markupReview && <>
        <h2 id="markup-review-title" className="font-semibold">Review markup change</h2>
        <p className="text-sm">
          Set {CALL_TYPE_LABELS[markupReview.callType]} markup to {markupReview.newMarkupPct}% on{' '}
          {markupReview.rulesToChange} active rule(s) across all plans and country profiles.
          Only open calls in {formatPeriodLabel(markupReview.periodCode)} will be re-rated.
        </p>
        <p className="glass-notice rounded-xl p-3 text-sm">
          Projected total for {markupReview.callCount} billed call(s), including VAT, changes from{' '}
          <strong>{formatPhp(markupReview.currentTotalCentavos)}</strong> to{' '}
          <strong>{formatPhp(markupReview.projectedTotalCentavos)}</strong>.
        </p>
        <div className="flex flex-wrap justify-end gap-2 text-xs">
          <button type="button" autoFocus disabled={applyingMarkup} className="glass-btn-secondary px-3 py-2"
            onClick={() => setMarkupReview(null)}>Cancel</button>
          <button type="button" disabled={applyingMarkup} className="glass-btn-primary px-3 py-2"
            onClick={handleApplyMarkup}>{applyingMarkup ? 'Applying…' : 'Confirm markup'}</button>
        </div>
      </>}
    </Modal>
    <Modal open={!!periodToRerate} onClose={() => { if (!rerating) setPeriodToRerate(null); }}
      ariaLabelledBy="rerate-period" size="sm" panelClassName="p-5 space-y-4">
      <h2 id="rerate-period" className="font-semibold">Re-rate {periodToRerate && formatPeriodLabel(periodToRerate.period_code)}?</h2>
      <p className="text-sm">Recalculate charges for open calls in this period across all sites and all plans
        using saved tariffs effective on the call date. Locked periods are unchanged.</p>
      <div className="flex flex-wrap justify-end gap-2 text-xs">
        <button type="button" autoFocus disabled={rerating} className="glass-btn-secondary px-3 py-2"
          onClick={() => setPeriodToRerate(null)}>Cancel</button>
        <button type="button" disabled={rerating} className="glass-btn-primary px-3 py-2"
          onClick={() => periodToRerate && void handleRerate(periodToRerate)}>
          {rerating ? 'Re-rating…' : 'Re-rate period'}
        </button>
      </div>
    </Modal>
    {mode !== 'tariffs' && planAction && <p role="status" className="glass-notice px-4 py-2 text-xs rounded-[14px]">{planAction}</p>}
    {refreshFailure && (
      <section className="glass-panel rounded-[18px] p-5 space-y-3 text-sm break-words">
        <h1 className="font-semibold">Refresh billing data to continue</h1>
        {notice && <p role="status">{notice}</p>}
        {errorMsg && <p role="alert">{errorMsg}</p>}
        <p role="alert" className="text-red-800 dark:text-red-200">
          Billing data could not be refreshed. {refreshFailure.message} Refreshing will not repeat the last action.
        </p>
        <button type="button" autoFocus disabled={refreshingBilling} className="glass-btn-secondary px-3 py-2"
          onClick={async () => {
            setRefreshingBilling(true);
            try { await loadData(); }
            finally { if (mountedRef.current) setRefreshingBilling(false); }
          }}>
          {refreshingBilling ? 'Refreshing…' : 'Refresh billing data'}
        </button>
      </section>
    )}
    {/* Keep invoice and adjustment drafts mounted while stale totals are unavailable. */}
    <div className="space-y-5" hidden={!!refreshFailure} aria-busy={busy} inert={busy || !!refreshFailure}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            {title}
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            {mode === 'accounting'
              ? 'Rating, chargebacks, billing periods and adjustments. Cost and billed price are kept separately.'
              : 'Set the provider cost and the company markup for each call classification. Save a change as a new version when prices change.'}
          </p>
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {mode === 'accounting' ? (
            <>
              {canManageTariffs && (
                <button
                  type="button"
                  disabled={creatingPeriod}
                  aria-expanded={showOpenMonthForm}
                  onClick={() => setShowOpenMonthForm((s) => !s)}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0"
                >
                  <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>Open Month</span>
                </button>
              )}
              {canRerate && currentPeriod && !periodLocked && (
                <button
                  type="button"
                  disabled={rerating || savingAdjustment || creatingPeriod}
                  onClick={() => setPeriodToRerate(currentPeriod)}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0"
                >
                  <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>{rerating ? 'Re-rating…' : 'Re-rate Open Period'}</span>
                </button>
              )}
            </>
          ) : (
            <>
              {data.plans.length > 0 && (
                <select
                  aria-label="Tariff plan"
                  value={selectedPlan?.id ? String(selectedPlan.id) : ''}
                  onChange={(e) => {
                    setNotice('');
                    setErrorMsg('');
                    switchPlan(data, Number(e.target.value));
                  }}
                  className="glass-input min-w-0 max-w-full truncate px-3 py-1.5 text-xs rounded-[11px] font-medium"
                >
                  {data.plans.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name} {p.is_default ? '(Default)' : ''}{planDrafts.current.has(p.id) ? ' · Unsaved' : ''}
                    </option>
                  ))}
                </select>
              )}
              {canManageTariffs && (
                <button
                  type="button"
                  aria-expanded={showNewPlanForm}
                  onClick={() => setShowNewPlanForm((s) => !s)}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0"
                >
                  <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>{showNewPlanForm ? 'Hide form' : newPlanDirty ? 'Resume new plan' : 'New Plan'}</span>
                </button>
              )}
              {canRerate && openPeriod?.status === 'open' && (
                <button
                  type="button"
                  disabled={rerating}
                  onClick={() => setPeriodToRerate(openPeriod)}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0"
                >
                  <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>{rerating ? 'Re-rating…' : `Re-rate ${formatPeriodLabel(openPeriod.period_code)} · All plans`}</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {mode === 'accounting' && (currentPeriod || notice || errorMsg) && (
        <div className="flex flex-wrap items-center gap-3">
          {currentPeriod && (
            <Tabs
              idPrefix="billing"
              ariaLabel="Billing periods"
              value={String(currentPeriod.id)}
              onChange={id => switchPeriod(Number(id))}
              items={data.periods.map(p => ({
                id: String(p.id),
                label: formatPeriodLabel(p.period_code) + (p.status === 'locked' ? ' (locked)' : ' (open)'),
              }))}
            />
          )}
          <WorkspaceFeedback notice={notice} error={errorMsg} />
        </div>
      )}

      {mode === 'accounting' ? (
        <div {...(currentPeriod && tabPanelProps('billing', String(currentPeriod.id)))} className="space-y-5">
          {/* Optional Open New Billing Period Form */}
          {showOpenMonthForm && canManageTariffs && (
            <form
              onSubmit={handleCreatePeriod}
              className="glass-panel rounded-[18px] p-4 flex flex-wrap items-end justify-between gap-3 text-xs"
            >
              <div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">Open Monthly Billing Period</div>
                <div className="text-slate-600 dark:text-slate-400">
                  Create a new open accounting period in YYYY-MM format for SMDR call rating and chargebacks.
                </div>
              </div>
              <fieldset disabled={creatingPeriod} className="flex flex-wrap min-w-0 max-sm:w-full items-center gap-2 disabled:opacity-70">
                <input
                  autoFocus
                  type="text"
                  required
                  aria-label="Billing period code (YYYY-MM)"
                  pattern="\d{4}-(0[1-9]|1[0-2])"
                  title="Format: YYYY-MM (e.g. 2027-01)"
                  placeholder="YYYY-MM"
                  value={newPeriodCode}
                  onChange={(e) => setNewPeriodCode(e.target.value)}
                  className="glass-input w-full sm:w-28 px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                />
                <button
                  type="submit"
                  className="glass-btn-primary px-3 py-1.5 rounded-[11px] font-semibold whitespace-nowrap"
                >
                  {creatingPeriod ? 'Creating…' : 'Create Period'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowOpenMonthForm(false)}
                  className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap"
                >
                  Cancel
                </button>
              </fieldset>
            </form>
          )}

          {/* Locked Period Banner (mirrors uploaded HTML locked view) */}
          {currentPeriod && periodLocked && (
            <div className="glass-notice px-4 py-3 text-xs rounded-[14px] border-emerald-500/30 bg-emerald-500/12 text-emerald-900 dark:text-emerald-200">
              {formatPeriodLabel(currentPeriod.period_code)} was locked on{' '}
              <span className="font-medium">{formatShortDate(currentPeriod.locked_at)}</span>
              {currentPeriod.locked_by ? ` by ${currentPeriod.locked_by}` : ''} and its statements were issued.
              Finalized periods never change when a tariff does.
            </div>
          )}

          {/* Show tables when period is open OR when a locked period contains historical call/adjustment records */}
          {currentPeriod && (!periodLocked || hasLockedPeriodActivity) && (
            <>
              {/* Chargeback by Department */}
              <section className="glass-panel rounded-[18px] overflow-hidden">
                <div className="px-4 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Chargeback by department
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {formatPeriodLabel(currentPeriod.period_code)}, {currentPeriod.start_date} to {currentPeriod.end_date}. Cost against billed price, plus approved adjustments.
                    </p>
                  </div>

                  <div className="flex items-center gap-2 text-xs">
                    {periodLocked ? (
                      <span className="inline-flex items-center gap-1.5 font-medium text-slate-600 dark:text-slate-300">
                        <Lock aria-hidden="true" className="w-3.5 h-3.5" />
                        <span>Locked</span>
                      </span>
                    ) : (
                      canManageTariffs &&
                      (reviewCurrent ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-amber-700 dark:text-amber-300 font-medium">
                            {reconSummary && invoiceCoverageWarning(reconSummary)}{' '}
                            {reconSummary?.unreconciledPeriod
                              ? `No carrier invoice reconciled for ${formatPeriodLabel(currentPeriod.period_code)}. Lock anyway? Rates and adjustments become read-only.`
                              : reconSummary && (reconSummary.openDiscrepancyCount > 0 || reconSummary.disputedCount > 0)
                                ? `${reconSummary.openDiscrepancyCount} open and ${reconSummary.disputedCount} disputed reconciliation item(s) remain. Lock ${formatPeriodLabel(currentPeriod.period_code)} anyway?`
                                : `Lock ${formatPeriodLabel(currentPeriod.period_code)}? Rates and adjustments become read-only.`}
                          </span>
                          <button
                            type="button"
                            disabled={lockDisabled}
                            onClick={() => handleLockPeriod(currentPeriod.id)}
                            className="glass-btn-primary px-3 py-1.5 rounded-[11px] font-semibold whitespace-nowrap"
                          >
                            {locking ? 'Locking…' : 'Lock period'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setLockReview(null)}
                            className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={lockDisabled}
                            onClick={() => setLockReview(review)}
                            className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-60"
                          >
                            <Lock aria-hidden="true" className="w-3.5 h-3.5" />
                            <span>Lock period</span>
                          </button>
                          {unfinishedAdjustment && !savingAdjustment && (
                            <span className="app-muted max-w-xs">
                              Add or clear your{' '}
                              <button type="button" className="underline font-medium"
                                onClick={() => adjustmentAmount.current?.focus()}>unfinished adjustment</button>{' '}
                              before locking.
                            </span>
                          )}
                          {!review && !unfinishedAdjustment && <span className="max-w-xs text-slate-600 dark:text-slate-400">
                            {chargebackError ? 'Retry chargeback before locking.' : !chargeback
                              ? 'Waiting for chargeback totals.' : 'Finish carrier review and load the latest summary before locking.'}
                          </span>}
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="md:hidden divide-y divide-[var(--glass-line)] text-xs">
                  {!chargeback || chargeback.rows.length === 0 ? (
                    <div className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                      {chargebackState}
                    </div>
                  ) : null}
                  {chargeback && (
                    <>
                      {chargeback.rows.map((row) => {
                        const isStmtOpen = statementDeptId === row.departmentId;
                        return (
                          <div
                            key={row.departmentId}
                            className={`px-4 py-3 space-y-2 ${isStmtOpen ? 'bg-[var(--accent-soft)]' : ''}`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                  {row.departmentName}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {row.division}
                                  {row.costCenterCode ? ` · ${row.costCenterCode}` : ''}
                                </div>
                              </div>
                              <div className="text-right shrink-0">
                                <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                  Total due
                                </div>
                                {onNavigateCalls && row.totalCalls > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onNavigateCalls({
                                        view: 'calls',
                                        departmentId: row.departmentId,
                                        departmentName: row.departmentName,
                                        billingPeriodId: currentPeriod.id,
                                        periodLabel: formatPeriodLabel(currentPeriod.period_code),
                                        defaultDrawerTab: 'accounting',
                                        scopeLabel: `${row.departmentName} · ${formatPeriodLabel(currentPeriod.period_code)}`,
                                      })
                                    }
                                    className="min-h-6 font-mono tabular-nums text-sm font-semibold text-[var(--dashboard-accent)] hover:underline"
                                  >
                                    {formatPhp(row.totalDueCentavos)}
                                  </button>
                                ) : (
                                  <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100">
                                    {formatPhp(row.totalDueCentavos)}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                              <div className="flex items-center gap-3 font-mono tabular-nums">
                                <span>
                                  {row.billableCalls.toLocaleString()} billable
                                </span>
                                <span>{formatDurationCompact(row.durationSec)}</span>
                                <span>VAT {formatPhp(row.taxCentavos)}</span>
                              </div>
                              <div className="inline-flex items-center gap-1.5">
                                {onNavigateCalls && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onNavigateCalls({
                                        view: 'calls',
                                        departmentId: row.departmentId,
                                        departmentName: row.departmentName,
                                        billingPeriodId: currentPeriod.id,
                                        periodLabel: formatPeriodLabel(currentPeriod.period_code),
                                        defaultDrawerTab: 'accounting',
                                        scopeLabel: `${row.departmentName} · ${formatPeriodLabel(currentPeriod.period_code)}`,
                                      })
                                    }
                                    className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-[9px] text-xs font-medium whitespace-nowrap"
                                  >
                                    <ExternalLink aria-hidden="true" className="w-3 h-3" />
                                    <span>Calls</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setStatementDeptId(isStmtOpen ? null : row.departmentId)}
                                  className="glass-btn-secondary px-2.5 py-1 rounded-[9px] text-xs font-medium whitespace-nowrap"
                                >
                                  {isStmtOpen ? 'Hide' : 'Statement'}
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                      {chargeback.unallocatedAdjustmentCentavos !== 0 && (
                        <div className="px-4 py-2.5 bg-[var(--glass-sunken)] flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            Unallocated Adjustments
                          </span>
                          <span className="font-mono tabular-nums font-semibold">
                            {formatSignedPhp(chargeback.unallocatedAdjustmentCentavos)}
                          </span>
                        </div>
                      )}
                      {chargeback.totals && (
                        <div className="px-4 py-3 glass-subsurface flex items-center justify-between gap-2 font-semibold text-slate-900 dark:text-slate-100">
                          <span>Period Total ({chargeback.totals.billableCalls.toLocaleString()} billable)</span>
                          <span className="font-mono tabular-nums">
                            {formatPhp(chargeback.totals.totalDueCentavos)}
                          </span>
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Department chargeback table"
                  className="hidden md:block overflow-x-auto"
                >
                  <table className="w-full text-xs">
                    <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                      <tr>
                        <th className="text-left px-4 py-2.5 font-medium">Department</th>
                        <th className="text-left px-3 py-2.5 font-medium">Cost center</th>
                        <th className="text-right px-3 py-2.5 font-medium">Billable calls</th>
                        <th className="text-right px-3 py-2.5 font-medium">Duration</th>
                        <th className="text-right px-3 py-2.5 font-medium">Cost</th>
                        <th className="text-right px-3 py-2.5 font-medium">Billed price</th>
                        <th className="text-right px-3 py-2.5 font-medium">VAT</th>
                        <th className="text-right px-3 py-2.5 font-medium">Adjustments</th>
                        <th className="text-right px-3 py-2.5 font-medium">Total due</th>
                        <th className="relative text-right px-4 py-2.5 font-medium"><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--glass-line)]">
                      {!chargeback || chargeback.rows.length === 0 ? (
                        <tr>
                          <td colSpan={10} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                            {chargebackState}
                          </td>
                        </tr>
                      ) : (
                        chargeback.rows.map((row) => {
                          const isStmtOpen = statementDeptId === row.departmentId;
                          return (
                            <tr
                              key={row.departmentId}
                              className={isStmtOpen ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--glass-hover)]'}
                            >
                              <td className="px-4 py-2.5">
                                <div className="font-medium text-slate-900 dark:text-slate-100">{row.departmentName}</div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">{row.division}</div>
                              </td>
                              <td className="px-3 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                {row.costCenterCode || '—'}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                {onNavigateCalls && row.billableCalls > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onNavigateCalls({
                                        view: 'calls',
                                        departmentId: row.departmentId,
                                        departmentName: row.departmentName,
                                        billingPeriodId: currentPeriod.id,
                                        periodLabel: formatPeriodLabel(currentPeriod.period_code),
                                        billingStatus: 'RATED',
                                        defaultDrawerTab: 'accounting',
                                        scopeLabel: `${row.departmentName} · ${formatPeriodLabel(currentPeriod.period_code)} · Billable`,
                                      })
                                    }
                                    title="Open exact billable calls and rating calculations"
                                    className="font-mono tabular-nums text-[var(--dashboard-accent)] hover:underline cursor-pointer"
                                  >
                                    {row.billableCalls.toLocaleString()}
                                  </button>
                                ) : (
                                  row.billableCalls.toLocaleString()
                                )}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                {formatDurationCompact(row.durationSec)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                {formatPhp(row.baseCostCentavos)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                {formatPhp(row.subscriberChargeCentavos)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                {formatPhp(row.taxCentavos)}
                              </td>
                              <td
                                className={`px-3 py-2.5 text-right font-mono tabular-nums ${
                                  row.adjustmentCentavos < 0 ? 'text-emerald-700 dark:text-emerald-400' : ''
                                }`}
                              >
                                {formatSignedPhp(row.adjustmentCentavos)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                                {onNavigateCalls && row.totalCalls > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onNavigateCalls({
                                        view: 'calls',
                                        departmentId: row.departmentId,
                                        departmentName: row.departmentName,
                                        billingPeriodId: currentPeriod.id,
                                        periodLabel: formatPeriodLabel(currentPeriod.period_code),
                                        defaultDrawerTab: 'accounting',
                                        scopeLabel: `${row.departmentName} · ${formatPeriodLabel(currentPeriod.period_code)}`,
                                      })
                                    }
                                    title="Open matching calls for this department total"
                                    className="font-mono tabular-nums font-semibold text-[var(--dashboard-accent)] hover:underline cursor-pointer"
                                  >
                                    {formatPhp(row.totalDueCentavos)}
                                  </button>
                                ) : (
                                  formatPhp(row.totalDueCentavos)
                                )}
                              </td>
                              <td className="px-4 py-2.5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  {onNavigateCalls && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onNavigateCalls({
                                          view: 'calls',
                                          departmentId: row.departmentId,
                                          departmentName: row.departmentName,
                                          billingPeriodId: currentPeriod.id,
                                          periodLabel: formatPeriodLabel(currentPeriod.period_code),
                                          defaultDrawerTab: 'accounting',
                                          scopeLabel: `${row.departmentName} · ${formatPeriodLabel(currentPeriod.period_code)}`,
                                        })
                                      }
                                      title="Open exact matching calls with tariff version, matched rule, and calculation trace"
                                      className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-[9px] text-xs font-medium whitespace-nowrap shrink-0"
                                    >
                                      <ExternalLink aria-hidden="true" className="w-3 h-3" />
                                      <span>Calls</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setStatementDeptId(isStmtOpen ? null : row.departmentId)}
                                    className="glass-btn-secondary px-2.5 py-1 rounded-[9px] text-xs font-medium whitespace-nowrap shrink-0"
                                  >
                                    {isStmtOpen ? 'Hide' : 'Statement'}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                      {chargeback && chargeback.unallocatedAdjustmentCentavos !== 0 && (
                        <tr className="bg-[var(--glass-sunken)]">
                          <td colSpan={7} className="px-4 py-2 text-slate-700 dark:text-slate-300 font-medium">
                            Unallocated Enterprise-Wide Adjustments
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono tabular-nums font-medium ${
                              chargeback.unallocatedAdjustmentCentavos < 0 ? 'text-emerald-700 dark:text-emerald-400' : ''
                            }`}
                          >
                            {formatSignedPhp(chargeback.unallocatedAdjustmentCentavos)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold">
                            {formatSignedPhp(chargeback.unallocatedAdjustmentCentavos)}
                          </td>
                          <td className="px-4 py-2" />
                        </tr>
                      )}
                    </tbody>
                    {chargeback?.totals && (
                      <tfoot className="glass-subsurface border-t border-[var(--glass-line-2)] font-semibold text-slate-900 dark:text-slate-100">
                        <tr>
                          <td className="px-4 py-2.5">Total</td>
                          <td className="px-3 py-2.5" />
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {chargeback.totals.billableCalls.toLocaleString()}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {formatDurationCompact(chargeback.totals.durationSec)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {formatPhp(chargeback.totals.baseCostCentavos)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {formatPhp(chargeback.totals.subscriberChargeCentavos)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {formatPhp(chargeback.totals.taxCentavos)}
                          </td>
                          <td
                            className={`px-3 py-2.5 text-right font-mono tabular-nums ${
                              chargeback.totals.adjustmentCentavos + chargeback.unallocatedAdjustmentCentavos < 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : ''
                            }`}
                          >
                            {formatSignedPhp(
                              chargeback.totals.adjustmentCentavos + chargeback.unallocatedAdjustmentCentavos
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--dashboard-accent)]">
                            {formatPhp(chargeback.totals.totalDueCentavos)}
                          </td>
                          <td className="px-4 py-2.5" />
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </section>

              {/* Internal Chargeback Statement (shown when user clicks Statement on a department) */}
              {statementRow && (
                <section className="glass-panel rounded-[18px] overflow-hidden">
                  <div className="px-4 py-3.5 border-b border-[var(--glass-line)] flex items-start justify-between gap-4">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Internal chargeback statement
                      </h2>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        {formatPeriodLabel(currentPeriod.period_code)}, {currentPeriod.start_date} to {currentPeriod.end_date} ({currentPeriod.status}). Not a tax invoice.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {onNavigateCalls && (
                        <button
                          type="button"
                          onClick={() =>
                            onNavigateCalls({
                              view: 'calls',
                              departmentId: statementRow.departmentId,
                              departmentName: statementRow.departmentName,
                              billingPeriodId: currentPeriod.id,
                              periodLabel: formatPeriodLabel(currentPeriod.period_code),
                              defaultDrawerTab: 'accounting',
                              scopeLabel: `${statementRow.departmentName} · ${formatPeriodLabel(currentPeriod.period_code)}`,
                            })
                          }
                          className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1 rounded-[9px] text-xs font-semibold whitespace-nowrap shrink-0"
                        >
                          <ExternalLink aria-hidden="true" className="w-3 h-3" />
                          <span>View Exact Calls</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setStatementDeptId(null)}
                        className="glass-btn-secondary px-3 py-1 rounded-[9px] text-xs font-medium whitespace-nowrap shrink-0"
                      >
                        Close
                      </button>
                    </div>
                  </div>

                  <div className="p-4 space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">Department</div>
                        <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                          {statementRow.departmentName}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">Division</div>
                        <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                          {statementRow.division}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">Cost center</div>
                        <div className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                          {statementRow.costCenterCode || '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">Billable calls</div>
                        <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                          {statementRow.billableCalls.toLocaleString()} ({statementRow.totalCalls.toLocaleString()} total)
                        </div>
                      </div>
                    </div>

                    <div tabIndex={0} role="region" aria-label="Department statement category breakdown table" className="glass-subsurface border rounded-[12px] overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="border-b border-[var(--glass-line)] text-slate-600 dark:text-slate-400">
                          <tr>
                            <th className="text-left px-4 py-2 font-medium">Category</th>
                            <th className="text-right px-3 py-2 font-medium">Calls</th>
                            <th className="text-right px-3 py-2 font-medium">Billable duration</th>
                            <th className="text-right px-3 py-2 font-medium">Cost</th>
                            <th className="text-right px-4 py-2 font-medium">Charge</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--glass-line)]">
                          {(!statementRow.categories || statementRow.categories.length === 0) &&
                          statementAdjustments.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="px-4 py-4 text-center text-slate-500 dark:text-slate-400">
                                No billable calls or adjustments recorded for this department in {formatPeriodLabel(currentPeriod.period_code)}.
                              </td>
                            </tr>
                          ) : (
                            <>
                              {(statementRow.categories ?? []).map((cat) => {
                                const canDrillCategory = Boolean(onNavigateCalls && cat.calls > 0);
                                const drillCategory = () =>
                                  onNavigateCalls?.({
                                    view: 'calls',
                                    departmentId: statementRow.departmentId,
                                    departmentName: statementRow.departmentName,
                                    billingPeriodId: currentPeriod.id,
                                    periodLabel: formatPeriodLabel(currentPeriod.period_code),
                                    destinationType: cat.callType,
                                    billingStatus: 'RATED',
                                    defaultDrawerTab: 'accounting',
                                    scopeLabel: `${statementRow.departmentName} · ${CALL_TYPE_LABELS[cat.callType] || cat.callType} · ${formatPeriodLabel(currentPeriod.period_code)}`,
                                  });
                                return (
                                  <tr
                                    key={cat.callType}
                                    onClick={canDrillCategory ? drillCategory : undefined}
                                    className={canDrillCategory ? 'hover:bg-[var(--glass-hover)] cursor-pointer' : undefined}
                                  >
                                    <td className="px-4 py-2 font-medium text-slate-900 dark:text-slate-100">
                                      <span className="inline-flex items-center gap-1.5">
                                        <span>{CALL_TYPE_LABELS[cat.callType] || cat.callType}</span>
                                        {canDrillCategory && (
                                          <ExternalLink aria-hidden="true" className="w-3 h-3 text-[var(--dashboard-accent)] opacity-75" />
                                        )}
                                      </span>
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                                      {canDrillCategory ? (
                                        <span className="text-[var(--dashboard-accent)] underline-offset-2 hover:underline">
                                          {cat.calls.toLocaleString()}
                                        </span>
                                      ) : (
                                        cat.calls.toLocaleString()
                                      )}
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                                      {formatDurationCompact(cat.durationSec)}
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                                      {formatPhp(cat.baseCostCentavos)}
                                    </td>
                                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                                      {formatPhp(cat.subscriberChargeCentavos)}
                                    </td>
                                  </tr>
                                );
                              })}
                              {statementRow.taxCentavos > 0 && (
                                <tr>
                                  <td className="px-4 py-2 text-slate-700 dark:text-slate-300">VAT</td>
                                  <td className="px-3 py-2" />
                                  <td className="px-3 py-2" />
                                  <td className="px-3 py-2" />
                                  <td className="px-4 py-2 text-right font-mono tabular-nums">
                                    {formatPhp(statementRow.taxCentavos)}
                                  </td>
                                </tr>
                              )}
                              {statementAdjustments.map((adj) => (
                                <tr key={adj.id}>
                                  <td className="px-4 py-2 text-slate-800 dark:text-slate-200">
                                    Adjustment: {adj.reason}
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                      {formatShortDate(adj.created_at)} · {adj.created_by}
                                    </div>
                                  </td>
                                  <td className="px-3 py-2" />
                                  <td className="px-3 py-2" />
                                  <td className="px-3 py-2" />
                                  <td
                                    className={`px-4 py-2 text-right font-mono tabular-nums ${
                                      adj.amount_centavos < 0 ? 'text-emerald-700 dark:text-emerald-400' : ''
                                    }`}
                                  >
                                    {formatSignedPhp(adj.amount_centavos)}
                                  </td>
                                </tr>
                              ))}
                            </>
                          )}
                        </tbody>
                        <tfoot className="border-t border-[var(--glass-line-2)] font-semibold text-slate-900 dark:text-slate-100">
                          <tr>
                            <td className="px-4 py-2.5">Total due</td>
                            <td className="px-3 py-2.5" />
                            <td className="px-3 py-2.5" />
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                              {formatPhp(statementRow.baseCostCentavos)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--dashboard-accent)]">
                              {formatPhp(statementRow.totalDueCentavos)}
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>
                </section>
              )}

              <CallVolumeTrendsPanel
                periodId={currentPeriod.id}
                periodLabel={formatPeriodLabel(currentPeriod.period_code)}
                refreshVersion={trendsVersion}
                departments={departments}
                userRole={userRole}
                onNavigateCalls={onNavigateCalls}
              />

              {/* Bottom 2-Column Row: Adjustments & Markup Change Preview (mirrors uploaded HTML) */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Adjustments */}
                <section className="glass-panel rounded-[18px] overflow-hidden flex flex-col">
                  <div className="px-4 py-3.5 border-b border-[var(--glass-line)]">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Adjustments</h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">Approved financial corrections</p>
                  </div>

                  <div tabIndex={0} role="region" aria-label="Billing adjustments table" className="overflow-x-auto flex-1">
                    <table className="w-full text-xs">
                      <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                        <tr>
                          <th className="text-left px-4 py-2 font-medium">Date</th>
                          <th className="text-left px-3 py-2 font-medium">Department</th>
                          <th className="text-left px-3 py-2 font-medium">Reason</th>
                          <th className="text-right px-4 py-2 font-medium">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--glass-line)]">
                        {periodAdjustments.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                              No adjustments posted for {formatPeriodLabel(currentPeriod.period_code)}.
                            </td>
                          </tr>
                        ) : (
                          periodAdjustments.map((adj) => (
                            <tr key={adj.id}>
                              <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap text-slate-600 dark:text-slate-400">
                                {formatShortDate(adj.created_at)}
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap font-medium text-slate-900 dark:text-slate-100">
                                {adj.department_name || 'Enterprise-wide'}
                              </td>
                              <td className="px-3 py-2.5">
                                <div className="text-slate-900 dark:text-slate-100">{adj.reason}</div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">{adj.created_by}</div>
                              </td>
                              <td
                                className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                                  adj.amount_centavos < 0 ? 'text-emerald-700 dark:text-emerald-400' : ''
                                }`}
                              >
                                {formatSignedPhp(adj.amount_centavos)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  {canManageTariffs && (
                    <form
                      onSubmit={handleCreateAdjustment} aria-label="Billing adjustment"
                      className="p-4 border-t border-[var(--glass-line)] glass-subsurface flex flex-wrap items-end gap-2.5 text-xs"
                    >
                      {adjustmentError?.period === currentPeriod.id && (
                        <p role="alert" className="basis-full text-red-700 dark:text-red-300">{adjustmentError.message}</p>
                      )}
                      {missingDepartment && <p role="alert" className="basis-full text-red-700 dark:text-red-300">
                        The selected department is no longer available. Choose where to apply this adjustment.
                      </p>}
                      <label className="flex flex-col gap-1 min-w-0 w-full sm:w-auto sm:min-w-[130px] max-w-full">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Department</span>
                        <select
                          value={adjustment.departmentId}
                          disabled={periodLocked || locking || savingAdjustment}
                          onChange={(e) => updateAdjustment('departmentId', e.target.value)}
                          className="glass-input px-2.5 py-1.5 rounded-[11px] disabled:opacity-60"
                        >
                          {adjustmentError?.period === currentPeriod.id && (
                        <p role="alert" className="basis-full text-red-700 dark:text-red-300">{adjustmentError.message}</p>
                      )}
                      {missingDepartment && <option value={adjustment.departmentId} disabled>Unavailable department</option>}
                          <option value="">Enterprise-wide</option>
                          {departments.map((d) => (
                            <option key={d.id} value={String(d.id)}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex flex-col gap-1 w-full sm:w-48">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">
                          Amount (PHP, negative for credit)
                        </span>
                        <input
                          ref={adjustmentAmount}
                          type="number"
                          min={-1000000}
                          max={1000000}
                          step="0.01"
                          required
                          disabled={periodLocked || locking || savingAdjustment}
                          placeholder="-50.00"
                          value={adjustment.amount}
                          onChange={(e) => updateAdjustment('amount', e.target.value)}
                          className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                        />
                      </label>
                      <label className="flex flex-col gap-1 flex-auto w-full sm:w-auto min-w-[160px]">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Reason</span>
                        <input
                          type="text"
                          required
                          minLength={3}
                          maxLength={200}
                          disabled={periodLocked || locking || savingAdjustment}
                          placeholder="Reason for the change"
                          value={adjustment.reason}
                          onChange={(e) => updateAdjustment('reason', e.target.value)}
                          className="glass-input px-2.5 py-1.5 rounded-[11px] disabled:opacity-60"
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={periodLocked || locking || savingAdjustment || missingDepartment}
                        className="glass-btn-secondary w-full sm:w-auto px-3.5 py-1.5 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-50"
                      >
                        {savingAdjustment ? 'Adding…' : 'Add'}
                      </button>
                    </form>
                  )}
                </section>

                {/* Markup Change Preview */}
                <section className="glass-panel rounded-[18px] overflow-hidden flex flex-col">
                  <div className="px-4 py-3.5 border-b border-[var(--glass-line)]">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Markup change preview
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Preview a single markup across all active plans and country profiles.
                    </p>
                  </div>

                  <div className="p-4 space-y-4 flex-1 flex flex-col justify-between text-xs">
                    <div className="space-y-4">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Call type</span>
                          <select
                            disabled={applyingMarkup}
                            value={markupCallType}
                            onChange={(e) =>
                              setMarkupCallType(e.target.value as 'LOCAL' | 'NDD' | 'MOBILE' | 'IDD')
                            }
                            className="glass-input px-2.5 py-1.5 rounded-[11px]"
                          >
                            <option value="LOCAL">Local</option>
                            <option value="NDD">NDD</option>
                            <option value="MOBILE">Mobile</option>
                            <option value="IDD">IDD</option>
                          </select>
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">New markup (%)</span>
                          <input
                            type="number"
                            step="0.01"
                            min={0}
                            max={300}
                            placeholder="Enter percentage"
                            disabled={applyingMarkup}
                            value={markupPct}
                            onChange={(e) => setMarkupPct(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                      </div>

                      {shownMarkups.length > 1 ? (
                        <p className="glass-notice rounded-xl p-3">
                          Active markups range from {shownMarkups[0]}% to {shownMarkups.at(-1)}%.
                          Enter a percentage to preview replacing them with one rate.
                        </p>
                      ) : shownMarkups.length === 0 && (
                        <p>No active rules for this call type.</p>
                      )}
                      {previewPending && <p role="status" className="app-muted">Calculating markup preview…</p>}
                      {markupError && (
                        <div role="alert" className="flex items-center flex-wrap gap-2 text-red-700 dark:text-red-300">
                          {markupError}
                          {Number(markupPct) >= 0 && Number(markupPct) <= 300 && (
                            <button type="button" className="glass-btn-secondary px-3 py-2" onClick={() => setMarkupRetry(n => n + 1)}>
                              Refresh preview
                            </button>
                          )}
                        </div>
                      )}

                      <div className="glass-subsurface border rounded-[14px] p-4 flex flex-wrap items-center gap-6">
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Billed now</div>
                          <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                            {markupPreview ? formatPhp(markupPreview.currentTotalCentavos) : '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">With new markup</div>
                          <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                            {markupPreview ? formatPhp(markupPreview.projectedTotalCentavos) : '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Change</div>
                          <div
                            className={`text-sm font-semibold font-mono tabular-nums mt-1 ${
                              (markupPreview?.deltaTotalCentavos ?? 0) > 0
                                ? 'text-amber-700 dark:text-amber-300'
                                : (markupPreview?.deltaTotalCentavos ?? 0) < 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {markupPreview
                              ? `${markupPreview.deltaTotalCentavos > 0 ? '+' : markupPreview.deltaTotalCentavos < 0 ? '-' : ''}${formatPhp(Math.abs(markupPreview.deltaTotalCentavos))}`
                              : '—'}
                          </div>
                        </div>
                      </div>

                      <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                        {markupPreview && <>
                          {markupPreview.callCount} billed {CALL_TYPE_LABELS[markupCallType]} call(s) in{' '}
                          {formatPeriodLabel(currentPeriod.period_code)}.{' '}
                          {periodLocked ? 'Locked calls keep their existing rates.' : canManageTariffs && <>
                            Applying this markup updates {markupPreview.rulesToChange} active rule(s) across all plans
                            and re-rates open calls in this period.
                          </>}
                        </>}
                      </p>
                    </div>

                    {canManageTariffs && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => setMarkupReview(markupPreview)}
                          disabled={
                            periodLocked ||
                            applyingMarkup || savingAdjustment || creatingPeriod || rerating ||
                            !markupPreview ||
                            markupPreview.rulesToChange === 0
                          }
                          className="glass-btn-secondary px-3.5 py-2 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-50"
                        >
                          {applyingMarkup
                            ? 'Applying markup...'
                            : markupPreview ? `Apply ${markupPreview.newMarkupPct}% to ${CALL_TYPE_LABELS[markupCallType]}` : 'Apply markup'}
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              </div>

              {canViewReconciliation && (
                <CarrierReconciliationPanel
                  key={currentPeriod.id}
                  periodId={currentPeriod.id}
                  periodCode={currentPeriod.period_code}
                  periodLabel={formatPeriodLabel(currentPeriod.period_code)}
                  periodLocked={periodLocked}
                  canEdit={canManageTariffs}
                  refreshKey={reviewRefresh}
                  onSummaryChange={setReconSummary}
                />
              )}
            </>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {/* Sub-tab bar + Plan settings toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs<typeof tariffTab>
              idPrefix="tariffs"
              ariaLabel="Tariffs sections"
              value={tariffTab}
              onChange={id => { setConfirmDeletePlan(false); setTariffTab(id); }}
              items={[
                { id: 'rates', label: 'Rates and markup' },
                { id: 'cls', label: 'Dialing classifier' },
                { id: 'sim', label: 'Costing simulator' },
              ]}
            />

            <WorkspaceFeedback notice={planAction || notice} error={errorMsg} />

            {selectedPlan && tariffTab === 'rates' && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  role="switch"
                  aria-label="Local call billing"
                  aria-checked={!selectedPlan.local_calls_free}
                  disabled={!canManageTariffs || Boolean(planAction) || savingVersion || rerating}
                  onClick={() => changePlan(selectedPlan, { localCallsFree: !selectedPlan.local_calls_free })}
                  className="glass-seg glass-seg-switch"
                >
                  <span aria-hidden="true" className="glass-seg-thumb" />
                  <span
                    data-active={selectedPlan.local_calls_free ? 'true' : undefined}
                    className={`glass-seg-switch-label ${
                      selectedPlan.local_calls_free ? '' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <span aria-hidden="true" className="invisible col-start-1 row-start-1 font-[650]">
                      Local: Free
                    </span>
                    <span className="col-start-1 row-start-1">Local: Free</span>
                  </span>
                  <span
                    data-active={!selectedPlan.local_calls_free ? 'true' : undefined}
                    className={`glass-seg-switch-label ${
                      !selectedPlan.local_calls_free ? '' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <span aria-hidden="true" className="invisible col-start-1 row-start-1 font-[650]">
                      Local: Billed
                    </span>
                    <span className="col-start-1 row-start-1">Local: Billed</span>
                  </span>
                </button>
                {canManageTariffs && !selectedPlan.is_default && (
                  <>
                    <button
                      type="button"
                      onClick={() => changePlan(selectedPlan, { isDefault: true })}
                      className="glass-btn-secondary px-2.5 py-1.5 rounded-[11px] font-medium whitespace-nowrap"
                    >
                      Set Default
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeletePlan(true)}
                      className="glass-btn-secondary p-2 text-slate-500 hover:text-red-600 rounded-[11px]"
                      aria-label="Delete tariff plan"
                      title="Delete tariff plan"
                    >
                      <Trash2 aria-hidden="true" className="w-4 h-4" />
                    </button>
                    <Modal open={confirmDeletePlan} onClose={() => setConfirmDeletePlan(false)}
                      ariaLabelledBy="delete-plan-title" size="sm" panelClassName="p-5 space-y-4 overflow-y-auto text-sm">
                      <h2 className="font-semibold break-words" id="delete-plan-title">Delete “{selectedPlan.name}”?</h2>
                      <p>This removes all versions and clears the following assignments. This cannot be undone.</p>
                      <dl className="grid grid-cols-[1fr_auto] gap-2 tabular-nums">
                        <dt>Tariff versions</dt><dd>{planVersions.length}</dd>
                        <dt>PBX systems</dt><dd>{selectedPlan.assignedControllers}</dd>
                        <dt>Trunk groups</dt><dd>{selectedPlan.assignedTrunks}</dd>
                      </dl>
                      {tarDirty && <p className="text-amber-800 dark:text-amber-200">Unsaved edits to this plan will also be lost.</p>}
                      <div className="flex flex-wrap justify-end gap-2">
                        <button type="button" className="glass-btn-secondary px-3 py-2" onClick={() => setConfirmDeletePlan(false)}>
                          Cancel
                        </button>
                        <button type="button" className="glass-btn-secondary px-3 py-2 text-red-700 dark:text-red-300"
                          onClick={() => changePlan(selectedPlan, 'delete')}>
                          Delete plan
                        </button>
                      </div>
                    </Modal>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Optional Create New Tariff Plan Form */}
          {showNewPlanForm && canManageTariffs && (
            <form onSubmit={handleCreatePlan} aria-label="Create tariff plan" className="glass-panel rounded-[18px] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Create Carrier-Neutral Tariff Plan
                </h2>
                <button
                  type="button"
                  onClick={() => setShowNewPlanForm(false)}
                  className="p-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                  aria-label="Close form"
                >
                  <X aria-hidden="true" className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div>
                  <label htmlFor="new-plan-name" className="block text-slate-600 dark:text-slate-400 mb-1">Tariff Plan Name</label>
                  <input
                    id="new-plan-name" autoFocus minLength={2} maxLength={80}
                    type="text"
                    required
                    placeholder="e.g. Executive SIP Outbound Plan"
                    value={planName}
                    onChange={(e) => setPlanName(e.target.value)}
                    className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="new-plan-desc" className="block text-slate-600 dark:text-slate-400 mb-1">Description</label>
                  <input
                    id="new-plan-desc" maxLength={240}
                    type="text"
                    placeholder="Outbound NDD, Mobile, IDD rate schedule"
                    value={planDesc}
                    onChange={(e) => setPlanDesc(e.target.value)}
                    className="glass-input w-full px-2.5 py-1.5 rounded-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="new-plan-tax" className="block text-slate-600 dark:text-slate-400 mb-1">Default VAT (%)</label>
                  <input
                    id="new-plan-tax" required step={1}
                    type="number"
                    min={0}
                    max={50}
                    value={planTax}
                    onChange={(e) => setPlanTax(e.target.value)}
                    className="glass-input w-full px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="flex flex-wrap items-center gap-5">
                  <label className="inline-flex items-center gap-2">
                    <input type="checkbox" checked={planLocalFree} onChange={(e) => setPlanLocalFree(e.target.checked)} />
                    <span>Include Local Calls Free (₱0.00)</span>
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input type="checkbox" checked={planDefault} onChange={(e) => setPlanDefault(e.target.checked)} />
                    <span>Set as Enterprise Default Plan</span>
                  </label>
                </div>
                {newPlanDirty && (
                  <button type="button" onClick={() => { resetNewPlan(); setErrorMsg(''); }} className="glass-btn-secondary px-3 py-2">
                    Discard new plan
                  </button>
                )}
                <button type="submit" className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[11px] font-semibold">
                  <Check aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>Save Tariff Plan</span>
                </button>
              </div>
            </form>
          )}

          {/* Sub-Tab 1: Rates and markup */}
          {tariffTab === 'rates' && (
            <div {...tabPanelProps('tariffs', tariffTab)} className="@container space-y-5">
              {/* Overview Table: Tariff by call classification */}
              <section className="glass-panel rounded-[18px] overflow-hidden">
                <div className="px-4 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Tariff by call classification
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      The dialing classifier gives each outbound call one classification. Select a row to edit, or add country-specific IDD profiles.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {selectedPlan && (
                      <span className="text-xs text-slate-600 dark:text-slate-400">
                        {selectedPlan.name} · Default VAT {selectedPlan.tax_percent}%
                      </span>
                    )}
                    {selectedPlan && canManageTariffs && !iddDefault && draftPatterns.length < 100 && (
                      <button type="button" className="glass-btn-secondary px-3 py-1.5 text-xs rounded-[11px]" onClick={() => {
                        setDraftPatterns((rules) => [...rules, { ...iddTemplate, tax_percent: selectedPlan.tax_percent }]);
                        setSelectedDraftKey(iddTemplate.draftKey);
                      }}>Add standard IDD profile</button>
                    )}
                    {selectedPlan && canManageTariffs && (
                      <button
                        type="button"
                        disabled={draftPatterns.length >= 100}
                        onClick={() => (showAddIddPanel ? setShowAddIddPanel(false) : openAddIddPanel())}
                        className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] text-xs font-medium whitespace-nowrap disabled:opacity-50"
                      >
                        <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                        <span>Add country / IDD profile</span>
                      </button>
                    )}
                  </div>
                </div>

                {selectedPlan && canManageTariffs && showAddIddPanel && (
                  <form
                    className="px-4 py-3.5 border-b border-[var(--glass-line)] glass-subsurface space-y-3"
                    onSubmit={addIddCountry}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        New IDD Country Profile Template
                      </h3>
                      <button
                        type="button"
                        aria-label="Close"
                        onClick={() => setShowAddIddPanel(false)}
                        className="p-1 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-[var(--glass-hover)]"
                      >
                        <X aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(220px,2fr)_minmax(150px,1.2fr)_minmax(130px,1fr)_minmax(120px,0.9fr)_auto] gap-3 items-end text-xs">
                      <label className="flex flex-col gap-1 min-w-0">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Country template</span>
                        <select
                          aria-label="Country template"
                          value={iddDraftTemplateKey}
                          onChange={(e) => handleSelectIddTemplate(e.target.value)}
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        >
                          {IDD_COUNTRIES.map((c) => (
                            <option key={c.key} value={c.key}>
                              {c.name} ({c.prefix})
                            </option>
                          ))}
                          <option value="custom">Custom prefix / regex</option>
                        </select>
                      </label>
                      <label className="flex flex-col gap-1 min-w-0">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Profile name</span>
                        <input
                          type="text"
                          required
                          maxLength={70}
                          value={iddDraftName}
                          onChange={(e) => setIddDraftName(e.target.value)}
                          placeholder="IDD Japan"
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        />
                      </label>
                      <label className="flex flex-col gap-1 min-w-0">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Prefix / Regex</span>
                        <input
                          type="text"
                          required
                          maxLength={60}
                          value={iddDraftPattern}
                          onChange={(e) => {
                            setIddDraftError('');
                            setIddDraftPattern(e.target.value);
                          }}
                          placeholder="^0081"
                          className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-1 min-w-0">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Cost / min (PHP)</span>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          required
                          value={iddDraftCostPhp}
                          onChange={(e) => setIddDraftCostPhp(e.target.value)}
                          className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                        />
                      </label>
                      <div className="flex items-end gap-2">
                        <label className="flex flex-col gap-1 w-20">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Markup %</span>
                          <input
                            type="number"
                            min={0}
                            max={300}
                            step="0.01"
                            required
                            value={iddDraftMarkupPct}
                            onChange={(e) => setIddDraftMarkupPct(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                        <button
                          type="submit"
                          disabled={draftPatterns.length >= 100}
                          className="glass-btn-primary px-3.5 py-1.5 rounded-[11px] font-semibold whitespace-nowrap disabled:opacity-50"
                        >
                          Add
                        </button>
                      </div>
                    </div>
                    {iddDraftError && (
                      <p role="alert" className="text-[11px] text-red-700 dark:text-red-300">
                        {iddDraftError}
                      </p>
                    )}
                  </form>
                )}

                <div tabIndex={0} role="region" aria-label="Tariff by call classification table" className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                      <tr>
                        <th className="text-left px-4 py-2.5 font-medium">Call classification</th>
                        <th className="text-left px-3 py-2.5 font-medium">Matches</th>
                        <th className="text-right px-3 py-2.5 font-medium">Cost for 60s</th>
                        <th className="text-right px-3 py-2.5 font-medium">Markup</th>
                        <th className="text-right px-3 py-2.5 font-medium">Billed for 60s incl. VAT</th>
                        <th className="text-right px-4 py-2.5 font-medium">Open rated calls · all plans</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--glass-line)]">
                      {draftPatterns.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                            No outbound tariff rules loaded for this plan yet.
                          </td>
                        </tr>
                      ) : (
                        draftPatterns.map((r) => {
                          const isSelected = selectedDraftRule === r;
                          const localFree = r.call_type === 'LOCAL' && selectedPlan?.local_calls_free === 1;
                          const isRemovableIdd = Boolean(
                            canManageTariffs && r.call_type === 'IDD' && iddDefault && r !== iddDefault
                          );
                          const sample = safeTariffAmounts(versionRule(r)) ? computeDraftRuleSample(r, 60, localFree) : null;
                          const callCount = data.ratedCallCounts?.[r.call_type] ?? 0;
                          return (
                            <tr
                              key={r.draftKey}
                              onClick={() => setSelectedDraftKey(r.draftKey)}
                              className={`cursor-pointer ${
                                isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--glass-hover)]'
                              }`}
                            >
                              <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                {CALL_TYPE_LABELS[r.call_type] || r.call_type}
                                {localFree && (
                                  <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 ml-1.5">
                                    · Free in plan
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2.5 text-slate-700 dark:text-slate-300">
                                <div className="inline-flex items-center gap-2">
                                  <button type="button" aria-pressed={isSelected}
                                    className="rounded-md text-left font-medium underline-offset-4 hover:underline focus-visible:underline"
                                    onClick={event => { event.stopPropagation(); setSelectedDraftKey(r.draftKey); }}>
                                    {r.rate_name}
                                  </button>
                                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                    ({r.pattern})
                                  </span>
                                  {isRemovableIdd && (
                                    <button
                                      type="button"
                                      aria-label={`Remove ${r.rate_name}`}
                                      title={`Remove ${r.rate_name}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setDraftPatterns((rules) => rules.filter((item) => item.draftKey !== r.draftKey));
                                        if (selectedDraftKey === r.draftKey) {
                                          setSelectedDraftKey(iddDefault!.draftKey);
                                        }
                                      }}
                                      className="p-1 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10"
                                    >
                                      <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums">{sample ? formatPhp(sample.baseCostCentavos) : 'Check rate'}</td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                {localFree
                                  ? '0%'
                                  : `${r.subscriber_markup_pct}%${r.fixed_fee_centavos > 0 ? ` + ${formatPhp(r.fixed_fee_centavos)}` : ''}`}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                                {sample ? formatPhp(sample.totalCentavos) : 'Check rate'}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                                {callCount.toLocaleString()}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* 2-Column Grid: Edit <CallType> tariff + Price preview, <CallType> */}
              {selectedPlan && selectedDraftRule && (
                <div className="grid grid-cols-1 gap-5 @min-[860px]:grid-cols-2 @min-[860px]:gap-y-0">
                  {/* Left: Edit Tariff Draft */}
                  <section className="glass-panel rounded-[18px] min-w-0 overflow-hidden @min-[860px]:grid @min-[860px]:row-span-2 @min-[860px]:grid-rows-subgrid">
                    <div className="px-4 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h2 ref={editorHeading} tabIndex={-1} className="scroll-mt-24 text-sm font-semibold text-slate-900 dark:text-slate-100">
                          Edit {CALL_TYPE_LABELS[selectedDraftRule.call_type] || selectedDraftRule.call_type} tariff
                        </h2>
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          {baseVersion?.version_name ?? 'New tariff'} ·{' '}
                          <span
                            className={`font-medium ${
                              tarDirty ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {tarDirty ? 'Unsaved changes' : editingDraft ? 'Draft saved' : 'All changes saved'}
                          </span>
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <div className="glass-seg" role="group" aria-label="Call classification">
                          {TARIFF_CLASS_ORDER.filter((cls) => draftPatterns.some((p) => p.call_type === cls)).map((cls) => {
                            const matching = draftPatterns.filter((p) => p.call_type === cls);
                            const isPressed = selectedDraftRule.call_type === cls;
                            return (
                              <button
                                key={cls}
                                type="button"
                                aria-pressed={isPressed}
                                onClick={() => setSelectedDraftKey((cls === 'IDD' ? iddOverview : matching[0]).draftKey)}
                                className="glass-seg-btn text-slate-700 dark:text-slate-300"
                              >
                                {CALL_TYPE_LABELS[cls] || cls}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col gap-4 p-4 text-xs">

                      {selectedDraftRule.call_type !== 'IDD' && draftPatterns.filter((p) => p.call_type === selectedDraftRule.call_type).length > 1 && (
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Rule in classification</span>
                          <select
                            aria-label="Rule in classification"
                            value={selectedDraftRule.draftKey}
                            onChange={(e) => setSelectedDraftKey(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px]"
                          >
                            {draftPatterns
                              .filter((p) => p.call_type === selectedDraftRule.call_type)
                              .map((p) => (
                                <option key={p.draftKey} value={p.draftKey}>
                                  {p.rate_name} · {p.pattern}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}

                      {selectedDraftRule.call_type === 'IDD' && canManageTariffs && iddDefault && selectedDraftRule !== iddDefault && (
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-600 dark:text-slate-400">
                            Editing <span className="font-medium text-slate-900 dark:text-slate-100">{selectedDraftRule.rate_name}</span>{' '}
                            <span className="font-mono text-[11px]">({selectedDraftRule.pattern})</span>
                          </span>
                          <button type="button" className="text-red-700 dark:text-red-400 hover:underline whitespace-nowrap" onClick={() => {
                            setDraftPatterns((rules) => rules.filter((r) => r.draftKey !== selectedDraftRule.draftKey));
                            setSelectedDraftKey(iddDefault.draftKey);
                          }}>Remove from draft</button>
                        </div>
                      )}

                      <div key={selectedDraftRule.draftKey} className="glass-subsurface rounded-[14px] p-4 border border-[var(--glass-line)]">
                        <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-3">
                          What the provider charges (your cost)
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3.5 gap-y-3">
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">Initial charge (PHP)</span>
                            <CentavosInput
                              centavos={isSelectedLocalFree ? 0 : selectedDraftRule.initial_charge_centavos}
                              disabled={tariffFieldsDisabled}
                              onChangeCentavos={(next) =>
                                updateDraftRule(selectedDraftRule.draftKey, { initial_charge_centavos: next })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                            />
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">Initial interval (s)</span>
                            <DraftNumberInput
                              min={1}
                              step={1}
                              integer
                              disabled={tariffFieldsDisabled}
                              value={selectedDraftRule.initial_interval_sec}
                              onChangeValue={(next) =>
                                updateDraftRule(selectedDraftRule.draftKey, {
                                  initial_interval_sec: next,
                                })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                            />
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">Then per interval (PHP)</span>
                            <CentavosInput
                              centavos={isSelectedLocalFree ? 0 : selectedDraftRule.subsequent_charge_centavos}
                              disabled={tariffFieldsDisabled}
                              onChangeCentavos={(next) =>
                                updateDraftRule(selectedDraftRule.draftKey, { subsequent_charge_centavos: next })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                            />
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">Interval length (s)</span>
                            <DraftNumberInput
                              min={1}
                              step={1}
                              integer
                              disabled={tariffFieldsDisabled}
                              value={selectedDraftRule.subsequent_interval_sec}
                              onChangeValue={(next) =>
                                updateDraftRule(selectedDraftRule.draftKey, {
                                  subsequent_interval_sec: next,
                                })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                            />
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">Connection fee (PHP)</span>
                            <CentavosInput
                              centavos={isSelectedLocalFree ? 0 : selectedDraftRule.connection_fee_centavos}
                              disabled={tariffFieldsDisabled}
                              onChangeCentavos={(next) =>
                                updateDraftRule(selectedDraftRule.draftKey, { connection_fee_centavos: next })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                            />
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">Minimum charge (PHP)</span>
                            <CentavosInput
                              centavos={isSelectedLocalFree ? 0 : selectedDraftRule.minimum_charge_centavos}
                              disabled={tariffFieldsDisabled}
                              onChangeCentavos={(next) =>
                                updateDraftRule(selectedDraftRule.draftKey, { minimum_charge_centavos: next })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                            />
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">Free below (s)</span>
                            <DraftNumberInput
                              min={0}
                              step={1}
                              integer
                              disabled={tariffFieldsDisabled}
                              value={selectedDraftRule.min_duration_sec}
                              onChangeValue={(next) =>
                                updateDraftRule(selectedDraftRule.draftKey, {
                                  min_duration_sec: next,
                                })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                            />
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Calls shorter than this are not billed
                            </span>
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">Rounding</span>
                            <select
                              disabled={tariffFieldsDisabled}
                              value={selectedDraftRule.rounding_mode}
                              onChange={(e) =>
                                updateDraftRule(selectedDraftRule.draftKey, {
                                  rounding_mode: e.target.value as 'ceil' | 'proportional',
                                })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] disabled:opacity-60"
                            >
                              <option value="ceil">Round up</option>
                              <option value="proportional">Exact seconds</option>
                            </select>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Whole interval or exact seconds
                            </span>
                          </label>
                        </div>
                      </div>

                      <div key={`markup-${selectedDraftRule.draftKey}`} className="glass-subsurface rounded-[14px] p-4 border border-[var(--glass-line)]">
                        <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-3">
                          Your markup
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">Markup (%)</span>
                            <DraftNumberInput
                              min={0}
                              max={300}
                              step="0.01"
                              disabled={tariffFieldsDisabled}
                              value={isSelectedLocalFree ? 0 : selectedDraftRule.subscriber_markup_pct}
                              onChangeValue={(next) =>
                                updateDraftRule(selectedDraftRule.draftKey, {
                                  subscriber_markup_pct: next,
                                })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                            />
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Added to the cost of each call
                            </span>
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">Fixed fee per call (PHP)</span>
                            <CentavosInput
                              centavos={isSelectedLocalFree ? 0 : selectedDraftRule.fixed_fee_centavos}
                              disabled={tariffFieldsDisabled}
                              onChangeCentavos={(next) =>
                                updateDraftRule(selectedDraftRule.draftKey, { fixed_fee_centavos: next })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                            />
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Added after the percentage
                            </span>
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">VAT (%)</span>
                            <DraftNumberInput
                              min={0}
                              max={50}
                              step="0.01"
                              disabled={tariffFieldsDisabled}
                              value={isSelectedLocalFree ? 0 : selectedDraftRule.tax_percent}
                              onChangeValue={(next) =>
                                updateDraftRule(selectedDraftRule.draftKey, {
                                  tax_percent: next,
                                })
                              }
                              className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums disabled:opacity-60"
                            />
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Applied to subscriber charge
                            </span>
                          </label>
                        </div>
                      </div>

                      <div className="mt-auto glass-notice px-3 py-2.5 rounded-[12px] text-xs text-slate-700 dark:text-slate-300">
                        {freeReason(selectedDraftRule, Boolean(selectedPlan?.local_calls_free)) ??
                          `Billed price includes provider cost, markup, the fixed fee and ${selectedDraftRule.tax_percent}% VAT. Markup and VAT are rounded to whole centavos.`}
                      </div>
                    </div>
                  </section>

                  {/* Right: Price preview for selected classification */}
                  <section className="glass-panel rounded-[18px] min-w-0 overflow-hidden @min-[860px]:grid @min-[860px]:row-span-2 @min-[860px]:grid-rows-subgrid">
                    <div className="px-4 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          Price preview, {CALL_TYPE_LABELS[selectedDraftRule.call_type] || selectedDraftRule.call_type}
                        </h2>
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          {selectedDraftRule.call_type === 'IDD' && selectedDraftRule !== iddDefault
                            ? `${selectedDraftRule.rate_name} · What different call lengths cost and bill under this tariff`
                            : 'What different call lengths cost and bill under this tariff'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            applyDraftRuleToSimulator(selectedDraftRule);
                            setTariffTab('sim');
                          }}
                          className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[11px] text-xs font-medium whitespace-nowrap"
                        >
                          <Play aria-hidden="true" className="w-3 h-3" />
                          <span>Try in simulator</span>
                        </button>
                        {canManageTariffs && (
                          <button
                            type="button"
                            onClick={() => setShowSaveTariffModal(true)}
                            className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] text-xs font-semibold whitespace-nowrap shrink-0"
                          >
                            <Check aria-hidden="true" className="w-3.5 h-3.5" />
                            <span>Save tariff changes</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {!safeTariffAmounts(versionRule(selectedDraftRule)) ? (
                      <p role="alert" className="p-4 text-xs text-red-700 dark:text-red-300">
                        Charges are too large to calculate safely. Reduce the rate or increase the interval.
                      </p>
                    ) : (
                    <div className="flex min-w-0 flex-col justify-between gap-4 pb-4">
                      <div tabIndex={0} role="region" aria-label="Tariff price preview table" className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                            <tr>
                              <th className="text-left px-4 py-2.5 font-medium">Call length</th>
                              <th className="text-right px-3 py-2.5 font-medium">Cost</th>
                              <th className="text-right px-3 py-2.5 font-medium">Markup</th>
                              <th className="text-right px-3 py-2.5 font-medium">VAT ({isSelectedLocalFree ? 0 : selectedDraftRule.tax_percent}%)</th>
                              <th className="text-right px-4 py-2.5 font-medium">Billed price</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--glass-line)]">
                            {MATRIX_DURATIONS.map((d) => {
                              const localFree =
                                selectedDraftRule.call_type === 'LOCAL' && selectedPlan?.local_calls_free === 1;
                              const calc = computeDraftRuleSample(selectedDraftRule, d.sec, Boolean(localFree));
                              return (
                                <tr key={d.label}>
                                  <td className="px-4 py-2.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                                    {d.label}
                                  </td>
                                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                    {formatPhp(calc.baseCostCentavos)}
                                  </td>
                                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                                    {formatPhp(calc.markupTotalCentavos)}
                                  </td>
                                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                                    {formatPhp(calc.taxCentavos)}
                                  </td>
                                  <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-[var(--dashboard-accent)]">
                                    {formatPhp(calc.totalCentavos)}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {(() => {
                        const localFree =
                          selectedDraftRule.call_type === 'LOCAL' && selectedPlan?.local_calls_free === 1;
                        const curve = MATRIX_DURATIONS.map((d) => ({
                          label: d.label,
                          ...computeDraftRuleSample(selectedDraftRule, d.sec, Boolean(localFree)),
                        }));
                        const costColor = documentTheme.dark ? '#38bdf8' : '#0284c7';
                        const billedColor = chartTheme.accent;
                        const maxPhp = Math.max(
                          ...curve.map((c) => Math.max(c.baseCostCentavos, c.totalCentavos) / 100),
                          0
                        );
                        return (
                          <div className="px-4">
                            <EChartPanel
                              height={210}
                              dark={documentTheme.dark}
                              label={`Cost curve for ${selectedDraftRule.rate_name}`}
                              option={{
                                animationDuration: 300,
                                tooltip: {
                                  ...chartTheme.tooltip,
                                  trigger: 'axis',
                                  formatter: (params: unknown) => {
                                    const items = Array.isArray(params) ? params : [];
                                    if (!items.length) return '';
                                    const title = String((items[0] as { axisValueLabel?: string }).axisValueLabel ?? '');
                                    return formatChartTooltipHtml(
                                      chartTheme,
                                      `Call length ${title}`,
                                      items.map((item) => {
                                        const entry = item as { color?: string; seriesName?: string; value?: number };
                                        const centavos = Math.round(Number(entry.value ?? 0) * 100);
                                        return {
                                          name: String(entry.seriesName ?? ''),
                                          value: formatPhp(centavos),
                                          color: typeof entry.color === 'string' ? entry.color : chartTheme.accent,
                                        };
                                      })
                                    );
                                  },
                                },
                                legend: {
                                  top: 0,
                                  icon: 'roundRect',
                                  itemWidth: 10,
                                  itemHeight: 4,
                                  textStyle: { color: chartTheme.muted, fontSize: 11 },
                                  data: ['Provider Cost', 'Billed (incl. VAT)'],
                                },
                                grid: { left: 54, right: 18, top: 32, bottom: 26 },
                                xAxis: {
                                  type: 'category',
                                  boundaryGap: false,
                                  data: curve.map((c) => c.label),
                                  axisLine: { lineStyle: { color: chartTheme.axisLine } },
                                  axisTick: { show: false },
                                  axisLabel: { color: chartTheme.axisLabel, fontSize: 11, fontFamily: 'monospace' },
                                },
                                yAxis: {
                                  type: 'value',
                                  min: 0,
                                  splitNumber: 3,
                                  axisLine: { show: false },
                                  axisTick: { show: false },
                                  splitLine: { lineStyle: { color: chartTheme.splitLine } },
                                  axisLabel: {
                                    color: chartTheme.axisLabel,
                                    fontSize: 11,
                                    fontFamily: 'monospace',
                                    formatter: (val: number) =>
                                      maxPhp > 0 && maxPhp < 10
                                        ? `₱${val.toFixed(2)}`
                                        : `₱${Math.round(val).toLocaleString()}`,
                                  },
                                },
                                series: [
                                  {
                                    name: 'Provider Cost',
                                    type: 'line',
                                    smooth: false,
                                    symbol: 'circle',
                                    symbolSize: 6,
                                    itemStyle: { color: costColor },
                                    lineStyle: { width: 2, type: 'dashed', color: costColor },
                                    data: curve.map((c) => Number((c.baseCostCentavos / 100).toFixed(2))),
                                  },
                                  {
                                    name: 'Billed (incl. VAT)',
                                    type: 'line',
                                    smooth: false,
                                    symbol: 'circle',
                                    symbolSize: 6,
                                    itemStyle: { color: billedColor },
                                    lineStyle: { width: 2.5, color: billedColor },
                                    areaStyle: {
                                      color: {
                                        type: 'linear',
                                        x: 0,
                                        y: 0,
                                        x2: 0,
                                        y2: 1,
                                        colorStops: [
                                          { offset: 0, color: rgbaFromHex(billedColor, documentTheme.dark ? 0.28 : 0.2) },
                                          { offset: 1, color: rgbaFromHex(billedColor, 0.01) },
                                        ],
                                      },
                                    },
                                    data: curve.map((c) => Number((c.totalCentavos / 100).toFixed(2))),
                                  },
                                ],
                              }}
                            />
                          </div>
                        );
                      })()}

                      <div className="px-4">
                        <div className="glass-notice px-3 py-2.5 rounded-[12px] text-xs text-slate-700 dark:text-slate-300">
                          Enter the prices on your own provider bill, then set the markup the company wants to apply. The app does not depend on which provider carries the call.
                        </div>
                      </div>
                    </div>
                    )}
                  </section>
                </div>
              )}

              {/* Save tariff changes modal */}
              <Modal
                open={showSaveTariffModal && Boolean(selectedPlan && selectedDraftRule)}
                onClose={() => { if (!savingVersion) setShowSaveTariffModal(false); }}
                ariaLabelledBy="save-tariff-modal-title"
                size="lg"
              >
                <div className="px-5 py-4 border-b border-[var(--glass-line)] flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 id="save-tariff-modal-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Save tariff changes
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      {editingDraft
                        ? `Editing ${baseVersion?.version_name}. Save edits to the draft before publishing.`
                        : 'Publishing recalculates open calls within the effective dates.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    disabled={savingVersion}
                    onClick={() => setShowSaveTariffModal(false)}
                    className="p-1.5 rounded-[10px] text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-[var(--glass-hover)]"
                  >
                    <X aria-hidden="true" className="w-4 h-4" />
                  </button>
                </div>

                <div className="p-5 space-y-4 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`font-medium ${
                        tarDirty ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {tarDirty ? 'Unsaved changes' : editingDraft ? 'Draft saved' : 'All changes saved'}
                    </span>
                    {activeVersion && (
                      <>
                        <span className="text-slate-400" aria-hidden="true">·</span>
                        <span className="text-slate-600 dark:text-slate-400">
                          In force today: {activeVersion.version_name}, effective {activeVersion.effective_from}
                        </span>
                      </>
                    )}
                  </div>

                  {errorMsg && (
                    <div
                      role="alert"
                      className="px-3.5 py-2.5 rounded-[12px] border border-red-400/40 bg-red-500/15 text-red-900 dark:text-red-200"
                    >
                      {errorMsg}
                    </div>
                  )}

                  <div className="flex flex-wrap items-end gap-3">
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-slate-600 dark:text-slate-400">Effective from</span>
                      <input
                        type="text"
                        value={versionEffectiveFrom}
                        onChange={(e) => setVersionEffectiveFrom(e.target.value)}
                        placeholder="YYYY-MM-DD"
                        className="glass-input w-36 px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-slate-600 dark:text-slate-400">Effective to (optional)</span>
                      <input
                        type="text"
                        value={versionEffectiveTo}
                        onChange={(e) => setVersionEffectiveTo(e.target.value)}
                        placeholder="Open-ended"
                        className="glass-input w-36 px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                      />
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        title={`Enterprise date in ${data.calendar.timeZone}`}
                        onClick={() => setVersionEffectiveFrom(todayIso)}
                        className="glass-btn-secondary px-2.5 py-1.5 rounded-[11px] font-medium whitespace-nowrap"
                      >
                        Today
                      </button>
                      {openPeriod && (
                        <button
                          type="button"
                          onClick={() => setVersionEffectiveFrom(openPeriod.start_date)}
                          className="glass-btn-secondary px-2.5 py-1.5 rounded-[11px] font-medium whitespace-nowrap"
                        >
                          Start of this billing period
                        </button>
                      )}
                    </div>
                    <label className="flex flex-col gap-1 flex-1 min-w-[220px]">
                      <span className="text-[11px] text-slate-600 dark:text-slate-400">Note for the history</span>
                      <input
                        type="text"
                        maxLength={240}
                        value={versionNote}
                        onChange={(e) => setVersionNote(e.target.value)}
                        placeholder="For example: provider price increase"
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      />
                    </label>
                  </div>

                  <div className="glass-subsurface px-3.5 py-2.5 rounded-[12px] text-xs text-slate-600 dark:text-slate-400">
                    {!/^\d{4}-\d{2}-\d{2}$/.test(versionEffectiveFrom.trim()) ? (
                      <span>Enter a date as YYYY-MM-DD to see its effect.</span>
                    ) : impactError ? (
                      <div role="alert" className="flex items-center flex-wrap gap-2 text-red-700 dark:text-red-300">
                        {impactError}
                        <button type="button" className="glass-btn-secondary px-3 py-2" onClick={() => setImpactRetry(n => n + 1)}>
                          Retry price check
                        </button>
                      </div>
                    ) : !tarImpact ? (
                      <span role="status">Checking price impact…</span>
                    ) : tarImpact.closedPeriod ? (
                      <span className="text-red-700 dark:text-red-400 font-medium">
                        Closed period · Billing periods through {tarImpact.lockedUntil} are final.
                      </span>
                    ) : (
                      <div role="status" className="space-y-1">
                        {tarImpact.changedCalls > 0 ? (
                          <p>Tariff changes affect {tarImpact.changedCalls} open call(s) · {formatSignedPhp(tarImpact.deltaTotalCentavos)}</p>
                        ) : (
                          <p>No open calls change price under these rates.</p>
                        )}
                        {tarImpact.privateCallsCredited > 0 && (
                          <p>Private trunk credits · {tarImpact.privateCallsCredited} call(s) · {formatSignedPhp(-tarImpact.privateCreditCentavos)}</p>
                        )}
                        <p className="font-semibold text-slate-900 dark:text-slate-100">
                          Net change including VAT · {formatSignedPhp(tarImpact.deltaTotalCentavos - tarImpact.privateCreditCentavos)}
                        </p>
                      </div>
                    )}
                  </div>
                  {versionError && <p role="alert" className="text-red-700 dark:text-red-300">{versionError}</p>}
                  {staleDraft ? (
                    <p role="alert">This draft changed elsewhere. Reload Tariff Plans to review the latest prices.</p>
                  ) : draftOnDate && !editingDraft ? (
                    <p>To update {draftOnDate.version_name}, open it from Version history. Saving a new version will supersede that draft.</p>
                  ) : baseVersion?.status === 'draft' && !editingDraft && (
                    <p>Saving creates a separate version. The original draft stays in history.</p>
                  )}


                  {canManageTariffs && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--glass-line)]">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setDraftPatterns(baseVersionPatterns);
                            restoreFields(initialFields);
                            setSimSource(undefined);
                            if (!baseVersionPatterns.some(p => p.draftKey === selectedDraftKey)) setSelectedDraftKey(baseVersionPatterns[0]?.draftKey ?? '');
                            setNotice('Changes discarded.');
                            setShowSaveTariffModal(false);
                          }}
                          className="glass-btn-secondary px-3 py-2 rounded-[11px] font-medium whitespace-nowrap"
                        >
                          Discard changes
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDraftPatterns(DEFAULT_DRAFT_TEMPLATES.map((t) => ({ ...t })));
                            setSelectedDraftKey(DEFAULT_DRAFT_TEMPLATES[0].draftKey);
                            setNotice('Draft reset to the example defaults. Save as new version to keep it.');
                          }}
                          className="px-3 py-2 rounded-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap"
                        >
                          Reset draft to example defaults
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={(!tarDirty && !canCopyVersion) || savingVersion || staleDraft || Boolean(draftOnDate && !editingDraft)}
                          onClick={() => handleSaveNewVersion('draft')}
                          className="glass-btn-secondary px-3 py-2 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-50"
                        >
                          {editingDraft ? 'Update draft' : 'Save as draft'}
                        </button>
                        <button
                          type="button"
                          disabled={!canPublish}
                          onClick={() => editingDraft && baseVersion ? handlePublishDraftVersion(baseVersion) : handleSaveNewVersion('published')}
                          className="glass-btn-primary px-3.5 py-2 rounded-[11px] font-semibold whitespace-nowrap disabled:opacity-50"
                        >
                          {savingVersion ? 'Saving…' : editingDraft ? 'Publish draft' : 'Save as new version'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </Modal>
              {selectedPlan && !selectedDraftRule && canManageTariffs && (
                <button type="button" className="glass-btn-secondary p-3 rounded-xl text-xs" onClick={() => setDraftPatterns(DEFAULT_DRAFT_TEMPLATES)}>
                  Load starter rates
                </button>
              )}

              {/* Version history */}
              <section className="glass-panel rounded-[18px] overflow-hidden">
                <div className="px-4 py-3.5 border-b border-[var(--glass-line)]">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Version history</h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {tarDirty
                      ? 'Save or discard your changes before loading another version.'
                      : 'Open a draft in the editor to review its rates and price impact before publishing.'}
                  </p>
                </div>

                <div tabIndex={0} role="region" aria-label="Rate versions table" className="relative overflow-x-auto">
                  <table aria-label="Tariff version history" className="tariff-history w-full text-xs">
                    <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                      <tr>
                        <th className="text-left px-4 py-2.5 font-medium">Version</th>
                        <th className="text-left px-3 py-2.5 font-medium">Effective dates</th>
                        <th className="text-left px-3 py-2.5 font-medium">Status</th>
                        <th className="text-left px-3 py-2.5 font-medium">Note</th>
                        <th className="text-left px-3 py-2.5 font-medium">Saved by</th>
                        <th className="text-left px-3 py-2.5 font-medium">Markups</th>
                        <th className="relative text-right px-4 py-2.5 font-medium"><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--glass-line)]">
                      {planVersions.map((v) => {
                        const vPatterns = data.patterns.filter((p) => p.rate_version_id === v.id);
                        const isDraft = v.status === 'draft';
                        const isScheduled = !isDraft && v.effective_from > todayIso;
                        const isExpired = !isDraft && !isScheduled && Boolean(v.effective_to && v.effective_to < todayIso);
                        const statusText = isDraft
                          ? (supersededDraft(v) ? 'Superseded draft' : 'Draft')
                          : isScheduled
                            ? 'Scheduled'
                            : isExpired
                              ? 'Expired'
                              : v.is_active
                                ? 'In force'
                                : 'Superseded';
                        const statusColor = isDraft
                          ? 'text-amber-700 dark:text-amber-300'
                          : isScheduled
                            ? 'text-sky-700 dark:text-sky-300'
                            : v.is_active && !isExpired
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400';
                        const markupSummary = ['LOCAL', 'NDD', 'MOBILE', 'IDD']
                          .map((k) => {
                            const rates = vPatterns.filter(p => p.enabled && p.call_type === k).map(p => p.subscriber_markup_pct);
                            if (!rates.length) return null;
                            const low = Math.min(...rates);
                            const high = Math.max(...rates);
                            return CALL_TYPE_LABELS[k] + ' ' + (low === high ? low : low + '–' + high) + '%';
                          })
                          .filter(Boolean)
                          .join(', ');
                        return (
                          <tr key={v.id} className="hover:bg-[var(--glass-hover)]">
                            <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                              {v.version_name}
                            </td>
                            <td className="px-3 py-2.5 font-mono tabular-nums whitespace-nowrap">
                              {v.effective_from}
                              {v.effective_to ? ` – ${v.effective_to}` : ' · open'}
                            </td>
                            <td className={`px-3 py-2.5 font-medium whitespace-nowrap ${statusColor}`}>
                              {statusText}
                            </td>
                            <td className="px-3 py-2.5 text-slate-700 dark:text-slate-300 [overflow-wrap:anywhere]">
                              {v.note || 'Initial effective tariff'}
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="text-slate-900 dark:text-slate-100">{v.created_by || 'system'}</div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {formatShortDate(v.created_at)}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-slate-700 dark:text-slate-300 [overflow-wrap:anywhere]">{markupSummary || '—'}</td>
                            <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                              <button
                                type="button"
                                disabled={(canManageTariffs && tarDirty) || savingVersion}
                                onClick={() => {
                                  hydrateDraftFromVersion(data, v.tariff_plan_id, v.id);
                                  setNotice('');
                                  requestAnimationFrame(() => {
                                    editorHeading.current?.focus({ preventScroll: true });
                                    editorHeading.current?.scrollIntoView({ block: 'start' });
                                  });
                                }}
                                className="glass-btn-secondary px-2.5 py-1 rounded-[9px] text-xs font-medium whitespace-nowrap disabled:opacity-50"
                              >
                                {isDraft && !supersededDraft(v) ? 'Review draft' : canManageTariffs ? 'Load into editor' : 'View rates'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="p-4 border-t border-[var(--glass-line)]">
                  <div className="glass-notice px-3 py-2.5 rounded-[12px] text-xs text-slate-700 dark:text-slate-300">
                    Stored in the SQLite database with full audit log entries. You can also export a configuration backup under Administration.
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* Sub-Tab 2: Dialing classifier */}
          {tariffTab === 'cls' && (
            <div {...tabPanelProps('tariffs', tariffTab)} className="space-y-5">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
                {/* Left: Try a number */}
                <section className="glass-panel rounded-[18px] overflow-hidden flex flex-col">
                  <div className="px-4 py-3.5 border-b border-[var(--glass-line)]">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Try a number</h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Rules depend on the PBX home area and on whether the digits include the trunk access code
                    </p>
                  </div>

                  <div className="p-4 space-y-4 text-xs flex-1">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">PBX home area</span>
                        <select
                          value={clsHomeArea}
                          onChange={(e) => setClsHomeArea(e.target.value)}
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        >
                          {(data.areaCodes ?? []).map((a) => (
                            <option key={a.area_code} value={a.area_code}>
                              {a.area_name} ({a.area_code})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Input source</span>
                        <select
                          value={clsInputMode}
                          onChange={(e) => setClsInputMode(e.target.value as 'user' | 'smdr')}
                          className="glass-input px-2.5 py-1.5 rounded-[11px]"
                        >
                          <option value="user">User-dialed {accessCode && `(access code ${accessCode})`}</option>
                          <option value="smdr">SMDR trunk digits (access code removed)</option>
                        </select>
                      </label>
                    </div>

                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-slate-600 dark:text-slate-400">Dialed number</span>
                      <input
                        type="text"
                        inputMode="tel"
                        autoComplete="off"
                        value={clsDialedNumber}
                        onChange={(e) => setClsDialedNumber(e.target.value)}
                        className="glass-input px-3 py-2 rounded-[11px] font-mono text-base"
                      />
                    </label>

                    <div className="flex flex-wrap items-center gap-2">
                      {(
                        [
                          ['Manila local', '82446888', null],
                          ['Cebu NDD', '0321234567', null],
                          ['Mobile', '09989448018', null],
                          ['IDD', '0012121234567', null],
                          ['Invalid in Manila', '1234567', '02'],
                        ] as Array<[string, string, string | null]>
                      ).map(([label, digits, forceHome]) => (
                        <button
                          key={label}
                          type="button"
                          onClick={() => {
                            setClsDialedNumber(accessCode + digits);
                            setClsInputMode('user');
                            if (forceHome) setClsHomeArea(forceHome);
                          }}
                          className="glass-btn-secondary px-2.5 py-1 rounded-[9px] text-xs font-medium whitespace-nowrap"
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {clsError ? (
                      <div role="alert" className="flex items-center justify-between gap-2 text-red-700 dark:text-red-300">
                        <span>{clsError}</span>
                        <button type="button" className="glass-btn-secondary px-3 py-2" onClick={() => setClsRetry(n => n + 1)}>Retry</button>
                      </div>
                    ) : !clsResult && (
                      <p role="status" className="text-muted">{clsDialedNumber.trim() ? 'Checking number…' : 'Enter a number to classify.'}</p>
                    )}
                    {clsResult && (
                      <div className="glass-subsurface border rounded-[14px] p-4 space-y-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-4">
                          <div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">Classification</div>
                            <div className="text-base font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                              {(CALL_TYPE_LABELS[clsResult.destinationType] || clsResult.destinationType).toUpperCase()}
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">Normalized digits</div>
                            <div className="text-base font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5 break-all">
                              {clsResult.normalizedDigits || '—'}
                            </div>
                          </div>
                          <span
                            className={`font-semibold ${
                              clsResult.destinationType === 'INVALID'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {clsResult.destinationType === 'INVALID' ? 'Invalid' : 'Valid'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-700 dark:text-slate-300">
                          {clsResult.reason}
                          {clsResult.destinationType === 'INVALID'
                            ? ' An invalid number is not necessarily a failed call.'
                            : ''}
                        </p>
                      </div>
                    )}
                  </div>
                </section>

                {/* Right: Philippine area codes */}
                <section className="glass-panel rounded-[18px] overflow-hidden flex flex-col">
                  <div className="px-4 py-3.5 border-b border-[var(--glass-line)]">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Philippine area codes
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {(data.areaCodes ?? []).length} codes. The classifier uses them to tell local, national and invalid numbers apart.
                    </p>
                  </div>

                  <div className="px-4 py-3 border-b border-[var(--glass-line)] glass-subsurface text-xs">
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-slate-600 dark:text-slate-400">Find an area</span>
                      <input
                        type="search"
                        value={areaSearch}
                        onChange={(e) => setAreaSearch(e.target.value)}
                        placeholder="Code, city or province"
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      />
                    </label>
                  </div>

                  <div tabIndex={0} role="region" aria-label="Area codes table" className="overflow-auto max-h-[340px] flex-1">
                    <table className="w-full text-xs">
                      <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b sticky top-0">
                        <tr>
                          <th className="text-left px-4 py-2 font-medium">Area code</th>
                          <th className="text-left px-3 py-2 font-medium">Area</th>
                          <th className="text-right px-3 py-2 font-medium">Subscriber digits</th>
                          <th className="text-left px-4 py-2 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--glass-line)]">
                        {filteredAreas.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                              No area matches.
                            </td>
                          </tr>
                        ) : (
                          filteredAreas.map((a) => (
                            <tr key={a.area_code} className="hover:bg-[var(--glass-hover)]">
                              <td className="px-4 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                                {a.area_code}
                              </td>
                              <td className="px-3 py-2">
                                <div className="text-slate-900 dark:text-slate-100">{a.area_name}</div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">{a.region}</div>
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums">{a.subscriber_length}</td>
                              <td className="px-4 py-2 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                {a.source_reference === 'Added in Admin' ? 'Added in Admin' : 'Reference'}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  <div className="p-4 border-t border-[var(--glass-line)] space-y-3 text-xs">
                    <div className="glass-notice px-3 py-2 rounded-[12px] text-slate-700 dark:text-slate-300">
                      Compiled from the NTC Numbering Plan (NTC Memorandum Order 10-10-2017). Metro Manila (02) numbers have 8 digits and provincial areas have 7.
                    </div>
                    {canManageAreas && (
                      <form onSubmit={handleAddAreaCode} className="flex flex-wrap items-end gap-2">
                        <label className="flex flex-col gap-1 w-24">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Area code</span>
                          <input
                            type="text"
                            required
                            placeholder="033"
                            value={newAreaCode}
                            onChange={(e) => setNewAreaCode(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono"
                          />
                        </label>
                        <label className="flex flex-col gap-1 flex-1 min-w-[140px]">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Area name</span>
                          <input
                            type="text"
                            required
                            placeholder="Iloilo"
                            value={newAreaName}
                            onChange={(e) => setNewAreaName(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px]"
                          />
                        </label>
                        <label className="flex flex-col gap-1 w-20">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Digits</span>
                          <input
                            type="number"
                            min={6}
                            max={8}
                            required
                            value={newAreaDigits}
                            onChange={(e) => setNewAreaDigits(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                        <button
                          type="submit"
                          className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap"
                        >
                          Add area
                        </button>
                      </form>
                    )}
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* Sub-Tab 3: Costing simulator */}
          {tariffTab === 'sim' && (
            <div {...tabPanelProps('tariffs', tariffTab)} className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
              <section className="glass-panel rounded-[18px] overflow-hidden flex flex-col">
                <div className="px-4 py-3.5 border-b border-[var(--glass-line)]">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Inputs</h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Carrier-neutral rating engine. Money is calculated in whole centavos.
                  </p>
                </div>

                <div className="p-4 space-y-4 text-xs flex-1">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">Start from a tariff</span>
                    <select
                      aria-label="Start from a tariff"
                      value={simSource?.draftKey ?? ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        const match = draftPatterns.find((p) => p.draftKey === val);
                        if (match) applyDraftRuleToSimulator(match);
                        else setSimSource(undefined);
                      }}
                      className="glass-input px-2.5 py-1.5 rounded-[11px]"
                    >
                      <option value="">Custom</option>
                      {simSource && !currentDraft && (
                        <option value={simSource.draftKey} disabled>{simSource.rate_name} (removed)</option>
                      )}
                      {draftPatterns.map((p) => (
                        <option key={p.draftKey} value={p.draftKey}>
                          {CALL_TYPE_LABELS[p.call_type] || p.call_type}: {p.rate_name}
                        </option>
                      ))}
                    </select>
                  </label>

                  {simSource && (!currentDraft || simDraftChanged) && (
                    <div className="glass-notice flex flex-wrap items-center gap-2 p-3 rounded-xl [overflow-wrap:anywhere]">
                      <p role="status">{currentDraft
                        ? 'This draft changed. The simulator still uses your previous inputs and VAT rate.'
                        : 'This tariff was removed. Choose another tariff or Custom to continue with these inputs.'}</p>
                      {currentDraft && (
                        <button type="button" className="glass-btn-secondary rounded-[10px] px-3 py-2"
                          onClick={() => applyDraftRuleToSimulator(currentDraft)}>Load updated tariff</button>
                      )}
                    </div>
                  )}

                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="text-slate-600 dark:text-slate-400">Connected duration</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatDurationCompact(simDuration)} ({simDuration}s)
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1800}
                      step={1}
                      value={simDuration}
                      onChange={(e) => setSimDuration(Number(e.target.value))}
                      aria-label="Connected duration in seconds"
                      className="w-full accent-[var(--accent-primary)]"
                    />
                  </div>

                  {simFreeReason && (
                    <p className="glass-notice rounded-xl p-3">{simFreeReason} Choose Custom to test other prices.</p>
                  )}
                  <fieldset disabled={Boolean(simFreeReason)} className="min-w-0 space-y-4 disabled:opacity-60">
                    <div>
                      <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-2">
                        Provider cost
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Initial charge (PHP)</span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={simInitCharge}
                            onChange={(e) => setSimInitCharge(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Initial interval (s)</span>
                          <input
                            type="number"
                            min={1}
                            step={1}
                            value={simInitInt}
                            onChange={(e) => setSimInitInt(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Then per interval (PHP)</span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={simNextCharge}
                            onChange={(e) => setSimNextCharge(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Interval length (s)</span>
                          <input
                            type="number"
                            min={1}
                            step={1}
                            value={simNextInt}
                            onChange={(e) => setSimNextInt(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Connection fee (PHP)</span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={simConnFee}
                            onChange={(e) => setSimConnFee(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Minimum charge (PHP)</span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={simMinCharge}
                            onChange={(e) => setSimMinCharge(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-muted">Free below (s)</span>
                          <input type="number" min={0} step={1} value={simFreeBelow}
                            onChange={(e) => setSimFreeBelow(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums" />
                        </label>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <SegmentedControl ariaLabel="Rounding mode" value={simRounding} onChange={setSimRounding}
                        items={[{ id: 'ceil', label: 'Round up to interval' }, { id: 'proportional', label: 'Proportional' }]} />

                      <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300">
                        <input type="checkbox" disabled={simTax === 0} checked={simVat && simTax > 0} onChange={(e) => setSimVat(e.target.checked)} />
                        <span>Include {simTax}% VAT</span>
                      </label>
                    </div>

                    <div>
                      <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-2">
                        Company markup
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Markup (%)</span>
                          <input
                            type="number"
                            min={0}
                            max={300}
                            step="0.5"
                            value={simMarkup}
                            onChange={(e) => setSimMarkup(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400">Fixed fee per call (PHP)</span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={simFixedFee}
                            onChange={(e) => setSimFixedFee(e.target.value)}
                            className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                          />
                        </label>
                      </div>
                    </div>
                  </fieldset>
                </div>
              </section>

              <section className="glass-panel rounded-[18px] overflow-hidden flex flex-col">
                <div className="px-4 py-3.5 border-b border-[var(--glass-line)]">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Result</h2>
                </div>

                <div className="p-4 space-y-4 text-xs flex-1">
                  {!simFreeReason && !validSimulator && (
                    <p role="alert" className="text-red-700 dark:text-red-300">
                      Enter nonnegative charges with up to two decimal places, a markup from 0 to 300%, and whole seconds. Intervals must be at least one second.
                    </p>
                  )}
                  {!simFreeReason && validSimulator && simError && (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-[12px] border border-red-400/40 bg-red-500/15 text-red-900 dark:text-red-200"
                    >
                      <span>{simError}</span>
                      <button
                        type="button"
                        onClick={() => setSimRetry((n) => n + 1)}
                        className="glass-btn-secondary px-2.5 py-1 rounded-[9px] text-xs font-medium shrink-0"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  {!simFreeReason && validSimulator && simLoading && (
                    <p className="text-slate-600 dark:text-slate-400" role="status">
                      Calculating with server rating engine…
                    </p>
                  )}
                  {simResult && (
                    <>
                      <div className="glass-subsurface border rounded-[14px] p-4 flex flex-wrap items-center gap-6">
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Billed price</div>
                          <div className="text-2xl font-bold font-mono tabular-nums text-[var(--dashboard-accent)] mt-0.5">
                            {formatPhp(simResult.subscriberChargeCentavos + simResult.taxCentavos)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Cost</div>
                          <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                            {formatPhp(simResult.baseCostCentavos)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Connected duration</div>
                          <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                            {formatDurationCompact(simDuration)}{' '}
                            <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                              ({simDuration} s)
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="glass-subsurface border rounded-[14px] p-4 space-y-2">
                        <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                          Calculation trace
                        </div>
                        <div className="divide-y divide-[var(--glass-line)]">
                          {(simResult.traceSteps ?? []).map(([stepLabel, stepVal], idx) => (
                            <div key={`${stepLabel}-${idx}`} className="py-1.5 flex items-center justify-between gap-4">
                              <span className="text-slate-700 dark:text-slate-300">{stepLabel}</span>
                              <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 shrink-0">
                                {stepVal}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </section>
            </div>
          )}
        </div>
      )}
    </div>
    </>
  );
}

