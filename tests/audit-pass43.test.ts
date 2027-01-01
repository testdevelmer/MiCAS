import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass43-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { db, SPOOL_DIR } from '../src/server/db.ts';
import { hardenSpoolPermissions } from '../src/server/smdr/spool.ts';

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Audit Pass 43 spool permission hardening and hygiene regressions', () => {
  it('initializes SPOOL_DIR with owner-only 0o700 permissions on a fresh data directory', () => {
    expect(fs.statSync(SPOOL_DIR).mode & 0o777).toBe(0o700);
  });

  it('tightens pre-existing permissive spool and ack files to 0o600 while skipping symlinks and unrelated files', () => {
    const activeSpool = path.join(SPOOL_DIR, 'pbx_43.spool');
    const rotatedSpool = path.join(SPOOL_DIR, 'pbx_43.20261201T101530.001.spool');
    const ackFile = path.join(SPOOL_DIR, 'pbx_43.acks');
    const unrelatedFile = path.join(SPOOL_DIR, 'notes.txt');
    const externalTarget = path.join(testDataDir, 'external-target.spool');
    const symlinkSpool = path.join(SPOOL_DIR, 'pbx_99.spool');

    fs.chmodSync(SPOOL_DIR, 0o755);
    fs.writeFileSync(activeSpool, '{"raw":"line1"}\n', { encoding: 'utf8', mode: 0o644 });
    fs.chmodSync(activeSpool, 0o644);
    fs.writeFileSync(rotatedSpool, '{"raw":"line2"}\n', { encoding: 'utf8', mode: 0o644 });
    fs.chmodSync(rotatedSpool, 0o644);
    fs.writeFileSync(ackFile, 'entry-1\n', { encoding: 'utf8', mode: 0o644 });
    fs.chmodSync(ackFile, 0o644);
    fs.writeFileSync(unrelatedFile, 'keep-mode', { encoding: 'utf8', mode: 0o644 });
    fs.chmodSync(unrelatedFile, 0o644);
    fs.writeFileSync(externalTarget, 'external', { encoding: 'utf8', mode: 0o644 });
    fs.chmodSync(externalTarget, 0o644);
    fs.symlinkSync(externalTarget, symlinkSpool);

    const first = hardenSpoolPermissions();
    expect(first).toEqual({ dirHardened: true, filesHardened: 3, errors: 0 });

    expect(fs.statSync(SPOOL_DIR).mode & 0o777).toBe(0o700);
    expect(fs.statSync(activeSpool).mode & 0o777).toBe(0o600);
    expect(fs.statSync(rotatedSpool).mode & 0o777).toBe(0o600);
    expect(fs.statSync(ackFile).mode & 0o777).toBe(0o600);
    expect(fs.statSync(unrelatedFile).mode & 0o777).toBe(0o644);
    expect(fs.statSync(externalTarget).mode & 0o777).toBe(0o644);

    // Running again is a no-op
    const second = hardenSpoolPermissions();
    expect(second).toEqual({ dirHardened: false, filesHardened: 0, errors: 0 });
  });

  it('recreates SPOOL_DIR with 0o700 when missing', () => {
    fs.rmSync(SPOOL_DIR, { recursive: true, force: true });
    const result = hardenSpoolPermissions();
    expect(result.errors).toBe(0);
    expect(fs.existsSync(SPOOL_DIR)).toBe(true);
    expect(fs.statSync(SPOOL_DIR).mode & 0o777).toBe(0o700);
  });
});
