import fs from 'fs';
import path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-pass32-vitest-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { db, initSchema, removeSqliteSidecars, REPORTS_DIR } from '../src/server/db.ts';
import { writeReportExportFile } from '../src/server/reports.ts';

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Audit Pass 32 regressions', () => {
  it('removeSqliteSidecars removes WAL, SHM, and journal files while keeping the main db file', () => {
    const dbFile = path.join(testDataDir, 'rollback-test.db');
    fs.writeFileSync(dbFile, 'main-db', 'utf8');
    fs.writeFileSync(`${dbFile}-wal`, 'stale-wal', 'utf8');
    fs.writeFileSync(`${dbFile}-shm`, 'stale-shm', 'utf8');
    fs.writeFileSync(`${dbFile}-journal`, 'stale-journal', 'utf8');

    removeSqliteSidecars(dbFile);

    expect(fs.existsSync(dbFile)).toBe(true);
    expect(fs.readFileSync(dbFile, 'utf8')).toBe('main-db');
    expect(fs.existsSync(`${dbFile}-wal`)).toBe(false);
    expect(fs.existsSync(`${dbFile}-shm`)).toBe(false);
    expect(fs.existsSync(`${dbFile}-journal`)).toBe(false);

    // Calling again with missing sidecars should be a safe no-op
    expect(() => removeSqliteSidecars(dbFile)).not.toThrow();
  });

  it('writeReportExportFile creates a valid PDF report and leaves no partial files on error', async () => {
    initSchema();
    const beforeFiles = new Set(fs.readdirSync(REPORTS_DIR));

    const exportRes = await writeReportExportFile({
      reportType: 'summary',
      format: 'pdf',
      filters: {},
      generatedBy: 'pass32-tester',
    });

    const pdfPath = path.join(REPORTS_DIR, exportRes.fileName);
    expect(fs.existsSync(pdfPath)).toBe(true);
    const pdfHeader = fs.readFileSync(pdfPath).subarray(0, 5).toString('utf8');
    expect(pdfHeader).toBe('%PDF-');

    const afterSuccess = new Set(fs.readdirSync(REPORTS_DIR));
    expect(afterSuccess.size).toBe(beforeFiles.size + 1);

    await expect(
      writeReportExportFile({
        reportType: 'summary',
        format: 'pdf',
        filters: { columns: ['nonexistent_column_name'] },
        generatedBy: 'pass32-tester',
      })
    ).rejects.toThrow();

    const afterError = new Set(fs.readdirSync(REPORTS_DIR));
    expect(afterError.size).toBe(afterSuccess.size);
  });
});
