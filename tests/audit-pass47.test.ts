import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass47-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { percentageCentavos, phpToCentavos } from '../src/lib/money.ts';
import { db, initSchema } from '../src/server/db.ts';
import { validateWebhookUrl } from '../src/server/notifications.ts';

beforeAll(() => {
  initSchema();
});

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Audit Pass 47 rounding, webhook hostname normalization, timer cleanup, and UI guards', () => {
  it('rounds negative and non-integer operands symmetrically in money helpers', () => {
    expect(percentageCentavos(100, -0.5)).toBe(-1);
    expect(percentageCentavos(-100, 0.5)).toBe(-1);
    expect(percentageCentavos(-100, -0.5)).toBe(1);
    expect(percentageCentavos(100, 0.5)).toBe(1);
    expect(percentageCentavos(100.5, 0.5)).toBe(1);
    expect(percentageCentavos(-100.5, 0.5)).toBe(-1);
    expect(percentageCentavos(-50, 1)).toBe(-1);
    expect(percentageCentavos(50, -1)).toBe(-1);
    expect(percentageCentavos(-100, 0)).toBe(0);
    expect(Object.is(percentageCentavos(-100, 0), -0)).toBe(false);
    expect(phpToCentavos(12.345)).toBe(1235);
    expect(phpToCentavos(-12.345)).toBe(-1235);
    expect(phpToCentavos(-0)).toBe(0);
    expect(Object.is(phpToCentavos(-0), -0)).toBe(false);
  });

  it('rejects trailing-dot loopback and metadata hostnames in webhook validation', async () => {
    delete process.env.SMDR_ALLOW_PRIVATE_WEBHOOKS;

    await expect(validateWebhookUrl('https://localhost./hook')).rejects.toThrow(
      'Webhook URL cannot target loopback or internal hostnames.'
    );
    await expect(validateWebhookUrl('https://app.localhost../hook')).rejects.toThrow(
      'Webhook URL cannot target loopback or internal hostnames.'
    );
    await expect(validateWebhookUrl('https://metadata.google.internal./computeMetadata/v1/')).rejects.toThrow(
      'Webhook URL cannot target loopback or internal hostnames.'
    );
    await expect(validateWebhookUrl('https://service.internal./hook')).rejects.toThrow(
      'Webhook URL cannot target loopback or internal hostnames.'
    );
  });

  it('keeps collector reconnect timers unrefed and bounds collectorCooldown map growth', () => {
    const collectorSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/smdr/collector.ts'), 'utf8');
    expect(collectorSrc).toMatch(/state\.timer = setTimeout\(openSocket, 5000\);\s*state\.timer\.unref\(\);/);
    expect(collectorSrc).toMatch(
      /state\.timer = setTimeout\(openSocket, \(baseDelay \+ jitter\) \* 1000\);\s*state\.timer\.unref\(\);/
    );

    const notificationsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/notifications.ts'), 'utf8');
    expect(notificationsSrc).toContain('if (collectorCooldown.size > 200)');
    expect(notificationsSrc).toContain('if (now - ts >= COLLECTOR_COOLDOWN_MS) collectorCooldown.delete(k);');
  });

  it('preserves unmount guards, parent-creation feedback, and webhook URL tooltips in UI components', () => {
    const resolveSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ResolveDirectoryEntry.tsx'), 'utf8');
    expect(resolveSrc).toContain('const mountedRef = useRef(true);');
    expect(resolveSrc).toContain('Created trunk group ${code} · ${name} and selected it below.');
    expect(resolveSrc).toContain('Created cost center ${code} · ${name} and selected it below.');
    expect(resolveSrc).toContain("{e.site_name ? ` · ${e.site_name}` : ''}");

    const auditSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/views/AuditLogsView.tsx'), 'utf8');
    expect(auditSrc).toContain('const mountedRef = useRef(true);');
    expect(auditSrc).toMatch(/catch \(err\) \{\s*if \(!mountedRef\.current\) return;/);
    expect(auditSrc).toMatch(/finally \{\s*if \(mountedRef\.current\) setExporting\(false\);/);

    const notifPanelSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/NotificationSettingsPanel.tsx'),
      'utf8'
    );
    expect(notifPanelSrc).toContain('title={wh.url}');
  });
});
