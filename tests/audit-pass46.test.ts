import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass46-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { parseRouteHash } from '../src/lib/router.ts';
import { db, initSchema } from '../src/server/db.ts';
import { seedInitialData } from '../src/server/seed.ts';
import { submitSendmailMessage } from '../src/server/sendmail.ts';
import { getUiThemeSettings, saveUiThemeSettings } from '../src/server/theme.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT audit_pass46_fixture');
});

afterEach(() => {
  db.exec('ROLLBACK TO audit_pass46_fixture; RELEASE audit_pass46_fixture');
  delete process.env.SMDR_REPORT_SENDMAIL;
  delete process.env.SMDR_REPORT_FROM;
});

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Audit Pass 46 transactional theme updates, header validation, routing, and UI guards', () => {
  it('reads current theme settings inside the immediate transaction when saving partial updates', () => {
    const initial = saveUiThemeSettings({ colorMode: 'light', accentHue: 'burgundy', glassBlurPx: 20 });
    expect(initial.colorMode).toBe('light');
    expect(initial.accentHue).toBe('burgundy');

    const updated = saveUiThemeSettings({ accentHue: 'teal' });
    expect(updated.accentHue).toBe('teal');
    expect(updated.colorMode).toBe('light');
    expect(getUiThemeSettings().accentHue).toBe('teal');

    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/server/theme.ts'), 'utf8');
    expect(src).toMatch(/return db\.transaction\(\(\) => \{\s*const current = getUiThemeSettings\(\);/);
  });

  it('rejects embedded NUL bytes and CR/LF characters in sendmail headers before spawning', async () => {
    process.env.SMDR_REPORT_SENDMAIL = '/nonexistent/sendmail';
    process.env.SMDR_REPORT_FROM = 'reports@example.com';
    const allowAll = () => true;

    await expect(
      submitSendmailMessage({ to: 'ops@example.com\x00evil', subject: 'Test', text: 'Body' }, allowAll)
    ).rejects.toThrow('Invalid email header characters.');

    await expect(
      submitSendmailMessage({ to: 'ops@example.com\r\nBcc: x@example.com', subject: 'Test', text: 'Body' }, allowAll)
    ).rejects.toThrow('Invalid email header characters.');

    await expect(
      submitSendmailMessage({ to: 'ops@example.com\x00', subject: 'Test', text: 'Body' }, allowAll)
    ).rejects.toThrow('Invalid email header characters.');

    const sendmailSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/sendmail.ts'), 'utf8');
    expect(sendmailSrc).toContain('if (/[\\r\\n\\x00]/.test(safeFrom) || /[\\r\\n\\x00]/.test(safeTo))');
  });

  it('rejects whitespace-leading ID: trunkKey and primaryTrunkKey values in URL route parsing', () => {
    const badTrunk = parseRouteHash('#/calls?trunkKey=ID:%20%20');
    expect(badTrunk?.calls?.trunkKey).toBeUndefined();

    const goodTrunk = parseRouteHash('#/calls?trunkKey=ID:T001');
    expect(goodTrunk?.calls?.trunkKey).toBe('ID:T001');

    const badPrimary = parseRouteHash('#/calls?reportType=trunk_concurrency&primaryTrunkKey=ID:%20');
    expect(badPrimary?.calls?.primaryTrunkKey).toBeUndefined();

    const goodPrimary = parseRouteHash('#/calls?reportType=trunk_concurrency&primaryTrunkKey=TG:3');
    expect(goodPrimary?.calls?.primaryTrunkKey).toBe('TG:3');
  });

  it('keeps simulator fragment timer unrefed and preserves UI race/validation/a11y guards', () => {
    const simSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/smdr/simulator.ts'), 'utf8');
    expect(simSrc).toMatch(/const timer = setTimeout\(\(\) => flushFragment\(socket\), 45\);\s*timer\.unref\(\);/);

    const reconSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CarrierReconciliationPanel.tsx'), 'utf8');
    expect(reconSrc).toContain('const activePeriodRef = useRef(periodId);');
    expect(reconSrc).toContain('if (!isCurrentPeriod(requestPeriod)) return;');
    expect(reconSrc).toContain('selectedInvoiceVersionForTol');

    const schedSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ReportSchedulesPanel.tsx'), 'utf8');
    expect(schedSrc).toContain('!newRecipients.trim()');
    expect(schedSrc).toContain('!editing.draft.trim()');

    const pwSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ChangePasswordModal.tsx'), 'utf8');
    expect(pwSrc).toContain('aria-pressed={showCurrent}');
    expect(pwSrc).toContain('aria-pressed={showNew}');
    expect(pwSrc).toContain('aria-pressed={showConfirm}');
  });
});
