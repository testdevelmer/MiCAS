import { describe, expect, it } from 'vitest';
import { guardRouteModule, normalizeModuleTab, parseRouteHash } from '../src/lib/router.ts';
import type { UserRole } from '../src/types/smdr.ts';

describe('Pass 27 deep-link sub-tab role guards', () => {
  it('clears restricted alerts?tab=delivery for non-delivery roles after session restore', () => {
    const parsed = parseRouteHash('#/alerts?tab=delivery');
    expect(parsed).toEqual({ module: 'alerts', siteFilter: 'all', tab: 'delivery' });

    const deniedRoles: UserRole[] = ['Supervisor', 'Department Manager', 'Employee', 'Report Viewer'];
    for (const role of deniedRoles) {
      const guarded = guardRouteModule(parsed!.module, role);
      expect(guarded).toBe('alerts');
      expect(normalizeModuleTab(guarded, parsed!.tab, role)).toBeUndefined();
    }

    const allowedRoles: UserRole[] = [
      'Super Administrator',
      'System Administrator',
      'Billing Administrator',
      'Auditor',
    ];
    for (const role of allowedRoles) {
      const guarded = guardRouteModule(parsed!.module, role);
      expect(guarded).toBe('alerts');
      expect(normalizeModuleTab(guarded, parsed!.tab, role)).toBe('delivery');
    }
  });

  it('clears restricted inspector?tab=import for non-admin roles while redirecting department-scoped roles', () => {
    const parsed = parseRouteHash('#/inspector?tab=import');
    expect(parsed).toEqual({ module: 'inspector', siteFilter: 'all', tab: 'import' });

    expect(guardRouteModule(parsed!.module, 'Supervisor')).toBe('dashboard');
    expect(guardRouteModule(parsed!.module, 'Department Manager')).toBe('dashboard');
    expect(guardRouteModule(parsed!.module, 'Employee')).toBe('dashboard');

    const nonAdminInspectorRoles: UserRole[] = ['Billing Administrator', 'Auditor', 'Report Viewer'];
    for (const role of nonAdminInspectorRoles) {
      const guarded = guardRouteModule(parsed!.module, role);
      expect(guarded).toBe('inspector');
      expect(normalizeModuleTab(guarded, parsed!.tab, role)).toBeUndefined();
    }

    for (const role of ['Super Administrator', 'System Administrator'] as UserRole[]) {
      const guarded = guardRouteModule(parsed!.module, role);
      expect(guarded).toBe('inspector');
      expect(normalizeModuleTab(guarded, parsed!.tab, role)).toBe('import');
    }
  });
});
