import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smdr-audit48-'));
process.env.SMDR_DATA_DIR = tempDir;

const { db, initSchema, REPORTS_DIR } = await import('../src/server/db.ts');
const { saveDataRetentionPolicy, getDataRetentionPolicy } = await import('../src/server/retention.ts');
const { writeReportExportFile } = await import('../src/server/reports.ts');

initSchema();

afterAll(() => {
  try {
    db.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('Audit Pass 48 regressions', () => {
  it('wraps saveDataRetentionPolicy read-merge-write in an immediate transaction and preserves sibling settings', () => {
    const src = fs.readFileSync(path.resolve('src/server/retention.ts'), 'utf8');
    const fnStart = src.indexOf('export function saveDataRetentionPolicy');
    const fnBody = src.slice(fnStart, src.indexOf('export function listArchiveFiles'));
    expect(fnBody).toContain('db.transaction(');
    expect(fnBody).toContain('.immediate()');

    saveDataRetentionPolicy({ rawRecordsDays: 45, callRecordsDays: 240, enabled: true });
    const updated = saveDataRetentionPolicy({ auditLogsDays: 180 });
    expect(updated.rawRecordsDays).toBe(45);
    expect(updated.callRecordsDays).toBe(240);
    expect(updated.auditLogsDays).toBe(180);
    expect(getDataRetentionPolicy().rawRecordsDays).toBe(45);
  });

  it('sanitizes PHP currency glyphs in PDF header, subtitle, footer, and column measurement', async () => {
    const src = fs.readFileSync(path.resolve('src/server/reports.ts'), 'utf8');
    expect(src).toContain('doc.widthOfString(pdfSafeText(col))');
    expect(src).toContain('const safeCompanyName = pdfSafeText(companyName);');
    expect(src).toContain('const safeTitle = pdfSafeText(dataset.title);');
    expect(src).toContain('`${safeCompanyName} — ${safeTitle}`');
    expect(src).toContain('By: ${pdfSafeText(params.generatedBy)}');
    expect(src).toContain('`${safeCompanyName} · ${safeTitle} · Page ${i - range.start + 1} of ${range.count}`');

    // Update enterprise name with peso glyph and verify PDF generation succeeds cleanly.
    db.prepare("INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES ('enterprise_name', 'Acme ₱ Billing', datetime('now'))").run();
    const res = await writeReportExportFile({
      reportType: 'monthly_accounting',
      format: 'pdf',
      filters: { groupBy: 'dept' },
      generatedBy: 'Admin ₱ Tester',
      audit: false,
    });
    expect(res.jobId).toBeGreaterThan(0);
    const outPath = path.join(REPORTS_DIR, res.fileName);
    expect(fs.existsSync(outPath)).toBe(true);
    const pdfBytes = fs.readFileSync(outPath);
    expect(pdfBytes.subarray(0, 4).toString('ascii')).toBe('%PDF');
  });

  it('handles replay cleanup safely without throwing when the duplicate temp file is absent', () => {
    const src = fs.readFileSync(path.resolve('src/server/reports.ts'), 'utf8');
    expect(src).toMatch(/if \(result\.replayed\)\s*\{\s*try\s*\{\s*if \(fs\.existsSync\(fullPath\)\) fs\.unlinkSync\(fullPath\);/);
  });

  it('tightens file permissions with chmodOwnerOnly after cross-device copyFileSync in quarantineCorruptedDatabaseFiles', () => {
    const src = fs.readFileSync(path.resolve('src/server/db.ts'), 'utf8');
    const fnStart = src.indexOf('function quarantineCorruptedDatabaseFiles');
    const fnBody = src.slice(fnStart, src.indexOf('class DatabaseIntegrityError'));
    expect(fnBody).toMatch(/fs\.copyFileSync\(src,\s*dest\);\s*chmodOwnerOnly\(dest\);/);
  });

  it('guards post-await state updates and parent callbacks with mountedRef in ReportSchedulesPanel', () => {
    const src = fs.readFileSync(path.resolve('src/components/ReportSchedulesPanel.tsx'), 'utf8');
    expect(src).toContain('const mountedRef = useRef(true);');
    expect(src).toContain('mountedRef.current = false;');
    expect(src).toContain('if (!mountedRef.current) {\n      changing.current = false;\n      return;\n    }');
    expect(src).toContain('if (mountedRef.current) setUnconfirmed(');
    expect(src).toContain("if (!mountedRef.current) return '';");
  });
});
