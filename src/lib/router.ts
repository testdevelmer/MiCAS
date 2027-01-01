import { isDepartmentScopedRole } from './permissions.ts';
import type { CallFilterPreset, UserRole } from '../types/smdr.ts';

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

export const VALID_NAV_MODULES: ReadonlyArray<NavModuleId> = [
  'dashboard',
  'calls',
  'accounting',
  'tariffs',
  'pbx',
  'organization',
  'reports',
  'alerts',
  'inspector',
  'audit',
  'admin',
  'help',
];

export type CallsSortKey = 'started_at' | 'duration' | 'base_cost' | 'charge' | 'total_with_tax';
export type CallsSortDir = 'asc' | 'desc';
export type CallsSearchField = 'any' | 'ext' | 'party' | 'emp' | 'acct' | 'cid';
export type CallsSearchOp = 'contains' | 'starts' | 'ends' | 'exact';
export type CallsViewMode = NonNullable<CallFilterPreset['view']>;

// Keep drill-through display labels out of links.
export interface CallRouteQuery extends Omit<CallFilterPreset,
  'departmentName' | 'periodLabel' | 'trunkLabel' | 'scopeLabel' | 'minCost'> {
  exceptionGroup?: { pbxId: number; extensionNumber: string };
  exceptionType?: 'missing_directory' | 'unassigned_on_date';
  silenceFilter?: 'genuine' | 'gap';
  page?: number;
  limit?: number;
  sortBy?: CallsSortKey;
  sortDir?: CallsSortDir;
}

export interface RouteState {
  module: NavModuleId;
  siteFilter: string;
  tab?: string;
  calls?: CallRouteQuery;
}

export const MODULE_SUB_TABS: Partial<Record<NavModuleId, ReadonlyArray<string>>> = {
  organization: ['structure', 'employees', 'extensions', 'numbering', 'trunks'],
  admin: ['users', 'system', 'backups', 'commissioning'],
  inspector: ['stream', 'raw', 'quarantine', 'import', 'map'],
  tariffs: ['rates', 'cls', 'sim'],
  alerts: ['feed', 'rules', 'delivery'],
};

export function normalizeModuleTab(
  module: NavModuleId,
  rawTab: string | null | undefined,
  role?: UserRole | null,
): string | undefined {
  const allowed = MODULE_SUB_TABS[module];
  if (!allowed || !rawTab) return undefined;
  const candidate = rawTab.trim().toLowerCase();
  if (!allowed.includes(candidate)) return undefined;
  // Apply role checks to role-restricted tabs.
  if (role) {
    if (module === 'inspector' && candidate === 'import') {
      if (role !== 'Super Administrator' && role !== 'System Administrator') return undefined;
    }
    if (module === 'alerts' && candidate === 'delivery') {
      if (
        role !== 'Super Administrator' &&
        role !== 'System Administrator' &&
        role !== 'Billing Administrator' &&
        role !== 'Auditor'
      ) {
        return undefined;
      }
    }
  }
  return candidate === allowed[0] ? undefined : candidate;
}

export function areCallQueriesEqualExceptCall(
  a: CallRouteQuery | null | undefined,
  b: CallRouteQuery | null | undefined,
): boolean {
  const strip = (q: CallRouteQuery | null | undefined) => {
    if (!q) return '';
    const params = new URLSearchParams(formatRouteHash({ module: 'calls', siteFilter: 'all', calls: { ...q, callId: undefined } }).split('?')[1] ?? '');
    params.sort();
    return params.toString();
  };
  return strip(a) === strip(b);
}

const VALID_SORT_KEYS: ReadonlySet<string> = new Set<CallsSortKey>([
  'started_at',
  'duration',
  'base_cost',
  'charge',
  'total_with_tax',
]);

const VALID_SEARCH_FIELDS: ReadonlySet<string> = new Set<CallsSearchField>([
  'any',
  'ext',
  'party',
  'emp',
  'acct',
  'cid',
]);

const VALID_SEARCH_OPS: ReadonlySet<string> = new Set<CallsSearchOp>([
  'contains',
  'starts',
  'ends',
  'exact',
]);

const VALID_DIRECTIONS: ReadonlySet<string> = new Set(['ALL', 'OUTBOUND', 'INBOUND', 'INTERNAL', 'PRIVATE_TRUNK', 'TRANSIT', 'UNKNOWN']);
const VALID_DEST_TYPES: ReadonlySet<string> = new Set([
  'ALL',
  'LOCAL',
  'NDD',
  'MOBILE',
  'IDD',
  'TOLL_FREE',
  'PRIVATE_NETWORK',
  'INTERNAL',
  'PRIVATE_TRUNK',
  'TRANSIT',
  'SPECIAL_SERVICE',
  'INVALID',
  'UNKNOWN',
]);
const VALID_OUTCOMES: ReadonlySet<string> = new Set([
  'ALL',
  'ANSWERED',
  'NOT_ANSWERED',
  'UNANSWERED',
  'BUSY',
  'FAILED',
  'TOLL_DENIED',
  'DND',
]);
const VALID_BILLING: ReadonlySet<string> = new Set(['ALL', 'RATED', 'FREE', 'UNRATED', 'EXCLUDED', 'REVIEW_REQUIRED']);
const VALID_VIEWS: ReadonlySet<string> = new Set<CallsViewMode>(['calls', 'unknown_extensions', 'unknown_trunks', 'unknown_account_codes', 'zero_usage']);
const VALID_LIMITS: ReadonlySet<number> = new Set([25, 50, 100]);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const MONEY_KEYS = ['minBaseCost', 'maxBaseCost', 'minSubtotal', 'maxSubtotal', 'minTotalWithTax', 'maxTotalWithTax'] as const;
const ID_KEYS = ['billingPeriodId', 'siteId', 'pbxId', 'departmentId', 'employeeId'] as const;

function validDate(value: string) {
  if (!ISO_DATE_RE.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function integer(value: string | null, min = 1) {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min ? n : undefined;
}

function isNavModule(value: string): value is NavModuleId {
  return (VALID_NAV_MODULES as ReadonlyArray<string>).includes(value);
}

export function guardRouteModule(module: NavModuleId, role?: UserRole | null): NavModuleId {
  if (!role) return module;
  const isAdminTabAllowed =
    role === 'Super Administrator' || role === 'System Administrator' || role === 'Auditor';
  if ((module === 'admin' || module === 'audit') && !isAdminTabAllowed) {
    return 'dashboard';
  }
  if (module === 'inspector' && isDepartmentScopedRole(role)) {
    return 'dashboard';
  }
  return module;
}

export function parseRouteHash(rawHash: string): RouteState | null {
  const cleaned = rawHash.replace(/^#\/?/, '').trim();
  if (!cleaned) return null;

  const qIdx = cleaned.indexOf('?');
  const pathPart = (qIdx >= 0 ? cleaned.slice(0, qIdx) : cleaned).replace(/\/+$/, '').toLowerCase();
  const queryPart = qIdx >= 0 ? cleaned.slice(qIdx + 1) : '';

  if (!isNavModule(pathPart)) return null;

  const params = new URLSearchParams(queryPart);
  const rawSite = params.get('site') ?? '';
  const siteFilter = String(integer(rawSite) ?? 'all');

  if (pathPart !== 'calls') {
    const tab = normalizeModuleTab(pathPart, params.get('tab'));
    return tab ? { module: pathPart, siteFilter, tab } : { module: pathPart, siteFilter };
  }

  const calls: CallRouteQuery = {};
  const view = params.get('view');
  if (view && VALID_VIEWS.has(view) && view !== 'calls') {
    calls.view = view as CallsViewMode;
  }
  for (const key of ID_KEYS) {
    const value = params.get(key);
    const id = integer(value);
    if (id) calls[key] = id;
    else if (value === 'unassigned' && (key === 'departmentId' || key === 'employeeId')) calls[key] = value;
  }
  for (const key of MONEY_KEYS) {
    const amount = integer(params.get(key), 0);
    if (amount !== undefined) calls[key] = amount;
  }
  const ext = params.get('extensionNumber')?.trim();
  if (ext !== undefined) {
    calls.extensionNumber = ext;
    if (params.get('extensionSource') === 'recorded') calls.extensionSource = 'recorded';
  }
  const report = params.get('reportType');
  if (report && /^[a-z_]{1,64}$/.test(report)) calls.reportType = report;
  const trunk = params.get('trunkKey');
  if (trunk && /^(NONE|TG:[1-9]\d*|ID:\S.*)$/.test(trunk)) calls.trunkKey = trunk;
  const primary = params.get('primaryTrunkKey');
  if (report === 'trunk_concurrency' && primary && /^(NONE|TG:[1-9]\d*|ID:\S.*)$/.test(primary)) calls.primaryTrunkKey = primary;
  const tab = params.get('tab');
  if (tab === 'overview' || tab === 'timeline' || tab === 'accounting' || tab === 'raw' || tab === 'fields') calls.defaultDrawerTab = tab;
  const exceptionPbx = integer(params.get('exceptionPbx'));
  const exceptionExt = params.get('exceptionExt')?.trim();
  if (calls.view === 'unknown_extensions' && exceptionPbx && exceptionExt) {
    calls.exceptionGroup = { pbxId: exceptionPbx, extensionNumber: exceptionExt };
  }
  const exception = params.get('exception');
  if (exception === 'missing_directory' || exception === 'unassigned_on_date') calls.exceptionType = exception;
  const silence = params.get('silence');
  if (silence === 'genuine' || silence === 'gap') calls.silenceFilter = silence;
  const dir = params.get('dir')?.toUpperCase();
  if (dir && VALID_DIRECTIONS.has(dir) && dir !== 'ALL') {
    calls.direction = dir;
  }
  const dest = params.get('dest')?.toUpperCase();
  if (dest && VALID_DEST_TYPES.has(dest) && dest !== 'ALL') {
    calls.destinationType = dest === 'PRIVATE_NETWORK' ? 'PRIVATE_TRUNK' : dest;
  }
  const outcome = params.get('outcome')?.toUpperCase();
  if (outcome && VALID_OUTCOMES.has(outcome) && outcome !== 'ALL') {
    calls.outcome = outcome;
  }
  const billing = params.get('billing')?.toUpperCase();
  if (billing && VALID_BILLING.has(billing) && billing !== 'ALL') {
    calls.billingStatus = billing;
  }
  const from = params.get('from');
  if (from && validDate(from)) {
    calls.startDate = from;
  }
  const to = params.get('to');
  if (to && validDate(to)) {
    calls.endDate = to;
  }
  const repeatMin = integer(params.get('repeatMin'), 2);
  if (repeatMin !== undefined && repeatMin <= 100000000) calls.repeatMin = repeatMin;
  const minSec = integer(params.get('minSec'), 0);
  if (minSec !== undefined) calls.minDur = minSec;
  const q = params.get('q');
  if (q && q.trim()) {
    calls.search = q.trim();
  }
  const sf = params.get('sf');
  if (sf && VALID_SEARCH_FIELDS.has(sf) && sf !== 'any') {
    calls.searchField = sf as CallsSearchField;
  }
  const so = params.get('so');
  if (so && VALID_SEARCH_OPS.has(so) && so !== 'contains') {
    calls.searchOp = so as CallsSearchOp;
  }
  if (params.get('afterHours') === '1') {
    calls.afterHours = true;
  }
  const page = params.get('page');
  if (page && /^\d+$/.test(page)) {
    const parsedPage = Number(page);
    if (Number.isSafeInteger(parsedPage) && parsedPage > 1) calls.page = parsedPage;
  }
  const limit = params.get('limit');
  if (limit && /^\d+$/.test(limit)) {
    const parsedLimit = Number(limit);
    if (VALID_LIMITS.has(parsedLimit)) {
      calls.limit = parsedLimit;
    }
  }
  const sort = params.get('sort');
  if (sort) {
    const [col, dirPart] = sort.split(':');
    if (col && VALID_SORT_KEYS.has(col)) {
      const normalizedDir: CallsSortDir = dirPart === 'asc' ? 'asc' : 'desc';
      if (!(col === 'started_at' && normalizedDir === 'desc')) {
        calls.sortBy = col as CallsSortKey;
        calls.sortDir = normalizedDir;
      }
    }
  }
  const callId = params.get('call');
  if (callId && /^\d+$/.test(callId)) {
    const parsedId = Number(callId);
    if (Number.isSafeInteger(parsedId) && parsedId > 0) calls.callId = parsedId;
  }

  return {
    module: 'calls',
    siteFilter,
    calls: Object.keys(calls).length > 0 ? calls : undefined,
  };
}

export function formatRouteHash(state: RouteState): string {
  const params = new URLSearchParams();
  if (state.siteFilter && state.siteFilter !== 'all' && /^\d+$/.test(state.siteFilter)) {
    params.set('site', state.siteFilter);
  }
  if (state.module === 'calls' && state.calls) {
    const c = state.calls;
    if (c.view && c.view !== 'calls') params.set('view', c.view);
    if (c.startDate && validDate(c.startDate)) params.set('from', c.startDate);
    if (c.endDate && validDate(c.endDate)) params.set('to', c.endDate);
    if (c.direction && c.direction !== 'ALL') params.set('dir', c.direction);
    if (c.destinationType && c.destinationType !== 'ALL') params.set('dest', c.destinationType);
    if (c.outcome && c.outcome !== 'ALL') params.set('outcome', c.outcome);
    if (c.billingStatus && c.billingStatus !== 'ALL') params.set('billing', c.billingStatus);
    if (c.minDur !== undefined && Number.isFinite(c.minDur) && c.minDur >= 0) {
      params.set('minSec', String(Math.floor(c.minDur)));
    }
    if (c.search && c.search.trim()) params.set('q', c.search.trim());
    if (c.searchField && c.searchField !== 'any') params.set('sf', c.searchField);
    if (c.searchOp && c.searchOp !== 'contains') params.set('so', c.searchOp);
    if (c.repeatMin !== undefined && Number.isSafeInteger(c.repeatMin) && c.repeatMin >= 2 && c.repeatMin <= 100000000) {
      params.set('repeatMin', String(c.repeatMin));
    }
    if (c.afterHours) params.set('afterHours', '1');
    if (c.sortBy && c.sortDir && !(c.sortBy === 'started_at' && c.sortDir === 'desc')) {
      params.set('sort', `${c.sortBy}:${c.sortDir}`);
    }
    for (const key of [...ID_KEYS, ...MONEY_KEYS, 'extensionNumber', 'trunkKey', 'reportType'] as const) {
      if (c[key] !== undefined) params.set(key, String(c[key]));
    }
    if (c.reportType === 'trunk_concurrency' && c.primaryTrunkKey !== undefined) {
      params.set('primaryTrunkKey', c.primaryTrunkKey);
    }
    if (c.extensionNumber !== undefined && c.extensionSource) params.set('extensionSource', c.extensionSource);
    if (c.defaultDrawerTab) params.set('tab', c.defaultDrawerTab);
    if (c.view === 'unknown_extensions' && c.exceptionGroup) {
      params.set('exceptionPbx', String(c.exceptionGroup.pbxId));
      params.set('exceptionExt', c.exceptionGroup.extensionNumber);
    }
    if (c.exceptionType) params.set('exception', c.exceptionType);
    if (c.silenceFilter) params.set('silence', c.silenceFilter);
    if (c.limit && VALID_LIMITS.has(c.limit) && (c.limit !== 25 || (c.page ?? 1) > 1)) {
      params.set('limit', String(c.limit));
    }
    if (c.page && Number.isSafeInteger(c.page) && c.page > 1) params.set('page', String(c.page));
    if (c.callId && Number.isSafeInteger(c.callId) && c.callId > 0) params.set('call', String(c.callId));
  } else if (state.module !== 'calls') {
    const normalizedTab = normalizeModuleTab(state.module, state.tab);
    if (normalizedTab) params.set('tab', normalizedTab);
  }

  const qs = params.toString();
  return `#/${state.module}${qs ? `?${qs}` : ''}`;
}
