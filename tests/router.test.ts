import { describe, expect, it } from 'vitest';
import { formatRouteHash, guardRouteModule, parseRouteHash } from '../src/lib/router.ts';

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
