import { describe, expect, it } from 'vitest';
import {
  areCallQueriesEqualExceptCall,
  formatRouteHash,
  guardRouteModule,
  normalizeModuleTab,
  parseRouteHash,
} from '../src/lib/router.ts';

describe('hash router', () => {
  it('returns null for empty or unknown routes', () => {
    expect(parseRouteHash('')).toBeNull();
    expect(parseRouteHash('#/')).toBeNull();
    expect(parseRouteHash('#/does-not-exist')).toBeNull();
  });

  it('parses module and site filter', () => {
    expect(parseRouteHash('#/reports?site=4')).toEqual({
      module: 'reports',
      siteFilter: '4',
    });
    expect(parseRouteHash('#/dashboard?site=invalid')).toEqual({
      module: 'dashboard',
      siteFilter: 'all',
    });
  });

  it('retains the report template and less common traffic filters on reload', () => {
    const calls = { reportType: 'trunk_group_usage', direction: 'TRANSIT', destinationType: 'SPECIAL_SERVICE', trunkKey: 'TG:4' };
    const hash = formatRouteHash({ module: 'calls', siteFilter: 'all', calls });
    expect(parseRouteHash(hash)?.calls).toEqual(calls);
  });

  it('round-trips call records query params', () => {
    const hash = formatRouteHash({
      module: 'calls',
      siteFilter: '2',
      calls: {
        view: 'calls',
        direction: 'OUTBOUND',
        destinationType: 'MOBILE',
        outcome: 'ANSWERED',
        billingStatus: 'RATED',
        startDate: '2026-12-01',
        endDate: '2026-12-18',
        minDur: 60,
        search: '1042',
        searchField: 'ext',
        searchOp: 'starts',
        afterHours: true,
        sortBy: 'total_with_tax',
        sortDir: 'desc',
        limit: 50,
        page: 3,
        callId: 987,
      },
    });
    expect(hash).toBe(
      '#/calls?site=2&from=2026-12-01&to=2026-12-18&dir=OUTBOUND&dest=MOBILE&outcome=ANSWERED&billing=RATED&minSec=60&q=1042&sf=ext&so=starts&afterHours=1&sort=total_with_tax%3Adesc&limit=50&page=3&call=987',
    );
    expect(parseRouteHash(hash)).toEqual({
      module: 'calls',
      siteFilter: '2',
      calls: {
        direction: 'OUTBOUND',
        destinationType: 'MOBILE',
        outcome: 'ANSWERED',
        billingStatus: 'RATED',
        startDate: '2026-12-01',
        endDate: '2026-12-18',
        minDur: 60,
        search: '1042',
        searchField: 'ext',
        searchOp: 'starts',
        afterHours: true,
        sortBy: 'total_with_tax',
        sortDir: 'desc',
        limit: 50,
        page: 3,
        callId: 987,
      },
    });
  });

  it('omits defaults when formatting hash', () => {
    expect(
      formatRouteHash({
        module: 'calls',
        siteFilter: 'all',
        calls: {
          direction: 'ALL',
          destinationType: 'ALL',
          outcome: 'ALL',
          billingStatus: 'ALL',
          sortBy: 'started_at',
          sortDir: 'desc',
          limit: 25,
          page: 1,
        },
      }),
    ).toBe('#/calls');
  });

  it('keeps page boundaries when the reader prefers a different page size', () => {
    const calls = { limit: 25, page: 2 };
    const link = formatRouteHash({ module: 'calls', siteFilter: 'all', calls });
    expect(parseRouteHash(link)?.calls).toEqual(calls);
  });

  it('enforces role guards on restricted routes', () => {
    expect(guardRouteModule('admin', 'Super Administrator')).toBe('admin');
    expect(guardRouteModule('admin', 'System Administrator')).toBe('admin');
    expect(guardRouteModule('audit', 'Auditor')).toBe('audit');
    expect(guardRouteModule('admin', 'Billing Administrator')).toBe('dashboard');
    expect(guardRouteModule('audit', 'Department Manager')).toBe('dashboard');
    expect(guardRouteModule('inspector', 'Department Manager')).toBe('dashboard');
    expect(guardRouteModule('inspector', 'Super Administrator')).toBe('inspector');
  });
});

it('retains drill-through identifiers and centavo filters without sharing display labels', () => {
  const calls = {
    departmentId: 'unassigned' as const, employeeId: 44, billingPeriodId: 5, siteId: 3, pbxId: 8, extensionNumber: '0024',
    trunkKey: 'TG:2', minBaseCost: 0, maxBaseCost: 999, minSubtotal: 102, maxSubtotal: 1000,
    minTotalWithTax: 130, maxTotalWithTax: 1150, defaultDrawerTab: 'accounting' as const,
    destinationType: 'UNKNOWN', billingStatus: 'EXCLUDED',
  };
  const hash = formatRouteHash({ module: 'calls', siteFilter: 'all', calls });
  expect(parseRouteHash(hash)?.calls).toEqual(calls);
  expect(parseRouteHash('#/calls?view=unknown_extensions&exception=missing_directory&page=2')?.calls)
    .toEqual({ view: 'unknown_extensions', exceptionType: 'missing_directory', page: 2 });
  expect(parseRouteHash('#/calls?view=zero_usage&silence=gap')?.calls).toEqual({ view: 'zero_usage', silenceFilter: 'gap' });
});

it('discards impossible dates, zero site and unsafe page or call identifiers', () => {
  expect(parseRouteHash('#/calls?site=0&from=2026-02-29&to=2026-14-02&page=9007199254740993&call=9007199254740999'))
    .toEqual({ module: 'calls', siteFilter: 'all', calls: undefined });
});

it('keeps the selected extension source and the dashboard System bucket after reload', () => {
  for (const calls of [
    { extensionNumber: '0012', extensionSource: 'recorded' as const, billingPeriodId: 7 },
    { extensionNumber: '', pbxId: 4 },
  ]) {
    const link = formatRouteHash({ module: 'calls', siteFilter: 'all', calls });
    expect(parseRouteHash(link)?.calls).toEqual(calls);
  }
});

it('preserves the repeated destination threshold across reloads', () => {
  const calls = { repeatMin: 3, direction: 'OUTBOUND' };
  const hash = formatRouteHash({ module: 'calls', siteFilter: '2', calls });
  expect(parseRouteHash(hash)?.calls).toEqual(calls);
  expect(parseRouteHash('#/calls?repeatMin=1')?.calls?.repeatMin).toBeUndefined();
});

it('preserves the occupied channel and primary route of a transfer on reload', () => {
  const calls = { reportType: 'trunk_concurrency', trunkKey: 'ID:T081', primaryTrunkKey: 'TG:5' };
  expect(parseRouteHash(formatRouteHash({ module: 'calls', siteFilter: 'all', calls }))?.calls).toEqual(calls);
  expect(
    formatRouteHash({
      module: 'calls',
      siteFilter: 'all',
      calls: { reportType: 'summary', primaryTrunkKey: 'TG:5', page: 1.5, callId: Number.NaN },
    })
  ).toBe('#/calls?reportType=summary');
});

describe('module sub-tabs and call drawer history helpers', () => {
  it('round-trips allowed module sub-tabs and drops unknown tabs', () => {
    const hash = formatRouteHash({ module: 'admin', siteFilter: 'all', tab: 'backups' });
    expect(hash).toBe('#/admin?tab=backups');
    expect(parseRouteHash(hash)).toEqual({ module: 'admin', siteFilter: 'all', tab: 'backups' });

    expect(parseRouteHash('#/admin?tab=not-a-tab')).toEqual({ module: 'admin', siteFilter: 'all', tab: undefined });
    expect(parseRouteHash('#/inspector?tab=quarantine')).toEqual({
      module: 'inspector',
      siteFilter: 'all',
      tab: 'quarantine',
    });
  });

  it('enforces role checks on restricted sub-tabs', () => {
    expect(normalizeModuleTab('inspector', 'import', 'Super Administrator')).toBe('import');
    expect(normalizeModuleTab('inspector', 'import', 'Auditor')).toBeUndefined();
    expect(normalizeModuleTab('alerts', 'delivery', 'Billing Administrator')).toBe('delivery');
    expect(normalizeModuleTab('alerts', 'delivery', 'Department Manager')).toBeUndefined();
  });

  it('keeps calls query tab reserved for defaultDrawerTab', () => {
    expect(parseRouteHash('#/calls?tab=accounting')?.calls?.defaultDrawerTab).toBe('accounting');
    expect(parseRouteHash('#/calls?tab=accounting')?.tab).toBeUndefined();
  });

  it('detects drawer-only query changes without treating filter changes as drawer-only', () => {
    expect(
      areCallQueriesEqualExceptCall(
        { direction: 'OUTBOUND', page: 2 },
        { direction: 'OUTBOUND', page: 2, callId: 42 },
      ),
    ).toBe(true);
    expect(
      areCallQueriesEqualExceptCall(
        { direction: 'OUTBOUND', page: 2, callId: 42 },
        { direction: 'OUTBOUND', page: 3, callId: 42 },
      ),
    ).toBe(false);
    expect(
      areCallQueriesEqualExceptCall(
        { direction: 'OUTBOUND', callId: 10 },
        { direction: 'INBOUND', callId: 10 },
      ),
    ).toBe(false);
  });
});


it('round-trips a selected exception independently of the call report scope', () => {
  const calls = { view: 'unknown_extensions' as const, pbxId: 9, extensionNumber: '900',
    exceptionGroup: { pbxId: 2, extensionNumber: '0012' }, search: '00' };
  const hash = formatRouteHash({ module: 'calls', siteFilter: 'all', calls });
  expect(parseRouteHash(hash)?.calls).toEqual(calls);
  expect(parseRouteHash('#/calls?view=unknown_extensions&exceptionPbx=2')?.calls?.exceptionGroup).toBeUndefined();
  expect(parseRouteHash('#/calls?view=zero_usage&exceptionPbx=2&exceptionExt=0012')?.calls?.exceptionGroup).toBeUndefined();
});
