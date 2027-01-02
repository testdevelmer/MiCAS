import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';

it('persists both login windows across a process restart without storing usernames or addresses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'micas-throttle-'));
  const env = { ...process.env, SMDR_DATA_DIR: dir, SMDR_SESSION_SECRET: randomBytes(32).toString('hex') };
  const run = (code: string) => execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { db, initSchema } from './src/server/db.ts';
    import { checkLoginRateLimit, recordLoginFailure, clearLoginFailures } from './src/server/auth.ts';
    initSchema();
    const source = '192.0.2.4', name = 'synthetic-operator', t = 1700000000000;
    ${code}
    db.close();
  `], { env, encoding: 'utf8' }).trim();
  try {
    run('for (let i = 0; i < 10; i++) recordLoginFailure(source, name, t);');
    expect(run('console.log(checkLoginRateLimit(source, name.toUpperCase(), t + 1000).retryAfterSec)')).toBe('899');
    run(`
      clearLoginFailures(source, name);
      for (let i = 0; i < 40; i++) recordLoginFailure(source, name + i, t + 2000);
    `);
    expect(run('console.log(checkLoginRateLimit(source, name, t + 3000).allowed)')).toBe('false');
    expect(run('console.log(checkLoginRateLimit(source, name, t + 900000).allowed)')).toBe('true');
    const data = readFileSync(join(dir, 'smdr-insight.db'));
    expect(data.includes('synthetic-operator') || data.includes('192.0.2.4')).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
