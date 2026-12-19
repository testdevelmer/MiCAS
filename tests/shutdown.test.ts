import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';

it('records the result of an in-flight background send before closing SQLite on shutdown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'micas-shutdown-'));
  try {
    mkdirSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'dist/index.html'), '<title>Test</title>');
    // The server exits on SIGTERM. Run it in a child with a simulated mail transport.
    const script = `
      import { setTimeout as delay } from 'node:timers/promises';
      import { enqueueDelivery, processDeliveryById, saveSmtpSettings,
        setNotificationTransportsForTest } from './src/server/notifications.ts';
      process.chdir(process.env.SMDR_DATA_DIR);
      await import('./server.ts');
      saveSmtpSettings({ enabled: true, host: 'mail.example.invalid', port: 587,
        security: 'starttls', username: '', fromAddress: 'test@example.invalid', alertRecipients: '' });
      const id = enqueueDelivery({
        channel: 'smtp', eventType: 'report', target: 'staff@example.invalid', subject: 'Test',
        payload: { eventType: 'report', severity: 'info', title: 'Test', message: 'Test', occurredAt: new Date().toISOString() },
      });
      setNotificationTransportsForTest({ smtp: async () => {
        process.emit('SIGTERM');
        await delay(150);
      } });
      await processDeliveryById(id);
    `;
    await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      timeout: 8000, killSignal: 'SIGKILL',
      env: {
        PATH: process.env.PATH, NODE_ENV: 'production', SMDR_DATA_DIR: dir, PORT: '0',
        SMDR_HTTP_HOST: '127.0.0.1', SMDR_ENABLE_SIMULATOR: 'false', DOTENV_CONFIG_PATH: '/dev/null',
        SMDR_SESSION_SECRET: 'isolated-shutdown-test',
      },
    });
    const snapshot = new Database(join(dir, 'smdr-insight.db'), { readonly: true });
    try {
      expect(snapshot.prepare('SELECT status, attempts FROM notification_deliveries').all())
        .toEqual([{ status: 'sent', attempts: 1 }]);
    } finally {
      snapshot.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 12_000);
