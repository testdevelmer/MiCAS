import { callCategory } from '../lib/call-category.ts';
import { logAudit } from './auth.ts';
import { likeLiteral, literalSearch } from './search.ts';
import { fixedReportGrouping, isNumericReportColumn } from '../lib/report-columns.ts';
import { accountCodeJoinSql, callDestinationSql, callExtExpr, effectiveEmpIdSql, effectiveEmpNameSql } from './call-attribution.ts';
import { escapeCsvCell } from '../lib/csv.ts';
import writeXlsxFile, { type SheetData } from 'write-excel-file/node';
import fs from 'fs';
import { randomUUID } from 'node:crypto';
import path from 'path';
import PDFDocument from 'pdfkit';
import { getTrunkConcurrency, occupiedLegs } from './trunk-concurrency.ts';
import { db, REPORTS_DIR, runDatabaseTask } from './db.ts';
import { ACCENT_HEX_MAP, MITEL_SURFACE_PALETTE, getUiThemeSettings } from './theme.ts';

// Preserve the existing server-side export for report consumers.
export { escapeCsvCell };

export const REPORT_GROUP_OPTIONS = [
  { id: 'ext', label: 'Extension' },
  { id: 'emp', label: 'Employee' },
  { id: 'dept', label: 'Department' },
  { id: 'site', label: 'Site' },
  { id: 'dest', label: 'Destination type' },
  { id: 'day', label: 'Day' },
  { id: 'hour', label: 'Hour' },
  { id: 'tg', label: 'Trunk group' },
  { id: 'acct', label: 'Account code' },
  { id: 'div', label: 'Division' },
  { id: 'num', label: 'Called number' },
  { id: 'call', label: 'Call' },
] as const;

export type ReportGroupBy = (typeof REPORT_GROUP_OPTIONS)[number]['id'];

export const REPORT_GROUP_SET = new Set<string>(REPORT_GROUP_OPTIONS.map((g) => g.id));

export interface ReportDefinition {
  id: string;
  name: string;
  priority: 'P0' | 'P1' | 'P2';
  tierLabel: 'Core' | 'Standard' | 'Advanced';
  category: string;
  defaultGroup: ReportGroupBy;
  description: string;
}

export const REPORT_CATALOG: ReportDefinition[] = [
  { id: 'detailed_calls', name: 'Detailed Call Records', priority: 'P0', tierLabel: 'Core', category: 'Call Detail', defaultGroup: 'call', description: 'Complete correlated call log with direction, destination, duration, and charges.' },
  { id: 'outbound_detail', name: 'Outbound Call Detail', priority: 'P0', tierLabel: 'Core', category: 'Call Detail', defaultGroup: 'call', description: 'All outbound PSTN/SIP trunk calls with normalized digits and base tariff costs.' },
  { id: 'inbound_detail', name: 'Inbound Call Detail', priority: 'P0', tierLabel: 'Core', category: 'Call Detail', defaultGroup: 'call', description: 'Incoming trunk calls with ANI, DNIS, and answering extension.' },
  { id: 'internal_detail', name: 'Internal Call Detail', priority: 'P0', tierLabel: 'Core', category: 'Call Detail', defaultGroup: 'call', description: 'Station-to-station calls within the same PBX.' },
  { id: 'private_trunk_detail', name: 'Private Trunk Call Detail', priority: 'P0', tierLabel: 'Core', category: 'Call Detail', defaultGroup: 'call', description: 'Free extension calls between PBXs over a private trunk.' },
  { id: 'unanswered_failed', name: 'Unanswered and Failed Calls', priority: 'P0', tierLabel: 'Core', category: 'Exceptions', defaultGroup: 'ext', description: 'Unanswered, busy, DND, toll-denied, and failed call attempts.' },
  { id: 'extension_summary', name: 'Extension Call Summary', priority: 'P0', tierLabel: 'Core', category: 'Summary', defaultGroup: 'ext', description: 'Call volume, talk time, base cost, and subscriber charge per extension.' },
  { id: 'employee_summary', name: 'Employee Call Summary', priority: 'P0', tierLabel: 'Core', category: 'Summary', defaultGroup: 'emp', description: 'Usage and internal chargeback totals attributed by effective-dated employee.' },
  { id: 'department_summary', name: 'Department Accounting Summary', priority: 'P0', tierLabel: 'Core', category: 'Financial', defaultGroup: 'dept', description: 'Department and cost-center expenditure summary for monthly chargebacks.' },
  { id: 'cost_by_destination', name: 'Call Cost by Destination Type', priority: 'P0', tierLabel: 'Core', category: 'Financial', defaultGroup: 'dest', description: 'Breakdown across Local, NDD, Mobile, IDD, and Toll-Free categories.' },
  { id: 'daily_usage', name: 'Daily Call Usage', priority: 'P0', tierLabel: 'Core', category: 'Trend', defaultGroup: 'day', description: 'Daily call counts, duration totals, and spend over the selected period.' },
  { id: 'monthly_accounting', name: 'Monthly Call Accounting', priority: 'P0', tierLabel: 'Core', category: 'Financial', defaultGroup: 'dept', description: 'Departmental billing statement rolled up across the selected accounting window.' },

  { id: 'site_summary', name: 'Site Accounting Summary', priority: 'P1', tierLabel: 'Standard', category: 'Financial', defaultGroup: 'site', description: 'Site-by-site volume, answered ratio, base carrier cost, and billed chargebacks.' },
  { id: 'base_vs_subscriber', name: 'Margin by Destination Type', priority: 'P1', tierLabel: 'Standard', category: 'Financial', defaultGroup: 'dest', description: 'Reconciliation between tariff plan base cost, subscriber price, and margin.' },
  { id: 'trunk_group_usage', name: 'Trunk and Trunk Group Usage', priority: 'P1', tierLabel: 'Standard', category: 'Infrastructure', defaultGroup: 'tg', description: 'Call counts, talk time, and cost per external trunk group.' },
  { id: 'account_code_accounting', name: 'Account Code Accounting', priority: 'P1', tierLabel: 'Standard', category: 'Financial', defaultGroup: 'acct', description: 'Project, client, and matter billing grouped by dialed MiVoice account code.' },
  { id: 'division_accounting', name: 'Employee Division Accounting', priority: 'P1', tierLabel: 'Standard', category: 'Financial', defaultGroup: 'div', description: 'Cross-site telephony charges rolled up by corporate division.' },
  { id: 'hourly_distribution', name: 'Hourly Call Distribution', priority: 'P1', tierLabel: 'Standard', category: 'Trend', defaultGroup: 'hour', description: '24-hour distribution of call volume, talk duration, and carrier spend.' },
  { id: 'top_called_numbers', name: 'Top Called Numbers', priority: 'P1', tierLabel: 'Standard', category: 'Traffic', defaultGroup: 'num', description: 'Highest-spend and highest-frequency outbound external numbers dialed.' },
  { id: 'long_duration_calls', name: 'Long Duration Calls', priority: 'P1', tierLabel: 'Standard', category: 'Exceptions', defaultGroup: 'call', description: 'Calls lasting 15 minutes or longer across external and internal trunks.' },
  { id: 'high_cost_calls', name: 'High Cost Calls', priority: 'P1', tierLabel: 'Standard', category: 'Exceptions', defaultGroup: 'call', description: 'Calls carrying billed charges of PHP 50.00 or higher.' },
  { id: 'unrated_calls', name: 'Unrated Call Report', priority: 'P1', tierLabel: 'Standard', category: 'Exceptions', defaultGroup: 'call', description: 'Answered calls pending tariff rule matching or numbering plan review.' },

  { id: 'toll_fraud_exceptions', name: 'Toll Fraud Exception Report', priority: 'P2', tierLabel: 'Advanced', category: 'Security', defaultGroup: 'call', description: 'High-cost, long-duration, and international IDD calls flagged for audit.' },
  { id: 'trunk_concurrency', name: 'Trunk Concurrency Analysis', priority: 'P2', tierLabel: 'Advanced', category: 'Capacity', defaultGroup: 'hour', description: 'Peak simultaneous calls and time at 80% or more of capacity, estimated from SMDR leg intervals.' },
  { id: 'correlated_lifecycle', name: 'Correlated Call Lifecycle', priority: 'P2', tierLabel: 'Advanced', category: 'Correlation', defaultGroup: 'call', description: 'Multi-leg transferred and conferenced calls stitched by SMDR call ID.' },
  { id: 'custom_builder', name: 'Custom Report Builder', priority: 'P2', tierLabel: 'Advanced', category: 'Custom', defaultGroup: 'ext', description: 'Flexible template allowing ad-hoc grouping across any dimension and scope.' },
];

export type ReportViewMode = 'standard' | 'usage' | 'cost';

export interface ReportFilterInput {
  pbxId?: number;
  startDate?: string;
  endDate?: string;
  siteId?: number;
  departmentId?: number;
  departmentUnassigned?: boolean;
  direction?: string;
  destinationType?: string;
  trunkKey?: string;
  primaryTrunkKey?: string;
  trunkGroupId?: number;
  trunkIdentifier?: string;
  search?: string;
  groupBy?: ReportGroupBy;
  viewMode?: ReportViewMode;
  columns?: string[];
  comparisonMetric?: ReportComparisonMetric;
}

export interface ReportDrillFilter {
  pbxId?: number;
  reportType: string;
  startDate?: string;
  endDate?: string;
  siteId?: number;
  departmentId?: number;
  departmentUnassigned?: boolean;
  direction?: string;
  destinationType?: string;
  trunkKey?: string;
  primaryTrunkKey?: string;
  trunkGroupId?: number;
  trunkIdentifier?: string;
  search?: string;
}

export interface ReconciliationTotals {
  calls: number;
  answeredCalls: number;
  durationSec: number;
  baseCostCentavos: number;
  subscriberChargeCentavos: number;
  taxCentavos: number;
  totalWithTaxCentavos: number;
}

export interface ReconciliationBreakdownRow {
  dimension: 'site' | 'trunk' | 'destination' | 'combined';
  label: string;
  subLabel?: string;
  siteId?: number | null;
  siteName?: string | null;
  trunkKey?: string | null;
  trunkLabel?: string | null;
  destinationType?: string | null;
  destinationLabel?: string | null;
  calls: number;
  answeredCalls: number;
  durationSec: number;
  baseCostCentavos: number;
  subscriberChargeCentavos: number;
  taxCentavos: number;
  totalWithTaxCentavos: number;
  drillFilter: ReportDrillFilter;
}

export interface ReportReconciliationData {
  totals: ReconciliationTotals;
  bySite: ReconciliationBreakdownRow[];
  byTrunk: ReconciliationBreakdownRow[];
  byDestination: ReconciliationBreakdownRow[];
  combined: ReconciliationBreakdownRow[];
}

export interface ReportDatasetResult {
  reportType: string;
  viewMode: ReportViewMode;
  title: string;
  priority: 'P0' | 'P1' | 'P2';
  tierLabel: 'Core' | 'Standard' | 'Advanced';
  groupBy: ReportGroupBy;
  totalCalls: number;
  columns: string[];
  rows: Array<Array<string | number>>;
  footer: Array<string | number> | null;
  reconciliation: ReportReconciliationData;
  // Numeric preview data kept independent of table formatting and column selection.
  summaryGroups?: Array<ReconciliationTotals & { label: string }>;
  summaryPeaks?: Array<{ label: string; calls: number; channels: number; capacity: number | null }>;
}

function formatPhp(centavos: number): string {
  return `₱${(centavos / 100).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDuration(sec: number): string {
  const safeSec = Math.max(0, Math.round(sec));
  const h = Math.floor(safeSec / 3600);
  const m = Math.floor((safeSec % 3600) / 60);
  const s = safeSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getGroupMetadata(groupBy: ReportGroupBy): {
  label: string;
  sqlExpr: string;
  ascSort: boolean;
  identity?: string;
  qualifier?: string;
} {
  switch (groupBy) {
    case 'ext':
      return {
        label: 'Extension',
        identity: 'lc.pbx_id',
        qualifier: "p.name || ' #' || p.id",
        sqlExpr: `COALESCE(NULLIF(${callExtExpr}, ''), 'Trunk/System')`,
        ascSort: false,
      };
    case 'emp':
      return {
        label: 'Employee',
        sqlExpr: "COALESCE(owner.full_name, 'Unassigned')",
        identity: 'owner.id',
        qualifier: 'owner.employee_code',
        ascSort: false,
      };
    case 'dept':
      return {
        label: 'Department',
        identity: 'lc.department_id',
        qualifier: "COALESCE(deptSite.site_code || ' ', '') || '#' || d.id",
        sqlExpr: "COALESCE(d.name, 'Unassigned Department')",
        ascSort: false,
      };
    case 'site':
      return {
        label: 'Site',
        identity: 'lc.site_id',
        qualifier: 's.site_code',
        sqlExpr: "COALESCE(s.name, 'Unknown Site')",
        ascSort: false,
      };
    case 'dest':
      return {
        label: 'Destination type',
        sqlExpr: DEST_LABEL_SQL,
        ascSort: false,
      };
    case 'day':
      return {
        label: 'Day',
        sqlExpr: 'substr(lc.started_at, 1, 10)',
        ascSort: true,
      };
    case 'hour':
      return {
        label: 'Hour',
        sqlExpr: "substr(lc.started_at, 12, 2) || ':00'",
        ascSort: true,
      };
    case 'tg':
      return {
        label: 'Trunk group',
        identity: "CASE WHEN lc.trunk_group_id IS NOT NULL THEN 'TG:' || lc.trunk_group_id WHEN NULLIF(TRIM(lc.trunk_identifier),'') IS NOT NULL THEN 'PBX:' || lc.pbx_id END",
        qualifier: "p.name || ' #' || p.id || COALESCE(' / ' || tg.group_code, '')",
        sqlExpr: "COALESCE(tg.name, NULLIF(TRIM(lc.trunk_identifier), ''), 'Internal / None')",
        ascSort: false,
      };
    case 'acct':
      return {
        label: 'Account code',
        sqlExpr:
          "CASE WHEN NULLIF(TRIM(lc.account_code), '') IS NULL THEN 'None' WHEN ac.description IS NOT NULL AND TRIM(ac.description) != '' THEN TRIM(ac.code) || ' — ' || ac.description ELSE COALESCE(TRIM(ac.code), UPPER(TRIM(lc.account_code))) END",
        ascSort: false,
      };
    case 'div':
      return {
        label: 'Division',
        sqlExpr: "COALESCE(d.division, 'Unassigned')",
        ascSort: false,
      };
    case 'num':
      return {
        label: 'Called number',
        sqlExpr: "COALESCE(NULLIF(TRIM(lc.normalized_number), ''), NULLIF(TRIM(lc.dialed_digits), ''), lc.called_party, '-')",
        ascSort: false,
      };
    case 'call':
    default:
      return {
        label: 'Call',
        sqlExpr: 'lc.correlation_key',
        ascSort: false,
      };
  }
}

const otherPartySql = `CASE WHEN lc.direction = 'INBOUND'
  THEN COALESCE(NULLIF(TRIM(lc.normalized_number), ''), NULLIF(TRIM(lc.ani), ''), '-')
  ELSE COALESCE(NULLIF(TRIM(lc.normalized_number), ''), NULLIF(TRIM(lc.dialed_digits), ''), lc.called_party, '-')
END`;

const TRUNK_KEY_SQL =
  "CASE WHEN lc.trunk_group_id IS NOT NULL THEN 'TG:' || lc.trunk_group_id WHEN NULLIF(TRIM(lc.trunk_identifier), '') IS NOT NULL THEN 'ID:' || UPPER(TRIM(lc.trunk_identifier)) ELSE 'NONE' END";

// Unmapped identifiers are local to a controller. Keep the public ID: filter
// broad for saved reports and add the PBX only when drilling into a specific row.
const TRUNK_PBX_SQL =
  "CASE WHEN lc.trunk_group_id IS NULL AND NULLIF(TRIM(lc.trunk_identifier), '') IS NOT NULL THEN lc.pbx_id END";

const TRUNK_LABEL_SQL =
  "CASE WHEN lc.trunk_group_id IS NOT NULL THEN COALESCE(tg.name, 'Trunk Group #' || lc.trunk_group_id) || CASE WHEN tg.group_code IS NOT NULL THEN ' (' || tg.group_code || ')' ELSE '' END WHEN NULLIF(TRIM(lc.trunk_identifier), '') IS NOT NULL THEN 'Unmapped Trunk ' || UPPER(TRIM(lc.trunk_identifier)) ELSE 'Internal / No Trunk' END";

const DEST_LABEL_SQL =
  `CASE ${callDestinationSql} WHEN 'LOCAL' THEN 'Local' WHEN 'NDD' THEN 'National (NDD)' WHEN 'MOBILE' THEN 'Mobile' WHEN 'IDD' THEN 'International (IDD)' WHEN 'TOLL_FREE' THEN 'Toll-Free' WHEN 'SPECIAL_SERVICE' THEN 'Special Service' WHEN 'INVALID' THEN 'Invalid' WHEN 'UNKNOWN' THEN 'Unknown' WHEN 'INTERNAL' THEN 'Internal' WHEN 'PRIVATE_TRUNK' THEN 'Private Trunk' WHEN 'TRANSIT' THEN 'Transit' ELSE 'Unknown' END`;

export function buildReportWhereClause(
  reportType: string,
  filters: ReportFilterInput
): { whereSql: string; params: unknown[] } {
  const where: string[] = ['1=1'];
  const params: unknown[] = [];

  if (filters.pbxId !== undefined) {
    where.push('lc.pbx_id = ?');
    params.push(filters.pbxId);
  }
  const capacity = reportType === 'trunk_concurrency';
  if (capacity) {
    const legs = occupiedLegs(filters);
    // Count each parent once, even for multiple overlapping legs on the same trunk.
    where.push(`lc.id IN (SELECT cl.logical_call_id ${legs.fromSql} WHERE ${legs.whereSql})`);
    params.push(...legs.params);
    if (filters.primaryTrunkKey) {
      where.push(`(${TRUNK_KEY_SQL}) = ?`);
      params.push(filters.primaryTrunkKey.toUpperCase());
    }
  }
  if (!capacity && filters.startDate) {
    where.push('lc.started_at >= ?');
    params.push(filters.startDate);
  }
  if (!capacity && filters.endDate) {
    // ISO call times sort before hour 24, including fractional final seconds.
    // This also keeps the upper bound valid for the last four-digit year.
    where.push('lc.started_at < ?');
    params.push(`${filters.endDate}T24:00:00`);
  }
  if (filters.siteId) {
    where.push('lc.site_id = ?');
    params.push(filters.siteId);
  }
  if (filters.departmentUnassigned) {
    where.push('lc.department_id IS NULL');
  } else if (filters.departmentId !== undefined) {
    where.push('lc.department_id = ?');
    params.push(filters.departmentId);
  }
  if (filters.direction) {
    const normalizedDir = filters.direction.toUpperCase();
    if (['OUTBOUND', 'INBOUND', 'INTERNAL', 'PRIVATE_TRUNK', 'TRANSIT', 'UNKNOWN'].includes(normalizedDir)) {
      where.push('lc.direction = ?');
      params.push(normalizedDir);
    }
  }
  if (filters.destinationType) {
    const rawDest = filters.destinationType.toUpperCase();
    const normalizedDest = rawDest === 'PRIVATE_NETWORK' ? 'PRIVATE_TRUNK' : rawDest;
    if (
      ['LOCAL', 'NDD', 'MOBILE', 'IDD', 'TOLL_FREE', 'INTERNAL', 'PRIVATE_TRUNK', 'TRANSIT', 'SPECIAL_SERVICE', 'INVALID', 'UNKNOWN'].includes(
        normalizedDest
      )
    ) {
      where.push(`${callDestinationSql} = ?`);
      params.push(normalizedDest);
    }
  }
  if (!capacity && filters.trunkKey) {
    if (filters.trunkKey === 'NONE') {
      where.push("lc.trunk_group_id IS NULL AND (lc.trunk_identifier IS NULL OR TRIM(lc.trunk_identifier) = '')");
    } else if (filters.trunkKey.startsWith('TG:')) {
      const tgId = Number(filters.trunkKey.slice(3));
      if (Number.isInteger(tgId) && tgId > 0) {
        where.push('lc.trunk_group_id = ?');
        params.push(tgId);
      } else {
        where.push('1 = 0');
      }
    } else if (filters.trunkKey.startsWith('ID:')) {
      const tCode = filters.trunkKey.slice(3).trim().toUpperCase();
      where.push("lc.trunk_group_id IS NULL AND UPPER(TRIM(COALESCE(lc.trunk_identifier, ''))) = ?");
      params.push(tCode);
    }
  } else if (!capacity) {
    if (filters.trunkGroupId) {
      where.push('lc.trunk_group_id = ?');
      params.push(filters.trunkGroupId);
    }
    if (filters.trunkIdentifier && filters.trunkIdentifier.trim()) {
      where.push("UPPER(TRIM(COALESCE(lc.trunk_identifier, ''))) = ?");
      params.push(filters.trunkIdentifier.trim().toUpperCase());
    }
  }
  if (filters.search && filters.search.trim()) {
    const q = literalSearch(filters.search);
    where.push(
      `(lc.calling_party ${likeLiteral} OR lc.called_party ${likeLiteral} OR lc.ani ${likeLiteral} OR lc.dnis ${likeLiteral} OR lc.extension_number ${likeLiteral} OR COALESCE(lc.dialed_digits, '') ${likeLiteral} OR COALESCE(lc.normalized_number, '') ${likeLiteral} OR COALESCE(lc.account_code, '') ${likeLiteral} OR COALESCE(${effectiveEmpNameSql}, '') ${likeLiteral})`
    );
    params.push(q, q, q, q, q, q, q, q, q);
  }

  if (filters.comparisonMetric === 'unanswered') where.push("lc.outcome = 'UNANSWERED'");
  if (filters.comparisonMetric === 'carrierCost') where.push('lc.base_cost_centavos != 0');
  if (filters.comparisonMetric === 'internalCharges') where.push('lc.subscriber_charge_centavos != 0');

  switch (reportType) {
    case 'outbound_detail':
    case 'cost_by_destination':
    case 'base_vs_subscriber':
    case 'top_called_numbers':
      where.push("lc.direction = 'OUTBOUND'");
      break;
    case 'inbound_detail':
      where.push("lc.direction = 'INBOUND'");
      break;
    case 'private_trunk_detail':
      where.push("lc.direction = 'PRIVATE_TRUNK'");
      break;
    case 'internal_detail':
      where.push("lc.direction = 'INTERNAL'");
      break;
    case 'unanswered_failed':
      where.push("lc.outcome != 'ANSWERED'");
      break;
    case 'trunk_group_usage':
      where.push("lc.direction != 'INTERNAL'");
      break;
    case 'account_code_accounting':
      where.push("lc.account_code IS NOT NULL AND TRIM(lc.account_code) != ''");
      break;
    case 'long_duration_calls':
      where.push('lc.total_duration_sec >= 900');
      break;
    case 'high_cost_calls':
      where.push('lc.subscriber_charge_centavos >= 5000');
      break;
    case 'unrated_calls':
      where.push("lc.billing_status = 'UNRATED'");
      break;
    case 'toll_fraud_exceptions':
      where.push(
        "(lc.destination_type = 'IDD' OR lc.subscriber_charge_centavos >= 10000 OR lc.total_duration_sec >= 900)"
      );
      break;
    case 'correlated_lifecycle':
      where.push('lc.leg_count > 1');
      break;
    default:
      break;
  }

  return { whereSql: where.join(' AND '), params };
}

function repeatedLabels(labels: string[]) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const label of labels) {
    if (seen.has(label)) duplicates.add(label);
    seen.add(label);
  }
  return duplicates;
}

function buildReconciliationData(
  reportType: string,
  filters: ReportFilterInput,
  whereSql: string,
  params: unknown[]
): ReportReconciliationData {
  const baseDrill: ReportDrillFilter = {
    reportType,
    startDate: filters.startDate,
    endDate: filters.endDate,
    siteId: filters.siteId,
    pbxId: filters.pbxId,
    departmentId: filters.departmentId,
    departmentUnassigned: filters.departmentUnassigned,
    direction: filters.direction,
    destinationType: filters.destinationType,
    trunkKey: filters.trunkKey,
    trunkGroupId: filters.trunkGroupId,
    trunkIdentifier: filters.trunkIdentifier,
    search: filters.search,
  };

  // Usage and cost still group by the call's primary route. A drill into that
  // breakdown must retain the selected occupied channel as a separate filter.
  const routeDrill = (row: { trunk_key: string; route_pbx: number | null }) => ({
    ...(reportType === 'trunk_concurrency' ? { primaryTrunkKey: row.trunk_key } : { trunkKey: row.trunk_key }),
    pbxId: row.route_pbx ?? filters.pbxId,
  });

  const totalsRow = db
    .prepare(
      `SELECT COUNT(*) as calls,
              COALESCE(SUM(CASE WHEN lc.outcome = 'ANSWERED' THEN 1 ELSE 0 END), 0) as answered_calls,
              COALESCE(SUM(lc.total_duration_sec), 0) as duration_sec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as base_c,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as sub_c,
              COALESCE(SUM(lc.tax_centavos), 0) as tax_c
       FROM logical_calls lc
       JOIN pbx_systems p ON p.id = lc.pbx_id
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       WHERE ${whereSql}`
    )
    .get(...params) as {
    calls: number;
    answered_calls: number;
    duration_sec: number;
    base_c: number;
    sub_c: number;
    tax_c: number;
  };

  const totals: ReconciliationTotals = {
    calls: Number(totalsRow?.calls ?? 0),
    answeredCalls: Number(totalsRow?.answered_calls ?? 0),
    durationSec: Number(totalsRow?.duration_sec ?? 0),
    baseCostCentavos: Number(totalsRow?.base_c ?? 0),
    subscriberChargeCentavos: Number(totalsRow?.sub_c ?? 0),
    taxCentavos: Number(totalsRow?.tax_c ?? 0),
    totalWithTaxCentavos: Number(totalsRow?.sub_c ?? 0) + Number(totalsRow?.tax_c ?? 0),
  };

  const siteRows = db
    .prepare(
      `SELECT lc.site_id as site_id,
              COALESCE(s.name, 'Unknown Site') as site_name,
              COALESCE(s.site_code, '') as site_code,
              COUNT(*) as calls,
              COALESCE(SUM(CASE WHEN lc.outcome = 'ANSWERED' THEN 1 ELSE 0 END), 0) as answered_calls,
              COALESCE(SUM(lc.total_duration_sec), 0) as duration_sec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as base_c,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as sub_c,
              COALESCE(SUM(lc.tax_centavos), 0) as tax_c
       FROM logical_calls lc
       JOIN pbx_systems p ON p.id = lc.pbx_id
       LEFT JOIN sites s ON s.id = lc.site_id
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       WHERE ${whereSql}
       GROUP BY lc.site_id, site_name, site_code
       ORDER BY calls DESC, base_c DESC, site_name ASC`
    )
    .all(...params) as Array<{
    site_id: number | null;
    site_name: string;
    site_code: string;
    calls: number;
    answered_calls: number;
    duration_sec: number;
    base_c: number;
    sub_c: number;
    tax_c: number;
  }>;

  const repeatedSites = repeatedLabels(siteRows.map(row => row.site_name));
  const siteLabels = new Map(siteRows.map(row => [row.site_id,
    repeatedSites.has(row.site_name) ? `${row.site_name} · ${row.site_code}` : row.site_name]));
  const bySite: ReconciliationBreakdownRow[] = siteRows.map((r) => ({
    dimension: 'site',
    label: siteLabels.get(r.site_id)!,
    subLabel: r.site_code || undefined,
    siteId: r.site_id,
    siteName: siteLabels.get(r.site_id)!,
    calls: Number(r.calls ?? 0),
    answeredCalls: Number(r.answered_calls ?? 0),
    durationSec: Number(r.duration_sec ?? 0),
    baseCostCentavos: Number(r.base_c ?? 0),
    subscriberChargeCentavos: Number(r.sub_c ?? 0),
    taxCentavos: Number(r.tax_c ?? 0),
    totalWithTaxCentavos: Number(r.sub_c ?? 0) + Number(r.tax_c ?? 0),
    drillFilter: { ...baseDrill, siteId: r.site_id ?? undefined },
  }));

  const trunkRows = db
    .prepare(
      `SELECT ${TRUNK_KEY_SQL} as trunk_key,
              ${TRUNK_PBX_SQL} as route_pbx,
              ${TRUNK_LABEL_SQL} as trunk_label,
              COUNT(*) as calls,
              COALESCE(SUM(CASE WHEN lc.outcome = 'ANSWERED' THEN 1 ELSE 0 END), 0) as answered_calls,
              COALESCE(SUM(lc.total_duration_sec), 0) as duration_sec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as base_c,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as sub_c,
              COALESCE(SUM(lc.tax_centavos), 0) as tax_c
       FROM logical_calls lc
       JOIN pbx_systems p ON p.id = lc.pbx_id
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       LEFT JOIN trunk_groups tg ON tg.id = lc.trunk_group_id
       WHERE ${whereSql}
       GROUP BY trunk_key, route_pbx, trunk_label
       ORDER BY calls DESC, base_c DESC, trunk_label ASC`
    )
    .all(...params) as Array<{
    trunk_key: string;
    route_pbx: number | null;
    trunk_label: string;
    calls: number;
    answered_calls: number;
    duration_sec: number;
    base_c: number;
    sub_c: number;
    tax_c: number;
  }>;

  const repeatedTrunks = repeatedLabels(trunkRows.map(row => row.trunk_label));
  function trunkLabel(row: (typeof trunkRows)[number]) {
    if (row.route_pbx !== null) return `PBX #${row.route_pbx} · ${row.trunk_label}`;
    return repeatedTrunks.has(row.trunk_label) ? `${row.trunk_label} · ${row.trunk_key}` : row.trunk_label;
  }
  const byTrunk: ReconciliationBreakdownRow[] = trunkRows.map((r) => ({
    dimension: 'trunk',
    label: trunkLabel(r),
    trunkKey: r.trunk_key,
    trunkLabel: trunkLabel(r),
    calls: Number(r.calls ?? 0),
    answeredCalls: Number(r.answered_calls ?? 0),
    durationSec: Number(r.duration_sec ?? 0),
    baseCostCentavos: Number(r.base_c ?? 0),
    subscriberChargeCentavos: Number(r.sub_c ?? 0),
    taxCentavos: Number(r.tax_c ?? 0),
    totalWithTaxCentavos: Number(r.sub_c ?? 0) + Number(r.tax_c ?? 0),
    drillFilter: { ...baseDrill, ...routeDrill(r) },
  }));

  const destRows = db
    .prepare(
      `SELECT ${callDestinationSql} as dest_type,
              ${DEST_LABEL_SQL} as dest_label,
              COUNT(*) as calls,
              COALESCE(SUM(CASE WHEN lc.outcome = 'ANSWERED' THEN 1 ELSE 0 END), 0) as answered_calls,
              COALESCE(SUM(lc.total_duration_sec), 0) as duration_sec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as base_c,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as sub_c,
              COALESCE(SUM(lc.tax_centavos), 0) as tax_c
       FROM logical_calls lc
       JOIN pbx_systems p ON p.id = lc.pbx_id
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       WHERE ${whereSql}
       GROUP BY dest_type, dest_label
       ORDER BY calls DESC, base_c DESC, dest_label ASC`
    )
    .all(...params) as Array<{
    dest_type: string;
    dest_label: string;
    calls: number;
    answered_calls: number;
    duration_sec: number;
    base_c: number;
    sub_c: number;
    tax_c: number;
  }>;

  const byDestination: ReconciliationBreakdownRow[] = destRows.map((r) => ({
    dimension: 'destination',
    label: r.dest_label,
    subLabel: r.dest_type,
    destinationType: r.dest_type,
    destinationLabel: r.dest_label,
    calls: Number(r.calls ?? 0),
    answeredCalls: Number(r.answered_calls ?? 0),
    durationSec: Number(r.duration_sec ?? 0),
    baseCostCentavos: Number(r.base_c ?? 0),
    subscriberChargeCentavos: Number(r.sub_c ?? 0),
    taxCentavos: Number(r.tax_c ?? 0),
    totalWithTaxCentavos: Number(r.sub_c ?? 0) + Number(r.tax_c ?? 0),
    drillFilter: { ...baseDrill, destinationType: r.dest_type },
  }));

  const combinedRows = db
    .prepare(
      `SELECT lc.site_id as site_id,
              COALESCE(s.name, 'Unknown Site') as site_name,
              ${TRUNK_KEY_SQL} as trunk_key,
              ${TRUNK_PBX_SQL} as route_pbx,
              ${TRUNK_LABEL_SQL} as trunk_label,
              ${callDestinationSql} as dest_type,
              ${DEST_LABEL_SQL} as dest_label,
              COUNT(*) as calls,
              COALESCE(SUM(CASE WHEN lc.outcome = 'ANSWERED' THEN 1 ELSE 0 END), 0) as answered_calls,
              COALESCE(SUM(lc.total_duration_sec), 0) as duration_sec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as base_c,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as sub_c,
              COALESCE(SUM(lc.tax_centavos), 0) as tax_c
       FROM logical_calls lc
       JOIN pbx_systems p ON p.id = lc.pbx_id
       LEFT JOIN sites s ON s.id = lc.site_id
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       LEFT JOIN trunk_groups tg ON tg.id = lc.trunk_group_id
       WHERE ${whereSql}
       GROUP BY lc.site_id, site_name, trunk_key, route_pbx, trunk_label, dest_type, dest_label
       ORDER BY calls DESC, base_c DESC, site_name ASC, trunk_label ASC, dest_label ASC`
    )
    .all(...params) as Array<{
    site_id: number | null;
    site_name: string;
    trunk_key: string;
    route_pbx: number | null;
    trunk_label: string;
    dest_type: string;
    dest_label: string;
    calls: number;
    answered_calls: number;
    duration_sec: number;
    base_c: number;
    sub_c: number;
    tax_c: number;
  }>;

  const combined: ReconciliationBreakdownRow[] = combinedRows.map((r) => ({
    dimension: 'combined',
    label: `${siteLabels.get(r.site_id)} · ${trunkLabel(r)} · ${r.dest_label}`,
    siteId: r.site_id,
    siteName: siteLabels.get(r.site_id)!,
    trunkKey: r.trunk_key,
    trunkLabel: trunkLabel(r),
    destinationType: r.dest_type,
    destinationLabel: r.dest_label,
    calls: Number(r.calls ?? 0),
    answeredCalls: Number(r.answered_calls ?? 0),
    durationSec: Number(r.duration_sec ?? 0),
    baseCostCentavos: Number(r.base_c ?? 0),
    subscriberChargeCentavos: Number(r.sub_c ?? 0),
    taxCentavos: Number(r.tax_c ?? 0),
    totalWithTaxCentavos: Number(r.sub_c ?? 0) + Number(r.tax_c ?? 0),
    drillFilter: {
      ...baseDrill,
      siteId: r.site_id ?? undefined,
      ...routeDrill(r),
      destinationType: r.dest_type,
    },
  }));

  return {
    totals,
    bySite,
    byTrunk,
    byDestination,
    combined,
  };
}

export type ReportComparisonMetric = 'calls' | 'carrierCost' | 'internalCharges' | 'unanswered';

type ComparisonDates = { startDate: string; endDate: string };

export function comparisonRanges(filters: ComparisonDates) {
  const dayMs = 86400000;
  const minMs = Date.parse('0001-01-01T00:00:00Z');
  const maxMs = Date.parse('9999-12-31T00:00:00Z');
  const parseCalendarDay = (value: string): number => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const ms = Date.parse(`${value}T00:00:00Z`);
    if (!Number.isFinite(ms)) return NaN;
    return new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN;
  };
  const start = parseCalendarDay(filters.startDate);
  const end = parseCalendarDay(filters.endDate);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || start < minMs || end > maxMs) {
    throw Object.assign(new Error('Invalid report comparison date range.'), { status: 400 });
  }
  const span = end - start + dayMs;
  const prevStart = start - span;
  const prevEnd = start - dayMs;
  if (prevStart < minMs || prevEnd > maxMs) {
    throw Object.assign(new Error('Selected date range has no valid preceding comparison period.'), { status: 400 });
  }
  const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const previous = { startDate: isoDay(prevStart), endDate: isoDay(prevEnd) };
  return { current: { startDate: filters.startDate, endDate: filters.endDate }, previous };
}

export function compareReportPeriods(reportType: string, filters: ReportFilterInput & ComparisonDates) {
  const { current, previous } = comparisonRanges(filters);
  function totals(range: ComparisonDates) {
    const { whereSql, params } = buildReportWhereClause(reportType, { ...filters, ...range });
    return db.prepare(
      `SELECT COUNT(*) AS calls, COALESCE(SUM(lc.base_cost_centavos), 0) AS carrierCost,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) AS internalCharges,
              COUNT(CASE WHEN lc.outcome = 'UNANSWERED' THEN 1 END) AS unanswered
       FROM logical_calls lc LEFT JOIN employees emp ON emp.id = lc.employee_id WHERE ${whereSql}`
    ).get(...params) as Record<ReportComparisonMetric, number>;
  }
  return { current: { ...current, totals: totals(current) }, previous: { ...previous, totals: totals(previous) } };
}

export function queryReportDrilldownCalls(params: {
  reportType: string;
  filters: ReportFilterInput;
  page?: number;
  limit?: number;
}): {
  items: unknown[];
  total: number;
  page: number;
  limit: number;
  totals: ReconciliationTotals;
} {
  const rawLimit = typeof params.limit === 'number' && Number.isFinite(params.limit) ? params.limit : 50;
  const limit = Math.min(200, Math.max(10, Math.trunc(rawLimit)));

  const { whereSql, params: sqlParams } = buildReportWhereClause(params.reportType, params.filters);

  const summary = db
    .prepare(
      `SELECT COUNT(*) as calls,
              COALESCE(SUM(CASE WHEN lc.outcome = 'ANSWERED' THEN 1 ELSE 0 END), 0) as answered_calls,
              COALESCE(SUM(lc.total_duration_sec), 0) as duration_sec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as base_c,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as sub_c,
              COALESCE(SUM(lc.tax_centavos), 0) as tax_c
       FROM logical_calls lc
       JOIN pbx_systems p ON p.id = lc.pbx_id
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       WHERE ${whereSql}`
    )
    .get(...sqlParams) as {
    calls: number;
    answered_calls: number;
    duration_sec: number;
    base_c: number;
    sub_c: number;
    tax_c: number;
  };

  const total = Number(summary?.calls ?? 0);
  const rawPage = typeof params.page === 'number' && Number.isFinite(params.page) ? params.page : 1;
  const page = Math.min(Math.max(1, Math.trunc(rawPage)), Math.max(1, Math.ceil(total / limit)));
  const offset = (page - 1) * limit;
  const items = db
    .prepare(
      `SELECT lc.*, p.name as pbx_name, s.name as site_name,
              ${callExtExpr} as resolved_extension, ${otherPartySql} as other_party,
              ${effectiveEmpNameSql} as employee_name, d.name as department_name,
              tg.name as trunk_group_name, tg.group_code as trunk_group_code,
              ac.description as account_code_description, ac.billable as account_code_billable,
              tp.name as tariff_plan_name, rv.version_name as rate_version_name,
              COALESCE(dp.rate_name, CASE WHEN json_valid(ch.trace_json)
                THEN json_extract(ch.trace_json, '$.matchedRateName') END) as matched_rule_name
       FROM logical_calls lc
       JOIN pbx_systems p ON p.id = lc.pbx_id
       JOIN sites s ON s.id = lc.site_id
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       LEFT JOIN departments d ON d.id = lc.department_id
       LEFT JOIN trunk_groups tg ON tg.id = lc.trunk_group_id
       ${accountCodeJoinSql}
       LEFT JOIN call_charges ch ON ch.id = (
         SELECT latest.id FROM call_charges latest WHERE latest.logical_call_id = lc.id ORDER BY latest.id DESC LIMIT 1
       )
       LEFT JOIN tariff_plans tp ON tp.id = ch.tariff_plan_id
       LEFT JOIN rate_versions rv ON rv.id = ch.rate_version_id
       LEFT JOIN digit_patterns dp ON dp.id = ch.digit_pattern_id
       WHERE ${whereSql}
       ORDER BY lc.started_at DESC, lc.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...sqlParams, limit, offset);

  return {
    items,
    total,
    page,
    limit,
    totals: {
      calls: total,
      answeredCalls: Number(summary?.answered_calls ?? 0),
      durationSec: Number(summary?.duration_sec ?? 0),
      baseCostCentavos: Number(summary?.base_c ?? 0),
      subscriberChargeCentavos: Number(summary?.sub_c ?? 0),
      taxCentavos: Number(summary?.tax_c ?? 0),
      totalWithTaxCentavos: Number(summary?.sub_c ?? 0) + Number(summary?.tax_c ?? 0),
    },
  };
}

// Column validation is also used when saving layouts and schedules. It must
// not require aggregating the entire call history or calculating trunk peaks.
export function resolveReportLayout(reportType: string, filters: ReportFilterInput) {
  const def = REPORT_CATALOG.find(report => report.id === reportType);
  const viewMode: ReportViewMode =
    filters.viewMode === 'usage' || filters.viewMode === 'cost' ? filters.viewMode : 'standard';
  const groupBy: ReportGroupBy = filters.groupBy && REPORT_GROUP_SET.has(filters.groupBy)
    ? filters.groupBy : def?.defaultGroup ?? 'dept';

  let columns: string[];
  if (viewMode === 'usage') {
    columns = ['Site', 'Trunk / Route', 'Destination', 'Calls', 'Answered', 'Talk time'];
  } else if (viewMode === 'cost') {
    columns = ['Site', 'Trunk / Route', 'Destination', 'Calls', 'Carrier cost', 'Internal charge', 'VAT', 'Total incl. VAT'];
  } else if (reportType === 'trunk_concurrency') {
    columns = ['Controller / trunk', 'Peak simultaneous calls', 'Peak occupied channels', 'Channel capacity',
      'Time at ≥80% capacity', 'Busy interval start', 'Busy interval end', 'Calls in interval', 'Channels in interval'];
  } else if (groupBy === 'call') {
    columns = ['Time', 'Controller', 'Extension', 'Other party', 'Category', 'Duration', 'Outcome',
      'Carrier cost', 'Internal charge', 'VAT', 'Total incl. VAT'];
  } else {
    columns = [getGroupMetadata(groupBy).label, 'Calls', 'Answered', 'Talk time', 'Carrier cost',
      'Internal charge', 'VAT', 'Total incl. VAT', 'Margin'];
  }

  const indices = filters.columns?.map(label => columns.indexOf(label));
  if (indices && (indices.some(index => index < 0) || new Set(indices).size !== indices.length)) {
    throw Object.assign(new Error('Choose columns available in the selected report and view.'), { status: 400 });
  }
  return { def, viewMode, groupBy, columns, indices };
}

export function buildReportDataset(
  reportType: string, filters: ReportFilterInput, options?: { fullExport?: boolean }
): ReportDatasetResult {
  const layout = resolveReportLayout(reportType, filters);
  const dataset = buildUnprojectedReportDataset(reportType, filters, options?.fullExport ? -1 : 500, layout);
  const { indices } = layout;
  if (!indices?.length) return dataset;
  const project = (row: Array<string | number>) => indices.map(index => row[index] ?? '');
  return {
    ...dataset, columns: indices.map(index => dataset.columns[index]), rows: dataset.rows.map(project),
    footer: dataset.footer ? project(dataset.footer) : null,
  };
}

function buildUnprojectedReportDataset(
  reportType: string, filters: ReportFilterInput, detailLimit: number, layout: ReturnType<typeof resolveReportLayout>
): ReportDatasetResult {
  const { whereSql, params } = buildReportWhereClause(reportType, filters);
  const { def, viewMode, groupBy: effectiveGroupBy, columns } = layout;
  const title = def?.name ?? 'Call Accounting Report';
  const priority = def?.priority ?? 'P0';
  const tierLabel = def?.tierLabel ?? 'Core';

  const reconciliation = buildReconciliationData(reportType, filters, whereSql, params);

  if (reportType === 'trunk_concurrency' && viewMode === 'standard') {
    const trunks = getTrunkConcurrency(filters, buildReportWhereClause('detailed_calls', {
      ...filters, startDate: undefined, endDate: undefined, trunkKey: undefined,
      trunkIdentifier: undefined, trunkGroupId: undefined,
    }));
    const duplicates = repeatedLabels(trunks.map(t => t.trunk));
    for (const t of trunks) {
      if (duplicates.has(t.trunk)) t.trunk += ` · ${t.key}`;
    }
    return {
      reportType, viewMode, title, priority, tierLabel, groupBy: effectiveGroupBy,
      totalCalls: reconciliation.totals.calls,
      summaryPeaks: detailLimit < 0 ? undefined : trunks.map(t => ({
        label: t.trunk, calls: t.peakCalls, channels: t.peakChannels, capacity: t.capacity,
      })),
      columns,
      rows: trunks.flatMap((trunk) => trunk.busiest.map((interval) => [
        trunk.trunk, trunk.peakCalls, trunk.peakChannels, trunk.capacity ?? '—',
        trunk.nearCapacitySec === null ? '—' : formatDuration(trunk.nearCapacitySec),
        interval.start, interval.end, interval.calls, interval.channels,
      ])),
      footer: null, reconciliation,
    };
  }

  if (viewMode === 'usage') {
    const t = reconciliation.totals;
    return {
      reportType,
      viewMode,
      title: `${title} — Usage View`,
      priority,
      tierLabel,
      groupBy: effectiveGroupBy,
      totalCalls: t.calls,
      columns,
      rows: reconciliation.combined.map((r) => [
        r.siteName || 'Unknown Site',
        r.trunkLabel || 'Internal / No Trunk',
        r.destinationLabel || r.destinationType || '-',
        r.calls,
        r.answeredCalls,
        formatDuration(r.durationSec),
      ]),
      footer:
        reconciliation.combined.length > 0
          ? ['Total', 'All Trunks', 'All Destinations', t.calls, t.answeredCalls, formatDuration(t.durationSec)]
          : null,
      reconciliation,
    };
  }

  if (viewMode === 'cost') {
    const t = reconciliation.totals;
    return {
      reportType,
      viewMode,
      title: `${title} — Cost View`,
      priority,
      tierLabel,
      groupBy: effectiveGroupBy,
      totalCalls: t.calls,
      columns,
      rows: reconciliation.combined.map((r) => [
        r.siteName || 'Unknown Site',
        r.trunkLabel || 'Internal / No Trunk',
        r.destinationLabel || r.destinationType || '-',
        r.calls,
        formatPhp(r.baseCostCentavos),
        formatPhp(r.subscriberChargeCentavos),
        formatPhp(r.taxCentavos),
        formatPhp(r.totalWithTaxCentavos),
      ]),
      footer:
        reconciliation.combined.length > 0
          ? [
              'Total',
              'All Trunks',
              'All Destinations',
              t.calls,
              formatPhp(t.baseCostCentavos),
              formatPhp(t.subscriberChargeCentavos),
              formatPhp(t.taxCentavos),
              formatPhp(t.totalWithTaxCentavos),
            ]
          : null,
      reconciliation,
    };
  }

  if (effectiveGroupBy === 'call') {
    const rows = db
      .prepare(
        `SELECT lc.started_at, p.name as pbx_name,
                COALESCE(NULLIF(${callExtExpr}, ''), 'Trunk/System') as ext,
                COALESCE(${effectiveEmpNameSql}, '') as emp_name,
                ${otherPartySql} as other_party,
                lc.calling_party, lc.called_party, lc.direction, lc.destination_type, lc.outcome,
                lc.total_duration_sec, lc.base_cost_centavos, lc.subscriber_charge_centavos, lc.tax_centavos
         FROM logical_calls lc
         JOIN pbx_systems p ON p.id = lc.pbx_id
         LEFT JOIN employees emp ON emp.id = lc.employee_id
         WHERE ${whereSql}
         ORDER BY lc.started_at DESC, lc.id DESC
         LIMIT ?`
      )
      .all(...params, detailLimit) as Array<{
      started_at: string;
      pbx_name: string;
      ext: string;
      emp_name: string;
      other_party: string;
      calling_party: string;
      called_party: string;
      direction: string;
      destination_type: string;
      outcome: string;
      total_duration_sec: number;
      base_cost_centavos: number;
      subscriber_charge_centavos: number;
      tax_centavos: number;
    }>;

    return {
      reportType,
      viewMode,
      title,
      priority,
      tierLabel,
      groupBy: effectiveGroupBy,
      totalCalls: reconciliation.totals.calls,
      columns,
      rows: rows.map((r) => [
        r.started_at.replace('T', ' ').slice(0, 19),
        r.pbx_name,
        r.emp_name ? `${r.emp_name} (${r.ext})` : r.ext,
        r.other_party,
        callCategory(r),
        formatDuration(r.total_duration_sec),
        r.outcome,
        formatPhp(r.base_cost_centavos),
        formatPhp(r.subscriber_charge_centavos),
        formatPhp(r.tax_centavos),
        formatPhp(r.subscriber_charge_centavos + r.tax_centavos),
      ]),
      footer: null,
      reconciliation,
    };
  }

  const groupMeta = getGroupMetadata(effectiveGroupBy);
  const orderClause = groupMeta.ascSort
    ? 'group_key ASC'
    : 'base_c DESC, total_calls DESC, group_key ASC, group_identity ASC';

  const groupedRows = db
    .prepare(
      `SELECT ${groupMeta.sqlExpr} as group_key,
              ${groupMeta.identity ?? 'NULL'} as group_identity,
              ${groupMeta.qualifier ?? 'NULL'} as qualifier,
              COUNT(*) as total_calls,
              SUM(CASE WHEN lc.outcome = 'ANSWERED' THEN 1 ELSE 0 END) as answered_calls,
              SUM(lc.total_duration_sec) as total_sec,
              SUM(lc.base_cost_centavos) as base_c,
              SUM(lc.subscriber_charge_centavos) as sub_c,
              SUM(lc.tax_centavos) as tax_c
       FROM logical_calls lc
       JOIN pbx_systems p ON p.id = lc.pbx_id
       LEFT JOIN sites s ON s.id = lc.site_id
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       LEFT JOIN departments d ON d.id = lc.department_id
       LEFT JOIN trunk_groups tg ON tg.id = lc.trunk_group_id
       ${effectiveGroupBy === 'acct' ? accountCodeJoinSql : ''}
       ${effectiveGroupBy === 'dept' ? 'LEFT JOIN sites deptSite ON deptSite.id = d.site_id' : ''}
       ${effectiveGroupBy === 'emp' ? `LEFT JOIN employees owner ON owner.id = ${effectiveEmpIdSql}` : ''}
       WHERE ${whereSql}
       GROUP BY group_key, group_identity
       ORDER BY ${orderClause}`
    )
    .all(...params) as Array<{
    group_key: string;
    qualifier: string | null;
    total_calls: number;
    answered_calls: number;
    total_sec: number;
    base_c: number;
    sub_c: number;
    tax_c: number;
  }>;

  // Names are display text, not identities. Qualify only collisions so
  // familiar unique labels stay compact in charts and exported tables.
  if (groupMeta.identity) {
    const duplicates = repeatedLabels(groupedRows.map(row => row.group_key));
    for (const row of groupedRows) {
      if (duplicates.has(row.group_key)) row.group_key += ' · ' + (row.qualifier ?? 'Unassigned');
    }
  }

  const totals = groupedRows.reduce(
    (acc, r) => ({
      calls: acc.calls + Number(r.total_calls || 0),
      answered: acc.answered + Number(r.answered_calls || 0),
      sec: acc.sec + Number(r.total_sec || 0),
      base: acc.base + Number(r.base_c || 0),
      sub: acc.sub + Number(r.sub_c || 0),
      tax: acc.tax + Number(r.tax_c || 0),
    }),
    { calls: 0, answered: 0, sec: 0, base: 0, sub: 0, tax: 0 }
  );

  return {
    reportType,
    viewMode,
    title,
    priority,
    tierLabel,
    groupBy: effectiveGroupBy,
    totalCalls: totals.calls,
    summaryGroups: detailLimit < 0 ? undefined : groupedRows.map(r => ({
      label: r.group_key, calls: r.total_calls, answeredCalls: r.answered_calls,
      durationSec: r.total_sec ?? 0, baseCostCentavos: r.base_c ?? 0,
      subscriberChargeCentavos: r.sub_c ?? 0, taxCentavos: r.tax_c ?? 0,
      totalWithTaxCentavos: (r.sub_c ?? 0) + (r.tax_c ?? 0),
    })),
    columns,
    rows: groupedRows.map((r) => [
      r.group_key,
      Number(r.total_calls || 0),
      Number(r.answered_calls || 0),
      formatDuration(Number(r.total_sec || 0)),
      formatPhp(Number(r.base_c || 0)),
      formatPhp(Number(r.sub_c || 0)),
      formatPhp(Number(r.tax_c || 0)),
      formatPhp(Number(r.sub_c || 0) + Number(r.tax_c || 0)),
      formatPhp(Number(r.sub_c || 0) - Number(r.base_c || 0)),
    ]),
    footer:
      groupedRows.length > 0
        ? [
            'Total',
            totals.calls,
            totals.answered,
            formatDuration(totals.sec),
            formatPhp(totals.base),
            formatPhp(totals.sub),
            formatPhp(totals.tax),
            formatPhp(totals.sub + totals.tax),
            formatPhp(totals.sub - totals.base),
          ]
        : null,
    reconciliation,
  };
}

type ExportReceipt = { key: string; signature: string };
type ExportResult = { jobId: number; fileName: string; rowCount: number; replayed?: boolean };

export class ExportRequestConflict extends Error {}

function previousExport(receipt?: ExportReceipt): ExportResult | undefined {
  if (!receipt) return;
  const row = db.prepare(`SELECT r.signature, j.id AS jobId, j.file_name AS fileName, j.row_count AS rowCount
    FROM report_export_receipts r JOIN report_jobs j ON j.id = r.job_id WHERE r.request_key = ?`)
    .get(receipt.key) as (ExportResult & { signature: string }) | undefined;
  if (!row) return;
  if (row.signature !== receipt.signature) {
    throw new ExportRequestConflict('Export settings or permissions have changed. Start a new export.');
  }
  return { jobId: row.jobId, fileName: row.fileName, rowCount: row.rowCount, replayed: true };
}

const REPORT_EXPORT_FILE_RE = /^[a-z0-9_-]+\.(?:csv|xlsx|pdf)$/i;

/**
 * Tightens permissions on the report exports directory (0o700) and any
 * pre-existing regular CSV, XLSX, or PDF export files (0o600).
 * Skips symlinks and unrelated entries; non-fatal on read-only or restricted mounts.
 */
export function hardenReportExportPermissions(): { dirHardened: boolean; filesHardened: number; errors: number } {
  let dirHardened = false;
  let filesHardened = 0;
  let errors = 0;

  try {
    fs.mkdirSync(REPORTS_DIR, { recursive: true, mode: 0o700 });
    const dirStat = fs.lstatSync(REPORTS_DIR);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      return { dirHardened: false, filesHardened: 0, errors: 1 };
    }
    if ((dirStat.mode & 0o777) !== 0o700) {
      fs.chmodSync(REPORTS_DIR, 0o700);
      dirHardened = true;
    }
  } catch (err) {
    errors += 1;
    console.warn('[Reports] Unable to tighten reports directory permissions:', err instanceof Error ? err.message : String(err));
    return { dirHardened, filesHardened, errors };
  }

  let entries: string[];
  try {
    entries = fs.readdirSync(REPORTS_DIR);
  } catch (err) {
    errors += 1;
    console.warn('[Reports] Unable to read reports directory for permission hardening:', err instanceof Error ? err.message : String(err));
    return { dirHardened, filesHardened, errors };
  }

  for (const name of entries) {
    if (!REPORT_EXPORT_FILE_RE.test(name)) continue;
    const fullPath = path.resolve(REPORTS_DIR, name);
    if (!fullPath.startsWith(REPORTS_DIR + path.sep)) continue;
    try {
      const stat = fs.lstatSync(fullPath);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if ((stat.mode & 0o777) !== 0o600) {
        fs.chmodSync(fullPath, 0o600);
        filesHardened += 1;
      }
    } catch (err) {
      errors += 1;
      console.warn(`[Reports] Unable to tighten permissions on ${name}:`, err instanceof Error ? err.message : String(err));
    }
  }

  return { dirHardened, filesHardened, errors };
}

export function writeReportExportFile(params: Parameters<typeof createReportExport>[0]) {
  return runDatabaseTask(() => createReportExport(params));
}

async function createReportExport(params: {
  reportType: string;
  format: 'csv' | 'xlsx' | 'pdf';
  filters: ReportFilterInput;
  generatedBy: string;
  audit?: boolean;
  receipt?: ExportReceipt;
}): Promise<ExportResult> {
  const prior = previousExport(params.receipt);
  if (prior) return prior;
  const dataset = buildReportDataset(params.reportType, params.filters, { fullExport: true });
  const enterprise = db.prepare('SELECT name FROM enterprises ORDER BY id LIMIT 1').get() as
    | { name: string }
    | undefined;
  const companyName = enterprise?.name?.trim() || 'MiCAS';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeBase = params.reportType.replace(/[^a-z0-9_-]/gi, '_');
  const fileName = `${safeBase}_${stamp}_${randomUUID()}.${params.format}`;
  const fullPath = path.resolve(REPORTS_DIR, fileName);
  if (!fullPath.startsWith(REPORTS_DIR + path.sep)) {
    throw new Error('Invalid report path');
  }

  const grouping = fixedReportGrouping(dataset.reportType, dataset.viewMode) ?? dataset.groupBy;
  const allExportRows = dataset.footer ? [...dataset.rows, dataset.footer] : dataset.rows;

  try {
    if (params.format === 'csv') {
      const lines = [
        dataset.columns.map(escapeCsvCell).join(','),
        ...allExportRows.map((r) => r.map(escapeCsvCell).join(',')),
      ];
      fs.writeFileSync(fullPath, `\uFEFF${lines.join('\r\n')}`, { encoding: 'utf8', mode: 0o600 });
    } else if (params.format === 'xlsx') {
      const sheetName = dataset.title.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Report';
      const data: SheetData = [
        [{ value: `${companyName} — ${dataset.title}` }],
        [{ value: `Generated: ${new Date().toISOString()} by ${params.generatedBy} (Grouped by: ${grouping})` }],
        [],
        dataset.columns.map((value) => ({ value, fontWeight: 'bold' })),
        ...dataset.rows.map((row) => row.map((value) => ({ value }))),
      ];
      if (dataset.footer) data.push(dataset.footer.map((value) => ({ value, fontWeight: 'bold' })));
      await writeXlsxFile(data, {
        sheet: sheetName,
        columns: dataset.columns.map(() => ({ width: 20 })),
      }).toFile(fullPath);
      fs.chmodSync(fullPath, 0o600);
    } else {
    await new Promise<void>((resolve, reject) => {
      const doc = new PDFDocument({ margins: { top: 32, left: 32, right: 32, bottom: 12 }, size: 'A4', layout: 'landscape', bufferPages: true });
      const stream = fs.createWriteStream(fullPath, { mode: 0o600 });
      const theme = getUiThemeSettings();
      const accentHex = ACCENT_HEX_MAP[theme.accentHue]?.primary ?? '#881337';
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        doc.unpipe(stream);
        stream.destroy();
        doc.destroy();
        reject(err);
      };
      stream.on('finish', () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      stream.on('error', fail);
      doc.on('error', fail);
      doc.pipe(stream);

      const pdfSafeText = (val: unknown): string => String(val ?? '').replace(/₱/g, 'PHP ');

      const margin = 32;
      const usableWidth = doc.page.width - margin * 2;
      const colCount = Math.max(1, dataset.columns.length);

      const fontSize = colCount > 9 ? 7 : 7.7;
      // Size using printed glyphs, including the usually larger totals row.
      doc.font('Helvetica-Bold').fontSize(fontSize);
      const sample = dataset.rows.slice(0, 40);
      if (dataset.footer) sample.push(dataset.footer);
      const weights = dataset.columns.map((col, i) => Math.min(160, Math.max(
        32, doc.widthOfString(pdfSafeText(col)) + 8, ...sample.map(row => doc.widthOfString(pdfSafeText(row[i])) + 8)
      )));
      const weightSum = weights.reduce((a, b) => a + b, 0);
      const colWidths = weights.map(w => usableWidth * w / weightSum);
      const alignments = dataset.columns.map(col => isNumericReportColumn(col) ? 'right' : 'left');
      const colOffsets: number[] = [];
      let cursorX = margin;
      for (const w of colWidths) {
        colOffsets.push(cursorX);
        cursorX += w;
      }

      const surface = theme.surfacePalette?.light ?? MITEL_SURFACE_PALETTE.light;
      const safeCompanyName = pdfSafeText(companyName);
      const safeTitle = pdfSafeText(dataset.title);
      doc.font('Helvetica-Bold').fontSize(14).fillColor(accentHex).text(`${safeCompanyName} — ${safeTitle}`, margin, margin);
      doc
        .font('Helvetica')
        .fontSize(8.5)
        .fillColor(surface.mutedInk)
        .text(
          `Generated: ${new Date().toISOString()} · By: ${pdfSafeText(params.generatedBy)} · Grouped by: ${pdfSafeText(grouping)} · Calls: ${dataset.totalCalls}`
        );
      doc.moveDown(0.75);

      const bottomLimit = doc.page.height - 42;
      const drawRow = (cells: (string | number)[], y: number, kind: 'header' | 'data' | 'total', stripe = false): number => {
        const values = cells.map(pdfSafeText);
        const bold = kind !== 'data';
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fontSize);
        const heights = values.map((value, i) => {
          const width = colWidths[i] - 6;
          return doc.widthOfString(value) > width || value.includes('\n')
            ? doc.heightOfString(value, { width }) : doc.currentLineHeight(true);
        });
        const height = Math.min(400, Math.ceil(Math.max(...heights)) + (bold ? 9 : 6));
        if (kind !== 'header' && y + height > bottomLimit) {
          doc.addPage();
          y = drawRow(dataset.columns, margin, 'header');
          doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fontSize);
        }
        if (kind === 'header' || stripe) {
          doc.rect(margin, y, usableWidth, height).fill(kind === 'header' ? surface.surface : surface.base);
        }
        if (bold) {
          const edge = kind === 'header' ? y + height : y;
          doc.moveTo(margin, edge).lineTo(margin + usableWidth, edge)
            .strokeColor(kind === 'header' ? surface.border : surface.footerBorder).lineWidth(0.7).stroke();
        }
        doc.fillColor(bold ? surface.ink : '#334155');
        values.forEach((value, i) => {
          doc.text(value, colOffsets[i] + 3, y + (bold ? 4 : 3), {
            width: colWidths[i] - 6, height: height - 4, align: alignments[i], ellipsis: true,
          });
        });
        return y + height;
      };

      let y = drawRow(dataset.columns, doc.y, 'header');
      if (!dataset.rows.length) {
        doc.font('Helvetica').fontSize(9).fillColor(surface.mutedInk).text('No matching call records for the selected filters.', margin, y + 6);
      } else {
        dataset.rows.forEach((row, i) => { y = drawRow(row, y, 'data', i % 2 === 1); });
        if (dataset.footer) drawRow(dataset.footer, y, 'total');
      }

      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        doc
          .font('Helvetica')
          .fontSize(7.5)
          .fillColor('#64748b')
          .text(
            `${safeCompanyName} · ${safeTitle} · Page ${i - range.start + 1} of ${range.count}`,
            margin,
            doc.page.height - 26,
            { width: usableWidth, align: 'right', lineBreak: false }
          );
      }

      doc.end();
      });
    }

    const result = db.transaction((): ExportResult => {
      // A second request may have completed while this file was being written.
      const committed = previousExport(params.receipt);
      if (committed) return committed;
      const jobRes = db
        .prepare(
          `INSERT INTO report_jobs (report_type, format, filters_json, status, file_name, row_count, generated_by)
           VALUES (?, ?, ?, 'completed', ?, ?, ?)`
        )
        .run(
          params.reportType,
          params.format,
          JSON.stringify(params.filters),
          fileName,
          dataset.rows.length,
          params.generatedBy
        );
      const jobId = Number(jobRes.lastInsertRowid);
      const rowCount = dataset.rows.length;
      if (params.receipt) {
        db.prepare('INSERT INTO report_export_receipts (request_key, signature, job_id) VALUES (?, ?, ?)')
          .run(params.receipt.key, params.receipt.signature, jobId);
      }
      if (params.audit) {
        logAudit(params.generatedBy, 'GENERATE_REPORT', 'report_jobs', jobId, `Exported ${fileName} (${rowCount} rows)`);
      }
      return { jobId, fileName, rowCount };
    }).immediate();
    if (result.replayed) {
      try {
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      } catch {
        // Best-effort cleanup of duplicate replayed export artifact.
      }
    }
    return result;
  } catch (err) {
    try {
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    } catch {
      // Best-effort cleanup of partial export artifacts.
    }
    throw err;
  }
}
