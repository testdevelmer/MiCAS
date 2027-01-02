export type UserRole =
  | 'Super Administrator'
  | 'System Administrator'
  | 'Billing Administrator'
  | 'Department Manager'
  | 'Supervisor'
  | 'Auditor'
  | 'Report Viewer'
  | 'Employee';

export interface SessionUser {
  id: number;
  username: string;
  fullName: string;
  email: string;
  role: UserRole;
  departmentId: number | null;
  mfaEnabled?: boolean;
  appearance?: UserAppearance;
}

export interface MfaStatus {
  enabled: boolean;
  enrolledAt: string | null;
  pendingEnrollment: boolean;
  recoveryCodesRemaining: number;
  requiredByPolicy: boolean;
  secretsKeyConfigured: boolean;
}

export interface SecuritySummary {
  generatedAt: string;
  failedSecurityEvents24h: number;
  privilegedAccounts: { total: number; withMfa: number };
  policies: {
    bootstrapTokenRequired: boolean;
    adminMfaRequired: boolean;
    minPasswordLength: number;
    sessionIdleTimeoutMinutes: number;
    sessionMaxAgeHours: number;
    secureNotificationsEnforced: boolean;
    backupEncryptionEnabled: boolean;
    secretsKeyConfigured: boolean;
    frameAncestors: string;
    retentionEnabled: boolean;
    auditRetentionDays: number;
    archiveBeforePurge: boolean;
    smtpEncryptedOrDisabled: boolean;
    unsignedActiveWebhooks: number;
  };
  recentEvents: Array<{
    id: number;
    username: string;
    action: string;
    entity_type: string;
    entity_id: string | null;
    details: string | null;
    created_at: string;
  }>;
}

export type UserAppearance = Partial<Pick<UiThemeSettings, 'accentHue' | 'colorMode' | 'glassBlurPx' | 'glassTintPct'>>;

export const UI_ACCENT_HUES = ['burgundy', 'teal', 'sky', 'purple', 'emerald', 'wooden'] as const;
export type UiAccentHue = (typeof UI_ACCENT_HUES)[number];

export function isUiAccentHue(value: unknown): value is UiAccentHue {
  return UI_ACCENT_HUES.some(hue => hue === value);
}

export interface UiThemeSettings {
  designStyle: 'glass';
  colorMode: 'light' | 'dark';
  glassBlurPx: number;
  glassTintPct: number;
  accentHue: UiAccentHue;
  phoneSoundEnabled: boolean;
  surfaceTheme?: 'mitel';
  surfacePalette?: {
    name: 'mitel';
    light: {
      base: string;
      surface: string;
      border: string;
      ink: string;
      mutedInk: string;
      footerBorder: string;
    };
    dark: {
      base: string;
      surface: string;
      border: string;
      navyAccent: string;
      glowBlue: string;
      glowSky: string;
    };
  };
  updatedAt: string | null;
}

export interface CallFilterPreset {
  callId?: number;
  view?: 'calls' | 'unknown_extensions' | 'unknown_trunks' | 'unknown_account_codes' | 'zero_usage';
  direction?: string;
  destinationType?: string;
  billingStatus?: string;
  outcome?: string;
  search?: string;
  searchField?: 'any' | 'ext' | 'party' | 'emp' | 'acct' | 'cid';
  searchOp?: 'contains' | 'starts' | 'ends' | 'exact';
  startDate?: string;
  endDate?: string;
  minDur?: number;
  repeatMin?: number;
  minCost?: number;
  minBaseCost?: number;
  maxBaseCost?: number;
  minSubtotal?: number;
  maxSubtotal?: number;
  minTotalWithTax?: number;
  maxTotalWithTax?: number;
  departmentId?: number | 'unassigned';
  departmentName?: string;
  billingPeriodId?: number;
  periodLabel?: string;
  siteId?: number;
  pbxId?: number;
  employeeId?: number | 'unassigned';
  extensionNumber?: string;
  extensionSource?: 'recorded';
  reportType?: string;
  trunkKey?: string;
  primaryTrunkKey?: string;
  trunkLabel?: string;
  afterHours?: boolean;
  defaultDrawerTab?: 'overview' | 'timeline' | 'accounting' | 'raw' | 'fields';
  scopeLabel?: string;
}

export interface CallRecordRow {
  id: number;
  correlation_key: string;
  pbx_id: number;
  pbx_name: string;
  site_name: string;
  started_at: string;
  ended_at: string;
  total_duration_sec: number;
  billable_duration_sec: number;
  time_to_answer_sec: number | null;
  direction: string;
  destination_type: string;
  outcome: string;
  billing_status: string;
  calling_party: string;
  called_party: string;
  dialed_digits: string | null;
  normalized_number: string | null;
  classification_reason: string | null;
  extension_number: string | null;
  resolved_extension?: string | null;
  employee_name: string | null;
  department_name: string | null;
  calling_employee_name?: string | null;
  called_employee_name?: string | null;
  trunk_identifier: string | null;
  trunk_group_name: string | null;
  account_code: string | null;
  ani: string | null;
  dnis: string | null;
  call_identifier: string | null;
  associated_call_id: string | null;
  leg_count: number;
  has_transfer: number;
  has_conference: number;
  base_cost_centavos: number;
  subscriber_charge_centavos: number;
  tax_centavos: number;
  tariff_plan_name?: string | null;
  rate_version_name?: string | null;
  rate_version_effective_from?: string | null;
  matched_rule_name?: string | null;
  matched_pattern?: string | null;
}

export interface UnknownExtensionCallRow extends CallRecordRow {
  site_id: number;
  resolved_extension: string;
  exception_code: 'missing_directory' | 'unassigned_on_date';
  exception_reason: string;
  directory_label: string | null;
  nearest_assignment: string | null;
}

export interface UnknownExtensionSummaryItem {
  siteId: number;
  firstSeenAt: string;
  pbxId: number;
  pbxName: string;
  siteName: string;
  extensionNumber: string;
  exceptionCode: 'missing_directory' | 'unassigned_on_date';
  exceptionReason: string;
  directoryLabel: string | null;
  callCount: number;
  totalDurationSec: number;
  subscriberChargeCentavos: number;
  taxCentavos: number;
  lastSeenAt: string;
}

export interface SiteCollectionGap {
  siteId: number;
  siteName: string;
  siteCode: string;
  pbxCount: number;
  connectedPbxCount: number;
  enabledPbxCount: number;
  callsInPeriod: number;
  lastRecordAt: string | null;
  hasCollectionGap: boolean;
  gapReasons: string[];
}

export interface ZeroUsageExtensionRow {
  extensionId: number;
  pbxId: number;
  pbxName: string;
  siteId: number;
  siteName: string;
  siteCode: string;
  extensionNumber: string;
  extensionLabel: string | null;
  extensionType: string;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  departmentId: number | null;
  departmentName: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  callsInPeriod: number;
  lastCallAt: string | null;
  hasCollectionGap: boolean;
  silenceClassification: 'collection_gap' | 'genuine_zero_usage';
  collectionGapReasons: string[];
}

export interface CallDirectionBucket {
  count: number;
  answeredCount: number;
  durationSec: number;
  baseCostCentavos: number;
  subscriberChargeCentavos: number;
  taxCentavos: number;
}

export interface CallDirectionSummary {
  ALL: CallDirectionBucket;
  OUTBOUND: CallDirectionBucket;
  INBOUND: CallDirectionBucket;
  INTERNAL: CallDirectionBucket;
  PRIVATE_TRUNK: CallDirectionBucket;
  TRANSIT: CallDirectionBucket;
  UNKNOWN: CallDirectionBucket;
}

export interface AuditLogEntry {
  id: number;
  username: string;
  actor_full_name: string | null;
  actor_role: UserRole | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: string;
  created_at: string;
  is_other_user: boolean;
}

export interface AuditLogActorOption {
  username: string;
  fullName: string | null;
  role: UserRole | null;
  eventCount: number;
  isOtherUser: boolean;
}

export interface AuditLogResponse {
  throughId: number;
  items: AuditLogEntry[];
  total: number;
  page: number;
  limit: number;
  currentUsername: string;
  summary: {
    totalEvents: number;
    otherUsersEvents: number;
    changeEvents: number;
    otherUsersChangeEvents: number;
    distinctActors: number;
  };
  actors: AuditLogActorOption[];
}


export interface SmdrLiveController {
  id: number;
  name: string;
  status: string;
  collection_enabled: number;
  parser_profile: string;
  last_connected_at: string | null;
  last_tcp_record_at: string | null;
}

export interface SmdrLiveCapture {
  id: number;
  pbx_id: number;
  pbx_name: string;
  received_at: string;
  source_type: string;
  parse_status: string;
  detected_profile: string | null;
  record_length: number;
  raw_text: string;
  parsed: {
    recordType: string;
    startedAt: string;
    durationSec: number;
    callingParty: string;
    calledParty: string;
    dialedDigits: string | null;
    completionStatus: string;
    timeToAnswerSec: number | null;
    trunkNumber: string | null;
    ani: string | null;
    dnis: string | null;
    callIdentifier: string | null;
    accountCode: string | null;
    diagnostics: string[];
  } | null;
  parseError: { code: string; message: string } | null;
}

export interface SmdrLiveSnapshot {
  lines: SmdrLiveCapture[];
  controllers: SmdrLiveController[];
  simulator: { listening: boolean; port: number; connectedClients: number };
}

export interface ReportSettings {
  startDate?: string;
  endDate?: string;
  siteId?: number;
  departmentId?: number | 'unassigned';
  direction?: string;
  destinationType?: string;
  trunkKey?: string;
  search?: string;
  groupBy?: string;
  viewMode?: 'standard' | 'usage' | 'cost';
  columns?: string[];
}

export interface SavedReport {
  unavailable?: boolean;
  id: number;
  name: string;
  reportType: string;
  filters: ReportSettings;
}

export interface ReportScheduleRun {
  id: number;
  start_date: string;
  end_date: string;
  started_at: string;
  status: string;
  job_id: number | null;
  file_name: string | null;
  file_available: boolean;
  error: string | null;
  deliveries: Array<{ recipient: string; status: string; at: string; error?: string }>;
}
