import 'dotenv/config';
import { BACKUP_LIMIT, IMPORT_LIMIT, JSON_LIMIT, uploadLimitMessage } from './src/lib/upload-limits.ts';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { setTimeout as delay } from 'node:timers/promises';
import { db, hardenDataStoragePermissions, hasActiveDatabaseTasks, initSchema, isDatabaseRestoreInProgress } from './src/server/db.ts';
import { startRetentionScheduler, stopRetentionScheduler } from './src/server/retention.ts';
import { startReportScheduler, stopReportScheduler } from './src/server/report-scheduler.ts';
import { startNotificationWorker, stopNotificationWorker } from './src/server/notifications.ts';
import { apiRouter } from './src/server/routes.ts';
import { seedInitialData } from './src/server/seed.ts';
import { smdrCollector, recoverStartupCaptures } from './src/server/smdr/collector.ts';
import { hardenReportExportPermissions } from './src/server/reports.ts';
import { hardenSpoolPermissions } from './src/server/smdr/spool.ts';
import { startSmdrSimulator, stopSmdrSimulator } from './src/server/smdr/simulator.ts';

async function bootstrapServer() {
  const production = process.env.NODE_ENV === 'production';
  const host = process.env.SMDR_HTTP_HOST?.trim() || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  if (production && (process.env.SMDR_SESSION_SECRET?.trim().length ?? 0) < 16) {
    throw new Error('Set SMDR_SESSION_SECRET to a persistent random secret of at least 16 characters.');
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535.');
  }

  const distDir = path.resolve(process.cwd(), 'dist');
  const indexHtmlPath = path.join(distDir, 'index.html');
  if (production && !fs.existsSync(indexHtmlPath)) {
    throw new Error('Production frontend build is missing. Run "npm run build" before starting MiCAS.');
  }

  initSchema();
  seedInitialData();
  const spoolPerms = hardenSpoolPermissions();
  if (spoolPerms.dirHardened || spoolPerms.filesHardened > 0) {
    console.log(`[SMDR] Hardened spool permissions (dir=${spoolPerms.dirHardened ? 'updated' : 'ok'}, files=${spoolPerms.filesHardened}).`);
  }
  const reportPerms = hardenReportExportPermissions();
  if (reportPerms.dirHardened || reportPerms.filesHardened > 0) {
    console.log(`[Reports] Hardened export permissions (dir=${reportPerms.dirHardened ? 'updated' : 'ok'}, files=${reportPerms.filesHardened}).`);
  }
  const storagePerms = hardenDataStoragePermissions();
  if (storagePerms.dirsHardened > 0 || storagePerms.filesHardened > 0) {
    console.log(`[DB] Hardened storage permissions (dirs=${storagePerms.dirsHardened}, files=${storagePerms.filesHardened}).`);
  }
  try {
    const replay = recoverStartupCaptures();
    if (replay.entries.length) {
      console.log(`[SMDR] Startup recovery: ${replay.recovered} recovered, ${replay.quarantined} quarantined, ${replay.acknowledged} already stored, ${replay.failed} failed.`);
    }
  } catch (err) {
    console.error('[SMDR] Startup recovery incomplete. Check the spool directory.', err);
  }
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // Non-fatal if another connection holds a read snapshot
  }

  const walCheckpointTimer = setInterval(() => {
    if (isDatabaseRestoreInProgress()) return;
    try {
      db.pragma('wal_checkpoint(PASSIVE)');
    } catch {
      // Ignore transient busy errors
    }
  }, 60_000);
  walCheckpointTimer.unref();

  if (process.env.SMDR_ENABLE_SIMULATOR === 'true') {
    await startSmdrSimulator();
  }
  smdrCollector.startAll();
  startRetentionScheduler();
  startReportScheduler();
  startNotificationWorker();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  const resolveFrameAncestors = (): string => {
    const raw = process.env.SMDR_FRAME_ANCESTORS?.trim();
    if (!raw) return "'self'";
    const tokens = raw.split(/\s+/).filter(Boolean);
    const valid = tokens.every((tok) => {
      if (tok === "'none'" || tok === "'self'") return true;
      try {
        const parsed = new URL(tok);
        return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !/[;"']/.test(tok);
      } catch {
        return false;
      }
    });
    return valid && tokens.length > 0 ? tokens.join(' ') : "'self'";
  };
  const frameAncestorsDirective = `frame-ancestors ${resolveFrameAncestors()}`;
  const requireHttps = process.env.SMDR_REQUIRE_HTTPS === 'true';

  // Security headers compatible with embedded iframes (never set X-Frame-Options)
  app.use((req, res, next) => {
    if (requireHttps && !req.secure && req.path !== '/api/v1/health') {
      if (req.path.startsWith('/api/')) {
        res.status(403).json({ error: 'HTTPS is required for this endpoint.' });
        return;
      }
      res.status(426).type('text/plain').send('HTTPS is required.');
      return;
    }
    // Production uses local scripts and fonts. React and charts set inline styles.
    // Restrict embedding in production via configurable frame-ancestors; leave dev unaffected.
    if (production) {
      res.setHeader('Content-Security-Policy', [
        "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
        "font-src 'self' data:", "img-src 'self' data: blob:", "connect-src 'self'",
        "object-src 'none'", "base-uri 'none'", "form-action 'self'",
        frameAncestorsDirective,
      ].join('; '));
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: JSON_LIMIT }));
  app.use('/api/v1', apiRouter);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  if (production) {
    const assetsDir = path.join(distDir, 'assets');
    if (fs.existsSync(assetsDir)) {
      app.use('/assets', express.static(assetsDir, { maxAge: '1y', immutable: true }));
    }
    app.use(express.static(distDir, { index: false }));
    app.get('*', (req, res) => {
      if (
        req.path.startsWith('/assets/') ||
        req.path.startsWith('/src/assets/') ||
        /\.(js|css|map|png|jpe?g|gif|webp|svg|ico|pdf|woff2?|ttf|eot|json)$/i.test(req.path)
      ) {
        res.status(404).json({ error: 'Static asset not found' });
        return;
      }
      if (!fs.existsSync(indexHtmlPath)) {
        res.status(503).json({
          error: 'Production frontend build is missing. Run "npm run build" before starting in production mode.',
        });
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(indexHtmlPath);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (result?.code) {
          res
            .type('application/javascript')
            .send(
              result.code.replace(
                'transport.connect(createHMRHandler(handleMessage));',
                '/* HMR WebSocket disabled */'
              )
            );
          return;
        }
      } catch {
        // Fall back to default Vite middleware
      }
      next();
    });
    app.use(vite.middlewares);
  }

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      if (err instanceof SyntaxError && 'body' in err) {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      const errObj = err as { name?: string; code?: string; message?: string; status?: number };
      if (errObj?.name === 'MulterError') {
        if (errObj.code === 'LIMIT_FILE_SIZE') {
          const isBackupRestore =
            req.route?.path === '/admin/backups/restore' ||
            req.originalUrl?.split('?')[0] === '/api/v1/admin/backups/restore';
          const max = isBackupRestore ? BACKUP_LIMIT : IMPORT_LIMIT;
          res.status(413).json({ error: uploadLimitMessage(max) });
        } else {
          res.status(errObj.code === 'LIMIT_FIELD_VALUE' ? 413 : 400).json({ error: errObj.message || 'File upload failed.' });
        }
        return;
      }
      if (errObj?.status === 413) {
        res.status(413).json({ error: 'Request exceeds 4 MiB. Send fewer records or upload a smaller file.' });
        return;
      }
      const status = typeof errObj?.status === 'number' && Number.isInteger(errObj.status)
        && errObj.status >= 400 && errObj.status <= 599 ? errObj.status : 500;
      // Do not include request bodies, query strings or raw errors containing user data.
      if (status >= 500) console.error('Unhandled server error', {
        method: req.method, route: req.route?.path, status, name: errObj?.name, code: errObj?.code,
      });
      res.status(status).json({
        error: status >= 500 ? 'Internal server error' : errObj?.message || 'Request failed',
      });
    }
  );

  const httpServer = app.listen(port, host, () => {
    const address = httpServer.address();
    const listeningPort = address && typeof address === 'object' ? address.port : port;
    console.log(`MiCAS server listening on ${host}:${listeningPort}`);
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(walCheckpointTimer);
    stopRetentionScheduler();
    stopReportScheduler();
    stopNotificationWorker();
    smdrCollector.stopAll();
    stopSmdrSimulator();
    const forceTimer = setTimeout(() => {
      httpServer.closeAllConnections?.();
      try {
        db.close();
      } catch {
        // Ignore if already closed
      }
      process.exit(1);
    }, 10_000);
    forceTimer.unref();
    httpServer.close(async () => {
      // HTTP connections can drain before a scheduled export or mail delivery
      // records its result. The same shutdown deadline covers both.
      while (hasActiveDatabaseTasks() || isDatabaseRestoreInProgress()) await delay(25);
      clearTimeout(forceTimer);
      try {
        db.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        // Ignore checkpoint error during shutdown
      }
      try {
        db.close();
      } catch {
        // Ignore if already closed
      }
      process.exit(0);
    });
    httpServer.closeIdleConnections?.();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrapServer().catch((err) => {
  console.error('Failed to start MiCAS:', err);
  process.exit(1);
});
