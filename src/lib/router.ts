import { isDepartmentScopedRole } from './permissions.ts';
import type { UserRole } from '../types/smdr.ts';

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
export type CallsViewMode = 'calls' | 'unknown_extensions' | 'zero_usage';

export interface CallRouteQuery {
  view?: CallsViewMode;
  direction?: string;
  destinationType?: string;
  billingStatus?: string;
  outcome?: string;
  search?: string;
  searchField?: CallsSearchField;
  searchOp?: CallsSearchOp;
  startDate?: string;
  endDate?: string;
  minDur?: number;
  afterHours?: boolean;
  page?: number;
  limit?: number;
  sortBy?: CallsSortKey;
  sortDir?: CallsSortDir;
  callId?: number;
}

export interface RouteState {
  module: NavModuleId;
  siteFilter: string;
  calls?: CallRouteQuery;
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

const VALID_DIRECTIONS: ReadonlySet<string> = new Set(['ALL', 'OUTBOUND', 'INBOUND', 'INTERNAL']);
const VALID_DEST_TYPES: ReadonlySet<string> = new Set([
  'ALL',
  'LOCAL',
  'NDD',
  'MOBILE',
  'IDD',
  'TOLL_FREE',
  'PRIVATE_NETWORK',
  'INVALID',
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
const VALID_BILLING: ReadonlySet<string> = new Set(['ALL', 'RATED', 'FREE', 'UNRATED']);
const VALID_VIEWS: ReadonlySet<string> = new Set<CallsViewMode>(['calls', 'unknown_extensions', 'zero_usage']);
const VALID_LIMITS: ReadonlySet<number> = new Set([25, 50, 100]);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
  const siteFilter = rawSite && /^\d+$/.test(rawSite) ? rawSite : 'all';

  if (pathPart !== 'calls') {
    return { module: pathPart, siteFilter };
  }

  const calls: CallRouteQuery = {};
  const view = params.get('view');
  if (view && VALID_VIEWS.has(view) && view !== 'calls') {
    calls.view = view as CallsViewMode;
  }
  const dir = params.get('dir')?.toUpperCase();
  if (dir && VALID_DIRECTIONS.has(dir) && dir !== 'ALL') {
    calls.direction = dir;
  }
  const dest = params.get('dest')?.toUpperCase();
  if (dest && VALID_DEST_TYPES.has(dest) && dest !== 'ALL') {
    calls.destinationType = dest;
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
  if (from && ISO_DATE_RE.test(from)) {
    calls.startDate = from;
  }
  const to = params.get('to');
  if (to && ISO_DATE_RE.test(to)) {
    calls.endDate = to;
  }
  const minSec = params.get('minSec');
  if (minSec && /^\d+$/.test(minSec)) {
    calls.minDur = Number(minSec);
  }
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
    if (parsedPage > 1) calls.page = parsedPage;
  }
  const limit = params.get('limit');
  if (limit && /^\d+$/.test(limit)) {
    const parsedLimit = Number(limit);
    if (VALID_LIMITS.has(parsedLimit) && parsedLimit !== 25) {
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
    if (parsedId > 0) calls.callId = parsedId;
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
    if (c.startDate && ISO_DATE_RE.test(c.startDate)) params.set('from', c.startDate);
    if (c.endDate && ISO_DATE_RE.test(c.endDate)) params.set('to', c.endDate);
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
    if (c.afterHours) params.set('afterHours', '1');
    if (c.sortBy && c.sortDir && !(c.sortBy === 'started_at' && c.sortDir === 'desc')) {
      params.set('sort', `${c.sortBy}:${c.sortDir}`);
    }
    if (c.limit && VALID_LIMITS.has(c.limit) && c.limit !== 25) {
      params.set('limit', String(c.limit));
    }
    if (c.page && c.page > 1) params.set('page', String(c.page));
    if (c.callId && c.callId > 0) params.set('call', String(c.callId));
  }

  const qs = params.toString();
  return `#/${state.module}${qs ? `?${qs}` : ''}`;
}
