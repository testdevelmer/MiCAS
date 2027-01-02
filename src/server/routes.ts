import { isDeepStrictEqual } from 'node:util';
import { snapshotRevision } from './revision.ts';
import { BACKUP_LIMIT, IMPORT_LIMIT } from '../lib/upload-limits.ts';
import { WIZARD_STEPS, ACCEPTANCE_ITEMS, type CommissioningState } from '../lib/commissioning.ts';
import { activeAssignment, assignmentDay, checkDirectoryRevision, clearHolderLabels, directoryHolders, holderLabelSql, setExtensionHolder } from './extension-assignments.ts';
import { calledParty, callingParty, isTrunkToTrunk, type CallParties } from '../lib/call-category.ts';
import { fmtPhpCentavos } from '../lib/charge.ts';
import { likeLiteral, literalSearch } from './search.ts';
import { alertDestinationSql, callRuleCountsSql, repeatedDestinationsSql } from './alert-rules.ts';
import { accountCenterSql, accountCodeJoinSql, callAttributionSql, callDestinationSql, callIsOpenSql, callExtExpr, effectiveEmpIdSql, effectiveEmpNameSql, resolvedExtSql, syncExtensionCallsSql } from './call-attribution.ts';
import { parseDelimitedRows } from './delimited.ts';
import { escapeCsvCell } from '../lib/csv.ts';
import { safeTariffAmounts } from '../lib/charge.ts';
import { phpToCentavos } from '../lib/money.ts';
import { isSafeRegexPattern } from './regex-safety.ts';
export { isSafeRegexPattern };
import crypto from 'crypto';
import { isIP } from 'node:net';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { z } from 'zod';
import { isDepartmentScopedRole } from '../lib/permissions.ts';
import {
  checkLoginRateLimit,
  clearLoginFailures,
  clearSessionCookie,
  DUMMY_PASSWORD_HASH,
  envPasscodeConfigured,
  extractCookieToken,
  getMinPasswordLength,
  getSessionIdleTimeoutMinutes,
  getSessionMaxAgeHours,
  hasAdminUser,
  hashPassword,
  isAdminMfaRequired,
  isBootstrapTokenConfigured,
  isBootstrapTokenRequired,
  logAudit,
  notifySecurityEvent,
  recordLoginFailure,
  recordSecurityEvent,
  requireAuth,
  requireRecentAuth,
  requireRole,
  setSessionCookie,
  signToken,
  verifyBootstrapToken,
  verifyCookieCsrf,
  verifyPassword,
  revokeSession,
  type UserRole,
} from './auth.ts';
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  isPrivilegedRole,
  verifyTotpCode,
} from './mfa.ts';
import { decryptSecret, encryptSecret, isSecretsKeyConfigured } from './secrets.ts';
import { ARCHIVES_DIR, BACKUPS_DIR, createDatabaseBackup, db, DB_PATH, runDatabaseTask, BackupValidationError, IMPORTS_DIR, REPORT_JOB_DEPARTMENT_SQL, REPORTS_DIR, restoreDatabaseFromBackupFile, isDatabaseRestoreInProgress, SPOOL_DIR } from './db.ts';
import {
  getDataRetentionPolicy,
  isArchiveFileName,
  listArchiveFiles,
  previewDataRetention,
  RetentionPreviewChanged,
  retentionPolicyRevision,
  runDataRetention,
  saveDataRetentionPolicy,
} from './retention.ts';
import {
  buildReportDataset,
  resolveReportLayout,
  buildReportWhereClause,
  compareReportPeriods, comparisonRanges,
  type ReportFilterInput,
  queryReportDrilldownCalls,
  REPORT_CATALOG,
  REPORT_GROUP_OPTIONS,
  ExportRequestConflict,
  writeReportExportFile,
} from './reports.ts';
import {
  getReportSchedule, listReportSchedules, scheduleRevision, scheduleFilters, normalizeReportCadence,
  scheduleActivationError, scheduleScopeErrors,
  reportRecipients, runReportSchedule, RECIPIENT_CONFLICT, SCHEDULE_CONFLICT, scheduleRunReceipt, withScheduleDeliveries,
} from './report-scheduler.ts';
import { createRouteReview } from './smdr/correlator.ts';
import { classifyPhilippineNumber, privateTrunkPeer, getSmdrOutcome, type CallOutcome, type AreaCodeRule } from './smdr/classifier.ts';
import {
  deleteQuarantinedRecords,
  dismissQuarantinedOverlapRecords,
  getSpoolStorageStats,
  importHistoricalSmdrContent,
  inspectBillingAndRecoveryDiscrepancies,
  reprocessQuarantinedRecords,
  smdrCollector,
  testTcpConnectivity,
} from './smdr/collector.ts';
import {
  AUTO_DETECT_PROFILE_CODE,
  AUTO_DETECT_PROFILE_META,
  RECOMMENDED_MIVB_SMDR_OPTIONS,
  SMDR_PROFILES,
} from './smdr/profiles.ts';
import { calculateChargeFromRule, rateClassifiedCall, type RatingPatternRule } from './smdr/rating.ts';
import { businessCalendarDate, currentPublishedVersionIds, getBusinessTodayIso, getBusinessTimezone, rateStoredCall, refreshActiveRateVersionForPlan, resolveEffectiveTariffForCall, resolvePlanAndTrunkForControllerCall, saveRepricedCharge } from './smdr/tariffs.ts';
import { emitSimulatedBurst, getSimulatorStatus } from './smdr/simulator.ts';
import type { SmdrLiveCapture, SmdrLiveController } from '../types/smdr.ts';
import { appearanceSchema, getUiThemeSettings, getUserAppearance, saveUiThemeSettings, saveUserAppearance } from './theme.ts';
import {
  carrierDuration, carrierLegJoin, carrierNumber, carrierTime, staleCarrierEvidence,
  computeCsvChecksum,
  getPeriodReconciliationSummary,
  listPeriodCarrierInvoices,
  parseCarrierInvoiceLines,
  parseCsvRecords,
  runReconciliationForInvoice,
  suggestColumnMapping,
  type CarrierCsvMapping,
} from './carrier-reconciliation.ts';
import {
  createWebhook,
  deleteWebhook,
  getSmtpSettingsPublic,
  isSmtpEnabled,
  listNotificationDeliveries,
  listWebhooks,
  retryDeliveryManually,
  saveSmtpSettings,
  sendTestSmtp,
  sendTestWebhook,
  shouldEnforceSecureNotifications,
  smtpSettingsSchema,
  SmtpSettingsError,
  updateWebhook,
  webhookInputSchema,
  WebhookRequestError,
  webhookReviewSchema,
} from './notifications.ts';

const upload = multer({
  dest: IMPORTS_DIR,
  limits: { fileSize: IMPORT_LIMIT },
});

const backupUpload = multer({
  dest: IMPORTS_DIR,
  limits: { fileSize: BACKUP_LIMIT },
});

// Multer yields while streaming. A restore or access change can invalidate
// the operator between accepting a request and processing its contents.
function checkedUpload(role: UserRole, receive: RequestHandler): RequestHandler[] {
  const authorize = requireRole(role);
  return [requireAuth, authorize, receive, (req, res, next) => {
    if (!req.is('multipart/form-data')) return next();
    let accepted = false;
    try {
      if (isDatabaseRestoreInProgress()) {
        res.status(503).json({ error: 'A database restore is in progress. Please retry shortly.' });
        return;
      }
      requireAuth(req, res, () => authorize(req, res, () => {
        accepted = true;
        next();
      }));
    } finally {
      if (!accepted) cleanupUploadedImportFile(req.file);
    }
  }];
}

const timezoneSchema = z.string().trim().min(2).max(60).refine(zone => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
});
const pbxHost = z.string().trim().max(120).refine(value => {
  if (isIP(value)) return /^[a-fA-F0-9:.]+$/.test(value);
  const name = value.replace(/\.$/, '');
  return !/^[0-9.]+$/.test(name) && name.split('.').every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
});

function profileError(error: z.ZodError, fallback: string) {
  if (error.issues.some(issue => issue.path[0] === 'ipAddress' || issue.path[0] === 'pbxIpAddress')) {
    return 'Enter a PBX IP address or hostname without a protocol or port.';
  }
  return error.issues.some(issue => issue.path[0] === 'timezone')
    ? 'Enter a recognized time zone such as Asia/Manila.'
    : fallback;
}

const REPORT_ID_SET = new Set(REPORT_CATALOG.map((r) => r.id));
const PROFILE_CODE_SET = new Set([AUTO_DETECT_PROFILE_CODE, ...Object.keys(SMDR_PROFILES)]);

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function parsePositiveInt(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isSafeInteger(val) && val > 0 ? val : null;
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    const parsed = Number(val.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function parseNonNegativeInt(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    const parsed = Number(val.trim());
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

export function isValidIsoDate(val: unknown): val is string {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    return false;
  }
  const dt = new Date(`${val}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === val;
}

function getDepartmentScope(user?: { role: UserRole; departmentId: number | null }): {
  scoped: boolean;
  departmentId: number | null;
} {
  if (isDepartmentScopedRole(user?.role)) {
    return { scoped: true, departmentId: user?.departmentId ?? null };
  }
  return { scoped: false, departmentId: null };
}

function getAlertEventScope(siteId: number | null, departmentScope: ReturnType<typeof getDepartmentScope>) {
  const conditions: string[] = [];
  const params: number[] = [];
  if (siteId) {
    conditions.push('COALESCE(lc.site_id, p.site_id) = ?');
    params.push(siteId);
  }
  if (departmentScope.scoped) {
    conditions.push('lc.department_id = ?');
    if (!departmentScope.departmentId) return { conditions: ['1 = 0'], params: [] };
    params.push(departmentScope.departmentId);
  }
  return { conditions, params };
}

// Counts and bulk acknowledgement only need the joins used by the current
// scope. The event list also needs the PBX name for display.
function alertEventSource(siteId: number | null, departmentScoped: boolean, includePbxName = false) {
  return `FROM alert_events ae
    ${siteId || includePbxName ? 'LEFT JOIN pbx_systems p ON p.id = ae.pbx_id' : ''}
    ${siteId || departmentScoped ? 'LEFT JOIN logical_calls lc ON lc.id = ae.logical_call_id' : ''}`;
}

function countOpenAlerts(siteId: number | null, departmentScope: ReturnType<typeof getDepartmentScope>, afterId?: number) {
  const { conditions, params } = getAlertEventScope(siteId, departmentScope);
  if (afterId !== undefined) {
    conditions.push('ae.id > ?');
    params.push(afterId);
  }
  const row = db.prepare(
    `SELECT COUNT(*) as count ${alertEventSource(siteId, departmentScope.scoped)}
     WHERE ${['ae.acknowledged = 0', ...conditions].join(' AND ')}`
  ).get(...params) as { count: number };
  return row.count;
}

function isRegularFileInside(baseDir: string, filePath: string, requireContent = false): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedFile = path.resolve(filePath);
  if (!resolvedFile.startsWith(resolvedBase + path.sep)) return false;
  const st = fs.lstatSync(resolvedFile, { throwIfNoEntry: false });
  return Boolean(st?.isFile() && (!requireContent || st.size > 0));
}

function isAllowedBackupFileName(fileName: string): boolean {
  if (!fileName || fileName.startsWith('.') || fileName.includes('..') || /[\/\\\u0000-\u001f\u007f]/.test(fileName)) return false;
  const lower = fileName.toLowerCase();
  return (
    lower.endsWith('.db') ||
    lower.endsWith('.db.enc') ||
    lower.endsWith('.sqlite') ||
    lower.endsWith('.sqlite3') ||
    lower.endsWith('.tar.gz')
  );
}

function sanitizeUploadFilename(raw: string | undefined, fallback: string): string {
  const base = path.basename(String(raw ?? '').replace(/[\u0000-\u001f\u007f]+/g, '')).trim();
  return (base || fallback).slice(0, 200);
}

class BootstrapAlreadyConfiguredError extends Error {}

export const apiRouter = express.Router();
apiRouter.use((_req, res, next) => {
  if (isDatabaseRestoreInProgress()) {
    res.status(503).json({ error: 'A database restore is in progress. Please retry shortly.' });
    return;
  }
  next();
});

apiRouter.get('/health', (_req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({
      status: 'ok',
      service: 'micas',
      timestamp: new Date().toISOString(),
      simulator: getSimulatorStatus(),
    });
  } catch (err) {
    res.status(503).json({
      status: 'degraded',
      service: 'micas',
      timestamp: new Date().toISOString(),
      error: process.env.NODE_ENV === 'production'
        ? 'Database readiness check failed'
        : err instanceof Error
          ? err.message
          : 'Database check failed',
    });
  }
});

apiRouter.get('/docs/smdr-options', requireAuth, (_req, res) => {
  const docsDir = path.resolve('docs/reference');
  const filePath = path.resolve(docsDir, 'SMDR_Options_MIVB.pdf');
  if (!isRegularFileInside(docsDir, filePath)) {
    res.status(404).json({ error: 'SMDR reference document not found.' });
    return;
  }
  res.download(filePath);
});

// Auth & First-Run Admin Claim
apiRouter.get('/auth/status', (_req, res) => {
  const adminExists = hasAdminUser();
  const envConfigured = envPasscodeConfigured();
  const needsBootstrap = !adminExists && !envConfigured;
  const enterprise = db.prepare('SELECT name, commissioned FROM enterprises ORDER BY id LIMIT 1').get() as
    | { name: string; commissioned: number }
    | undefined;
  const uncommissionedFreshSetup = needsBootstrap && !enterprise?.commissioned;

  const baseStatus = {
    needsBootstrap,
    bootstrapTokenRequired: needsBootstrap ? isBootstrapTokenRequired() : false,
    envPasscodeActive: envConfigured,
    enterpriseName: uncommissionedFreshSetup ? '' : (enterprise?.name || 'MiCAS'),
    minPasswordLength: getMinPasswordLength(),
    adminMfaRequired: isAdminMfaRequired(),
    sessionIdleTimeoutMinutes: getSessionIdleTimeoutMinutes(),
    sessionMaxAgeHours: getSessionMaxAgeHours(),
    uiTheme: getUiThemeSettings(),
  };

  if (!needsBootstrap) {
    res.json(baseStatus);
    return;
  }

  const primarySite = db.prepare('SELECT name, home_area_code FROM sites ORDER BY id LIMIT 1').get() as
    | { name: string; home_area_code: string }
    | undefined;
  const primaryPbx = db.prepare('SELECT ip_address, smdr_port, home_area_code FROM pbx_systems ORDER BY id LIMIT 1').get() as
    | { ip_address: string; smdr_port: number; home_area_code: string }
    | undefined;
  const areaCodes = db
    .prepare("SELECT area_code, area_name, region, subscriber_length FROM area_codes WHERE status = 'active' ORDER BY area_code")
    .all() as Array<{ area_code: string; area_name: string; region: string; subscriber_length: number }>;

  res.json({
    ...baseStatus,
    pbxLocation: uncommissionedFreshSetup ? '' : (primarySite?.name || 'Manila HQ'),
    pbxHomeAreaCode: primaryPbx?.home_area_code ?? primarySite?.home_area_code ?? '02',
    pbxIpAddress: primaryPbx?.ip_address ?? '127.0.0.1',
    pbxSmdrPort: primaryPbx?.smdr_port ?? 11752,
    areaCodes,
  });
});

apiRouter.get('/system/theme', (_req, res) => {
  res.json(getUiThemeSettings());
});

const workspaceFields = appearanceSchema.extend({ phoneSoundEnabled: z.boolean().optional() });
const workspaceUpdate = workspaceFields.extend({
  designStyle: z.literal('glass').optional(),
  expectedDefaults: workspaceFields.required().optional(),
});

apiRouter.put('/system/theme', requireAuth, requireRole('System Administrator'), (req, res) => {
  const parsed = workspaceUpdate.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid UI theme settings', issues: parsed.error.issues });
    return;
  }
  const { expectedDefaults, ...changes } = parsed.data;
  if (!Object.keys(changes).length) {
    res.status(400).json({ error: 'Choose a workspace setting to save.' });
    return;
  }
  const updated = db.transaction(() => {
    // Settings timestamps have second precision. Compare the actual editable values.
    if (expectedDefaults) {
      const current = getUiThemeSettings();
      const keys = Object.keys(expectedDefaults) as (keyof typeof expectedDefaults)[];
      if (keys.some(key => expectedDefaults[key] !== current[key])) return null;
    }
    const next = saveUiThemeSettings(changes);
    logAudit(
      req.user!.username,
      'UPDATE_UI_THEME',
      'system_settings',
      'ui_theme',
      `Style=${next.designStyle}, Mode=${next.colorMode}, Blur=${next.glassBlurPx}px, Tint=${next.glassTintPct}%, Accent=${next.accentHue}, PhoneSound=${next.phoneSoundEnabled ? 'on' : 'off'}`
    );
    return next;
  }).immediate();
  if (!updated) {
    res.status(409).json({ error: 'Workspace defaults changed elsewhere. Review the latest settings before saving.' });
    return;
  }
  res.json({ uiTheme: updated });
});

apiRouter.post('/auth/bootstrap', (req, res) => {
  if (hasAdminUser() || envPasscodeConfigured()) {
    res.status(409).json({ error: 'Administrator account already configured.' });
    return;
  }
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  if (isBootstrapTokenRequired()) {
    if (!isBootstrapTokenConfigured()) {
      res.status(503).json({
        error: 'SMDR_BOOTSTRAP_TOKEN must be configured in the server environment before completing first-time Super Administrator setup.',
      });
      return;
    }
    const rateStatus = checkLoginRateLimit(clientIp, '__bootstrap__');
    if (!rateStatus.allowed) {
      res.setHeader('Retry-After', String(rateStatus.retryAfterSec));
      res.status(429).json({
        error: `Too many invalid setup authorization attempts. Try again in ${Math.ceil(rateStatus.retryAfterSec / 60)} minute(s).`,
      });
      return;
    }
    const providedToken = typeof req.body?.bootstrapToken === 'string' ? req.body.bootstrapToken : '';
    if (!verifyBootstrapToken(providedToken)) {
      recordLoginFailure(clientIp, '__bootstrap__');
      recordSecurityEvent({
        username: 'anonymous',
        action: 'BOOTSTRAP_TOKEN_REJECTED',
        entityType: 'auth',
        entityId: 'bootstrap',
        details: `Rejected initial setup attempt from ${clientIp} with missing or invalid authorization token.`,
        severity: 'warning',
        title: 'Unauthorized Initial Setup Attempt',
      });
      res.status(403).json({
        error: 'A valid setup authorization token is required to initialize the administrator account.',
        issues: [{ path: ['bootstrapToken'] }],
      });
      return;
    }
    clearLoginFailures(clientIp, '__bootstrap__');
  }
  const minPwdLen = getMinPasswordLength();
  const schema = z.object({
    username: z.string().trim().min(3).max(40),
    fullName: z.string().trim().min(2).max(80),
    email: z.string().trim().email(),
    password: z.string().min(minPwdLen).max(128),
    bootstrapToken: z.string().max(256).optional(),
    enterpriseName: z.string().trim().min(2).max(120).optional(),
    pbxLocation: z.string().trim().min(2).max(120).optional(),
    pbxHomeAreaCode: z.string().trim().regex(/^0\d{1,3}$/).optional(),
    pbxName: z.string().trim().min(2).max(80).optional(),
    pbxIpAddress: pbxHost.optional(),
    pbxSmdrPort: z.number().int().min(1).max(65535).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    // apiFetch focuses the first reported field. Describe that same issue even
    // when a later field (for example the PBX address) is also invalid.
    const messages: Record<string, string> = {
      username: 'Enter a username with 3 to 40 characters.',
      fullName: 'Enter a full name with 2 to 80 characters.',
      email: 'Enter a valid email address.',
      password: `Enter a password with ${minPwdLen} to 128 characters.`,
      enterpriseName: 'Enter a company name with 2 to 120 characters.',
      pbxLocation: 'Enter a PBX location with 2 to 120 characters.',
      pbxHomeAreaCode: 'Select a Philippine area code.',
      pbxName: 'Enter a PBX name with 2 to 80 characters.',
      pbxIpAddress: 'Enter a PBX IP address or hostname without a protocol or port.',
      pbxSmdrPort: 'Enter an SMDR port from 1 to 65535.',
    };
    const field = parsed.error.issues[0]?.path[0];
    const error = typeof field === 'string' ? messages[field] : undefined;
    res.status(400).json({ error: error ?? 'Invalid setup details', issues: parsed.error.issues });
    return;
  }

  const {
    username,
    fullName,
    email,
    password,
    enterpriseName,
    pbxLocation,
    pbxHomeAreaCode,
    pbxName,
    pbxIpAddress,
    pbxSmdrPort,
  } = parsed.data;
  const passwordHash = hashPassword(password);

  let createdUserId = 0;
  let updatedPbxId: number | null = null;
  let shouldReconnectPbx = false;

  try {
    db.transaction(() => {
      if (hasAdminUser() || envPasscodeConfigured()) {
        throw new BootstrapAlreadyConfiguredError('Administrator account already configured.');
      }

      const info = db
        .prepare(
          "INSERT INTO users (username, full_name, email, role, password_hash, active) VALUES (?, ?, ?, 'Super Administrator', ?, 1)"
        )
        .run(username.trim(), fullName.trim(), email.trim(), passwordHash);
      createdUserId = Number(info.lastInsertRowid);

      if (enterpriseName) {
        db.prepare('UPDATE enterprises SET name = ?, commissioned = 1').run(enterpriseName.trim());
      } else {
        db.prepare('UPDATE enterprises SET commissioned = 1').run();
      }

      const primarySite = db.prepare('SELECT id, name, home_area_code FROM sites ORDER BY id LIMIT 1').get() as
        | { id: number; name: string; home_area_code: string }
        | undefined;
      if (primarySite && (pbxLocation || pbxHomeAreaCode)) {
        db.prepare('UPDATE sites SET name = ?, home_area_code = ? WHERE id = ?').run(
          pbxLocation ? pbxLocation.trim() : primarySite.name,
          pbxHomeAreaCode ?? primarySite.home_area_code,
          primarySite.id
        );
      }

      const primaryPbx = db
        .prepare('SELECT id, name, ip_address, smdr_port, home_area_code, collection_enabled FROM pbx_systems ORDER BY id LIMIT 1')
        .get() as
        | { id: number; name: string; ip_address: string; smdr_port: number; home_area_code: string; collection_enabled: number }
        | undefined;
      if (primaryPbx && (pbxName || pbxIpAddress || pbxSmdrPort || pbxLocation || pbxHomeAreaCode)) {
        const nextIp = pbxIpAddress ? pbxIpAddress.trim() : primaryPbx.ip_address;
        const nextPort = pbxSmdrPort ?? primaryPbx.smdr_port;
        const nextAreaCode = pbxHomeAreaCode ?? primaryPbx.home_area_code;
        const isLoopback = nextIp === '127.0.0.1' || nextIp === 'localhost' || nextIp === '::1';
        let nextPbxName = primaryPbx.name;
        if (pbxName) {
          nextPbxName = pbxName.trim();
        } else if ((primaryPbx.name.includes('Simulator') || primaryPbx.name === 'MiVB-HQ Primary') && !isLoopback) {
          const locationLabel = (pbxLocation?.trim() || primarySite?.name || 'Main').slice(0, 50);
          nextPbxName = `${locationLabel} MiVB`;
        }
        db.prepare('UPDATE pbx_systems SET name = ?, ip_address = ?, smdr_port = ?, home_area_code = ? WHERE id = ?').run(
          nextPbxName,
          nextIp,
          nextPort,
          nextAreaCode,
          primaryPbx.id
        );
        if (primaryPbx.collection_enabled && (nextIp !== primaryPbx.ip_address || nextPort !== primaryPbx.smdr_port)) {
          updatedPbxId = primaryPbx.id;
          shouldReconnectPbx = true;
        }
      }
      const detailParts = [
        'First-run Super Administrator claimed.',
        enterpriseName ? `Company=${enterpriseName.trim()}` : null,
        pbxLocation ? `Location=${pbxLocation.trim()}` : null,
        pbxHomeAreaCode ? `Area=${pbxHomeAreaCode}` : null,
        pbxIpAddress ? `MiVB_IP=${pbxIpAddress.trim()}${pbxSmdrPort ? `:${pbxSmdrPort}` : ''}` : null,
      ].filter(Boolean);
      logAudit(username.trim(), 'ADMIN_BOOTSTRAP', 'user', createdUserId, detailParts.join(' '));
    }).immediate();
  } catch (err) {
    if (err instanceof BootstrapAlreadyConfiguredError) {
      res.status(409).json({ error: err.message });
      return;
    }
    throw err;
  }

  if (shouldReconnectPbx && updatedPbxId !== null) {
    smdrCollector.connectController(updatedPbxId);
  }

  const resolvedEnterpriseName =
    (db.prepare('SELECT name FROM enterprises ORDER BY id LIMIT 1').get() as { name: string } | undefined)?.name ??
    'MiCAS';

  const user = {
    id: createdUserId,
    username: username.trim(),
    fullName: fullName.trim(),
    email: email.trim(),
    role: 'Super Administrator' as UserRole,
    departmentId: null,
  };
  const token = signToken(user);
  setSessionCookie(req, res, token);
  res.status(201).json({
    token, user, enterpriseName: resolvedEnterpriseName, mfaSetupRecommended: isAdminMfaRequired(),
  });
});

apiRouter.post('/auth/login', (req, res) => {
  const schema = z.object({
    username: z.string().min(1).max(60),
    password: z.string().min(1).max(256),
    mfaCode: z.string().trim().max(32).optional(),
    recoveryCode: z.string().trim().max(32).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Username and password are required.' });
    return;
  }

  const { username, password, mfaCode, recoveryCode } = parsed.data;
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const rateStatus = checkLoginRateLimit(clientIp, username);
  if (!rateStatus.allowed) {
    recordSecurityEvent({
      username: username.trim(),
      action: 'LOGIN_LOCKOUT',
      entityType: 'session',
      entityId: null,
      details: `Sign-in temporarily rate-limited for "${username.trim()}" from ${clientIp}.`,
      severity: 'warning',
      title: 'Repeated Failed Sign-In Attempts',
    });
    res.setHeader('Retry-After', String(rateStatus.retryAfterSec));
    res.status(429).json({
      error: `Too many failed sign-in attempts. Please try again in ${Math.ceil(rateStatus.retryAfterSec / 60)} minute(s).`,
    });
    return;
  }

  // Support ADMIN_PASSCODE environment override when configured
  const adminPasscode = process.env.ADMIN_PASSCODE || '';
  const passcodeMatches =
    envPasscodeConfigured() &&
    adminPasscode.length > 0 &&
    crypto.timingSafeEqual(
      crypto.createHash('sha256').update(password).digest(),
      crypto.createHash('sha256').update(adminPasscode).digest()
    );
  const usePasscode = username.trim().toLowerCase() === 'admin' && passcodeMatches;
  const loginName = usePasscode ? 'admin' : username.trim();
  const row = db
    .prepare(
      'SELECT id, password_hash, active, token_version, mfa_enabled, mfa_secret_enc, mfa_last_step FROM users WHERE username = ?'
    )
    .get(loginName) as
    | {
        id: number;
        password_hash: string;
        active: number;
        token_version: number;
        mfa_enabled: number;
        mfa_secret_enc: string | null;
        mfa_last_step: number | null;
      }
    | undefined;

  const passwordValid = usePasscode
    ? !row || Boolean(row.active)
    : verifyPassword(password, row?.active ? row.password_hash : DUMMY_PASSWORD_HASH) && row?.active;
  if (!passwordValid) {
    if (usePasscode) verifyPassword(password, DUMMY_PASSWORD_HASH);
    recordLoginFailure(clientIp, username);
    res.status(401).json({ error: 'Invalid credentials or inactive account.' });
    return;
  }

  let matchedMfaStep: number | null = null;
  let usedRecoveryCodeId: number | null = null;
  if (row && row.mfa_enabled) {
    const providedCode = (mfaCode ?? '').trim();
    const providedRecovery = (recoveryCode ?? '').trim();
    if (!providedCode && !providedRecovery) {
      res.status(401).json({
        error: 'Enter the 6-digit verification code from your authenticator app.',
        mfaRequired: true,
      });
      return;
    }
    if (providedCode) {
      const secret = decryptSecret(row.mfa_secret_enc);
      if (!secret) {
        res.status(503).json({
          error: 'MFA secret cannot be decrypted. Restore SMDR_SECRETS_KEY or sign in with a recovery code.',
          mfaRequired: true,
        });
        return;
      }
      const check = verifyTotpCode(secret, providedCode, { lastUsedStep: row.mfa_last_step });
      if (!check.valid || check.matchedStep === null) {
        recordLoginFailure(clientIp, username);
        recordSecurityEvent({
          username: loginName,
          action: 'LOGIN_MFA_FAILED',
          entityType: 'users',
          entityId: row.id,
          details: `Invalid authenticator code submitted for "${loginName}" from ${clientIp}.`,
          severity: 'warning',
          title: 'Failed MFA Verification',
        });
        res.status(401).json({ error: 'Invalid or expired verification code.', mfaRequired: true });
        return;
      }
      matchedMfaStep = check.matchedStep;
    } else if (providedRecovery) {
      const codeHash = hashRecoveryCode(providedRecovery);
      const rc = db
        .prepare('SELECT id FROM user_mfa_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL')
        .get(row.id, codeHash) as { id: number } | undefined;
      if (!rc) {
        recordLoginFailure(clientIp, username);
        recordSecurityEvent({
          username: loginName,
          action: 'LOGIN_MFA_FAILED',
          entityType: 'users',
          entityId: row.id,
          details: `Invalid recovery code submitted for "${loginName}" from ${clientIp}.`,
          severity: 'warning',
          title: 'Failed MFA Recovery Attempt',
        });
        res.status(401).json({ error: 'Invalid or already used recovery code.', mfaRequired: true });
        return;
      }
      usedRecoveryCodeId = rc.id;
    }
  }

  // Keep slow password work outside the write lock. Bind the session to the
  // version we verified, even if another process changes the account meanwhile.
  const initialHash = !row && usePasscode ? hashPassword(password) : null;
  const account = db.transaction(() => {
    if (initialHash) {
      db.prepare(
        "INSERT INTO users (username, full_name, email, role, password_hash, active) VALUES ('admin', 'System Administrator', 'admin@localhost', 'Super Administrator', ?, 1)"
      ).run(initialHash);
    }
    const current = db.prepare(`SELECT id, username, full_name AS fullName, email, role,
      department_id AS departmentId, token_version AS tokenVersion, mfa_enabled AS mfaEnabled
      FROM users WHERE username = ? AND active = 1`)
      .get(loginName) as {
        id: number; username: string; fullName: string; email: string; role: UserRole;
        departmentId: number | null; tokenVersion: number; mfaEnabled: number;
      } | undefined;
    if (!current || (row && (row.id !== current.id || row.token_version !== current.tokenVersion))) return null;
    if (matchedMfaStep !== null) {
      const updatedStep = db
        .prepare('UPDATE users SET mfa_last_step = ? WHERE id = ? AND (mfa_last_step IS NULL OR mfa_last_step < ?)')
        .run(matchedMfaStep, current.id, matchedMfaStep);
      if (!updatedStep.changes) return null;
    }
    if (usedRecoveryCodeId !== null) {
      const consumed = db
        .prepare("UPDATE user_mfa_recovery_codes SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL")
        .run(usedRecoveryCodeId);
      if (!consumed.changes) return null;
    }
    db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(current.id);
    logAudit(
      current.username,
      usedRecoveryCodeId !== null ? 'LOGIN_MFA_RECOVERY_USED' : 'LOGIN',
      'session',
      current.id,
      usePasscode
        ? 'Authenticated via ADMIN_PASSCODE'
        : usedRecoveryCodeId !== null
          ? 'User authenticated using a single-use MFA recovery code'
          : current.mfaEnabled
            ? 'User authenticated with MFA'
            : 'User authenticated'
    );
    return current;
  }).immediate();
  if (!account) {
    res.status(409).json({ error: 'Account changed during sign-in. Please try again.' });
    return;
  }
  if (usedRecoveryCodeId !== null) {
    recordSecurityEvent({
      username: account.username,
      action: 'MFA_RECOVERY_CODE_ALERT',
      entityType: 'users',
      entityId: account.id,
      details: `Operator "${account.username}" signed in with a single-use MFA recovery code from ${clientIp}.`,
      severity: 'warning',
      title: 'MFA Recovery Code Used',
      notify: true,
    });
  }
  clearLoginFailures(clientIp, username);
  const { tokenVersion, mfaEnabled, ...sessionUser } = account;
  const token = signToken({ ...account, mfaEnabled: Boolean(mfaEnabled) });
  const appearance = getUserAppearance(account.id);
  const mfaSetupRecommended = isAdminMfaRequired() && isPrivilegedRole(account.role) && !mfaEnabled;
  setSessionCookie(req, res, token);
  res.json({
    token,
    user: { ...sessionUser, mfaEnabled: Boolean(mfaEnabled), appearance },
    mfaSetupRecommended,
  });
});

apiRouter.post('/auth/logout', (req, res) => {
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const cookieToken = extractCookieToken(req);

  if (!bearerToken && cookieToken && !verifyCookieCsrf(req)) {
    res.status(403).json({ error: 'Cross-origin request blocked' });
    return;
  }

  const activeToken = bearerToken || cookieToken;
  if (activeToken) revokeSession(activeToken);

  clearSessionCookie(req, res);
  res.json({ ok: true });
});

apiRouter.get('/auth/me', requireAuth, (req, res) => {
  res.json({
    user: { ...req.user, appearance: getUserAppearance(req.user!.id) },
    securityPolicy: {
      minPasswordLength: getMinPasswordLength(),
      sessionIdleTimeoutMinutes: getSessionIdleTimeoutMinutes(),
      sessionMaxAgeHours: getSessionMaxAgeHours(),
      adminMfaRequired: isAdminMfaRequired(),
      mfaSetupRecommended: isAdminMfaRequired() && isPrivilegedRole(req.user!.role) && !req.user!.mfaEnabled,
    },
  });
});

apiRouter.post('/auth/reauth', requireAuth, (req, res) => {
  const schema = z.object({
    password: z.string().min(1, 'Current password is required.').max(256),
    mfaCode: z.string().trim().max(32).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Password is required.' });
    return;
  }
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const rateKey = `reauth:${req.user!.id}`;
  const rateStatus = checkLoginRateLimit(clientIp, rateKey);
  if (!rateStatus.allowed) {
    res.setHeader('Retry-After', String(rateStatus.retryAfterSec));
    res.status(429).json({ error: 'Too many failed verification attempts. Try again later.' });
    return;
  }
  const row = db
    .prepare(
      'SELECT id, username, full_name, email, role, department_id, password_hash, token_version, active, mfa_enabled, mfa_secret_enc, mfa_last_step FROM users WHERE id = ?'
    )
    .get(req.user!.id) as
    | {
        id: number; username: string; full_name: string; email: string; role: UserRole;
        department_id: number | null; password_hash: string; token_version: number; active: number;
        mfa_enabled: number; mfa_secret_enc: string | null; mfa_last_step: number | null;
      }
    | undefined;
  if (!row || !row.active || !verifyPassword(parsed.data.password, row.password_hash)) {
    recordLoginFailure(clientIp, rateKey);
    res.status(401).json({ verificationFailed: true, error: 'Incorrect password.' });
    return;
  }
  let matchedStep: number | null = null;
  if (row.mfa_enabled) {
    const code = (parsed.data.mfaCode ?? '').trim();
    if (!code) {
      res.status(401).json({ verificationFailed: true, error: 'Enter your 6-digit authenticator code.', mfaRequired: true });
      return;
    }
    const secret = decryptSecret(row.mfa_secret_enc);
    const check = secret ? verifyTotpCode(secret, code, { lastUsedStep: row.mfa_last_step }) : { valid: false, matchedStep: null };
    if (!check.valid || check.matchedStep === null) {
      recordLoginFailure(clientIp, rateKey);
      res.status(401).json({ verificationFailed: true, error: 'Invalid verification code.', mfaRequired: true });
      return;
    }
    matchedStep = check.matchedStep;
  }
  clearLoginFailures(clientIp, rateKey);
  if (matchedStep !== null) {
    db.prepare('UPDATE users SET mfa_last_step = ? WHERE id = ? AND (mfa_last_step IS NULL OR mfa_last_step < ?)')
      .run(matchedStep, row.id, matchedStep);
  }
  const now = Date.now();
  if (req.sessionId) {
    db.prepare('UPDATE session_activity SET auth_time_ms = ?, last_seen_at_ms = ? WHERE sid = ? AND user_id = ?')
      .run(now, now, req.sessionId, row.id);
  }
  const freshToken = signToken(
    {
      id: row.id, username: row.username, fullName: row.full_name, email: row.email,
      role: row.role, departmentId: row.department_id, tokenVersion: row.token_version,
      mfaEnabled: Boolean(row.mfa_enabled),
    },
    { authTimeMs: now }
  );
  setSessionCookie(req, res, freshToken);
  logAudit(row.username, 'SESSION_REAUTH', 'session', row.id, 'Operator reauthenticated for sensitive actions');
  res.json({ ok: true, token: freshToken, authTimeMs: now });
});

apiRouter.get('/auth/mfa/status', requireAuth, (req, res) => {
  const row = db
    .prepare('SELECT mfa_enabled, mfa_enrolled_at, mfa_pending_secret_enc FROM users WHERE id = ?')
    .get(req.user!.id) as { mfa_enabled: number; mfa_enrolled_at: string | null; mfa_pending_secret_enc: string | null } | undefined;
  const remaining = (
    db.prepare('SELECT COUNT(*) as c FROM user_mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL').get(req.user!.id) as
      | { c: number }
      | undefined
  )?.c ?? 0;
  res.json({
    enabled: Boolean(row?.mfa_enabled),
    enrolledAt: row?.mfa_enrolled_at ?? null,
    pendingEnrollment: Boolean(row?.mfa_pending_secret_enc),
    recoveryCodesRemaining: remaining,
    requiredByPolicy: isAdminMfaRequired() && isPrivilegedRole(req.user!.role),
    secretsKeyConfigured: isSecretsKeyConfigured(),
  });
});

apiRouter.post('/auth/mfa/enroll', requireAuth, (req, res) => {
  if (process.env.NODE_ENV === 'production' && !isSecretsKeyConfigured()) {
    res.status(400).json({ error: 'Set SMDR_SECRETS_KEY (at least 16 characters) before enrolling MFA in production.' });
    return;
  }
  const schema = z.object({ currentPassword: z.string().min(1, 'Current password is required.').max(256) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Current password is required.' });
    return;
  }
  const row = db.prepare('SELECT id, username, password_hash, active FROM users WHERE id = ?').get(req.user!.id) as
    | { id: number; username: string; password_hash: string; active: number }
    | undefined;
  if (!row || !row.active || !verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    res.status(401).json({ verificationFailed: true, error: 'Current password is incorrect.' });
    return;
  }
  const secret = generateTotpSecret();
  const enc = encryptSecret(secret);
  db.prepare('UPDATE users SET mfa_pending_secret_enc = ? WHERE id = ?').run(enc, row.id);
  const enterprise = db.prepare('SELECT name FROM enterprises ORDER BY id LIMIT 1').get() as { name: string } | undefined;
  const issuer = enterprise?.name?.trim() || 'MiCAS';
  res.json({ secret, otpauthUri: buildOtpAuthUri(issuer, row.username, secret) });
});

apiRouter.post('/auth/mfa/confirm', requireAuth, (req, res) => {
  const schema = z.object({ code: z.string().trim().min(6).max(16) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter the 6-digit verification code from your authenticator app.' });
    return;
  }
  const row = db
    .prepare('SELECT id, username, mfa_pending_secret_enc FROM users WHERE id = ?')
    .get(req.user!.id) as { id: number; username: string; mfa_pending_secret_enc: string | null } | undefined;
  const pendingSecret = decryptSecret(row?.mfa_pending_secret_enc);
  if (!row || !pendingSecret) {
    res.status(400).json({ error: 'Start MFA setup first to generate an authenticator secret.' });
    return;
  }
  const check = verifyTotpCode(pendingSecret, parsed.data.code);
  if (!check.valid || check.matchedStep === null) {
    res.status(400).json({ error: 'Verification code did not match. Check your authenticator clock and try again.' });
    return;
  }
  const recoveryCodes = generateRecoveryCodes(8);
  db.transaction(() => {
    db.prepare(
      "UPDATE users SET mfa_enabled = 1, mfa_secret_enc = mfa_pending_secret_enc, mfa_pending_secret_enc = NULL, mfa_last_step = ?, mfa_enrolled_at = datetime('now') WHERE id = ?"
    ).run(check.matchedStep, row.id);
    db.prepare('DELETE FROM user_mfa_recovery_codes WHERE user_id = ?').run(row.id);
    const insertCode = db.prepare('INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)');
    for (const code of recoveryCodes) {
      insertCode.run(row.id, hashRecoveryCode(code));
    }
    logAudit(row.username, 'MFA_ENROLLED', 'users', row.id, 'Enabled TOTP multifactor authentication');
  }).immediate();
  res.json({ ok: true, enabled: true, recoveryCodes });
});

apiRouter.post('/auth/mfa/disable', requireAuth, (req, res) => {
  const schema = z.object({
    currentPassword: z.string().min(1, 'Current password is required.').max(256),
    mfaCode: z.string().trim().max(32).optional(),
    recoveryCode: z.string().trim().max(32).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Verification is required.' });
    return;
  }
  const row = db
    .prepare('SELECT id, username, password_hash, mfa_enabled, mfa_secret_enc, mfa_last_step, active FROM users WHERE id = ?')
    .get(req.user!.id) as
    | {
        id: number; username: string; password_hash: string; mfa_enabled: number;
        mfa_secret_enc: string | null; mfa_last_step: number | null; active: number;
      }
    | undefined;
  if (!row || !row.active || !verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    res.status(401).json({ verificationFailed: true, error: 'Current password is incorrect.' });
    return;
  }
  if (!row.mfa_enabled) {
    res.json({ ok: true, enabled: false });
    return;
  }
  const code = (parsed.data.mfaCode ?? '').trim();
  const recovery = (parsed.data.recoveryCode ?? '').trim();
  let verified = false;
  if (code) {
    const secret = decryptSecret(row.mfa_secret_enc);
    verified = Boolean(secret && verifyTotpCode(secret, code, { lastUsedStep: row.mfa_last_step }).valid);
  } else if (recovery) {
    const rc = db
      .prepare('SELECT id FROM user_mfa_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL')
      .get(row.id, hashRecoveryCode(recovery));
    verified = Boolean(rc);
  }
  if (!verified) {
    res.status(401).json({ verificationFailed: true, error: 'Enter a valid authenticator or recovery code to disable MFA.' });
    return;
  }
  db.transaction(() => {
    db.prepare(
      'UPDATE users SET mfa_enabled = 0, mfa_secret_enc = NULL, mfa_pending_secret_enc = NULL, mfa_last_step = NULL, mfa_enrolled_at = NULL WHERE id = ?'
    ).run(row.id);
    db.prepare('DELETE FROM user_mfa_recovery_codes WHERE user_id = ?').run(row.id);
  }).immediate();
  recordSecurityEvent({
    username: row.username,
    action: 'MFA_DISABLED',
    entityType: 'users',
    entityId: row.id,
    details: `Operator "${row.username}" disabled multifactor authentication.`,
    severity: 'warning',
    title: 'Multifactor Authentication Disabled',
  });
  res.json({ ok: true, enabled: false });
});

apiRouter.post('/auth/mfa/recovery-codes', requireAuth, (req, res) => {
  const schema = z.object({
    currentPassword: z.string().min(1, 'Current password is required.').max(256),
    mfaCode: z.string().trim().min(6).max(16),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Current password and 6-digit authenticator code are required.' });
    return;
  }
  const row = db
    .prepare('SELECT id, username, password_hash, mfa_enabled, mfa_secret_enc, mfa_last_step FROM users WHERE id = ?')
    .get(req.user!.id) as
    | { id: number; username: string; password_hash: string; mfa_enabled: number; mfa_secret_enc: string | null; mfa_last_step: number | null }
    | undefined;
  if (!row || !row.mfa_enabled || !verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    res.status(401).json({ verificationFailed: true, error: 'Incorrect password or MFA is not enabled.' });
    return;
  }
  const secret = decryptSecret(row.mfa_secret_enc);
  const check = secret ? verifyTotpCode(secret, parsed.data.mfaCode, { lastUsedStep: row.mfa_last_step }) : { valid: false, matchedStep: null };
  if (!check.valid || check.matchedStep === null) {
    res.status(401).json({ verificationFailed: true, error: 'Invalid verification code.' });
    return;
  }
  const recoveryCodes = generateRecoveryCodes(8);
  db.transaction(() => {
    db.prepare('UPDATE users SET mfa_last_step = ? WHERE id = ?').run(check.matchedStep, row.id);
    db.prepare('DELETE FROM user_mfa_recovery_codes WHERE user_id = ?').run(row.id);
    const insertCode = db.prepare('INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)');
    for (const code of recoveryCodes) insertCode.run(row.id, hashRecoveryCode(code));
    logAudit(row.username, 'MFA_RECOVERY_REGENERATED', 'users', row.id, 'Regenerated single-use MFA recovery codes');
  }).immediate();
  res.json({ ok: true, recoveryCodes });
});

const personalUpdate = appearanceSchema.extend({ expectedAppearance: appearanceSchema.optional() });
const quickMode = appearanceSchema.pick({ colorMode: true }).required();

apiRouter.patch('/me/appearance', requireAuth, (req, res) => {
  const parsed = quickMode.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Choose light or dark mode.' });
    return;
  }
  const userId = req.user!.id;
  const appearance = db.transaction(() => {
    const next = { ...getUserAppearance(userId), ...parsed.data };
    saveUserAppearance(userId, next);
    return next;
  }).immediate();
  res.json({ appearance, uiTheme: getUiThemeSettings() });
});

apiRouter.put('/me/appearance', requireAuth, (req, res) => {
  const parsed = personalUpdate.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid personal appearance settings.' });
    return;
  }
  const { expectedAppearance, ...appearance } = parsed.data;
  const userId = req.user!.id;
  const saved = db.transaction(() => {
    if (expectedAppearance && !isDeepStrictEqual(expectedAppearance, getUserAppearance(userId))) return false;
    saveUserAppearance(userId, appearance);
    return true;
  }).immediate();
  if (!saved) {
    res.status(409).json({ error: 'Your appearance changed elsewhere. Reload your saved preferences before editing.' });
    return;
  }
  res.json({ appearance, uiTheme: getUiThemeSettings() });
});

type AccountVersion = { id: number; username: string; token_version: number };

function accessRevision(account: AccountVersion) {
  return snapshotRevision([account.id, account.username, account.token_version]);
}

const accountConflict = 'Account changed. Close this form and review the latest account before trying again.';

function savePassword(target: AccountVersion, password: string, actor: string, action: 'CHANGE_OWN_PASSWORD' | 'RESET_USER_PASSWORD') {
  const hash = hashPassword(password);
  return db.transaction(() => {
    const result = db.prepare(`UPDATE users SET password_hash = ?, token_version = token_version + 1,
      password_changed_at = datetime('now') WHERE id = ? AND token_version = ?`)
      .run(hash, target.id, target.token_version);
    if (!result.changes) return false;
    logAudit(actor, action, 'users', target.id, action === 'CHANGE_OWN_PASSWORD'
      ? 'User changed their own account password'
      : `Reset password and revoked prior sessions for operator ${target.username}`);
    return true;
  }).immediate();
}

apiRouter.put('/auth/password', requireAuth, (req, res) => {
  const minPwdLen = getMinPasswordLength();
  const schema = z.object({
    currentPassword: z.string().min(1, 'Current password is required.').max(256),
    newPassword: z.string().min(minPwdLen, `New password must be at least ${minPwdLen} characters.`).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password change payload.' });
    return;
  }

  const { currentPassword, newPassword } = parsed.data;
  if (currentPassword === newPassword) {
    res.status(400).json({ error: 'New password must be different from your current password.' });
    return;
  }

  const row = db
    .prepare(
      'SELECT id, username, full_name, email, role, department_id, password_hash, token_version, active FROM users WHERE id = ?'
    )
    .get(req.user!.id) as
    | {
        id: number;
        username: string;
        full_name: string;
        email: string;
        role: UserRole;
        department_id: number | null;
        password_hash: string;
        token_version: number;
        active: number;
      }
    | undefined;

  if (!row || !row.active) {
    res.status(401).json({ error: 'Account not found or inactive.' });
    return;
  }

  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const rateKey = `pwd-change:${req.user!.id}`;
  const rateStatus = checkLoginRateLimit(clientIp, rateKey);
  if (!rateStatus.allowed) {
    res.setHeader('Retry-After', String(rateStatus.retryAfterSec));
    res.status(429).json({
      error: `Too many failed password attempts. Please try again in ${Math.ceil(rateStatus.retryAfterSec / 60)} minute(s).`,
    });
    return;
  }

  if (!verifyPassword(currentPassword, row.password_hash)) {
    recordLoginFailure(clientIp, rateKey);
    res.status(400).json({ error: 'Current password is incorrect.' });
    return;
  }
  clearLoginFailures(clientIp, rateKey);

  if (!savePassword(row, newPassword, row.username, 'CHANGE_OWN_PASSWORD')) {
    res.status(409).json({ error: 'Account changed. Sign in again before changing your password.' });
    return;
  }

  const refreshedUser = {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    email: row.email,
    role: row.role,
    departmentId: row.department_id,
    tokenVersion: row.token_version + 1,
  };
  const newToken = signToken(refreshedUser);
  setSessionCookie(req, res, newToken);

  res.json({
    ok: true,
    token: newToken,
    user: refreshedUser,
    envPasscodeNotice:
      envPasscodeConfigured() && row.username.toLowerCase() === 'admin'
        ? 'ADMIN_PASSCODE environment override is still enabled on the server.'
        : undefined,
  });
});

// Dashboard Summary
apiRouter.get('/dashboard/summary', requireAuth, (req, res) => {
  let siteId: number | null = null;
  if (req.query.siteId !== undefined && req.query.siteId !== '') {
    siteId = parsePositiveInt(req.query.siteId);
    if (!siteId) {
      res.status(400).json({ error: 'Invalid siteId query parameter' });
      return;
    }
  }
  let startDate: string | null = null;
  if (req.query.startDate !== undefined && req.query.startDate !== '') {
    if (!isValidIsoDate(req.query.startDate)) {
      res.status(400).json({ error: 'Invalid startDate query parameter (expected YYYY-MM-DD)' });
      return;
    }
    startDate = req.query.startDate;
  }
  let endDate: string | null = null;
  if (req.query.endDate !== undefined && req.query.endDate !== '') {
    if (!isValidIsoDate(req.query.endDate)) {
      res.status(400).json({ error: 'Invalid endDate query parameter (expected YYYY-MM-DD)' });
      return;
    }
    endDate = req.query.endDate;
  }

  const relativeWindow = req.query.window;
  if (relativeWindow !== undefined) {
    if (startDate || endDate || typeof relativeWindow !== 'string' || !['today', '7d', '30d'].includes(relativeWindow)) {
      res.status(400).json({ error: 'Choose a dashboard period or explicit dates.' });
      return;
    }
    const zone = (siteId
      ? db.prepare('SELECT timezone FROM sites WHERE id = ?').get(siteId)
      : db.prepare('SELECT timezone FROM enterprises ORDER BY id LIMIT 1').get()) as { timezone: string } | undefined;
    const now = new Date();
    try {
      endDate = now.toLocaleDateString('sv-SE', { timeZone: zone?.timezone || 'Asia/Manila' });
    } catch {
      endDate = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Manila' });
    }
    const offset = relativeWindow === '30d' ? 29 : relativeWindow === '7d' ? 6 : 0;
    startDate = new Date(Date.parse(endDate) - offset * 86_400_000).toISOString().slice(0, 10);
  }

  if (startDate && endDate && startDate > endDate) {
    res.status(400).json({ error: 'The start date must be on or before the end date.' });
    return;
  }

  const where: string[] = ['1=1'];
  const params: unknown[] = [];
  if (siteId) {
    where.push('site_id = ?');
    params.push(siteId);
  }
  const deptScope = getDepartmentScope(req.user);
  if (deptScope.scoped) {
    if (deptScope.departmentId) {
      where.push('department_id = ?');
      params.push(deptScope.departmentId);
    } else {
      where.push('1 = 0');
    }
  }
  const scopeParams = [...params];
  if (startDate) {
    where.push('started_at >= ?');
    params.push(startDate);
  }
  if (endDate) {
    where.push("started_at < date(?, '+1 day')");
    params.push(endDate);
  }
  const whereSql = where.join(' AND ');

  const kpiQuery = db
    .prepare(
      `SELECT COUNT(*) as totalCalls,
              COUNT(CASE WHEN direction = 'OUTBOUND' THEN 1 END) as outboundCalls,
              COUNT(CASE WHEN direction = 'INBOUND' THEN 1 END) as inboundCalls,
              COUNT(CASE WHEN direction = 'INTERNAL' THEN 1 END) as internalCalls,
              COUNT(CASE WHEN direction = 'PRIVATE_TRUNK' THEN 1 END) as privateTrunkCalls,
              COUNT(CASE WHEN outcome != 'ANSWERED' THEN 1 END) as unansweredCalls,
              COUNT(CASE WHEN outcome = 'UNANSWERED' THEN 1 END) as noAnswerCalls,
              COUNT(CASE WHEN billing_status = 'UNRATED' THEN 1 END) as unratedCalls,
              COALESCE(SUM(total_duration_sec), 0) as totalDurationSec,
              COALESCE(SUM(base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(subscriber_charge_centavos), 0) as subscriberChargeCentavos,
              COALESCE(SUM(tax_centavos), 0) as taxCentavos
       FROM logical_calls WHERE ${whereSql}`
    );
  const kpis = kpiQuery.get(...params) as Record<string, number>;
  // The same site and department predicates apply to both windows. Live
  // dashboards need the previous figures with each refresh, including midnight.
  let comparison = null;
  if (relativeWindow && startDate && endDate) {
    const { previous } = comparisonRanges({ startDate, endDate });
    const prior = kpiQuery.get(...scopeParams, previous.startDate, previous.endDate) as Record<string, number>;
    const totals = (row: Record<string, number>) => ({
      calls: row.totalCalls, carrierCost: row.baseCostCentavos,
      internalCharges: row.subscriberChargeCentavos, unanswered: row.noAnswerCalls,
    });
    comparison = {
      current: { startDate, endDate, totals: totals(kpis) },
      previous: { ...previous, totals: totals(prior) },
    };
  }

  const byDestination = db
    .prepare(
      `SELECT ${callDestinationSql} as name, COUNT(*) as count,
              COALESCE(SUM(base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(subscriber_charge_centavos), 0) as subscriberChargeCentavos
       FROM logical_calls lc WHERE ${whereSql}
       GROUP BY name ORDER BY subscriberChargeCentavos DESC`
    )
    .all(...params);

  const byHour = db
    .prepare(
      `SELECT substr(started_at, 12, 2) as hour,
              COUNT(CASE WHEN direction = 'OUTBOUND' THEN 1 END) as outbound,
              COUNT(CASE WHEN direction = 'INBOUND' THEN 1 END) as inbound,
              COUNT(CASE WHEN direction = 'INTERNAL' THEN 1 END) as internal,
              COUNT(CASE WHEN direction = 'PRIVATE_TRUNK' THEN 1 END) as privateTrunk,
              COALESCE(SUM(subscriber_charge_centavos), 0) as costCentavos,
              COALESCE(SUM(base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(total_duration_sec), 0) as totalDurationSec,
              COUNT(CASE WHEN outcome = 'UNANSWERED' THEN 1 END) as noAnswerCalls,
              COUNT(*) as calls
       FROM logical_calls WHERE ${whereSql}
       GROUP BY substr(started_at, 12, 2)
       ORDER BY hour ASC`
    )
    .all(...params);

  const byDay = db
    .prepare(
      `SELECT substr(started_at, 1, 10) as date,
              COUNT(CASE WHEN direction = 'OUTBOUND' THEN 1 END) as outbound,
              COUNT(CASE WHEN direction = 'INBOUND' THEN 1 END) as inbound,
              COUNT(CASE WHEN direction = 'INTERNAL' THEN 1 END) as internal,
              COUNT(CASE WHEN direction = 'PRIVATE_TRUNK' THEN 1 END) as privateTrunk,
              COALESCE(SUM(subscriber_charge_centavos), 0) as chargeCentavos,
              COALESCE(SUM(base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(total_duration_sec), 0) as totalDurationSec,
              COUNT(CASE WHEN outcome = 'UNANSWERED' THEN 1 END) as noAnswerCalls,
              COUNT(*) as calls
       FROM logical_calls WHERE ${whereSql}
       GROUP BY substr(started_at, 1, 10)
       ORDER BY date ASC`
    )
    .all(...params);

  const byDepartment = db
    .prepare(
      `SELECT d.id, COALESCE(d.name, 'Unassigned') as name, COUNT(*) as calls,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as chargeCentavos
       FROM logical_calls lc
       LEFT JOIN departments d ON d.id = lc.department_id
       WHERE ${whereSql.replace(/\b(site_id|started_at|department_id)\b/g, 'lc.$1')}
       GROUP BY d.id ORDER BY chargeCentavos DESC`
    )
    .all(...params);

  const trunkGroups = db
    .prepare(
      `SELECT tg.id, tg.group_code as groupCode, tg.name, tg.trunk_type as trunkType,
              COUNT(lc.id) as calls,
              COALESCE(SUM(lc.total_duration_sec), 0) as durationSec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as subscriberChargeCentavos
       FROM trunk_groups tg
       JOIN pbx_systems p ON p.id = tg.pbx_id
       LEFT JOIN logical_calls lc ON lc.trunk_group_id = tg.id
         AND ${whereSql.replace(/\b(site_id|started_at|department_id)\b/g, 'lc.$1')}
       WHERE (? IS NULL OR p.site_id = ?)
       GROUP BY tg.id
       HAVING (? = 0 OR COUNT(lc.id) > 0)
       ORDER BY calls DESC, tg.id ASC`
    )
    .all(...params, siteId, siteId, Number(deptScope.scoped));

  const topExtensions = db
    .prepare(
      `WITH resolved_calls AS (
         SELECT lc.pbx_id,
                p.name as pbx_name,
                ${resolvedExtSql} as extension,
                ${effectiveEmpIdSql} as effective_employee_id,
                lc.total_duration_sec,
                lc.subscriber_charge_centavos
         FROM logical_calls lc
         JOIN pbx_systems p ON p.id = lc.pbx_id
         WHERE ${whereSql.replace(/\b(site_id|started_at|department_id)\b/g, 'lc.$1')}
       )
       SELECT rc.pbx_id as pbxId,
              rc.pbx_name as pbxName,
              rc.extension as extension,
              rc.effective_employee_id as employeeId,
              COALESCE(emp.full_name, 'Unassigned') as employeeName,
              COUNT(*) as calls,
              COALESCE(SUM(rc.total_duration_sec), 0) as durationSec,
              COALESCE(SUM(rc.subscriber_charge_centavos), 0) as chargeCentavos
       FROM resolved_calls rc
       LEFT JOIN employees emp ON emp.id = rc.effective_employee_id
       GROUP BY rc.pbx_id, rc.extension, rc.effective_employee_id
       ORDER BY chargeCentavos DESC, calls DESC, rc.pbx_id, rc.extension, rc.effective_employee_id LIMIT 6`
    )
    .all(...params);

  const controllersWhere: string[] = ['1=1'];
  const controllersParams: unknown[] = [];
  if (siteId) {
    controllersWhere.push('p.site_id = ?');
    controllersParams.push(siteId);
  }
  const controllers = db
    .prepare(
      `SELECT p.id, p.name, s.name as siteName, p.ip_address as ipAddress, p.smdr_port as smdrPort,
              CASE WHEN p.collection_enabled = 0 THEN 'disabled' ELSE p.status END AS status,
              p.parser_profile as parserProfile,
              (SELECT r.detected_profile FROM raw_smdr_records r
               WHERE r.pbx_id = p.id AND r.parse_status = 'parsed' AND r.detected_profile IS NOT NULL
               ORDER BY r.id DESC LIMIT 1) as lastDetectedProfile,
              p.records_received as recordsReceived,
              p.error_count as errorCount, p.last_record_at as lastRecordAt
       FROM pbx_systems p JOIN sites s ON s.id = p.site_id
       WHERE ${controllersWhere.join(' AND ')}`
    )
    .all(...controllersParams);

  const quarantineSite = siteId ? 'AND pbx_id IN (SELECT id FROM pbx_systems WHERE site_id = ?)' : '';
  const openQuarantine = deptScope.scoped ? 0 : (db.prepare(
    `SELECT COUNT(*) as count FROM smdr_parse_errors WHERE resolved = 0 ${quarantineSite}`
  ).get(...(siteId ? [siteId] : [])) as { count: number }).count;

  const recent = db.prepare(
    `SELECT id, started_at AS startedAt, calling_party, called_party, normalized_number,
            extension_number, trunk_identifier, direction, outcome, billing_status AS billingStatus,
            subscriber_charge_centavos AS chargeCentavos
     FROM logical_calls WHERE ${whereSql}
     ORDER BY started_at DESC, id DESC LIMIT 6`
  ).all(...params) as Array<CallParties & {
    id: number; startedAt: string; outcome: string; chargeCentavos: number; billingStatus: string;
  }>;
  const recentCalls = recent.map(call => ({
    id: call.id, startedAt: call.startedAt, direction: call.direction, outcome: call.outcome,
    chargeCentavos: call.chargeCentavos, billingStatus: call.billingStatus,
    callingParty: call.calling_party, calledParty: call.called_party,
    displayFrom: callingParty(call), displayTo: calledParty(call),
  }));

  const openAlerts = countOpenAlerts(siteId, deptScope);

  res.json({
    refreshedAt: new Date().toISOString(),
    range: { startDate, endDate },
    comparison,
    recentCalls,
    kpis,
    byDestination,
    byHour,
    byDay,
    byDepartment,
    trunkGroups,
    topExtensions,
    controllers,
    openQuarantine,
    openAlerts,
    simulator: getSimulatorStatus(),
  });
});

// Call Records & SMDR Inspector
apiRouter.get('/calls', requireAuth, (req, res) => {
  let page = 1;
  if (req.query.page !== undefined && req.query.page !== '') {
    const parsedPage = parsePositiveInt(req.query.page);
    if (!parsedPage) {
      res.status(400).json({ error: 'Invalid page query parameter' });
      return;
    }
    page = parsedPage;
  }
  let limit = 25;
  if (req.query.limit !== undefined && req.query.limit !== '') {
    const parsedLimit = parsePositiveInt(req.query.limit);
    if (!parsedLimit) {
      res.status(400).json({ error: 'Invalid limit query parameter' });
      return;
    }
    limit = Math.min(100, Math.max(10, parsedLimit));
  }

  const baseWhere: string[] = ['1=1'];
  const baseParams: unknown[] = [];

  if (typeof req.query.destinationType === 'string' && req.query.destinationType !== 'ALL') {
    baseWhere.push(`${callDestinationSql} = ?`);
    baseParams.push(req.query.destinationType === 'PRIVATE_NETWORK' ? 'PRIVATE_TRUNK' : req.query.destinationType);
  }
  if (typeof req.query.billingStatus === 'string' && req.query.billingStatus !== 'ALL') {
    baseWhere.push('lc.billing_status = ?');
    baseParams.push(req.query.billingStatus);
  }
  if (typeof req.query.outcome === 'string' && req.query.outcome !== 'ALL' && req.query.outcome !== '') {
    if (req.query.outcome === 'NOT_ANSWERED') {
      baseWhere.push("lc.outcome != 'ANSWERED'");
    } else {
      const allowedOutcomes = new Set(['ANSWERED', 'UNANSWERED', 'BUSY', 'FAILED', 'TOLL_DENIED', 'DND']);
      if (!allowedOutcomes.has(req.query.outcome)) {
        res.status(400).json({ error: 'Invalid outcome query parameter' });
        return;
      }
      baseWhere.push('lc.outcome = ?');
      baseParams.push(req.query.outcome);
    }
  }
  const callFilters: ReportFilterInput = {};
  if (req.query.startDate !== undefined && req.query.startDate !== '') {
    if (!isValidIsoDate(req.query.startDate)) {
      res.status(400).json({ error: 'Invalid startDate query parameter (expected YYYY-MM-DD)' });
      return;
    }
    callFilters.startDate = req.query.startDate;
  }
  if (req.query.endDate !== undefined && req.query.endDate !== '') {
    if (!isValidIsoDate(req.query.endDate)) {
      res.status(400).json({ error: 'Invalid endDate query parameter (expected YYYY-MM-DD)' });
      return;
    }
    callFilters.endDate = req.query.endDate;
  }
  if (typeof req.query.startDate === 'string' && typeof req.query.endDate === 'string' &&
      req.query.endDate && req.query.startDate > req.query.endDate) {
    res.status(400).json({ error: 'Start date must be on or before end date.' });
    return;
  }
  if (req.query.minDur !== undefined && req.query.minDur !== '') {
    if (typeof req.query.minDur !== 'string' || !/^\d+$/.test(req.query.minDur.trim())) {
      res.status(400).json({ error: 'Invalid minDur query parameter' });
      return;
    }
    baseWhere.push('lc.total_duration_sec >= ?');
    baseParams.push(Number(req.query.minDur.trim()));
  }
  if (req.query.minCost !== undefined && req.query.minCost !== '') {
    const minCost = parseNonNegativeInt(req.query.minCost);
    if (minCost === null) {
      res.status(400).json({ error: 'Invalid minCost query parameter' });
      return;
    }
    if (req.query.minSubtotal === undefined || req.query.minSubtotal === '') {
      baseWhere.push('lc.subscriber_charge_centavos >= ?');
      baseParams.push(minCost);
    }
  }
  if (req.query.minBaseCost !== undefined && req.query.minBaseCost !== '') {
    const val = parseNonNegativeInt(req.query.minBaseCost);
    if (val === null) {
      res.status(400).json({ error: 'Invalid minBaseCost query parameter' });
      return;
    }
    baseWhere.push('lc.base_cost_centavos >= ?');
    baseParams.push(val);
  }
  if (req.query.maxBaseCost !== undefined && req.query.maxBaseCost !== '') {
    const val = parseNonNegativeInt(req.query.maxBaseCost);
    if (val === null) {
      res.status(400).json({ error: 'Invalid maxBaseCost query parameter' });
      return;
    }
    baseWhere.push('lc.base_cost_centavos <= ?');
    baseParams.push(val);
  }
  if (req.query.minSubtotal !== undefined && req.query.minSubtotal !== '') {
    const val = parseNonNegativeInt(req.query.minSubtotal);
    if (val === null) {
      res.status(400).json({ error: 'Invalid minSubtotal query parameter' });
      return;
    }
    baseWhere.push('lc.subscriber_charge_centavos >= ?');
    baseParams.push(val);
  }
  if (req.query.maxSubtotal !== undefined && req.query.maxSubtotal !== '') {
    const val = parseNonNegativeInt(req.query.maxSubtotal);
    if (val === null) {
      res.status(400).json({ error: 'Invalid maxSubtotal query parameter' });
      return;
    }
    baseWhere.push('lc.subscriber_charge_centavos <= ?');
    baseParams.push(val);
  }
  if (req.query.minTotalWithTax !== undefined && req.query.minTotalWithTax !== '') {
    const val = parseNonNegativeInt(req.query.minTotalWithTax);
    if (val === null) {
      res.status(400).json({ error: 'Invalid minTotalWithTax query parameter' });
      return;
    }
    baseWhere.push('(lc.subscriber_charge_centavos + lc.tax_centavos) >= ?');
    baseParams.push(val);
  }
  if (req.query.maxTotalWithTax !== undefined && req.query.maxTotalWithTax !== '') {
    const val = parseNonNegativeInt(req.query.maxTotalWithTax);
    if (val === null) {
      res.status(400).json({ error: 'Invalid maxTotalWithTax query parameter' });
      return;
    }
    baseWhere.push('(lc.subscriber_charge_centavos + lc.tax_centavos) <= ?');
    baseParams.push(val);
  }
  if (req.query.pbxId !== undefined && req.query.pbxId !== '') {
    const pbxId = parsePositiveInt(req.query.pbxId);
    if (!pbxId) {
      res.status(400).json({ error: 'Invalid pbxId query parameter' });
      return;
    }
    baseWhere.push('lc.pbx_id = ?');
    baseParams.push(pbxId);
  }
  if (req.query.employeeId !== undefined) {
    if (req.query.employeeId === 'unassigned') {
      baseWhere.push(`${effectiveEmpIdSql} IS NULL`);
    } else {
      const employeeId = parsePositiveInt(req.query.employeeId);
      if (!employeeId) {
        res.status(400).json({ error: 'Invalid employeeId query parameter' });
        return;
      }
      baseWhere.push(`${effectiveEmpIdSql} = ?`);
      baseParams.push(employeeId);
    }
  }
  if (req.query.extensionSource !== undefined &&
      (req.query.extensionSource !== 'recorded' || req.query.extensionNumber === undefined)) {
    res.status(400).json({ error: 'Invalid extension source.' });
    return;
  }
  if (req.query.extensionNumber !== undefined) {
    if (typeof req.query.extensionNumber !== 'string' || req.query.extensionNumber.length > 64) {
      res.status(400).json({ error: 'Invalid extensionNumber query parameter' });
      return;
    }
    const extension = req.query.extensionNumber.trim();
    if (extension === 'Unassigned' || req.query.extensionSource === 'recorded') {
      // Match the stored extension used for accounting, without inferring one from a party.
      baseWhere.push("COALESCE(NULLIF(TRIM(lc.extension_number), ''), 'Unassigned') = ?");
      baseParams.push(extension || 'Unassigned');
    } else if (extension === '') {
      // The dashboard's System bucket excludes numbers inferred from the calling/called party.
      baseWhere.push(`${resolvedExtSql} IS NULL`);
    } else {
      baseWhere.push(`${callExtExpr} = ?`);
      baseParams.push(extension);
    }
  }
  if (req.query.siteId !== undefined && req.query.siteId !== '') {
    const siteId = parsePositiveInt(req.query.siteId);
    if (!siteId) {
      res.status(400).json({ error: 'Invalid siteId query parameter' });
      return;
    }
    baseWhere.push('lc.site_id = ?');
    baseParams.push(siteId);
  }
  if (req.query.departmentId !== undefined && req.query.departmentId !== '' && req.query.departmentId !== 'ALL') {
    if (req.query.departmentId === 'unassigned') {
      baseWhere.push('lc.department_id IS NULL');
    } else {
      const departmentId = parsePositiveInt(req.query.departmentId);
      if (!departmentId) {
        res.status(400).json({ error: 'Invalid departmentId query parameter' });
        return;
      }
      baseWhere.push('lc.department_id = ?');
      baseParams.push(departmentId);
    }
  }
  if (req.query.billingPeriodId !== undefined && req.query.billingPeriodId !== '') {
    const billingPeriodId = parsePositiveInt(req.query.billingPeriodId);
    if (!billingPeriodId) {
      res.status(400).json({ error: 'Invalid billingPeriodId query parameter' });
      return;
    }
    const periodRow = db
      .prepare('SELECT id, start_date, end_date FROM billing_periods WHERE id = ?')
      .get(billingPeriodId) as { id: number; start_date: string; end_date: string } | undefined;
    if (!periodRow) {
      res.status(404).json({ error: 'Billing period not found.' });
      return;
    }
    baseWhere.push(
      '(lc.billing_period_id = ? OR (lc.billing_period_id IS NULL AND lc.started_at >= ? AND lc.started_at <= ?))'
    );
    baseParams.push(periodRow.id, periodRow.start_date, `${periodRow.end_date}T23:59:59Z`);
  }
  for (const key of ['trunkKey', 'primaryTrunkKey'] as const) {
    const raw = req.query[key];
    if (raw === undefined || raw === '') continue;
    const parsed = scheduleFilters.shape.trunkKey.safeParse(typeof raw === 'string' ? raw.trim() : raw);
    if (!parsed.success || (key === 'primaryTrunkKey' && req.query.reportType !== 'trunk_concurrency')) {
      res.status(400).json({ error: `Invalid ${key} query parameter` });
      return;
    }
    callFilters[key] = parsed.data;
  }
  if (!callFilters.trunkKey) {
    if (req.query.trunkGroupId !== undefined && req.query.trunkGroupId !== '') {
      const tgId = parsePositiveInt(req.query.trunkGroupId);
      if (!tgId) {
        res.status(400).json({ error: 'Invalid trunkGroupId query parameter' });
        return;
      }
      callFilters.trunkGroupId = tgId;
    }
    if (typeof req.query.trunkIdentifier === 'string') callFilters.trunkIdentifier = req.query.trunkIdentifier;
  }
  if (req.query.afterHours === '1' || req.query.afterHours === 'true') {
    baseWhere.push(
      "lc.direction = 'OUTBOUND' AND (CAST(strftime('%w', substr(lc.started_at, 1, 10)) AS INTEGER) IN (0, 6) OR CAST(substr(lc.started_at, 12, 2) AS INTEGER) < 7 OR CAST(substr(lc.started_at, 12, 2) AS INTEGER) >= 20)"
    );
  }

  // Report drill-through must use the same template constraints and search
  // fields as reconciliation, including ANI/DNIS, before computing totals.
  const reportType = req.query.reportType;
  if (reportType !== undefined && (typeof reportType !== 'string' || !REPORT_ID_SET.has(reportType))) {
    res.status(400).json({ error: 'Unknown report template.' });
    return;
  }
  const useReportSearch = reportType && (req.query.searchField ?? 'any') === 'any'
    && (req.query.searchOp ?? 'contains') === 'contains';
  // Capacity reports apply date and trunk constraints to overlapping legs.
  // Ordinary call lists and other templates filter by call start and primary route.
  if (useReportSearch && typeof req.query.search === 'string') callFilters.search = req.query.search;
  const scope = buildReportWhereClause(reportType ?? 'detailed_calls', callFilters);
  baseWhere.push(scope.whereSql);
  baseParams.push(...scope.params);

  if (!useReportSearch && typeof req.query.search === 'string' && req.query.search.trim()) {
    const rawTerm = req.query.search.trim();
    const searchField = typeof req.query.searchField === 'string' ? req.query.searchField : 'any';
    const searchOp = typeof req.query.searchOp === 'string' ? req.query.searchOp : 'contains';

    const matchOp = searchOp === 'exact' ? '= ?' : likeLiteral;
    const matchVal = literalSearch(rawTerm, searchOp);

    if (searchField === 'ext') {
      baseWhere.push(`(${callExtExpr} ${matchOp} OR lc.calling_party ${matchOp} OR (lc.direction = 'INTERNAL' AND lc.called_party ${matchOp}))`);
      baseParams.push(matchVal, matchVal, matchVal);
    } else if (searchField === 'party') {
      baseWhere.push(`(lc.called_party ${matchOp} OR COALESCE(lc.dialed_digits, '') ${matchOp} OR COALESCE(lc.normalized_number, '') ${matchOp})`);
      baseParams.push(matchVal, matchVal, matchVal);
    } else if (searchField === 'emp') {
      baseWhere.push(`COALESCE(${effectiveEmpNameSql}, '') ${matchOp}`);
      baseParams.push(matchVal);
    } else if (searchField === 'acct') {
      baseWhere.push(`COALESCE(lc.account_code, '') ${matchOp}`);
      baseParams.push(matchVal);
    } else if (searchField === 'cid') {
      baseWhere.push(`COALESCE(lc.call_identifier, '') ${matchOp}`);
      baseParams.push(matchVal);
    } else {
      baseWhere.push(
        `(lc.calling_party ${matchOp} OR lc.called_party ${matchOp} OR COALESCE(lc.extension_number, '') ${matchOp} OR COALESCE(lc.dialed_digits, '') ${matchOp} OR COALESCE(lc.normalized_number, '') ${matchOp} OR COALESCE(lc.call_identifier, '') ${matchOp} OR COALESCE(lc.account_code, '') ${matchOp} OR COALESCE(${effectiveEmpNameSql}, '') ${matchOp})`
      );
      baseParams.push(matchVal, matchVal, matchVal, matchVal, matchVal, matchVal, matchVal, matchVal);
    }
  }

  const deptScope = getDepartmentScope(req.user);
  if (deptScope.scoped) {
    if (deptScope.departmentId) {
      baseWhere.push('lc.department_id = ?');
      baseParams.push(deptScope.departmentId);
    } else {
      baseWhere.push('1 = 0');
    }
  }

  if (req.query.repeatMin !== undefined) {
    const repeatMin = parsePositiveInt(req.query.repeatMin);
    if (!repeatMin || repeatMin < 2 || repeatMin > 100000000) {
      res.status(400).json({ error: 'Repeated destinations require at least two calls.' });
      return;
    }
    // Scope the aggregate itself, so calls outside the visible department
    // cannot qualify a number. Additional filters narrow the resulting calls.
    const scope = ['1=1'];
    const params: number[] = [];
    if (deptScope.scoped) {
      scope.push('lc.department_id = ?');
      params.push(deptScope.departmentId ?? -1);
    }
    if (req.query.siteId) {
      scope.push('lc.site_id = ?');
      params.push(Number(req.query.siteId));
    }
    baseWhere.push(`lc.direction = 'OUTBOUND' AND (lc.pbx_id, ${alertDestinationSql})
      IN (${repeatedDestinationsSql(scope.join(' AND '))})`);
    baseParams.push(...params, repeatMin);
  }

  const baseWhereSql = baseWhere.join(' AND ');
  const directionAggRows = db
    .prepare(
      `SELECT lc.direction as direction,
              COUNT(*) as count,
              COALESCE(SUM(CASE WHEN lc.outcome = 'ANSWERED' THEN 1 ELSE 0 END), 0) as answeredCount,
              COALESCE(SUM(lc.total_duration_sec), 0) as durationSec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as subscriberChargeCentavos,
              COALESCE(SUM(lc.tax_centavos), 0) as taxCentavos
       FROM logical_calls lc LEFT JOIN employees emp ON emp.id = lc.employee_id
       WHERE ${baseWhereSql}
       GROUP BY lc.direction`
    )
    .all(...baseParams) as Array<{
    direction: string;
    count: number;
    answeredCount: number;
    durationSec: number;
    baseCostCentavos: number;
    subscriberChargeCentavos: number;
    taxCentavos: number;
  }>;

  const emptyBucket = () => ({
    count: 0,
    answeredCount: 0,
    durationSec: 0,
    baseCostCentavos: 0,
    subscriberChargeCentavos: 0,
    taxCentavos: 0,
  });
  const directionSummary = {
    ALL: emptyBucket(),
    OUTBOUND: emptyBucket(),
    INBOUND: emptyBucket(),
    INTERNAL: emptyBucket(),
    PRIVATE_TRUNK: emptyBucket(),
    TRANSIT: emptyBucket(),
    UNKNOWN: emptyBucket(),
  };
  for (const row of directionAggRows) {
    const bucket = {
      count: Number(row.count ?? 0),
      answeredCount: Number(row.answeredCount ?? 0),
      durationSec: Number(row.durationSec ?? 0),
      baseCostCentavos: Number(row.baseCostCentavos ?? 0),
      subscriberChargeCentavos: Number(row.subscriberChargeCentavos ?? 0),
      taxCentavos: Number(row.taxCentavos ?? 0),
    };
    directionSummary.ALL.count += bucket.count;
    directionSummary.ALL.answeredCount += bucket.answeredCount;
    directionSummary.ALL.durationSec += bucket.durationSec;
    directionSummary.ALL.baseCostCentavos += bucket.baseCostCentavos;
    directionSummary.ALL.subscriberChargeCentavos += bucket.subscriberChargeCentavos;
    directionSummary.ALL.taxCentavos += bucket.taxCentavos;
    if (row.direction === 'OUTBOUND' || row.direction === 'INBOUND' || row.direction === 'INTERNAL' || row.direction === 'PRIVATE_TRUNK' ||
        row.direction === 'TRANSIT' || row.direction === 'UNKNOWN') {
      directionSummary[row.direction] = bucket;
    }
  }

  const where = [...baseWhere];
  const params = [...baseParams];
  if (typeof req.query.direction === 'string' && req.query.direction !== 'ALL') {
    const allowedDirections = new Set(['OUTBOUND', 'INBOUND', 'INTERNAL', 'PRIVATE_TRUNK', 'TRANSIT', 'UNKNOWN']);
    if (!allowedDirections.has(req.query.direction)) {
      res.status(400).json({ error: 'Invalid direction query parameter' });
      return;
    }
    where.push('lc.direction = ?');
    params.push(req.query.direction);
  }

  const SORT_COLUMN_MAP: Record<string, string> = {
    started_at: 'lc.started_at',
    duration: 'lc.total_duration_sec',
    base_cost: 'lc.base_cost_centavos',
    charge: 'lc.subscriber_charge_centavos',
    tax: 'lc.tax_centavos',
    total_with_tax: '(lc.subscriber_charge_centavos + lc.tax_centavos)',
  };
  const sortKey = typeof req.query.sortBy === 'string' && Object.hasOwn(SORT_COLUMN_MAP, req.query.sortBy) ? SORT_COLUMN_MAP[req.query.sortBy] : 'lc.started_at';
  const sortDir = req.query.sortDir === 'asc' ? 'ASC' : 'DESC';

  const whereSql = where.join(' AND ');
  const total = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM logical_calls lc LEFT JOIN employees emp ON emp.id = lc.employee_id WHERE ${whereSql}`
      )
      .get(...params) as { cnt: number }
  ).cnt;

  page = Math.min(page, Math.max(1, Math.ceil(total / limit)));
  const offset = (page - 1) * limit;
  const items = db
    .prepare(
      `SELECT lc.*, p.name as pbx_name, s.name as site_name,
              ${callAttributionSql},
              tg.name as trunk_group_name, tg.group_code as trunk_group_code,
              ac.description as account_code_description, ac.billable as account_code_billable,
              (SELECT tp.name FROM call_charges ch LEFT JOIN tariff_plans tp ON tp.id = ch.tariff_plan_id WHERE ch.logical_call_id = lc.id ORDER BY ch.id DESC LIMIT 1) as tariff_plan_name,
              (SELECT rv.version_name FROM call_charges ch LEFT JOIN rate_versions rv ON rv.id = ch.rate_version_id WHERE ch.logical_call_id = lc.id ORDER BY ch.id DESC LIMIT 1) as rate_version_name,
              (SELECT rv.effective_from FROM call_charges ch LEFT JOIN rate_versions rv ON rv.id = ch.rate_version_id WHERE ch.logical_call_id = lc.id ORDER BY ch.id DESC LIMIT 1) as rate_version_effective_from,
              (SELECT COALESCE(dp.rate_name, CASE WHEN json_valid(ch.trace_json) THEN json_extract(ch.trace_json, '$.matchedRateName') END) FROM call_charges ch LEFT JOIN digit_patterns dp ON dp.id = ch.digit_pattern_id WHERE ch.logical_call_id = lc.id ORDER BY ch.id DESC LIMIT 1) as matched_rule_name,
              (SELECT COALESCE(dp.pattern, CASE WHEN json_valid(ch.trace_json) THEN json_extract(ch.trace_json, '$.matchedPattern') END) FROM call_charges ch LEFT JOIN digit_patterns dp ON dp.id = ch.digit_pattern_id WHERE ch.logical_call_id = lc.id ORDER BY ch.id DESC LIMIT 1) as matched_pattern
       FROM logical_calls lc
       JOIN pbx_systems p ON p.id = lc.pbx_id
       JOIN sites s ON s.id = lc.site_id
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       LEFT JOIN departments d ON d.id = lc.department_id
       LEFT JOIN trunk_groups tg ON tg.id = lc.trunk_group_id
       ${accountCodeJoinSql}
       WHERE ${whereSql}
       ORDER BY ${sortKey} ${sortDir}, lc.id ${sortDir}
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  res.json({
    items,
    total,
    page,
    limit,
    directionCounts: {
      ALL: directionSummary.ALL.count,
      OUTBOUND: directionSummary.OUTBOUND.count,
      INBOUND: directionSummary.INBOUND.count,
      INTERNAL: directionSummary.INTERNAL.count,
      PRIVATE_TRUNK: directionSummary.PRIVATE_TRUNK.count,
    },
    directionSummary,
  });
});

// MiVB stores the egress in trunk_number. A second, incoming channel is
// observable on tandem calls even if neither group has been configured yet.
// Keep the logical call as the counting and authorization boundary.
const observedTrunksSql = `
  SELECT id AS call_id, pbx_id, trunk_identifier AS value, started_at FROM logical_calls
  UNION ALL
  SELECT COALESCE(logical_call_id, -raw_record_id), pbx_id, trunk_number, started_at FROM call_legs
  UNION ALL
  SELECT id, pbx_id, calling_party, started_at FROM logical_calls
    WHERE calling_party GLOB '[TtXxCc][0-9]*' AND called_party GLOB '[TtXxCc][0-9]*'
  UNION ALL
  SELECT COALESCE(logical_call_id, -raw_record_id), pbx_id, calling_party, started_at FROM call_legs
    WHERE calling_party GLOB '[TtXxCc][0-9]*' AND called_party GLOB '[TtXxCc][0-9]*'`;

apiRouter.get('/calls/exceptions', requireAuth, (req, res) => {
  const view = typeof req.query.view === 'string' ? req.query.view : 'unknown_extensions';
  if (!['unknown_extensions', 'unknown_trunks', 'unknown_account_codes', 'zero_usage'].includes(view)) {
    res.status(400).json({ error: 'Invalid view query parameter.' });
    return;
  }

  let page = 1;
  if (req.query.page !== undefined && req.query.page !== '') {
    const parsedPage = parsePositiveInt(req.query.page);
    if (!parsedPage) {
      res.status(400).json({ error: 'Invalid page query parameter' });
      return;
    }
    page = parsedPage;
  }
  let limit = 25;
  if (req.query.limit !== undefined && req.query.limit !== '') {
    const parsedLimit = parsePositiveInt(req.query.limit);
    if (!parsedLimit) {
      res.status(400).json({ error: 'Invalid limit query parameter' });
      return;
    }
    limit = Math.min(100, Math.max(10, parsedLimit));
  }

  let siteId: number | null = null;
  if (req.query.siteId !== undefined && req.query.siteId !== '') {
    siteId = parsePositiveInt(req.query.siteId);
    if (!siteId) {
      res.status(400).json({ error: 'Invalid siteId query parameter' });
      return;
    }
  }
  if (req.query.startDate !== undefined && req.query.startDate !== '' && !isValidIsoDate(req.query.startDate)) {
    res.status(400).json({ error: 'Invalid startDate query parameter (expected YYYY-MM-DD)' });
    return;
  }
  if (req.query.endDate !== undefined && req.query.endDate !== '' && !isValidIsoDate(req.query.endDate)) {
    res.status(400).json({ error: 'Invalid endDate query parameter (expected YYYY-MM-DD)' });
    return;
  }
  const startDate = typeof req.query.startDate === 'string' && req.query.startDate ? req.query.startDate : '';
  const endDate = typeof req.query.endDate === 'string' && req.query.endDate ? req.query.endDate : '';
  if (startDate && endDate && startDate > endDate) {
    res.status(400).json({ error: 'Start date must be on or before end date.' });
    return;
  }
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const deptScope = getDepartmentScope(req.user);

  if (view === 'unknown_trunks' || view === 'unknown_account_codes') {
    const trunk = view === 'unknown_trunks';
    const where = ["TRIM(src.value) != ''", "UPPER(TRIM(src.value)) NOT IN ('SYSTEM', 'UNKNOWN')"];
    const params: Array<string | number | null> = [];
    if (deptScope.scoped) {
      where.push('lc.department_id = ?');
      params.push(deptScope.departmentId ?? null);
    }
    if (siteId) {
      where.push('lc.site_id = ?');
      params.push(siteId);
    }
    if (startDate) {
      where.push('lc.started_at >= ?');
      params.push(startDate);
    }
    if (endDate) {
      where.push("lc.started_at < date(?, '+1 day')");
      params.push(endDate);
    }
    if (search) {
      where.push(`(src.value ${likeLiteral} OR p.name ${likeLiteral} OR s.name ${likeLiteral})`);
      params.push(...Array(3).fill(literalSearch(search)));
    }
    // Include secondary legs on transferred calls. Count each logical call only once per identifier.
    const grouped = `
      WITH src AS (${trunk ? observedTrunksSql : `
        SELECT id AS call_id, pbx_id, account_code AS value FROM logical_calls
        UNION ALL
        SELECT logical_call_id, pbx_id, account_code FROM call_legs WHERE logical_call_id IS NOT NULL`})
      SELECT ${trunk ? 'src.pbx_id' : 'NULL'} AS pbxId,
             ${trunk ? 'p.name' : 'NULL'} AS pbxName, ${trunk ? 's.name' : 'NULL'} AS siteName,
             ${trunk ? 'UPPER(TRIM(src.value))' : 'MIN(TRIM(src.value))'} AS identifier,
             COUNT(DISTINCT lc.id) AS callCount, MIN(lc.started_at) AS firstSeenAt, MAX(lc.started_at) AS lastSeenAt
      FROM src JOIN logical_calls lc ON lc.id = src.call_id
      JOIN pbx_systems p ON p.id = src.pbx_id JOIN sites s ON s.id = p.site_id
      WHERE ${where.join(' AND ')}
        AND NOT EXISTS (${trunk
          ? 'SELECT 1 FROM trunks t WHERE t.pbx_id = src.pbx_id AND UPPER(TRIM(t.trunk_identifier)) = UPPER(TRIM(src.value))'
          : 'SELECT 1 FROM account_codes a WHERE LOWER(TRIM(a.code)) = LOWER(TRIM(src.value))'})
      GROUP BY ${trunk ? 'src.pbx_id,' : ''} UPPER(TRIM(src.value))
      ORDER BY callCount DESC, lastSeenAt DESC, identifier, pbxId`;
    const { total } = db.prepare(`SELECT COUNT(*) AS total FROM (${grouped})`).get(...params) as { total: number };
    page = Math.min(page, Math.max(1, Math.ceil(total / limit)));
    const items = db.prepare(grouped + ' LIMIT ? OFFSET ?').all(...params, limit, (page - 1) * limit);
    res.json({ view, items, page, total, limit });
    return;
  }

  if (view === 'unknown_extensions') {
    const exceptionType = typeof req.query.exceptionType === 'string' ? req.query.exceptionType : 'ALL';
    if (!['ALL', 'missing_directory', 'unassigned_on_date'].includes(exceptionType)) {
      res.status(400).json({ error: 'Invalid exceptionType query parameter' });
      return;
    }

    const extCandidatesCte = `
      WITH ext_candidates AS (
        SELECT lc.id as call_id, lc.pbx_id, lc.site_id, lc.department_id, lc.started_at,
               lc.total_duration_sec, lc.subscriber_charge_centavos, lc.tax_centavos, lc.calling_party, lc.called_party,
               lc.dialed_digits, lc.direction, ${callExtExpr} as candidate_ext
        FROM logical_calls lc
        UNION ALL
        SELECT lc.id as call_id, lc.pbx_id, lc.site_id, lc.department_id, lc.started_at,
               lc.total_duration_sec, lc.subscriber_charge_centavos, lc.tax_centavos, lc.calling_party, lc.called_party,
               lc.dialed_digits, lc.direction, TRIM(lc.called_party) as candidate_ext
        FROM logical_calls lc
        WHERE lc.direction = 'INTERNAL'
          AND TRIM(COALESCE(lc.called_party, '')) != ''
          AND TRIM(lc.called_party) != ${callExtExpr}
      )
    `;

    const candExpr = 'lc.candidate_ext';
    const baseWhere: string[] = [
      `${candExpr} != ''`,
      `UPPER(${candExpr}) NOT IN ('SYSTEM', 'UNKNOWN')`,
      `${candExpr} NOT GLOB '[TtXxCc][0-9]*'`,
    ];
    const baseParams: unknown[] = [];

    // Keep a selected summary row separate from the free-text filter.
    if (req.query.exceptionPbx !== undefined || req.query.exceptionExt !== undefined) {
      const controller = parsePositiveInt(req.query.exceptionPbx);
      const number = typeof req.query.exceptionExt === 'string' ? req.query.exceptionExt.trim() : '';
      if (!controller || !number) {
        res.status(400).json({ error: 'Select both a PBX and an extension for the exception group.' });
        return;
      }
      baseWhere.push('lc.pbx_id = ?', `${candExpr} = ?`);
      baseParams.push(controller, number);
    }
    if (siteId) {
      baseWhere.push('lc.site_id = ?');
      baseParams.push(siteId);
    }
    if (startDate) {
      baseWhere.push('lc.started_at >= ?');
      baseParams.push(startDate);
    }
    if (endDate) {
      baseWhere.push("lc.started_at < date(?, '+1 day')");
      baseParams.push(endDate);
    }
    if (search) {
      const q = literalSearch(search);
      baseWhere.push(
        `(${candExpr} ${likeLiteral} OR lc.calling_party ${likeLiteral} OR lc.called_party ${likeLiteral} OR COALESCE(lc.dialed_digits, '') ${likeLiteral} OR p.name ${likeLiteral})`
      );
      baseParams.push(q, q, q, q, q);
    }
    if (deptScope.scoped) {
      if (deptScope.departmentId) {
        baseWhere.push('lc.department_id = ?');
        baseParams.push(deptScope.departmentId);
      } else {
        baseWhere.push('1 = 0');
      }
    }

    const missingDirCond = `NOT EXISTS (SELECT 1 FROM extensions ext WHERE ext.pbx_id = lc.pbx_id AND TRIM(ext.extension_number) = ${candExpr})`;
    const allUnknownCond = `NOT EXISTS (
      SELECT 1 FROM extensions ext JOIN extension_assignments ea ON ea.extension_id = ext.id
      WHERE ext.pbx_id = lc.pbx_id AND TRIM(ext.extension_number) = ${candExpr}
        AND ea.effective_from <= substr(lc.started_at, 1, 10)
        AND (ea.effective_to IS NULL OR ea.effective_to >= substr(lc.started_at, 1, 10)))`;
    const baseWhereSql = [...baseWhere, allUnknownCond].join(' AND ');

    // An internal call may have two affected desks. Count it once per
    // summary metric, while retaining both actionable rows for pagination.
    const aggRow = db.prepare(
      `${extCandidatesCte}, exceptions AS MATERIALIZED (
         SELECT lc.call_id, lc.pbx_id, ${candExpr} AS number, ${missingDirCond} AS missing
         FROM ext_candidates lc
         JOIN pbx_systems p ON p.id = lc.pbx_id
         WHERE ${baseWhereSql}
       )
       SELECT COUNT(DISTINCT call_id) AS totalCalls,
              COUNT(DISTINCT call_id) FILTER (WHERE missing) AS missingDirectoryCalls,
              COUNT(DISTINCT call_id) FILTER (WHERE NOT missing) AS unassignedOnDateCalls,
              COUNT(DISTINCT pbx_id || ':' || number) AS distinctExtensions,
              COUNT(*) AS rows, COUNT(*) FILTER (WHERE missing) AS missingRows
       FROM exceptions`
    ).get(...baseParams) as {
      totalCalls: number;
      missingDirectoryCalls: number;
      unassignedOnDateCalls: number;
      distinctExtensions: number;
      rows: number;
      missingRows: number;
    };

    const total = exceptionType === 'missing_directory' ? aggRow.missingRows
      : exceptionType === 'unassigned_on_date' ? aggRow.rows - aggRow.missingRows : aggRow.rows;
    const whereSql = exceptionType === 'ALL' ? baseWhereSql
      : `${baseWhereSql} AND ${exceptionType === 'missing_directory' ? '' : 'NOT '}(${missingDirCond})`;
    page = Math.min(page, Math.max(1, Math.ceil(total / limit)));
    const offset = (page - 1) * limit;
    // An unassigned desk has no visible holder on the call date. Its label
    // and other assignment windows may belong to another department.
    const directoryLabelSql = deptScope.scoped ? 'NULL' : `(SELECT ext.label FROM extensions ext WHERE ext.pbx_id = lc.pbx_id AND TRIM(ext.extension_number) = ${candExpr} LIMIT 1)`;
    const otherAssignmentSql = deptScope.scoped ? 'NULL' : `(SELECT e2.full_name || ' (' || ea2.effective_from || ' to ' || COALESCE(ea2.effective_to, 'present') || ')'
                 FROM extensions ext2
                 JOIN extension_assignments ea2 ON ea2.extension_id = ext2.id
                 JOIN employees e2 ON e2.id = ea2.employee_id
                 WHERE ext2.pbx_id = lc.pbx_id AND TRIM(ext2.extension_number) = ${candExpr}
                 ORDER BY ea2.effective_from DESC LIMIT 1)`;
    const summaryByExtension = db
      .prepare(
        `${extCandidatesCte}
         SELECT lc.pbx_id as pbxId, p.site_id as siteId, MIN(lc.started_at) as firstSeenAt,
                p.name as pbxName,
                s.name as siteName,
                ${candExpr} as extensionNumber,
                CASE WHEN ${missingDirCond} THEN 'missing_directory' ELSE 'unassigned_on_date' END as exceptionCode,
                CASE WHEN ${missingDirCond} THEN 'Missing from directory' ELSE 'No active assignment on call date' END as exceptionReason,
                ${directoryLabelSql} as directoryLabel,
                COUNT(*) as callCount,
                COALESCE(SUM(lc.total_duration_sec), 0) as totalDurationSec,
                COALESCE(SUM(lc.subscriber_charge_centavos), 0) as subscriberChargeCentavos,
                COALESCE(SUM(lc.tax_centavos), 0) as taxCentavos,
                MAX(lc.started_at) as lastSeenAt
         FROM ext_candidates lc
         JOIN pbx_systems p ON p.id = lc.pbx_id
         JOIN sites s ON s.id = lc.site_id
         WHERE ${whereSql}
         GROUP BY lc.pbx_id, ${candExpr}, exceptionCode
         ORDER BY callCount DESC, lastSeenAt DESC, pbxId, extensionNumber
         LIMIT 50`
      )
      .all(...baseParams);

    const items = db
      .prepare(
        `${extCandidatesCte}
         SELECT logical.*, p.name as pbx_name, s.name as site_name,
                emp.full_name as employee_name, d.name as department_name,
                tg.name as trunk_group_name, tg.group_code as trunk_group_code,
                ${candExpr} as resolved_extension,
                CASE WHEN ${missingDirCond} THEN 'missing_directory' ELSE 'unassigned_on_date' END as exception_code,
                CASE WHEN ${missingDirCond} THEN 'Missing from directory' ELSE 'No active assignment on call date' END as exception_reason,
                ${directoryLabelSql} as directory_label,
                ${otherAssignmentSql} as nearest_assignment
         FROM ext_candidates lc
         JOIN logical_calls logical ON logical.id = lc.call_id
         JOIN pbx_systems p ON p.id = logical.pbx_id
         JOIN sites s ON s.id = logical.site_id
         LEFT JOIN employees emp ON emp.id = logical.employee_id
         LEFT JOIN departments d ON d.id = logical.department_id
         LEFT JOIN trunk_groups tg ON tg.id = logical.trunk_group_id
         WHERE ${whereSql}
         ORDER BY logical.started_at DESC, logical.id DESC, ${candExpr}
         LIMIT ? OFFSET ?`
      )
      .all(...baseParams, limit, offset);

    res.json({
      view: 'unknown_extensions',
      summary: {
        totalCalls: Number(aggRow?.totalCalls ?? 0),
        missingDirectoryCalls: Number(aggRow?.missingDirectoryCalls ?? 0),
        unassignedOnDateCalls: Number(aggRow?.unassignedOnDateCalls ?? 0),
        distinctExtensions: Number(aggRow?.distinctExtensions ?? 0),
      },
      summaryByExtension,
      items,
      total,
      page,
      limit,
    });
    return;
  }

  // Zero Usage View
  const silenceFilter = typeof req.query.silenceFilter === 'string' ? req.query.silenceFilter : 'ALL';
  if (!['ALL', 'genuine', 'gap'].includes(silenceFilter)) {
    res.status(400).json({ error: 'Invalid silenceFilter query parameter' });
    return;
  }

  const todayIso = getBusinessTodayIso(siteId ? { siteId } : undefined);
  let periodStart = startDate;
  let periodEnd = endDate;
  if (!periodStart && !periodEnd) {
    const activePeriod = db
      .prepare(
        `SELECT start_date, end_date FROM billing_periods
         ORDER BY (? BETWEEN start_date AND end_date) DESC, (status = 'open') DESC, start_date DESC LIMIT 1`
      )
      .get(todayIso) as { start_date: string; end_date: string } | undefined;
    if (activePeriod) {
      periodStart = activePeriod.start_date;
      periodEnd = activePeriod.end_date;
    } else {
      const thirtyDaysAgo = new Date(Date.parse(`${todayIso}T00:00:00Z`) - 30 * 86400 * 1000).toISOString().slice(0, 10);
      periodStart = thirtyDaysAgo;
      periodEnd = todayIso;
    }
  } else if (periodStart && !periodEnd) {
    periodEnd = todayIso >= periodStart ? todayIso : periodStart;
  } else if (!periodStart && periodEnd) {
    const d = new Date(`${periodEnd}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 30);
    periodStart = d.toISOString().slice(0, 10);
  }

  const periodEndExclusive = `${periodEnd}T24:00:00`;

  const deptFilter = deptScope.scoped ? 'AND lc.department_id = ?' : '';
  const deptParams = deptScope.scoped ? [deptScope.departmentId] : [];
  // Start from assigned-extension inventory overlapping [periodStart, periodEnd]
  const invWhere: string[] = [
    'ea.effective_from <= ?',
    '(ea.effective_to IS NULL OR ea.effective_to >= ?)',
  ];
  const invParams: unknown[] = [periodEnd, periodStart];

  if (siteId) {
    invWhere.push('p.site_id = ?');
    invParams.push(siteId);
  }
  let departmentFilter: number | 'unassigned' | null = null;
  if (req.query.departmentId !== undefined && req.query.departmentId !== '' && req.query.departmentId !== 'ALL') {
    if (req.query.departmentId === 'unassigned') {
      departmentFilter = 'unassigned';
      invWhere.push('emp.department_id IS NULL');
    } else {
      const deptId = parsePositiveInt(req.query.departmentId);
      if (!deptId) {
        res.status(400).json({ error: 'Invalid departmentId query parameter' });
        return;
      }
      departmentFilter = deptId;
      invWhere.push('emp.department_id = ?');
      invParams.push(deptId);
    }
  }
  if (search) {
    const q = literalSearch(search);
    invWhere.push(
      `(ext.extension_number ${likeLiteral} OR COALESCE(${holderLabelSql}, '') ${likeLiteral} OR emp.full_name ${likeLiteral} OR COALESCE(d.name, '') ${likeLiteral} OR s.name ${likeLiteral})`
    );
    invParams.push(q, q, q, q, q);
  }
  if (deptScope.scoped) {
    if (deptScope.departmentId) {
      invWhere.push('emp.department_id = ?');
      invParams.push(deptScope.departmentId);
    } else {
      invWhere.push('1 = 0');
    }
  }

  const invWhereSql = invWhere.join(' AND ');
  const restrictInventory = deptScope.scoped || departmentFilter !== null;
  // Enterprise usage is desk-wide, including calls on unassigned days.
  // Department views only count activity on matching assignments. For quiet
  // desks, history before the period always belongs to the listed assignment.
  const assignmentWindow = `a.started_at >= i.effectiveFrom
           AND (i.effectiveTo IS NULL OR substr(a.started_at,1,10) <= i.effectiveTo)`;
  const inventoryRows = db
    .prepare(
      `WITH inventory AS MATERIALIZED (
         SELECT ext.id as extensionId,
                ext.pbx_id as pbxId,
                p.name as pbxName,
                p.site_id as siteId,
                s.name as siteName,
                s.site_code as siteCode,
                TRIM(ext.extension_number) as extensionNumber,
                ${holderLabelSql} as extensionLabel,
                ext.extension_type as extensionType,
                emp.id as employeeId,
                emp.employee_code as employeeCode,
                emp.full_name as employeeName,
                emp.department_id as departmentId,
                COALESCE(d.name, 'Unassigned') as departmentName,
                ea.effective_from as effectiveFrom,
                ea.effective_to as effectiveTo
         FROM extensions ext
         JOIN pbx_systems p ON p.id = ext.pbx_id
         JOIN sites s ON s.id = p.site_id
         JOIN extension_assignments ea ON ea.extension_id = ext.id
         JOIN employees emp ON emp.id = ea.employee_id
         LEFT JOIN departments d ON d.id = emp.department_id
         WHERE ${invWhereSql}
       ), eligible AS NOT MATERIALIZED (
         SELECT lc.id, lc.pbx_id, lc.started_at, ${callExtExpr} AS number,
                lc.direction, lc.called_party, lc.leg_count
         FROM logical_calls lc
         WHERE lc.started_at >= (SELECT MIN(MIN(effectiveFrom), ?) FROM inventory)
           AND lc.started_at < ? AND lc.pbx_id IN (SELECT pbxId FROM inventory) ${deptFilter}
       ), participants AS (
         SELECT pbx_id, started_at, number FROM eligible
         UNION ALL
         SELECT pbx_id, started_at, TRIM(called_party) FROM eligible WHERE direction='INTERNAL'
         UNION ALL
         SELECT e.pbx_id, e.started_at, TRIM(cl.calling_party)
         FROM eligible e JOIN call_legs cl ON e.id=cl.logical_call_id
         WHERE e.leg_count>1 AND cl.record_type='call'
         UNION ALL
         SELECT e.pbx_id, e.started_at, TRIM(cl.called_party)
         FROM eligible e JOIN call_legs cl ON e.id=cl.logical_call_id
         WHERE e.leg_count>1 AND cl.record_type='call'
       ), activity AS (
         SELECT i.extensionId, i.effectiveFrom, MAX(a.started_at) AS lastCallAt
         FROM participants a JOIN inventory i ON i.pbxId=a.pbx_id AND i.extensionNumber=a.number
         WHERE a.number != '' AND a.number NOT GLOB '[TtXxCc][0-9]*'
           AND ((${assignmentWindow})${restrictInventory ? '' : ' OR a.started_at >= ?'})
         GROUP BY i.extensionId, i.effectiveFrom
       )
       SELECT i.*, a.lastCallAt FROM inventory i LEFT JOIN activity a
         ON a.extensionId=i.extensionId AND a.effectiveFrom=i.effectiveFrom
       ORDER BY i.extensionId, i.effectiveFrom DESC`
    )
    .all(...invParams, periodStart, periodEndExclusive, ...deptParams, ...(restrictInventory ? [] : [periodStart])) as Array<{
    extensionId: number;
    pbxId: number;
    pbxName: string;
    siteId: number;
    siteName: string;
    siteCode: string;
    extensionNumber: string;
    extensionLabel: string | null;
    extensionType: string;
    employeeId: number;
    employeeCode: string;
    employeeName: string;
    departmentId: number | null;
    departmentName: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    lastCallAt: string | null;
  }>;

  // Only the collection signal may use all traffic on a shared PBX. Never
  // include another department's volumes or unrelated controllers in diagnostics.
  const eligiblePbxs = new Set(inventoryRows.map((row) => row.pbxId));
  const visibleDepartment = deptScope.scoped ? deptScope.departmentId : departmentFilter;
  const visibleCalls = visibleDepartment === 'unassigned' ? 'WHERE lc.department_id IS NULL'
    : restrictInventory ? 'WHERE lc.department_id = ?' : '';
  const siteWhere = siteId ? 'WHERE s.id = ?' : '';
  const siteList = db
    .prepare(`SELECT s.id, s.name, s.site_code FROM sites s ${siteWhere} ORDER BY s.name ASC`)
    .all(...(siteId ? [siteId] : [])) as Array<{ id: number; name: string; site_code: string }>;

  const pbxStats = db
    .prepare(
      `WITH traffic AS (
         SELECT lc.pbx_id, COUNT(*) ${visibleCalls ? `FILTER (${visibleCalls})` : ''} AS calls_in_period
         FROM logical_calls lc WHERE lc.started_at >= ? AND lc.started_at < ?
         ${siteId ? 'AND lc.site_id = ?' : ''}
         GROUP BY lc.pbx_id
       ), gaps AS (
         SELECT pbx_id, COUNT(*) AS events FROM pbx_connection_events
         WHERE event_type IN ('error', 'disconnected') AND occurred_at >= ? AND occurred_at < ?
         GROUP BY pbx_id
       ), errors AS (
         SELECT pbx_id, COUNT(*) AS unresolved FROM smdr_parse_errors WHERE resolved = 0 GROUP BY pbx_id
       )
       SELECT p.id, p.site_id, p.name, p.status, p.collection_enabled, p.last_record_at,
              t.pbx_id IS NOT NULL AS collected, COALESCE(t.calls_in_period,0) AS calls_in_period,
              COALESCE(e.unresolved,0) AS unresolved_parse_errors, COALESCE(g.events,0) AS gap_events_in_period
       FROM pbx_systems p
       LEFT JOIN traffic t ON t.pbx_id=p.id
       LEFT JOIN gaps g ON g.pbx_id=p.id
       LEFT JOIN errors e ON e.pbx_id=p.id
       ${siteId ? 'WHERE p.site_id = ?' : ''}
       ORDER BY p.id ASC`
    )
    .all(
      ...(restrictInventory && visibleDepartment !== 'unassigned' ? [visibleDepartment] : []),
      periodStart, periodEndExclusive, ...(siteId ? [siteId] : []),
      periodStart, periodEndExclusive, ...(siteId ? [siteId] : [])
    ) as Array<{
    id: number;
    site_id: number;
    name: string;
    status: string;
    collection_enabled: number;
    last_record_at: string | null;
    collected: number;
    calls_in_period: number;
    unresolved_parse_errors: number;
    gap_events_in_period: number;
  }>;

  const controllers = new Map<number, typeof pbxStats>();
  for (const pbx of pbxStats) {
    if (restrictInventory && !eligiblePbxs.has(pbx.id)) continue;
    const group = controllers.get(pbx.site_id) ?? [];
    group.push(pbx);
    controllers.set(pbx.site_id, group);
  }
  const pbxGapMap = new Map<number, string[]>();
  const siteGaps = siteList.filter((site) => !restrictInventory || controllers.has(site.id)).map((site) => {
    const sitePbxs = controllers.get(site.id) ?? [];
    const noTraffic = !sitePbxs.some((p) => p.collected);
    const silence = restrictInventory ? 'No SMDR calls collected on matching PBXs in period'
      : 'Zero SMDR calls collected site-wide in period';
    const reasons: string[] = [];
    const callsInPeriod = sitePbxs.reduce((sum, p) => sum + Number(p.calls_in_period || 0), 0);
    const connectedPbxCount = sitePbxs.filter((p) => p.status === 'connected').length;
    const enabledPbxCount = sitePbxs.filter((p) => p.collection_enabled === 1).length;
    let lastRecordAt: string | null = null;

    for (const p of sitePbxs) {
      const pReasons: string[] = [];
      if (p.last_record_at && (!lastRecordAt || p.last_record_at > lastRecordAt)) {
        lastRecordAt = p.last_record_at;
      }
      if (p.collection_enabled === 0) {
        pReasons.push(`${p.name}: SMDR collection disabled`);
      }
      if (p.status === 'error') {
        pReasons.push(`${p.name}: collector socket/stream error`);
      }
      if (!p.collected) {
        if (p.status === 'disconnected') {
          pReasons.push(`${p.name}: disconnected with zero calls captured in period`);
        } else if (!p.last_record_at) {
          pReasons.push(`${p.name}: no SMDR records ever received`);
        } else if (p.last_record_at.slice(0, 10) < periodStart) {
          pReasons.push(`${p.name}: stale stream (last record ${p.last_record_at.slice(0, 10)})`);
        }
        if (Number(p.unresolved_parse_errors || 0) > 0) {
          pReasons.push(`${p.name}: ${p.unresolved_parse_errors} unresolved SMDR parse error(s)`);
        }
      }
      if (Number(p.gap_events_in_period || 0) > 0 && !p.collected) {
        pReasons.push(`${p.name}: collector disconnect/error event logged during period`);
      }
      pbxGapMap.set(p.id, noTraffic && !pReasons.length ? [silence] : pReasons);
      for (const r of pReasons) reasons.push(r);
    }

    if (sitePbxs.length === 0) {
      reasons.push('No PBX collector configured for this site');
    } else if (noTraffic && !reasons.some((r) => r.includes('zero calls') || r.includes('never received'))) {
      reasons.push(silence);
    }

    const uniqueReasons = Array.from(new Set(reasons));
    return {
      siteId: site.id,
      siteName: site.name,
      siteCode: site.site_code,
      pbxCount: sitePbxs.length,
      connectedPbxCount,
      enabledPbxCount,
      callsInPeriod,
      lastRecordAt,
      hasCollectionGap: uniqueReasons.length > 0,
      gapReasons: uniqueReasons,
    };
  });
  // Show the latest matching holder once, unless any eligible row was active.
  const activeIds = new Set<number>();
  const inventory = new Map<number, typeof inventoryRows[number]>();
  for (const row of inventoryRows) {
    if (row.lastCallAt && row.lastCallAt >= periodStart) activeIds.add(row.extensionId);
    if (!inventory.has(row.extensionId)) inventory.set(row.extensionId, row);
  }

  const allZeroUsage = Array.from(inventory.values())
    .filter((r) => !activeIds.has(r.extensionId))
    .map((r) => {
      const gapReasons = pbxGapMap.get(r.pbxId) ?? [];
      const hasCollectionGap = gapReasons.length > 0;
      return {
        ...r,
        callsInPeriod: 0,
        hasCollectionGap,
        silenceClassification: hasCollectionGap ? ('collection_gap' as const) : ('genuine_zero_usage' as const),
        collectionGapReasons: gapReasons,
      };
    });

  const genuineZeroUsageCount = allZeroUsage.filter((r) => !r.hasCollectionGap).length;
  const collectionGapCount = allZeroUsage.filter((r) => r.hasCollectionGap).length;

  const filteredZeroUsage =
    silenceFilter === 'genuine'
      ? allZeroUsage.filter((r) => !r.hasCollectionGap)
      : silenceFilter === 'gap'
        ? allZeroUsage.filter((r) => r.hasCollectionGap)
        : allZeroUsage;

  const total = filteredZeroUsage.length;
  page = Math.min(page, Math.max(1, Math.ceil(total / limit)));
  const offset = (page - 1) * limit;
  const pagedItems = filteredZeroUsage.slice(offset, offset + limit);

  res.json({
    view: 'zero_usage',
    periodStart,
    periodEnd,
    summary: {
      totalAssignedInventory: inventory.size,
      zeroUsageCount: allZeroUsage.length,
      genuineZeroUsageCount,
      collectionGapCount,
      sitesWithGapsCount: siteGaps.filter((s) => s.hasCollectionGap).length,
    },
    siteGaps,
    items: pagedItems,
    total,
    page,
    limit,
  });
});

apiRouter.get('/calls/:id', requireAuth, (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid call record ID.' });
    return;
  }
  const call = db
    .prepare(
      `SELECT lc.*, p.name as pbx_name, p.parser_profile, s.name as site_name,
              ${callAttributionSql},
              cc.code as cost_center_code,
              tg.name as trunk_group_name, tg.group_code as trunk_group_code,
              ac.description as account_code_description, ac.billable as account_code_billable
       FROM logical_calls lc
       JOIN pbx_systems p ON p.id = lc.pbx_id
       JOIN sites s ON s.id = lc.site_id
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       LEFT JOIN departments d ON d.id = lc.department_id
       LEFT JOIN cost_centers cc ON cc.id = lc.cost_center_id
       LEFT JOIN trunk_groups tg ON tg.id = lc.trunk_group_id
       ${accountCodeJoinSql}
       WHERE lc.id = ?`
    )
    .get(id);

  if (!call) {
    res.status(404).json({ error: 'Call record not found.' });
    return;
  }
  const deptScope = getDepartmentScope(req.user);
  if (
    deptScope.scoped &&
    (!deptScope.departmentId || (call as { department_id: number | null }).department_id !== deptScope.departmentId)
  ) {
    res.status(403).json({ error: 'Insufficient permissions for this call record.' });
    return;
  }

  const legs = db
    .prepare(
      `SELECT cl.*, r.raw_text, r.record_length, r.source_type, r.received_at,
          (SELECT tg.trunk_type FROM trunks t JOIN trunk_groups tg ON tg.id = t.trunk_group_id
           WHERE t.pbx_id = cl.pbx_id AND UPPER(TRIM(t.trunk_identifier)) = UPPER(TRIM(cl.trunk_number))
           ORDER BY t.id LIMIT 1) AS trunk_type
       FROM call_legs cl
       LEFT JOIN raw_smdr_records r ON r.id = cl.raw_record_id
       WHERE cl.logical_call_id = ?
       ORDER BY cl.started_at ASC, cl.id ASC`
    )
    .all(id) as Array<{
      id: number; raw_record_id: number; calling_party: string; called_party: string;
      duration_sec: number; completion_status: string; trunk_number: string | null; trunk_type: string | null;
      ani: string | null; transfer_flag: string | null; third_party: string | null;
      call_identifier: string | null; associated_call_id: string | null; call_sequence_id: string | null;
    }>;

  const rawCharges = db
    .prepare(
      `SELECT ch.*, tp.name as tariff_plan_name, tp.tax_percent as plan_tax_percent,
              rv.version_name as rate_version_name, rv.effective_from as rate_version_effective_from, rv.note as rate_version_notes,
              dp.rate_name as rule_rate_name, dp.call_type as rule_call_type, dp.pattern as rule_pattern,
              dp.initial_charge_centavos as rule_initial_charge_centavos,
              dp.initial_interval_sec as rule_initial_interval_sec,
              dp.subsequent_charge_centavos as rule_subsequent_charge_centavos,
              dp.subsequent_interval_sec as rule_subsequent_interval_sec,
              dp.subscriber_markup_pct as rule_subscriber_markup_pct,
              dp.min_duration_sec as rule_min_duration_sec,
              dp.connection_fee_centavos as rule_connection_fee_centavos,
              dp.minimum_charge_centavos as rule_minimum_charge_centavos,
              dp.fixed_fee_centavos as rule_fixed_fee_centavos,
              dp.rounding_mode as rule_rounding_mode,
              dp.time_band as rule_time_band,
              dp.tax_percent as rule_tax_percent
       FROM call_charges ch
       LEFT JOIN tariff_plans tp ON tp.id = ch.tariff_plan_id
       LEFT JOIN rate_versions rv ON rv.id = ch.rate_version_id
       LEFT JOIN digit_patterns dp ON dp.id = ch.digit_pattern_id
       WHERE ch.logical_call_id = ?
       ORDER BY ch.id DESC`
    )
    .all(id) as Array<Record<string, unknown>>;

  const callDur = Number((call as { billable_duration_sec?: number; total_duration_sec?: number }).billable_duration_sec ?? (call as { total_duration_sec?: number }).total_duration_sec ?? 0);

  const charges = rawCharges.map((ch) => {
    let parsedTrace: Record<string, unknown> = {};
    try {
      const parsed: unknown = typeof ch.trace_json === 'string' ? JSON.parse(ch.trace_json) : null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        // Legacy traces can have valid JSON with missing or malformed fields.
        parsedTrace = Object.fromEntries(Object.entries(parsed).filter(([key, value]) =>
          key === 'traceSteps'
            ? Array.isArray(value) && value.every(step => Array.isArray(step) && step.length === 2 &&
                step.every(part => typeof part === 'string'))
            : value === null || ['string', 'number', 'boolean'].includes(typeof value)));
      }
    } catch {
      parsedTrace = {};
    }
    const hasRule = Boolean(ch.digit_pattern_id && ch.rule_rate_name);
    const savedSteps = Array.isArray(parsedTrace.traceSteps) && parsedTrace.traceSteps.length > 0;
    const ruleTax = Number(ch.rule_tax_percent ?? ch.plan_tax_percent ?? 12);
    const calculated = hasRule && !savedSteps
      ? calculateChargeFromRule({
          durationSec: Number.isSafeInteger(parsedTrace.durationSec) ? Number(parsedTrace.durationSec) : callDur,
          initialChargeCentavos: Number(ch.rule_initial_charge_centavos ?? 0),
          initialIntervalSec: Number(ch.rule_initial_interval_sec ?? 60),
          subsequentChargeCentavos: Number(ch.rule_subsequent_charge_centavos ?? 0),
          subsequentIntervalSec: Number(ch.rule_subsequent_interval_sec ?? 60),
          connectionFeeCentavos: Number(ch.rule_connection_fee_centavos ?? 0),
          subscriberMarkupPct: Number(ch.rule_subscriber_markup_pct ?? 0),
          roundingMode: ch.rule_rounding_mode === 'proportional' ? 'proportional' : 'ceil',
          taxPercent: ruleTax,
          minDurationSec: Number(ch.rule_min_duration_sec ?? 1),
          minimumChargeCentavos: Number(ch.rule_minimum_charge_centavos ?? 0),
          fixedFeeCentavos: Number(ch.rule_fixed_fee_centavos ?? 0),
        })
      : null;

    // Current tariff data can differ from the historical bill. A reconstructed
    // breakdown is only usable if all three stored amounts reconcile exactly.
    const recomputed = calculated && calculated.baseCostCentavos === ch.base_cost_centavos &&
      calculated.subscriberChargeCentavos === ch.subscriber_charge_centavos &&
      calculated.taxCentavos === ch.tax_centavos ? calculated : null;
    const breakdownUnavailable = !savedSteps && !recomputed;
    const savedSubtotal = Number(ch.subscriber_charge_centavos);
    const savedTax = Number(ch.tax_centavos);
    // Preserve the API's itemized response even when the original intervals
    // can't be recovered. The subtotal already includes any markup and fees.
    const savedAmounts = [
      ['Recorded carrier cost', fmtPhpCentavos(Number(ch.base_cost_centavos))],
      ['Recorded subscriber subtotal', fmtPhpCentavos(savedSubtotal)],
      ['Recorded VAT', fmtPhpCentavos(savedTax)],
      ['Recorded total incl. VAT', fmtPhpCentavos(savedSubtotal + savedTax)],
    ];

    const enrichedTrace = {
      ...parsedTrace,
      breakdownUnavailable,
      reconstructed: !savedSteps && !!recomputed,
      reason: typeof parsedTrace.reason === 'string' ? parsedTrace.reason : '',
      taxPercent: recomputed ? ruleTax : Number.isFinite(parsedTrace.taxPercent) ? parsedTrace.taxPercent : undefined,
      matchedRateName: parsedTrace.matchedRateName ?? ch.rule_rate_name ?? null,
      matchedPattern: parsedTrace.matchedPattern ?? ch.rule_pattern ?? null,
      matchedCallType: parsedTrace.matchedCallType ?? ch.rule_call_type ?? null,
      initialIntervalSec: parsedTrace.initialIntervalSec ?? (hasRule ? Number(ch.rule_initial_interval_sec) : undefined),
      subsequentIntervalSec: parsedTrace.subsequentIntervalSec ?? (hasRule ? Number(ch.rule_subsequent_interval_sec) : undefined),
      roundingMode: parsedTrace.roundingMode ?? (hasRule ? ch.rule_rounding_mode : undefined),
      subscriberMarkupPct: parsedTrace.subscriberMarkupPct ?? (hasRule ? Number(ch.rule_subscriber_markup_pct) : undefined),
      minimumChargeCentavos: parsedTrace.minimumChargeCentavos ?? (hasRule ? Number(ch.rule_minimum_charge_centavos ?? 0) : 0),
      fixedFeeCentavos:
        typeof parsedTrace.fixedFeeCentavos === 'number' && Number.isFinite(parsedTrace.fixedFeeCentavos)
          ? parsedTrace.fixedFeeCentavos
          : recomputed?.fixedFeeCentavos ?? 0,
      markupAmountCentavos:
        parsedTrace.markupAmountCentavos ??
        recomputed?.markupAmountCentavos ??
        Math.max(
          0,
          Number(ch.subscriber_charge_centavos ?? 0) -
            Number(ch.base_cost_centavos ?? 0) -
            (typeof parsedTrace.fixedFeeCentavos === 'number' && Number.isFinite(parsedTrace.fixedFeeCentavos)
              ? parsedTrace.fixedFeeCentavos
              : recomputed?.fixedFeeCentavos ?? 0)
        ),
      traceSteps:
        savedSteps ? parsedTrace.traceSteps
          : recomputed?.traceSteps ?? savedAmounts,
      totalSubscriberWithTaxCentavos: savedSubtotal + savedTax,
    };

    return {
      ...ch,
      computed_trace: enrichedTrace,
    };
  });

  const correlated = call as { calling_party: string; called_party: string; direction: string; extension_number: string | null;
    leg_count: number; has_transfer: number; has_conference: number;
    base_cost_centavos: number; subscriber_charge_centavos: number; tax_centavos: number };
  const knownCallIds = new Set(legs.map((leg) => leg.call_identifier).filter(Boolean));
  const sequenceByCall = new Map<string, number[]>();
  const gaps: string[] = [];
  if (!legs.length) gaps.push('No MiVB legs are available for this call.');
  if (legs.length < correlated.leg_count) gaps.push('Some correlated leg records are unavailable.');
  if (legs.length === 1 && (correlated.has_transfer || correlated.has_conference || legs[0].transfer_flag)) {
    gaps.push('MiVB reported a transfer or conference but only one leg is available.');
  }
  if (legs.length > 1 && legs.some((leg, index) => leg.third_party &&
      /^[TX]$/i.test(leg.transfer_flag ?? '') &&
      !legs.slice(index + 1).some((next) => next.called_party === leg.third_party || next.calling_party === leg.third_party))) {
    gaps.push('A reported transfer destination is absent from the later legs.');
  }
  if (legs.some((leg) => leg.associated_call_id && !knownCallIds.has(leg.associated_call_id))) {
    gaps.push('An associated Call ID is missing from the captured legs.');
  }
  if (legs.length > 1 && legs.some((leg) => !leg.call_identifier)) {
    gaps.push('Some legs lack a Call ID, so the complete route cannot be established.');
  }
  for (const leg of legs) {
    const token = leg.call_sequence_id?.toUpperCase();
    if (!leg.call_identifier || !token) continue;
    const step = /^\d+$/.test(token) ? Number(token) : /^[A-Z]$/.test(token) ? token.charCodeAt(0) - 64 : null;
    if (step === null) continue;
    const sequence = sequenceByCall.get(leg.call_identifier) ?? [];
    sequence.push(step);
    sequenceByCall.set(leg.call_identifier, sequence);
  }
  if ([...sequenceByCall.values()].some((sequence) => {
    const ordered = [...new Set(sequence)].sort((a, b) => a - b);
    return ordered[0] > 1 || ordered.some((value, index) => index > 0 && value - ordered[index - 1] > 1);
  })) gaps.push('The reported sequence numbers indicate missing legs.');

  const hasCharge = Boolean(correlated.base_cost_centavos || correlated.subscriber_charge_centavos || correlated.tax_centavos);
  const chargeSourceRawId = (charges[0]?.computed_trace as { sourceRawRecordId?: number } | undefined)?.sourceRawRecordId;
  const chargeLeg = hasCharge ? legs.find((leg) => leg.raw_record_id === chargeSourceRawId) : undefined;
  const first = legs[0];
  const firstPartyIsTrunk = first && (first.calling_party === first.trunk_number || /^[TXC]\d/i.test(first.calling_party));
  const origin = isTrunkToTrunk(correlated) ? correlated.extension_number
    : firstPartyIsTrunk ? first.ani || null : first?.calling_party ?? null;
  if (firstPartyIsTrunk && !origin) gaps.push('The first reported party is a trunk and MiVB did not provide caller identification.');
  if (hasCharge && !chargeLeg) gaps.push('The latest charge has no stored link to a reported leg.');

  res.json({
    call, charges, timeline: { origin, chargeLegId: chargeLeg?.id ?? null, gaps },
    legs: legs.map((leg) => {
      const outcome = getSmdrOutcome(leg.completion_status, leg.duration_sec);
      return { ...leg, outcome, answering_extension: outcome === 'ANSWERED' && /^\d{3,7}$/.test(leg.called_party)
        ? leg.called_party : null };
    }),
  });
});

// Interactive Philippine Dialing Classifier
apiRouter.post('/classification/test', requireAuth, (req, res) => {
  const schema = z.object({
    homeAreaCode: z.string().min(2).max(5),
    trunkAccessCode: z.string().max(4).default('9'),
    digitInputMode: z.enum(['user', 'smdr']),
    dialedNumber: z.string(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid classification test payload' });
    return;
  }
  const areaCodes = db
    .prepare(
      'SELECT country_code as countryCode, area_code as areaCode, area_name as areaName, subscriber_length as subscriberLength, status FROM area_codes'
    )
    .all() as AreaCodeRule[];

  const result = classifyPhilippineNumber({
    homeAreaCode: parsed.data.homeAreaCode,
    trunkAccessCode: parsed.data.trunkAccessCode,
    digitInputMode: parsed.data.digitInputMode,
    dialedNumber: parsed.data.dialedNumber,
    areaCodes,
  });
  res.json(result);
});

apiRouter.post('/classification/batch-test', requireAuth, (req, res) => {
  const DEFAULT_SUPPLIED_CASES: Array<{ homeAreaCode: string; digitInputMode: 'user' | 'smdr'; dialedNumber: string; expected: string }> = [
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '912345678', expected: 'LOCAL' },
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '982446888', expected: 'LOCAL' },
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '90284226888', expected: 'LOCAL' },
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '90321234567', expected: 'NDD' },
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '90361234567', expected: 'NDD' },
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '91234567', expected: 'INVALID' },
    { homeAreaCode: '032', digitInputMode: 'user', dialedNumber: '91234567', expected: 'LOCAL' },
    { homeAreaCode: '032', digitInputMode: 'user', dialedNumber: '90321234567', expected: 'LOCAL' },
    { homeAreaCode: '032', digitInputMode: 'user', dialedNumber: '90284226888', expected: 'NDD' },
    { homeAreaCode: '032', digitInputMode: 'user', dialedNumber: '90361234567', expected: 'NDD' },
    { homeAreaCode: '032', digitInputMode: 'user', dialedNumber: '912345678', expected: 'INVALID' },
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '909989448018', expected: 'MOBILE' },
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '90012121234567', expected: 'IDD' },
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '82446888', expected: 'INVALID' },
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '90998944801', expected: 'INVALID' },
    { homeAreaCode: '02', digitInputMode: 'user', dialedNumber: '90991234567', expected: 'INVALID' },
  ];

  const schema = z.object({
    cases: z
      .array(
        z.object({
          homeAreaCode: z.string().min(2).max(5),
          digitInputMode: z.enum(['user', 'smdr']).default('user'),
          dialedNumber: z.string(),
          expected: z.string(),
        })
      )
      .max(64)
      .optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid batch classification test payload' });
    return;
  }

  const areaCodes = db
    .prepare(
      'SELECT country_code as countryCode, area_code as areaCode, area_name as areaName, subscriber_length as subscriberLength, status FROM area_codes'
    )
    .all() as AreaCodeRule[];

  const inputCases = parsed.data.cases?.length ? parsed.data.cases : DEFAULT_SUPPLIED_CASES;
  const results = inputCases.map((tc) => {
    const out = classifyPhilippineNumber({
      homeAreaCode: tc.homeAreaCode,
      trunkAccessCode: '9',
      digitInputMode: tc.digitInputMode,
      dialedNumber: tc.dialedNumber,
      areaCodes,
    });
    return {
      homeAreaCode: tc.homeAreaCode,
      digitInputMode: tc.digitInputMode,
      dialedNumber: tc.dialedNumber,
      expected: tc.expected,
      actual: out.destinationType,
      pass: out.destinationType === tc.expected,
      normalizedDigits: out.normalizedDigits,
      reason: out.reason,
    };
  });

  res.json({
    passed: results.filter((r) => r.pass).length,
    total: results.length,
    results,
  });
});

// Interactive Costing Simulator & Re-Rating
const tariffAmountPhp = z.number().min(0).refine(value => Number.isSafeInteger(phpToCentavos(value)));
const excessiveTariff = 'Charges are too large to calculate safely in centavos. Reduce the rate or increase the interval.';

apiRouter.post('/rating/preview', requireAuth, (req, res) => {
  const schema = z.object({
    durationSec: z.number().int().min(0).max(86400),
    initialChargePhp: tariffAmountPhp,
    initialIntervalSec: z.number().int().min(1),
    subsequentChargePhp: tariffAmountPhp,
    subsequentIntervalSec: z.number().int().min(1),
    connectionFeePhp: tariffAmountPhp.default(0),
    minimumChargePhp: tariffAmountPhp.default(0),
    minDurationSec: z.number().int().min(0).default(0),
    subscriberMarkupPct: z.number().min(0).max(500).default(15),
    fixedFeePhp: tariffAmountPhp.default(0),
    roundingMode: z.enum(['ceil', 'proportional']).default('ceil'),
    taxPercent: z.number().min(0).max(50).default(12),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid rating parameters' });
    return;
  }
  const d = parsed.data;
  const result = calculateChargeFromRule({
    durationSec: d.durationSec,
    initialChargeCentavos: phpToCentavos(d.initialChargePhp),
    initialIntervalSec: d.initialIntervalSec,
    subsequentChargeCentavos: phpToCentavos(d.subsequentChargePhp),
    subsequentIntervalSec: d.subsequentIntervalSec,
    connectionFeeCentavos: phpToCentavos(d.connectionFeePhp),
    minimumChargeCentavos: phpToCentavos(d.minimumChargePhp),
    minDurationSec: d.minDurationSec,
    subscriberMarkupPct: d.subscriberMarkupPct,
    fixedFeeCentavos: phpToCentavos(d.fixedFeePhp),
    roundingMode: d.roundingMode,
    taxPercent: d.taxPercent,
  });
  if (!Number.isSafeInteger(result.subscriberChargeCentavos + result.taxCentavos)) {
    res.status(400).json({ error: excessiveTariff });
    return;
  }
  res.json(result);
});

apiRouter.post('/rating/rerate', requireAuth, requireRole('Billing Administrator', 'System Administrator'), (req, res) => {
  // Trunk sync targets all open calls. Never widen an invalid scope to that default.
  const schema = z.strictObject({
    requestKey: z.string().regex(/^[a-f0-9]{32}$/).optional(),
    callIds: z.array(z.number().int().positive()).min(1).max(500).optional(),
    periodId: z.number().int().positive().optional(),
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().optional(),
    onlyUnrated: z.boolean().optional(),
    useCurrentActiveTariff: z.boolean().optional(),
    overrideReason: z.string().trim().max(240).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid rerate payload' });
    return;
  }
  const { requestKey, ...selection } = parsed.data;
  const { periodId, startDate, endDate, callIds, onlyUnrated } = selection;
  if (Boolean(startDate) !== Boolean(endDate) || (startDate && endDate && startDate > endDate)) {
    res.status(400).json({ error: 'Provide both start and end dates in chronological order.' });
    return;
  }
  const period = periodId ? db.prepare('SELECT period_code, start_date, end_date, status FROM billing_periods WHERE id = ?')
    .get(periodId) as { period_code: string; start_date: string; end_date: string; status: string } | undefined : undefined;
  if (periodId && !period) {
    res.status(404).json({ error: 'Billing period not found.' });
    return;
  }
  if (period?.status === 'locked') {
    res.status(409).json({ error: 'Cannot re-rate a locked billing period.' });
    return;
  }

  const useCurrentActiveTariff = Boolean(parsed.data.useCurrentActiveTariff);
  const overrideReason = parsed.data.overrideReason?.trim() ?? '';
  if (useCurrentActiveTariff && overrideReason.length < 3) {
    res.status(400).json({
      error: 'Provide an audit reason (minimum 3 characters) when overriding effective-date validity with the current active tariff.',
    });
    return;
  }

  let callsSql =
    `SELECT lc.id, lc.pbx_id, lc.started_at, lc.direction, lc.destination_type, lc.outcome, lc.billable_duration_sec,
            lc.calling_party, lc.called_party, lc.ani, lc.dnis, lc.dialed_digits, lc.leg_count, lc.total_duration_sec, lc.account_code,
            lc.normalized_number, lc.trunk_identifier, lc.trunk_group_id, bp.status as period_status
     FROM logical_calls lc
     LEFT JOIN billing_periods bp ON bp.id = lc.billing_period_id
     WHERE COALESCE(bp.status, 'open') = 'open'
       AND NOT EXISTS (
         SELECT 1 FROM billing_periods bp_lock
         WHERE bp_lock.status = 'locked'
           AND substr(lc.started_at, 1, 10) >= bp_lock.start_date
           AND substr(lc.started_at, 1, 10) <= bp_lock.end_date
       )`;
  const params: (string | number)[] = [];
  const scope: string[] = [];
  if (period && periodId) {
    callsSql += ` AND (lc.billing_period_id = ? OR
      (lc.billing_period_id IS NULL AND substr(lc.started_at, 1, 10) BETWEEN ? AND ?))`;
    params.push(periodId, period.start_date, period.end_date);
    scope.push(`period ${period.period_code}`);
  }
  if (startDate && endDate) {
    callsSql += ' AND substr(lc.started_at, 1, 10) BETWEEN ? AND ?';
    params.push(startDate, endDate);
    scope.push(`${startDate} to ${endDate}`);
  }
  if (onlyUnrated) {
    callsSql += " AND lc.billing_status = 'UNRATED'";
    scope.push('unrated only');
  }
  if (callIds) {
    callsSql += ` AND lc.id IN (${callIds.map(() => '?').join(',')})`;
    params.push(...callIds);
    scope.push(`${callIds.length} selected call(s)`);
  }
  const scopeLabel = scope.join(', ') || 'all open calls';
  type OpenCall = {
    id: number;
    pbx_id: number;
    started_at: string;
    calling_party: string;
    called_party: string;
    dialed_digits: string | null;
    ani: string | null;
    dnis: string | null;
    leg_count: number;
    direction: string;
    destination_type: string;
    outcome: CallOutcome;
    total_duration_sec: number;
    account_code: string | null;
    billable_duration_sec: number;
    normalized_number: string | null;
    trunk_identifier: string | null;
    trunk_group_id: number | null;
  };

  const now = new Date();
  const todayByPbx = new Map<number, string>();
  const getTodayForPbx = (pbxId: number): string => {
    const cached = todayByPbx.get(pbxId);
    if (cached) return cached;
    const computed = getBusinessTodayIso({ pbxId }, now);
    todayByPbx.set(pbxId, computed);
    return computed;
  };
  let rerated = 0;
  let overrideAppliedCount = 0;
  const userId = req.user!.id;
  const signature = snapshotRevision(selection);
  const result = db.transaction(() => {
    if (requestKey) {
      const receipt = db.prepare(`SELECT signature, rerated, override_count AS overrideAppliedCount
        FROM rerate_receipts WHERE user_id = ? AND request_key = ?`).get(userId, requestKey) as
        { signature: string; rerated: number; overrideAppliedCount: number } | undefined;
      if (receipt) {
        if (receipt.signature !== signature) return { error: 'This request key was used for a different re-rate.' };
        return { rerated: receipt.rerated, overrideAppliedCount: receipt.overrideAppliedCount, replayed: true };
      }
    }
    const calls = db.prepare(callsSql).all(...params) as OpenCall[];
    const review = createRouteReview();
    const tariffs = new Map<string, ReturnType<typeof resolveEffectiveTariffForCall>>();
    for (const c of calls) {
      const key = JSON.stringify([c.pbx_id, c.trunk_identifier, c.trunk_group_id, c.started_at.slice(0, 10)]);
      let tariffCtx = tariffs.get(key);
      if (!tariffCtx) {
        tariffCtx = resolveEffectiveTariffForCall({
          pbxId: c.pbx_id, trunkIdentifier: c.trunk_identifier,
          trunkGroupId: c.trunk_group_id, callStartedAt: c.started_at,
        }, { useCurrentActiveTariff, todayIso: getTodayForPbx(c.pbx_id) });
        // Bound memory on large backfills with many dates and trunk identifiers.
        if (tariffs.size >= 512) tariffs.clear();
        tariffs.set(key, tariffCtx);
      }
      if (tariffCtx.trunkGroupId !== c.trunk_group_id) {
        db.prepare('UPDATE logical_calls SET trunk_group_id=? WHERE id=?').run(tariffCtx.trunkGroupId, c.id);
      }
      // For transfers the billable leg can differ from the original parties.
      const route = c.leg_count === 1 ? review(c, tariffCtx) : undefined;
      if (route) Object.assign(c, route);
      const peer = c.leg_count === 1
        ? privateTrunkPeer(c.calling_party, c.called_party, c.dialed_digits, c.ani, c.dnis) : null;
      if (tariffCtx.isPrivateTieTrunk || peer || c.direction === 'PRIVATE_TRUNK') {
        if (enforcePrivateTieTrunkFree(c.id, c.billable_duration_sec, peer)) rerated++;
        continue;
      }

      if (!tariffCtx.tariffPlanId && !route) continue;

      const tariffOverrideNote = useCurrentActiveTariff && tariffCtx.rateVersionId ? overrideReason : null;
      const trace = rateStoredCall(c, tariffCtx, tariffOverrideNote);
      if (trace.overrideUsed) overrideAppliedCount++;
      saveRepricedCharge(c.id, tariffCtx, trace);
      rerated++;
    }
    if (useCurrentActiveTariff) {
      logAudit(
        req.user!.username,
        'RERATE_CALLS_OVERRIDE',
        'logical_calls',
        null,
        `Re-rated ${rerated} open-period call(s) (${scopeLabel}) using current active tariff override (${overrideAppliedCount} rated under override). Reason: ${overrideReason}`
      );
    } else {
      logAudit(req.user!.username, 'RERATE_CALLS', 'logical_calls', null, `Re-rated ${rerated} open-period call records (${scopeLabel}).`);
    }
    if (requestKey) {
      db.prepare(`INSERT INTO rerate_receipts (user_id, request_key, signature, rerated, override_count)
        VALUES (?, ?, ?, ?, ?)`).run(userId, requestKey, signature, rerated, overrideAppliedCount);
    }
    return { rerated, overrideAppliedCount };
  }).immediate();

  res.status(result.error ? 409 : 200).json(result);
});

// PBX Systems & Collector Management
// Exclude volatile counters and connection status from configuration checks.
function controllerRevision(row: Record<string, unknown>) {
  return snapshotRevision([row.id, row.site_id, row.site_name, row.site_timezone, row.site_home_area_code,
    row.name, row.ip_address, row.smdr_port, row.system_id, row.software_version, row.parser_profile,
    row.home_area_code, row.trunk_access_code, row.digit_input_mode, row.initial_reconnect_sec,
    row.max_reconnect_sec, row.default_tariff_plan_id, row.collection_enabled]);
}

function controllerConfig(id: number) {
  return db.prepare(`SELECT p.*, s.name AS site_name, s.timezone AS site_timezone,
    s.home_area_code AS site_home_area_code FROM pbx_systems p JOIN sites s ON s.id = p.site_id WHERE p.id = ?`)
    .get(id) as (Record<string, unknown> & { name: string; ip_address: string; smdr_port: number }) | undefined;
}

const reviewedController = z.object({ expectedRevision: z.string().length(64).optional() });

apiRouter.get('/pbx', requireAuth, (req, res) => {
  const scope = getDepartmentScope(req.user);
  const deptParams = scope.scoped ? [scope.departmentId] : [];
  const controllers = db
    .prepare(
      `SELECT p.*, s.name as site_name, s.home_area_code as site_home_area_code,
              s.timezone as site_timezone, s.site_code as site_code,
              tp.name as tariff_plan_name,
              ac.area_name as home_area_name, ac.region as home_area_region,
              (SELECT r.detected_profile FROM raw_smdr_records r
               WHERE r.pbx_id = p.id AND r.parse_status = 'parsed' AND r.detected_profile IS NOT NULL
               ORDER BY r.id DESC LIMIT 1) as last_detected_profile
       FROM pbx_systems p
       JOIN sites s ON s.id = p.site_id
       LEFT JOIN tariff_plans tp ON tp.id = p.default_tariff_plan_id
       LEFT JOIN area_codes ac ON ac.area_code = p.home_area_code`
    )
    .all() as Array<{ id: number; [key: string]: unknown }>;
  const events = db
    .prepare(
      `SELECT e.*, p.name as pbx_name
       FROM pbx_connection_events e JOIN pbx_systems p ON p.id = e.pbx_id
       ORDER BY e.id DESC LIMIT 40`
    )
    .all();

  const latestDayRow = db
    .prepare(`SELECT substr(MAX(started_at), 1, 10) as latest FROM logical_calls ${scope.scoped ? 'WHERE department_id = ?' : ''}`)
    .get(...deptParams) as { latest: string | null } | undefined;
  const anchorDate = latestDayRow?.latest && isValidIsoDate(latestDayRow.latest)
    ? new Date(`${latestDayRow.latest}T00:00:00Z`)
    : new Date();
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(anchorDate.getTime() - i * 86400_000);
    days.push(d.toISOString().slice(0, 10));
  }

  // Both ISO call timestamps and SQLite event timestamps start with the calendar day.
  const endExclusive = new Date(anchorDate.getTime() + 86400_000).toISOString().slice(0, 10);
  const callBuckets = db
    .prepare(
      `SELECT pbx_id, substr(started_at, 1, 10) as day, CAST(substr(started_at, 12, 2) AS INTEGER) as hr, COUNT(*) as cnt
       FROM logical_calls
       WHERE started_at >= ? AND started_at < ? ${scope.scoped ? 'AND department_id = ?' : ''}
       GROUP BY pbx_id, day, hr`
    )
    .all(days[0], endExclusive, ...deptParams) as Array<{ pbx_id: number; day: string; hr: number; cnt: number }>;

  const errorEventsByHour = db
    .prepare(
      `SELECT pbx_id, substr(occurred_at, 1, 10) as day, CAST(substr(occurred_at, 12, 2) AS INTEGER) as hr, COUNT(*) as cnt
       FROM pbx_connection_events
       WHERE occurred_at >= ? AND occurred_at < ?
         AND (LOWER(event_type) LIKE '%error%' OR LOWER(event_type) LIKE '%disconnect%' OR LOWER(event_type) LIKE '%fail%')
       GROUP BY pbx_id, day, hr`
    )
    .all(days[0], endExclusive) as Array<{ pbx_id: number; day: string; hr: number; cnt: number }>;

  const callMap = new Map<string, number>();
  for (const row of callBuckets) {
    callMap.set(`${row.pbx_id}|${row.day}|${row.hr}`, row.cnt);
  }
  const errMap = new Map<string, number>();
  for (const row of errorEventsByHour) {
    errMap.set(`${row.pbx_id}|${row.day}|${row.hr}`, row.cnt);
  }

  const coverage: Record<number, Array<{ date: string; hours: Array<{ hour: number; state: 'ok' | 'gap' | 'none'; count: number }> }>> = {};
  for (const c of controllers) {
    coverage[c.id] = days.map((date) => ({
      date,
      hours: Array.from({ length: 24 }, (_unused, hour) => {
        const key = `${c.id}|${date}|${hour}`;
        const count = callMap.get(key) ?? 0;
        const hasErr = (errMap.get(key) ?? 0) > 0;
        const state: 'ok' | 'gap' | 'none' = count > 0 ? 'ok' : hasErr ? 'gap' : 'none';
        return { hour, state, count };
      }),
    }));
  }

  res.json({
    controllers: controllers.map(row => {
      const host = pbxHost.safeParse(row.ip_address);
      const port = z.number().int().min(1).max(65535).safeParse(row.smdr_port);
      return { ...row, configRevision: controllerRevision(row),
        probeCommand: host.success && port.success ? `nc -vz ${host.data} ${port.data}` : null };
    }),
    events,
    coverage,
    profiles: [
      {
        code: AUTO_DETECT_PROFILE_META.code,
        name: AUTO_DETECT_PROFILE_META.name,
        recordLength: AUTO_DETECT_PROFILE_META.recordLength,
      },
      ...Object.values(SMDR_PROFILES).map((p) => ({
        code: p.code,
        name: p.name,
        recordLength: p.recordLength,
      })),
    ],
    recommendedOptions: RECOMMENDED_MIVB_SMDR_OPTIONS,
    simulator: getSimulatorStatus(),
  });
});

apiRouter.put('/pbx/:id/tariff-plan', requireAuth, requireRole('Billing Administrator', 'System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid PBX controller ID.' });
    return;
  }
  const schema = z.object({
    tariffPlanId: z.number().int().positive().nullable(),
    expectedPlanId: z.number().int().positive().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid tariff plan selection' });
    return;
  }
  const pbx = db.prepare('SELECT id FROM pbx_systems WHERE id = ?').get(id);
  if (!pbx) {
    res.status(404).json({ error: 'PBX controller not found' });
    return;
  }
  if (parsed.data.tariffPlanId !== null) {
    const plan = db.prepare('SELECT id FROM tariff_plans WHERE id = ?').get(parsed.data.tariffPlanId);
    if (!plan) {
      res.status(404).json({ error: 'Selected tariff plan not found' });
      return;
    }
  }
  const { tariffPlanId, expectedPlanId } = parsed.data;
  const saved = db.transaction(() => {
    const updated = db.prepare(`UPDATE pbx_systems SET default_tariff_plan_id = ?
      WHERE id = ? AND (? = 1 OR default_tariff_plan_id IS ?)`)
      .run(tariffPlanId, id, Number(expectedPlanId === undefined), expectedPlanId ?? null);
    if (!updated.changes) return false;
    logAudit(req.user!.username, 'UPDATE_PBX_TARIFF_PLAN', 'pbx_system', id, `Assigned tariff plan #${parsed.data.tariffPlanId}`);
    return true;
  }).immediate();
  if (!saved) {
    res.status(409).json({ error: 'The controller tariff changed. Review the latest plan before assigning another.' });
    return;
  }
  res.json({ ok: true });
});

apiRouter.post('/pbx', requireAuth, requireRole('System Administrator'), (req, res) => {
  const schema = z.object({
    siteId: z.number().int().positive(),
    name: z.string().trim().min(2).max(80),
    ipAddress: pbxHost,
    smdrPort: z.number().int().min(1).max(65535).default(1752),
    systemId: z.string().trim().min(1).max(10),
    softwareVersion: z.string().trim().min(1).max(20).default('10.6'),
    parserProfile: z.string().default(AUTO_DETECT_PROFILE_CODE),
    homeAreaCode: z.string().trim().regex(/^0\d{1,3}$/).optional(),
    trunkAccessCode: z.string().trim().max(4).default('9'),
    digitInputMode: z.enum(['user', 'smdr']).default('smdr'),
    defaultTariffPlanId: z.number().int().positive().nullable().optional(),
    collectionEnabled: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: profileError(parsed.error, 'Invalid PBX configuration'), issues: parsed.error.issues });
    return;
  }
  const d = parsed.data;
  if (!PROFILE_CODE_SET.has(d.parserProfile)) {
    res.status(400).json({ error: `Unsupported SMDR parser profile "${d.parserProfile}".` });
    return;
  }
  const site = db.prepare('SELECT id, home_area_code FROM sites WHERE id = ?').get(d.siteId) as
    | { id: number; home_area_code: string }
    | undefined;
  if (!site) {
    res.status(404).json({ error: 'Selected enterprise site not found.' });
    return;
  }
  if (d.defaultTariffPlanId !== undefined && d.defaultTariffPlanId !== null) {
    if (!db.prepare('SELECT id FROM tariff_plans WHERE id = ?').get(d.defaultTariffPlanId)) {
      res.status(404).json({ error: 'Selected tariff plan not found.' });
      return;
    }
  }
  const resolvedHomeAreaCode = d.homeAreaCode || site.home_area_code || '02';

  const newId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO pbx_systems (
          site_id, name, ip_address, smdr_port, system_id, software_version, parser_profile,
          collection_enabled, home_area_code, trunk_access_code, digit_input_mode, default_tariff_plan_id,
          status, smdr_options_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.siteId,
        d.name.trim(),
        d.ipAddress.trim(),
        d.smdrPort,
        d.systemId.trim(),
        d.softwareVersion.trim(),
        d.parserProfile,
        d.collectionEnabled ? 1 : 0,
        resolvedHomeAreaCode,
        d.trunkAccessCode.trim(),
        d.digitInputMode,
        d.defaultTariffPlanId ?? null,
        d.collectionEnabled ? 'disconnected' : 'disabled',
        JSON.stringify(RECOMMENDED_MIVB_SMDR_OPTIONS)
      );
    const id = Number(info.lastInsertRowid);
    logAudit(req.user!.username, 'CREATE_PBX', 'pbx_system', id, `Added controller ${d.name} (${d.ipAddress}:${d.smdrPort}, Area ${resolvedHomeAreaCode})`);
    return id;
  }).immediate();
  if (d.collectionEnabled) smdrCollector.connectController(newId);
  res.status(201).json({ id: newId });
});

apiRouter.post('/pbx/sites', requireAuth, requireRole('System Administrator'), (req, res) => {
  const schema = z.object({
    siteName: z.string().trim().min(2).max(80),
    siteCode: z.string().trim().min(2).max(20),
    pbxName: z.string().trim().min(2).max(80),
    ipAddress: pbxHost,
    smdrPort: z.number().int().min(1).max(65535).default(1752),
    systemId: z.string().trim().min(1).max(10),
    softwareVersion: z.string().trim().min(1).max(20).default('10.6'),
    parserProfile: z.string().default(AUTO_DETECT_PROFILE_CODE),
    timezone: timezoneSchema.default('Asia/Manila'),
    homeAreaCode: z.string().trim().regex(/^0\d{1,3}$/).default('02'),
    trunkAccessCode: z.string().trim().max(4).default('9'),
    digitInputMode: z.enum(['user', 'smdr']).default('smdr'),
    initialReconnectSec: z.number().int().min(1).max(300).default(5),
    maxReconnectSec: z.number().int().min(5).max(3600).default(60),
    collectionEnabled: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: profileError(parsed.error, 'Invalid site or PBX configuration'), issues: parsed.error.issues });
    return;
  }
  const d = parsed.data;
  if (!PROFILE_CODE_SET.has(d.parserProfile)) {
    res.status(400).json({ error: `Unsupported SMDR parser profile "${d.parserProfile}".` });
    return;
  }
  const cleanCode = d.siteCode.toUpperCase();
  const duplicateSite = db.prepare('SELECT id FROM sites WHERE site_code = ?').get(cleanCode);
  if (duplicateSite) {
    res.status(409).json({ error: `Site code ${cleanCode} already exists.` });
    return;
  }
  const ent = db.prepare('SELECT id FROM enterprises LIMIT 1').get() as { id: number } | undefined;
  if (!ent) {
    res.status(400).json({ error: 'Enterprise record not initialized.' });
    return;
  }

  let siteId = 0;
  let pbxId = 0;
  db.transaction(() => {
    const siteIns = db
      .prepare('INSERT INTO sites (enterprise_id, name, site_code, home_area_code, timezone) VALUES (?, ?, ?, ?, ?)')
      .run(ent.id, d.siteName, cleanCode, d.homeAreaCode, d.timezone);
    siteId = Number(siteIns.lastInsertRowid);

    const pbxIns = db
      .prepare(
        `INSERT INTO pbx_systems (
          site_id, name, ip_address, smdr_port, system_id, software_version, parser_profile,
          collection_enabled, home_area_code, trunk_access_code, digit_input_mode,
          initial_reconnect_sec, max_reconnect_sec, status, smdr_options_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        siteId,
        d.pbxName,
        d.ipAddress,
        d.smdrPort,
        d.systemId,
        d.softwareVersion,
        d.parserProfile,
        d.collectionEnabled ? 1 : 0,
        d.homeAreaCode,
        d.trunkAccessCode,
        d.digitInputMode,
        d.initialReconnectSec,
        Math.max(d.initialReconnectSec, d.maxReconnectSec),
        d.collectionEnabled ? 'disconnected' : 'disabled',
        JSON.stringify(RECOMMENDED_MIVB_SMDR_OPTIONS)
      );
    pbxId = Number(pbxIns.lastInsertRowid);
    logAudit(req.user!.username, 'CREATE_SITE', 'sites', siteId, `Added site ${d.siteName} (${cleanCode}) with controller ${d.pbxName}`);
  }).immediate();

  if (d.collectionEnabled) smdrCollector.connectController(pbxId);
  res.status(201).json({ siteId, pbxId });
});

apiRouter.put('/pbx/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid PBX controller ID.' });
    return;
  }
  const existing = db.prepare('SELECT * FROM pbx_systems WHERE id = ?').get(id) as
    | {
        id: number;
        site_id: number;
        name: string;
        ip_address: string;
        smdr_port: number;
        system_id: string;
        software_version: string;
        parser_profile: string;
        home_area_code: string;
        trunk_access_code: string;
        digit_input_mode: 'user' | 'smdr';
        default_tariff_plan_id: number | null;
        initial_reconnect_sec: number;
        max_reconnect_sec: number;
        collection_enabled: number;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'PBX controller not found' });
    return;
  }

  const schema = z.object({
    expectedRevision: z.string().length(64).optional(),
    siteId: z.number().int().positive().optional(),
    siteName: z.string().trim().min(2).max(80).optional(),
    timezone: timezoneSchema.optional(),
    name: z.string().trim().min(2).max(80).optional(),
    ipAddress: pbxHost.optional(),
    smdrPort: z.number().int().min(1).max(65535).optional(),
    systemId: z.string().trim().min(1).max(10).optional(),
    softwareVersion: z.string().trim().min(1).max(20).optional(),
    parserProfile: z.string().min(2).max(40).optional(),
    homeAreaCode: z.string().trim().regex(/^0\d{1,3}$/).optional(),
    trunkAccessCode: z.string().trim().max(4).optional(),
    digitInputMode: z.enum(['user', 'smdr']).optional(),
    initialReconnectSec: z.number().int().min(1).max(300).optional(),
    maxReconnectSec: z.number().int().min(5).max(3600).optional(),
    defaultTariffPlanId: z.number().int().positive().nullable().optional(),
    collectionEnabled: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: profileError(parsed.error, 'Invalid PBX controller configuration'), issues: parsed.error.issues });
    return;
  }

  const d = parsed.data;
  if (d.parserProfile !== undefined && !PROFILE_CODE_SET.has(d.parserProfile)) {
    res.status(400).json({ error: `Unsupported SMDR parser profile "${d.parserProfile}".` });
    return;
  }
  let targetSiteArea: string | null = null;
  if (d.siteId !== undefined) {
    const site = db.prepare('SELECT id, home_area_code FROM sites WHERE id = ?').get(d.siteId) as
      | { id: number; home_area_code: string }
      | undefined;
    if (!site) {
      res.status(404).json({ error: 'Selected enterprise site not found.' });
      return;
    }
    targetSiteArea = site.home_area_code;
  }
  if (d.defaultTariffPlanId !== undefined && d.defaultTariffPlanId !== null) {
    if (!db.prepare('SELECT id FROM tariff_plans WHERE id = ?').get(d.defaultTariffPlanId)) {
      res.status(404).json({ error: 'Selected tariff plan not found.' });
      return;
    }
  }

  const nextSiteId = d.siteId ?? existing.site_id;
  const nextName = d.name ?? existing.name;
  const nextIp = d.ipAddress ?? existing.ip_address;
  const nextPort = d.smdrPort ?? existing.smdr_port;
  const nextSysId = d.systemId ?? existing.system_id;
  const nextSw = d.softwareVersion ?? existing.software_version;
  const nextProfile = d.parserProfile ?? existing.parser_profile;
  const nextHomeArea = d.homeAreaCode ?? (d.siteId !== undefined && d.siteId !== existing.site_id && targetSiteArea ? targetSiteArea : existing.home_area_code);
  const nextTrunkAccess = d.trunkAccessCode ?? existing.trunk_access_code;
  const nextDigitMode = d.digitInputMode ?? existing.digit_input_mode;
  const nextInitRec = d.initialReconnectSec ?? existing.initial_reconnect_sec;
  const nextMaxRec = Math.max(nextInitRec, d.maxReconnectSec ?? existing.max_reconnect_sec);
  const nextPlanId = d.defaultTariffPlanId !== undefined ? d.defaultTariffPlanId : existing.default_tariff_plan_id;
  const nextEnabled = d.collectionEnabled !== undefined ? (d.collectionEnabled ? 1 : 0) : existing.collection_enabled;

  const saved = db.transaction(() => {
    if (d.expectedRevision) {
      const current = controllerConfig(id);
      if (!current || d.expectedRevision !== controllerRevision(current)) return false;
    }
    db.prepare(
      `UPDATE pbx_systems
       SET site_id = ?, name = ?, ip_address = ?, smdr_port = ?, system_id = ?, software_version = ?,
           parser_profile = ?, home_area_code = ?, trunk_access_code = ?, digit_input_mode = ?,
           initial_reconnect_sec = ?, max_reconnect_sec = ?,
           default_tariff_plan_id = ?, collection_enabled = ?
       WHERE id = ?`
    ).run(
      nextSiteId,
      nextName,
      nextIp,
      nextPort,
      nextSysId,
      nextSw,
      nextProfile,
      nextHomeArea,
      nextTrunkAccess,
      nextDigitMode,
      nextInitRec,
      nextMaxRec,
      nextPlanId,
      nextEnabled,
      id
    );

    if (d.siteName !== undefined || d.timezone !== undefined) {
      const siteRow = db.prepare('SELECT name, timezone FROM sites WHERE id = ?').get(nextSiteId) as
        | { name: string; timezone: string }
        | undefined;
      if (siteRow) {
        db.prepare('UPDATE sites SET name = ?, timezone = ? WHERE id = ?').run(
          d.siteName ?? siteRow.name,
          d.timezone ?? siteRow.timezone,
          nextSiteId
        );
      }
    }
    if (!nextEnabled || !existing.collection_enabled) {
      db.prepare('UPDATE pbx_systems SET status = ? WHERE id = ?').run(nextEnabled ? 'disconnected' : 'disabled', id);
    }
    logAudit(req.user!.username, 'UPDATE_PBX', 'pbx_system', id, `Updated ${nextName} endpoint to ${nextIp}:${nextPort} (Area ${nextHomeArea})`);
    return true;
  }).immediate();
  if (!saved) {
    res.status(409).json({ error: 'Controller or site settings changed. Copy any edits you need, then refresh and review the latest configuration.' });
    return;
  }

  const connChanged =
    nextEnabled !== existing.collection_enabled ||
    nextIp !== existing.ip_address ||
    nextPort !== existing.smdr_port ||
    nextInitRec !== existing.initial_reconnect_sec ||
    nextMaxRec !== existing.max_reconnect_sec;

  if (!nextEnabled) {
    smdrCollector.disconnectController(id);
  } else if (connChanged) {
    smdrCollector.connectController(id);
  }

  res.json({ ok: true });
});

apiRouter.delete('/pbx/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid PBX controller ID.' });
    return;
  }
  const reviewed = reviewedController.safeParse(req.body ?? {});
  if (!reviewed.success) {
    res.status(400).json({ error: 'Invalid controller revision.' });
    return;
  }
  const result = db.transaction(() => {
    const pbx = controllerConfig(id);
    if (!pbx) return { status: 404, error: 'PBX controller not found' };
    if (reviewed.data.expectedRevision && reviewed.data.expectedRevision !== controllerRevision(pbx)) {
      return { status: 409, error: 'Controller or site settings changed. Refresh and review before removing this controller.' };
    }
    if (!db.prepare('SELECT 1 FROM pbx_systems WHERE id != ? LIMIT 1').get(id)) {
      return { status: 409, error: 'Cannot delete the last remaining PBX controller.' };
    }

    // Older or cross-month calls can disagree with their assigned period.
    // Protect both the recorded assignment and the actual start date.
    const locked = db.prepare(`
      SELECT bp.period_code FROM logical_calls lc
      JOIN billing_periods bp ON bp.status = 'locked'
        AND (bp.id = lc.billing_period_id OR substr(lc.started_at, 1, 10) BETWEEN bp.start_date AND bp.end_date)
      WHERE lc.pbx_id = ? LIMIT 1
    `).get(id) as { period_code: string } | undefined;
    if (locked) {
      return { status: 409, error: `Cannot delete a controller with calls in locked period ${locked.period_code}. Disable collection instead.` };
    }

    db.prepare('DELETE FROM alert_events WHERE pbx_id = ? OR logical_call_id IN (SELECT id FROM logical_calls WHERE pbx_id = ?)').run(id, id);
    db.prepare('DELETE FROM call_legs WHERE pbx_id = ?').run(id);
    db.prepare('DELETE FROM call_charges WHERE logical_call_id IN (SELECT id FROM logical_calls WHERE pbx_id = ?)').run(id);
    db.prepare('DELETE FROM logical_calls WHERE pbx_id = ?').run(id);
    db.prepare('DELETE FROM smdr_parse_errors WHERE pbx_id = ?').run(id);
    db.prepare('DELETE FROM raw_smdr_records WHERE pbx_id = ?').run(id);
    db.prepare('DELETE FROM pbx_connection_events WHERE pbx_id = ?').run(id);
    db.prepare('DELETE FROM trunks WHERE pbx_id = ?').run(id);
    db.prepare('DELETE FROM trunk_groups WHERE pbx_id = ?').run(id);
    db.prepare('DELETE FROM extension_assignments WHERE extension_id IN (SELECT id FROM extensions WHERE pbx_id = ?)').run(id);
    db.prepare('DELETE FROM extensions WHERE pbx_id = ?').run(id);
    db.prepare('DELETE FROM pbx_systems WHERE id = ?').run(id);
    logAudit(req.user!.username, 'DELETE_PBX', 'pbx_system', id, `Removed PBX controller ${pbx.name}`);
    return null;
  }).immediate();
  if (result) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  // Leave the live stream untouched if any part of the deletion rolls back.
  smdrCollector.disconnectController(id, { deleted: true });
  res.json({ deleted: true });
});

apiRouter.post('/pbx/:id/test', requireAuth, requireRole('System Administrator'), asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid PBX controller ID.' });
    return;
  }
  const reviewed = reviewedController.safeParse(req.body ?? {});
  if (!reviewed.success) {
    res.status(400).json({ error: 'Invalid controller revision.' });
    return;
  }
  const pbx = controllerConfig(id);
  if (!pbx) {
    res.status(404).json({ error: 'Controller not found' });
    return;
  }
  const revision = controllerRevision(pbx);
  const conflict = () => res.status(409).json({ error: 'Controller settings changed. Refresh before testing the connection.' });
  if (reviewed.data.expectedRevision && reviewed.data.expectedRevision !== revision) {
    conflict();
    return;
  }
  const host = pbxHost.safeParse(pbx.ip_address);
  if (!host.success || !Number.isInteger(pbx.smdr_port) || pbx.smdr_port < 1 || pbx.smdr_port > 65535) {
    res.status(400).json({ error: 'Save a valid controller address and port before testing.' });
    return;
  }
  const result = await testTcpConnectivity(host.data, pbx.smdr_port);
  const current = controllerConfig(id);
  if (!current || controllerRevision(current) !== revision) {
    conflict();
    return;
  }
  res.json(result);
}));

apiRouter.post('/pbx/:id/toggle', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid PBX controller ID.' });
    return;
  }
  const nextState = db.transaction(() => {
    const pbx = db.prepare('SELECT name, collection_enabled FROM pbx_systems WHERE id = ?').get(id) as
      { name: string; collection_enabled: number } | undefined;
    if (!pbx) return null;
    const enabled = !pbx.collection_enabled;
    db.prepare('UPDATE pbx_systems SET collection_enabled = ?, status = ? WHERE id = ?')
      .run(Number(enabled), enabled ? 'disconnected' : 'disabled', id);
    logAudit(req.user!.username, 'TOGGLE_PBX_COLLECTOR', 'pbx_system', id, `${pbx.name} collection ${enabled ? 'enabled' : 'disabled'}`);
    return enabled;
  }).immediate();
  if (nextState === null) {
    res.status(404).json({ error: 'Controller not found' });
    return;
  }
  if (nextState) smdrCollector.connectController(id);
  else smdrCollector.disconnectController(id);
  res.json({ collectionEnabled: nextState });
});

apiRouter.post('/simulator/burst', requireAuth, requireRole('System Administrator'), (req, res) => {
  const fragmented = Boolean(req.body?.fragmented);
  const result = emitSimulatedBurst(fragmented);
  logAudit(req.user!.username, 'SIMULATOR_BURST', 'simulator', null, `Emitted ${result.sentCount} SMDR records (fragmented=${fragmented})`);
  res.json(result);
});

// SMDR Inspector, Raw Records, Quarantine & Imports
apiRouter.get('/smdr/profiles', requireAuth, (_req, res) => {
  res.json({ profiles: Object.values(SMDR_PROFILES), autoProfile: AUTO_DETECT_PROFILE_META });
});

const requireSmdrDiagnostics: RequestHandler = (req, res, next) => {
  if (isDepartmentScopedRole(req.user?.role)) {
    res.status(403).json({ error: 'SMDR diagnostics require access to raw controller records.' });
    return;
  }
  next();
};

function inspectorControllers(siteId?: number | null) {
  const rows = db.prepare(`SELECT p.*, s.name AS site_name, s.timezone AS site_timezone,
    s.home_area_code AS site_home_area_code FROM pbx_systems p JOIN sites s ON s.id = p.site_id
    ${siteId ? 'WHERE p.site_id = ?' : ''} ORDER BY s.name, p.name, p.id`)
    .all(...(siteId ? [siteId] : [])) as (Record<string, unknown> & { id: number })[];
  // Do not expose controller network settings through the diagnostic feed.
  return rows.map(row => ({
    id: row.id, name: row.name, site_name: row.site_name, home_area_code: row.home_area_code,
    parser_profile: row.parser_profile, configRevision: controllerRevision(row),
  }));
}

// Read the same retry inputs for display and for the transactional preflight.
// Hash internal import identifiers without sending them to the client.
function quarantineRows(controllers: ReturnType<typeof inspectorControllers>, clause: string, params: unknown[]) {
  const revisions = new Map(controllers.map(c => [c.id, c.configRevision]));
  const rows = db.prepare(`SELECT e.*, r.import_year, r.import_start_date, r.import_end_date,
      r.source_type, r.detected_profile, p.name AS pbx_name, p.parser_profile AS configured_profile,
      r.received_at, r.source_checksum, r.content_fingerprint, r.import_batch_id, r.source_line, r.parse_status
    FROM smdr_parse_errors e
    JOIN raw_smdr_records r ON r.id = e.raw_record_id AND r.pbx_id = e.pbx_id
    JOIN pbx_systems p ON p.id = e.pbx_id
    ${clause}`).all(...params) as (Record<string, unknown> & { id: number; pbx_id: number })[];
  return rows.map(row => {
    const { received_at, source_checksum, content_fingerprint, import_batch_id, source_line, parse_status, ...item } = row;
    return { ...item, revision: snapshotRevision([row, revisions.get(row.pbx_id)]) };
  });
}

apiRouter.get('/smdr/errors', requireAuth, requireSmdrDiagnostics, (req, res) => {
  const { siteId: rawSiteId } = req.query;
  const siteId = rawSiteId === undefined ? null : parsePositiveInt(rawSiteId);
  if (rawSiteId !== undefined && !siteId) {
    res.status(400).json({ error: 'Invalid siteId query parameter' });
    return;
  }
  const view = req.query.view ?? 'all';
  if (view !== 'all' && view !== 'summary' && view !== 'raw' && view !== 'quarantine') {
    res.status(400).json({ error: 'Invalid inspector view.' });
    return;
  }
  const requestedPage = req.query.page === undefined ? 1 : parsePositiveInt(req.query.page);
  if (!requestedPage) {
    res.status(400).json({ error: 'Invalid quarantine page.' });
    return;
  }
  const siteWhere = siteId ? 'WHERE p.site_id = ?' : '';
  const params = siteId ? [siteId] : [];
  const pageSize = 100;
  const { total, unresolved } = db.prepare(`
    SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE e.resolved = 0) AS unresolved
    FROM smdr_parse_errors e JOIN pbx_systems p ON p.id = e.pbx_id
    ${siteWhere}
  `).get(...params) as { total: number; unresolved: number };
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, pages);
  const controllers = inspectorControllers(siteId);
  const errors = view === 'all' || view === 'quarantine'
    ? quarantineRows(controllers, `${siteWhere} ORDER BY e.resolved ASC, e.id DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize])
    : [];
  const rawRecords = view === 'all' || view === 'raw' ? db.prepare(
    `SELECT r.*, p.name AS pbx_name, err.error_code, err.error_message
     FROM raw_smdr_records r JOIN pbx_systems p ON p.id = r.pbx_id
     LEFT JOIN smdr_parse_errors err ON err.id = (
       SELECT e.id FROM smdr_parse_errors e
       WHERE e.raw_record_id = r.id AND e.resolved = 0 AND e.pbx_id = r.pbx_id
       ORDER BY e.id DESC LIMIT 1
     )
     ${siteWhere}
     ORDER BY r.id DESC LIMIT 60`
  ).all(...params) : [];
  res.json({ errors, rawRecords, controllers, pagination: { page, pages, total, unresolved } });
});

apiRouter.get('/smdr/stream', requireAuth, requireSmdrDiagnostics, (req, res) => {
  const { pbxId: rawPbxId, siteId: rawSiteId, source = 'all', sinceId: sinceRaw } = req.query;
  const pbxId = rawPbxId === undefined || rawPbxId === 'all' || rawPbxId === '' ? null : parsePositiveInt(rawPbxId);
  const siteId = rawSiteId === undefined ? null : parsePositiveInt(rawSiteId);
  const sinceId = sinceRaw === undefined || sinceRaw === '' ? null : parseNonNegativeInt(sinceRaw);
  if (rawPbxId !== undefined && rawPbxId !== 'all' && rawPbxId !== '' && !pbxId) {
    res.status(400).json({ error: 'Invalid pbxId filter' });
    return;
  }
  if (rawSiteId !== undefined && !siteId) {
    res.status(400).json({ error: 'Invalid siteId filter' });
    return;
  }
  if (sinceRaw !== undefined && sinceRaw !== '' && sinceId === null) {
    res.status(400).json({ error: 'Invalid sinceId cursor' });
    return;
  }
  if (source !== 'all' && source !== 'tcp' && source !== 'import' && source !== 'simulator') {
    res.status(400).json({ error: 'Invalid capture source' });
    return;
  }
  const requestedLimit = req.query.limit === undefined ? 60 : parsePositiveInt(req.query.limit);
  if (!requestedLimit) {
    res.status(400).json({ error: 'Invalid capture limit.' });
    return;
  }
  const { includeStorage = '1' } = req.query;
  if (includeStorage !== '0' && includeStorage !== '1') {
    res.status(400).json({ error: 'Invalid storage option.' });
    return;
  }
  const limit = Math.min(120, Math.max(10, requestedLimit));
  const conds: string[] = [];
  const params: unknown[] = [];
  if (siteId) {
    conds.push('p.site_id = ?');
    params.push(siteId);
  }
  if (pbxId) {
    conds.push('r.pbx_id = ?');
    params.push(pbxId);
  }
  if (sinceId !== null) {
    conds.push('r.id > ?');
    params.push(sinceId);
  }
  if (source !== 'all') {
    conds.push('r.source_type = ?');
    params.push(source);
  }
  const whereClause = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT r.id, r.pbx_id, p.name as pbx_name, r.received_at, r.source_type,
              r.parse_status, r.detected_profile, r.record_length, r.raw_text,
              leg.record_type, leg.started_at, leg.duration_sec, leg.calling_party, leg.called_party,
              leg.dialed_digits, leg.completion_status, leg.time_to_answer_sec, leg.trunk_number,
              leg.ani, leg.dnis, leg.call_identifier, leg.account_code,
              CASE WHEN json_valid(leg.diagnostics_json) THEN leg.diagnostics_json END as diagnostics_json,
              err.error_code, err.error_message
       FROM raw_smdr_records r
       JOIN pbx_systems p ON p.id = r.pbx_id
       LEFT JOIN call_legs leg ON leg.raw_record_id = r.id AND r.parse_status = 'parsed'
       LEFT JOIN smdr_parse_errors err ON err.id = (
         SELECT e.id FROM smdr_parse_errors e
         WHERE r.parse_status = 'quarantined' AND e.raw_record_id = r.id AND e.resolved = 0
         ORDER BY e.id DESC LIMIT 1
       )
       ${whereClause}
       ORDER BY r.id ${sinceId === null ? 'DESC' : 'ASC'}
       LIMIT ?`
    )
    .all(...params, limit) as Array<Omit<SmdrLiveCapture, 'parsed' | 'parseError'> & {
      record_type: string | null;
      started_at: string;
      duration_sec: number;
      calling_party: string;
      called_party: string;
      dialed_digits: string | null;
      completion_status: string;
      time_to_answer_sec: number | null;
      trunk_number: string | null;
      ani: string | null;
      dnis: string | null;
      call_identifier: string | null;
      account_code: string | null;
      diagnostics_json: string | null;
      error_code: string | null;
      error_message: string;
    }>;

  // Tail snapshots show the newest page. A cursor must advance through the
  // oldest unseen page first, or bursts larger than the limit lose captures.
  if (sinceId === null) rows.reverse();
  const latestId = rows.at(-1)?.id ?? sinceId ?? 0;
  const lines = rows.map((row): SmdrLiveCapture => {
    const {
      record_type, started_at, duration_sec, calling_party, called_party, dialed_digits, completion_status,
      time_to_answer_sec, trunk_number, ani, dnis, call_identifier, account_code, diagnostics_json,
      error_code, error_message, ...capture
    } = row;
    let diagnostics: unknown = [];
    if (diagnostics_json) {
      try {
        diagnostics = JSON.parse(diagnostics_json);
      } catch {
        diagnostics = [];
      }
    }
    return {
      ...capture,
      parsed: record_type ? {
        recordType: record_type, startedAt: started_at, durationSec: duration_sec,
        callingParty: calling_party, calledParty: called_party, dialedDigits: dialed_digits,
        completionStatus: completion_status, timeToAnswerSec: time_to_answer_sec,
        trunkNumber: trunk_number, ani, dnis, callIdentifier: call_identifier, accountCode: account_code,
        diagnostics: Array.isArray(diagnostics) ? diagnostics.filter((item) => typeof item === 'string') : [],
      } : null,
      parseError: error_code ? { code: error_code, message: error_message } : null,
    };
  });

  const controllers = db.prepare(
    `SELECT p.id, p.name, p.status, p.collection_enabled, p.parser_profile, p.last_connected_at,
            (SELECT r.received_at FROM raw_smdr_records r
             WHERE r.pbx_id = p.id AND r.source_type = 'tcp'
             ORDER BY r.id DESC LIMIT 1) as last_tcp_record_at
     FROM pbx_systems p ${siteId ? 'WHERE p.site_id = ?' : ''} ORDER BY p.name, p.id`
  ).all(...(siteId ? [siteId] : [])) as SmdrLiveController[];

  // Live verification polls frequently and does not display filesystem statistics.
  const storage = includeStorage === '1' ? getSpoolStorageStats() : {};

  const collectorSummary = {
    total: controllers.length,
    enabled: controllers.filter(c => c.collection_enabled).length,
    connected: controllers.filter(c => c.status === 'connected').length,
  };

  res.json({
    lines,
    latestId,
    controllers,
    ...storage,
    collectorSummary,
    simulator: getSimulatorStatus(),
  });
});

function isValidIsoCalendarDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === mo && dt.getUTCDate() === d;
}

function parseHistoricalScopeOptions(raw: {
  importYear?: unknown;
  startDate?: unknown;
  endDate?: unknown;
}):
  | { ok: true; importYear: number | null; startDate: string | null; endDate: string | null }
  | { ok: false; error: string } {
  let importYear: number | null = null;
  if (raw.importYear != null && (typeof raw.importYear !== 'string' || raw.importYear.trim() !== '')) {
    if ((typeof raw.importYear !== 'number' && typeof raw.importYear !== 'string') ||
        !/^\d{4}$/.test(String(raw.importYear).trim())) {
      return { ok: false, error: 'Enter a four-digit import year.' };
    }
    const parsedYear = Number(raw.importYear);
    if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
      return { ok: false, error: 'Invalid importYear (expected an integer year between 2000 and 2100).' };
    }
    importYear = parsedYear;
  }

  if ((raw.startDate != null && typeof raw.startDate !== 'string') ||
      (raw.endDate != null && typeof raw.endDate !== 'string')) {
    return { ok: false, error: 'Invalid historical date range (expected YYYY-MM-DD).' };
  }
  const startRaw = typeof raw.startDate === 'string' ? raw.startDate.trim() : '';
  const endRaw = typeof raw.endDate === 'string' ? raw.endDate.trim() : '';
  const hasStart = startRaw.length > 0;
  const hasEnd = endRaw.length > 0;

  if (hasStart !== hasEnd) {
    return { ok: false, error: 'Specify both startDate and endDate when using a historical date range.' };
  }

  let startDate: string | null = null;
  let endDate: string | null = null;
  if (hasStart && hasEnd) {
    if (!isValidIsoCalendarDate(startRaw) || !isValidIsoCalendarDate(endRaw)) {
      return { ok: false, error: 'Invalid historical date range (expected YYYY-MM-DD).' };
    }
    if (startRaw > endRaw) {
      return { ok: false, error: 'Historical startDate must be on or before endDate.' };
    }
    startDate = startRaw;
    endDate = endRaw;
  }

  if (importYear !== null && startDate !== null) {
    return { ok: false, error: 'Specify either importYear or a startDate/endDate range, not both.' };
  }

  return { ok: true, importYear, startDate, endDate };
}

apiRouter.post('/smdr/import', ...checkedUpload('System Administrator', upload.single('file')), (req, res) => {
  const rawPbxId = req.body?.pbxId;
  // Legacy single-controller uploads may omit the PBX. Never guess between controllers.
  const pbxId = rawPbxId === undefined
    ? db.prepare('SELECT MIN(id) FROM pbx_systems HAVING COUNT(*) = 1').pluck().get() as number | undefined
    : parsePositiveInt(rawPbxId);
  let fileName = 'pasted_smdr.log';
  let content = typeof req.body?.content === 'string' ? req.body.content : '';
  let resolvedUpload: string | null = null;

  try {
    if (req.file) {
      resolvedUpload = path.resolve(req.file.path);
      if (!isRegularFileInside(IMPORTS_DIR, resolvedUpload)) {
        res.status(400).json({ error: 'Invalid upload path' });
        return;
      }
      fileName = sanitizeUploadFilename(req.file.originalname, 'imported_smdr.log');
      content = fs.readFileSync(resolvedUpload, 'utf8');
    }

    if (!pbxId) {
      res.status(400).json({ error: 'Invalid PBX controller ID.' });
      return;
    }
    const reviewed = reviewedController.safeParse(req.body);
    if (!reviewed.success) {
      res.status(400).json({ error: 'Invalid controller revision.' });
      return;
    }
    const controller = controllerConfig(pbxId);
    if (!controller) {
      res.status(404).json({ error: 'Target PBX controller not found.' });
      return;
    }

    if (req.body?.siteId !== undefined && parsePositiveInt(req.body.siteId) !== controller.site_id) {
      res.status(409).json({ error: 'This controller is outside the selected site. Refresh and select a controller again.' });
      return;
    }

    if (reviewed.data.expectedRevision && reviewed.data.expectedRevision !== controllerRevision(controller)) {
      res.status(409).json({ error: 'Controller settings changed. Refresh and review the destination before importing.' });
      return;
    }

    if (!content.trim()) {
      res.status(400).json({ error: 'No SMDR content provided.' });
      return;
    }

    const scope = parseHistoricalScopeOptions({
      importYear: req.body?.importYear,
      startDate: req.body?.startDate,
      endDate: req.body?.endDate,
    });
    if (!scope.ok) {
      res.status(400).json({ error: scope.error });
      return;
    }

    const summary = importHistoricalSmdrContent(pbxId, fileName, content, {
      requestedBy: req.user!.username,
      importYear: scope.importYear,
      startDate: scope.startDate,
      endDate: scope.endDate,
    });
    if (!summary.skippedDuplicateFile && !summary.imported && !summary.quarantined) {
      res.status(400).json({ error: 'No SMDR records found after removing transport controls. Check the source file or pasted text.' });
      return;
    }
    res.json(summary);
  } finally {
    if (resolvedUpload && fs.existsSync(resolvedUpload)) {
      try {
        fs.unlinkSync(resolvedUpload);
      } catch {
        // Ignore cleanup failure on temporary upload
      }
    }
  }
});

const quarantineSelection = z.object({
  siteId: z.number().int().positive().optional(),
  errorIds: z.array(z.number().int().positive()).min(1).max(200),
  // Older clients only submit IDs. When present, every selected ID must match.
  expectedRevisions: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).optional(),
});

function currentQuarantineSelection({ errorIds, siteId, expectedRevisions }: z.infer<typeof quarantineSelection>, overlap: boolean) {
  const rows = quarantineRows(inspectorControllers(siteId), `WHERE e.id IN (SELECT value FROM json_each(?)) AND e.resolved = 0
      AND (e.error_code = 'OVERLAP_DUPLICATE_REVIEW') = ?
      AND r.parse_status IN ('pending', 'quarantined')
      AND (? IS NULL OR p.site_id = ?)`, [JSON.stringify(errorIds), Number(overlap), siteId ?? null, siteId ?? null]);
  return rows.length === errorIds.length &&
    (!expectedRevisions || rows.every(row => expectedRevisions[row.id] === row.revision));
}

apiRouter.post('/smdr/reprocess', requireAuth, requireRole('System Administrator'), (req, res) => {
  const schema = quarantineSelection.extend({
    overrideProfileCode: z.string().optional(),
    importYear: z.union([z.number().int().min(2000).max(2100), z.string(), z.null()]).optional(),
    startDate: z.string().nullable().optional(),
    endDate: z.string().nullable().optional(),
    acceptOverlapDuplicate: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid reprocess payload' });
    return;
  }
  if (parsed.data.overrideProfileCode && !PROFILE_CODE_SET.has(parsed.data.overrideProfileCode)) {
    res.status(400).json({ error: `Unsupported override profile "${parsed.data.overrideProfileCode}".` });
    return;
  }
  const scope = parseHistoricalScopeOptions({
    importYear: parsed.data.importYear,
    startDate: parsed.data.startDate,
    endDate: parsed.data.endDate,
  });
  if (!scope.ok) {
    res.status(400).json({ error: scope.error });
    return;
  }
  const overlap = Boolean(parsed.data.acceptOverlapDuplicate);
  if (overlap && (scope.importYear !== null || scope.startDate !== null ||
      (parsed.data.overrideProfileCode && parsed.data.overrideProfileCode !== 'auto'))) {
    res.status(400).json({ error: 'Repeat calls must use the original date and parser profile. Remove retry overrides.' });
    return;
  }
  const result = db.transaction(() => {
    if (!currentQuarantineSelection(parsed.data, overlap)) return null;
    const result = reprocessQuarantinedRecords(parsed.data.errorIds, parsed.data.overrideProfileCode, {
      importYear: scope.importYear,
      startDate: scope.startDate,
      endDate: scope.endDate,
      acceptOverlapDuplicate: Boolean(parsed.data.acceptOverlapDuplicate),
    });
    logAudit(
      req.user!.username,
      parsed.data.acceptOverlapDuplicate ? 'ACCEPT_OVERLAP_SMDR' : 'REPROCESS_SMDR',
      'smdr_parse_errors',
      parsed.data.errorIds.length === 1 ? parsed.data.errorIds[0] : null,
      `${parsed.data.acceptOverlapDuplicate ? 'Reviewed repeat posting' : 'Reprocessed'} (${parsed.data.errorIds.length} record(s)): ${result.resolved} resolved, ${result.stillFailing} unresolved`
    );
    return result;
  }).immediate();
  if (!result) {
    res.status(409).json({ error: 'The quarantine selection has changed or is ineligible for this action. Refresh before retrying.' });
    return;
  }
  res.json(result);
});

apiRouter.post('/smdr/quarantine/dismiss', requireAuth, requireRole('System Administrator'), (req, res) => {
  const schema = quarantineSelection.extend({
    reason: z.string().trim().max(240).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid quarantine dismiss payload' });
    return;
  }
  const result = db.transaction(() => {
    if (!currentQuarantineSelection(parsed.data, true)) return null;
    const result = dismissQuarantinedOverlapRecords(parsed.data.errorIds, parsed.data.reason);
    logAudit(
      req.user!.username,
      'DISMISS_OVERLAP_SMDR',
      'smdr_parse_errors',
      parsed.data.errorIds.length === 1 ? parsed.data.errorIds[0] : null,
      `Dismissed ${result.dismissed} overlapping export duplicate(s)${parsed.data.reason ? `: ${parsed.data.reason}` : ''}`
    );
    return result;
  }).immediate();
  if (!result) {
    res.status(409).json({ error: 'The quarantine selection has changed or is ineligible for this action. Refresh before retrying.' });
    return;
  }
  res.json(result);
});

apiRouter.post('/smdr/quarantine/delete', requireAuth, requireRole('System Administrator'), (req, res) => {
  const parsed = quarantineSelection.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid quarantine delete payload' });
    return;
  }
  const uniqueIds = [...new Set(parsed.data.errorIds)];
  const result = db.transaction(() => {
    const rows = quarantineRows(
      inspectorControllers(parsed.data.siteId),
      `WHERE e.id IN (SELECT value FROM json_each(?))
        AND (? IS NULL OR p.site_id = ?)`,
      [JSON.stringify(uniqueIds), parsed.data.siteId ?? null, parsed.data.siteId ?? null]
    );
    const valid =
      rows.length === uniqueIds.length &&
      (!parsed.data.expectedRevisions || rows.every(row => parsed.data.expectedRevisions![row.id] === row.revision));
    if (!valid) return null;

    const deleted = deleteQuarantinedRecords(uniqueIds);
    logAudit(
      req.user!.username,
      'DELETE_QUARANTINE_SMDR',
      'smdr_parse_errors',
      uniqueIds.length === 1 ? uniqueIds[0] : null,
      `Deleted ${deleted.deleted} quarantined SMDR record(s) (${deleted.unresolvedDeleted} open, ${deleted.deletedRaw} raw capture(s) removed${deleted.preservedRaw ? `, ${deleted.preservedRaw} raw capture(s) retained` : ''})`
    );
    return deleted;
  }).immediate();
  if (!result) {
    res.status(409).json({ error: 'The quarantine selection has changed or is ineligible for deletion. Refresh before retrying.' });
    return;
  }
  res.json(result);
});

apiRouter.get(
  '/smdr/discrepancies',
  requireAuth,
  requireRole('System Administrator', 'Billing Administrator', 'Auditor'),
  (_req, res) => {
    res.json(inspectBillingAndRecoveryDiscrepancies());
  }
);

// created_at only has second precision. Include the actual rules so a second
// editor cannot unknowingly replace or publish prices they have never seen.
function draftRevision(version: object, patterns: unknown[]) {
  return snapshotRevision([version, patterns]);
}

function currentDraftRevision(id: number) {
  const draft = db.prepare("SELECT * FROM rate_versions WHERE id = ? AND status = 'draft'").get(id);
  if (!draft) return null;
  const rules = db.prepare('SELECT * FROM digit_patterns WHERE rate_version_id = ? ORDER BY call_type, priority DESC, id ASC').all(id);
  return draftRevision(draft, rules);
}

const draftConflict = 'This draft changed or was published elsewhere. Reload Tariff Plans and review the latest version.';

// The confirmation and the write must cover the same plan, including changes
// to its rules and assignments. Group the catalog once for the list response.
function tariffCatalog(withRevisions: boolean, planId?: number) {
  const args = planId ? [planId] : [];
  const rows = db.prepare(`SELECT * FROM tariff_plans ${planId ? 'WHERE id = ?' : ''}
    ORDER BY is_default DESC, id ASC`).all(...args) as Array<{ id: number }>;
  const versions = db.prepare(`SELECT * FROM rate_versions ${planId ? 'WHERE tariff_plan_id = ?' : ''}
    ORDER BY effective_from DESC, id DESC`).all(...args) as Array<{ id: number; tariff_plan_id: number; status: string }>;
  const patterns = db.prepare(`SELECT * FROM digit_patterns
    ${planId ? 'WHERE rate_version_id IN (SELECT id FROM rate_versions WHERE tariff_plan_id = ?)' : ''}
    ORDER BY call_type, priority DESC, id ASC`).all(...args) as Array<{ rate_version_id: number }>;
  const byVersion = new Map<number, typeof patterns>();
  for (const rule of patterns) {
    const rules = byVersion.get(rule.rate_version_id) ?? [];
    rules.push(rule);
    byVersion.set(rule.rate_version_id, rules);
  }
  if (!withRevisions) return { plans: rows, versions, patterns, byVersion };

  const histories = new Map<number, string[]>();
  for (const v of versions) {
    const history = histories.get(v.tariff_plan_id) ?? [];
    history.push(draftRevision(v, byVersion.get(v.id) ?? []));
    histories.set(v.tariff_plan_id, history);
  }
  const assignments = new Map<number, { pbx: number[]; trunk: number[] }>();
  const links = db.prepare(`SELECT * FROM (
      SELECT default_tariff_plan_id AS plan, 'pbx' AS kind, id FROM pbx_systems
      UNION ALL SELECT tariff_plan_id, 'trunk', id FROM trunk_groups
    ) WHERE plan ${planId ? '= ?' : 'IS NOT NULL'} ORDER BY kind, id`).all(...args) as
    Array<{ plan: number; kind: 'pbx' | 'trunk'; id: number }>;
  for (const link of links) {
    const ids = assignments.get(link.plan) ?? { pbx: [], trunk: [] };
    ids[link.kind].push(link.id);
    assignments.set(link.plan, ids);
  }
  const defaultId = db.prepare('SELECT id FROM tariff_plans WHERE is_default = 1 ORDER BY id LIMIT 1').pluck().get();
  const plans = rows.map(plan => {
    const links = assignments.get(plan.id);
    return {
      ...plan, assignedControllers: links?.pbx.length ?? 0, assignedTrunks: links?.trunk.length ?? 0,
      revision: snapshotRevision([plan, defaultId, histories.get(plan.id), links]),
    };
  });
  return { plans, versions, patterns, byVersion };
}

const planConflict = 'Tariff settings, rates or assignments changed. Refresh tariff plans and review the changes.';

function planChanged(id: number, expected?: string) {
  if (expected === undefined) return false; // Older clients omit the precondition.
  const current = tariffCatalog(true, id).plans[0];
  return !current || !('revision' in current) || current.revision !== expected;
}

// Carrier-Neutral Tariff Plans, Outbound Rules & Billing Periods
apiRouter.get('/tariffs', requireAuth, (req, res) => {
  const scope = getDepartmentScope(req.user);
  const deptParams = scope.scoped ? [scope.departmentId] : [];
  const canEdit = req.user?.role === 'Super Administrator' || req.user?.role === 'Billing Administrator';
  const { plans, versions: savedVersions, patterns, byVersion } = tariffCatalog(canEdit);
  const calendar = businessCalendarDate(new Date(), getBusinessTimezone());
  const activeIds = new Set(currentPublishedVersionIds(calendar.asOf));
  const versions = savedVersions.map(v => ({
    ...v, is_active: Number(activeIds.has(v.id)),
    draftRevision: v.status === 'draft' ? draftRevision(v, byVersion.get(v.id) ?? []) : undefined,
  }));
  const periods = db.prepare('SELECT * FROM billing_periods ORDER BY period_code DESC').all();
  const adjustments = db
    .prepare(
      `SELECT ba.id, ba.billing_period_id, ba.department_id, ba.employee_id, ba.amount_centavos,
              ba.reason, ba.created_by, ba.created_at, bp.period_code, d.name as department_name
       FROM billing_adjustments ba
       JOIN billing_periods bp ON bp.id = ba.billing_period_id
       LEFT JOIN departments d ON d.id = ba.department_id
       ${scope.scoped ? 'WHERE ba.department_id = ?' : ''}
       ORDER BY ba.id DESC`
    )
    .all(...deptParams);
  const areaCodes = db.prepare('SELECT * FROM area_codes ORDER BY area_code ASC').all();
  const pbxDefaults =
    (db
      .prepare('SELECT home_area_code, trunk_access_code, digit_input_mode FROM pbx_systems ORDER BY id ASC LIMIT 1')
      .get() as { home_area_code: string; trunk_access_code: string; digit_input_mode: 'user' | 'smdr' } | undefined) ??
    { home_area_code: '02', trunk_access_code: '9', digit_input_mode: 'smdr' as const };

  const countRows = db
    .prepare(
      `SELECT lc.destination_type, COUNT(*) as count
       FROM logical_calls lc
       WHERE lc.direction = 'OUTBOUND'
         AND lc.billing_status = 'RATED'
         AND ${callIsOpenSql}
         ${scope.scoped ? 'AND lc.department_id = ?' : ''}
       GROUP BY lc.destination_type`
    )
    .all(...deptParams) as Array<{ destination_type: string; count: number }>;
  const ratedCallCounts: Record<string, number> = {};
  for (const r of countRows) {
    ratedCallCounts[r.destination_type] = r.count;
  }

  // Billing needs only department choices, not the entire organization directory.
  const departments = db.prepare(`SELECT id, name FROM departments
    ${scope.scoped ? 'WHERE id = ?' : ''} ORDER BY name, id`).all(...deptParams);
  res.json({ calendar, plans, versions, patterns, periods, adjustments, areaCodes, pbxDefaults, ratedCallCounts, departments });
});

apiRouter.post('/tariffs/plans', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(80),
    description: z.string().max(240).default(''),
    localCallsFree: z.boolean().default(true),
    taxPercent: z.number().int().min(0).max(50).default(12),
    isDefault: z.boolean().default(false),
    seedDefaultRules: z.boolean().default(true),
    effectiveFrom: z.string().trim().optional(),
    effectiveTo: z.string().trim().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid tariff plan payload' });
    return;
  }
  const d = parsed.data;
  const initialEffectiveFrom = d.effectiveFrom?.trim() || '2026-01-01';
  const initialEffectiveTo = d.effectiveTo?.trim() ? d.effectiveTo.trim() : null;
  if (!isValidIsoDate(initialEffectiveFrom) || (initialEffectiveTo && !isValidIsoDate(initialEffectiveTo))) {
    res.status(400).json({ error: 'Enter tariff dates as YYYY-MM-DD' });
    return;
  }
  if (initialEffectiveTo && initialEffectiveTo < initialEffectiveFrom) {
    res.status(400).json({ error: 'Effective-to date must be on or after effective-from date' });
    return;
  }
  if (d.isDefault && !d.seedDefaultRules) {
    res.status(409).json({ error: 'Publish rates before making this plan the enterprise default.' });
    return;
  }
  const trimmedName = d.name.trim();
  const result = db.transaction(() => {
    const dupPlan = db.prepare('SELECT id FROM tariff_plans WHERE TRIM(name) = ? COLLATE NOCASE').get(trimmedName);
    if (dupPlan) return { status: 'duplicate' as const };
    if (d.isDefault) {
      db.prepare('UPDATE tariff_plans SET is_default = 0').run();
    }
    const info = db
      .prepare(
        'INSERT INTO tariff_plans (name, description, currency, is_default, local_calls_free, tax_percent) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(trimmedName, d.description.trim(), 'PHP', d.isDefault ? 1 : 0, d.localCallsFree ? 1 : 0, d.taxPercent);
    const id = Number(info.lastInsertRowid);
    const rvInfo = db
      .prepare(
        "INSERT INTO rate_versions (tariff_plan_id, version_name, effective_from, effective_to, is_active, status) VALUES (?, 'Initial Effective Tariff v1', ?, ?, 0, ?)"
      )
      .run(id, initialEffectiveFrom, initialEffectiveTo, d.seedDefaultRules ? 'published' : 'draft');
    const rvId = Number(rvInfo.lastInsertRowid);

    if (d.seedDefaultRules) {
      const ins = db.prepare(
        `INSERT INTO digit_patterns (
          rate_version_id, rate_name, call_type, pattern, priority,
          initial_charge_centavos, initial_interval_sec, subsequent_charge_centavos, subsequent_interval_sec,
          subscriber_markup_pct, min_duration_sec, connection_fee_centavos, rounding_mode, time_band, tax_percent, enabled
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'ceil', 'all', ?, 1)`
      );
      ins.run(rvId, 'Local Landline (Optional)', 'LOCAL', '*', 10, 200, 180, 100, 60, 15, d.taxPercent);
      ins.run(rvId, 'Domestic Long Distance (NDD)', 'NDD', '^0[2-8]', 20, 500, 60, 500, 60, 15, d.taxPercent);
      ins.run(rvId, 'Philippine Mobile Outbound', 'MOBILE', '^09', 30, 650, 60, 650, 60, 20, d.taxPercent);
      ins.run(rvId, 'International IDD Standard', 'IDD', '^00', 35, 2000, 60, 2000, 60, 20, d.taxPercent);
    }
    refreshActiveRateVersionForPlan(id);
    logAudit(req.user!.username, 'CREATE_TARIFF_PLAN', 'tariff_plans', id, `Created tariff plan ${trimmedName}`);
    return { status: 'ok' as const, id };
  }).immediate();
  if (result.status === 'duplicate') {
    res.status(409).json({ error: `Tariff plan "${trimmedName}" already exists.` });
    return;
  }
  res.status(201).json({ id: result.id });
});

apiRouter.put('/tariffs/plans/:id', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid tariff plan ID' });
    return;
  }
  const schema = z.object({
    name: z.string().trim().min(2).max(80).optional(),
    description: z.string().max(240).optional(),
    localCallsFree: z.boolean().optional(),
    taxPercent: z.number().int().min(0).max(50).optional(),
    isDefault: z.boolean().optional(),
    expectedRevision: z.string().length(64).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid tariff plan update' });
    return;
  }
  const d = parsed.data;
  const result = db.transaction(() => {
    const existing = db.prepare('SELECT * FROM tariff_plans WHERE id = ?').get(id) as
      | { id: number; name: string; description: string; local_calls_free: number; tax_percent: number; is_default: number }
      | undefined;
    if (!existing) return { status: 'not_found' as const };
    if (planChanged(id, d.expectedRevision)) return { status: 'conflict' as const };
    if (existing.is_default && d.isDefault === false) return { status: 'default_off' as const };
    if (d.isDefault && !db.prepare(`SELECT 1 FROM rate_versions rv JOIN digit_patterns dp ON dp.rate_version_id = rv.id
        WHERE rv.tariff_plan_id = ? AND COALESCE(rv.status, 'published') = 'published' LIMIT 1`).get(id)) {
      return { status: 'no_published_rates' as const };
    }
    const trimmedName = d.name;
    if (trimmedName) {
      const duplicate = db.prepare('SELECT id FROM tariff_plans WHERE TRIM(name) = ? COLLATE NOCASE AND id != ?').get(trimmedName, id);
      if (duplicate) return { status: 'duplicate' as const, name: trimmedName };
    }
    if (d.isDefault) {
      db.prepare('UPDATE tariff_plans SET is_default = 0').run();
    }
    db.prepare(
      `UPDATE tariff_plans
       SET name = ?, description = ?, local_calls_free = ?, tax_percent = ?, is_default = ?
       WHERE id = ?`
    ).run(
      d.name?.trim() ?? existing.name,
      d.description !== undefined ? d.description.trim() : existing.description,
      d.localCallsFree !== undefined ? (d.localCallsFree ? 1 : 0) : existing.local_calls_free,
      d.taxPercent !== undefined ? d.taxPercent : existing.tax_percent,
      d.isDefault !== undefined ? (d.isDefault ? 1 : 0) : existing.is_default,
      id
    );
    logAudit(req.user!.username, 'UPDATE_TARIFF_PLAN', 'tariff_plans', id, `Updated tariff plan #${id}`);
    return { status: 'ok' as const };
  }).immediate();
  if (result.status === 'not_found') {
    res.status(404).json({ error: 'Tariff plan not found' });
  } else if (result.status === 'conflict') {
    res.status(409).json({ error: planConflict });
  } else if (result.status === 'default_off') {
    res.status(409).json({ error: 'Set another plan as default to replace the enterprise default.' });
  } else if (result.status === 'no_published_rates') {
    res.status(409).json({ error: 'Publish rates before making this plan the enterprise default.' });
  } else if (result.status === 'duplicate') {
    res.status(409).json({ error: `Tariff plan "${result.name}" already exists.` });
  } else {
    res.json({ ok: true });
  }
});

apiRouter.delete('/tariffs/plans/:id', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid tariff plan ID' });
    return;
  }
  const parsed = z.object({ expectedRevision: z.string().length(64).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid tariff plan revision.' });
    return;
  }
  // Deleting a plan cascades to all versions and patterns. Preserve the
  // rating trail even for older charges that only reference one of the three,
  // and verify existence and default status inside the write transaction.
  const result = db.transaction(() => {
    const plan = db.prepare('SELECT id, name, is_default FROM tariff_plans WHERE id = ?').get(id) as
      | { id: number; name: string; is_default: number }
      | undefined;
    if (!plan) return { status: 404 as const, error: 'Tariff plan not found' };
    if (planChanged(id, parsed.data.expectedRevision)) return { status: 409 as const, error: planConflict };
    if (plan.is_default) {
      return { status: 409 as const, error: 'Cannot delete the default tariff plan. Set another plan as default first.' };
    }
    const used = db.prepare(`
      SELECT 1 FROM call_charges
      WHERE tariff_plan_id = @id
         OR rate_version_id IN (SELECT id FROM rate_versions WHERE tariff_plan_id = @id)
         OR digit_pattern_id IN (SELECT dp.id FROM digit_patterns dp
             JOIN rate_versions rv ON rv.id = dp.rate_version_id WHERE rv.tariff_plan_id = @id)
      LIMIT 1
    `).get({ id });
    if (used) {
      return { status: 409 as const, error: 'Recorded call charges use this plan. Keep it for billing history and assign a different plan for future calls.' };
    }
    db.prepare('UPDATE pbx_systems SET default_tariff_plan_id = NULL WHERE default_tariff_plan_id = ?').run(id);
    db.prepare('UPDATE trunk_groups SET tariff_plan_id = NULL WHERE tariff_plan_id = ?').run(id);
    db.prepare('DELETE FROM tariff_plans WHERE id = ?').run(id);
    logAudit(req.user!.username, 'DELETE_TARIFF_PLAN', 'tariff_plans', id, `Deleted tariff plan ${plan.name}`);
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ deleted: true });
});

// Published rules and older drafts referenced by recorded calls are billing history.
// Check both foreign keys because legacy charges may contain only one of them.
function draftWriteError(versionId: number) {
  const version = db.prepare('SELECT status FROM rate_versions WHERE id = ?').get(versionId) as { status: string | null } | undefined;
  if (!version) return { status: 404, error: 'Rate version not found' };
  if (version.status !== 'draft') return { status: 409, error: 'Published rates cannot be edited here. Save a new tariff version.' };
  if (db.prepare(`SELECT 1 FROM call_charges WHERE rate_version_id = ?
      OR digit_pattern_id IN (SELECT id FROM digit_patterns WHERE rate_version_id = ?) LIMIT 1`).get(versionId, versionId)) {
    return { status: 409, error: 'Recorded charges use this draft. Save a new version to preserve billing history.' };
  }
}

apiRouter.post('/tariffs/patterns', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const schema = z.object({
    rateVersionId: z.number().int().positive(),
    rateName: z.string().trim().min(2).max(80),
    callType: z.enum(['LOCAL', 'NDD', 'MOBILE', 'IDD', 'TOLL_FREE']),
    pattern: z.string().trim().min(1).max(60),
    priority: z.number().int().min(1).max(999).default(25),
    initialChargePhp: tariffAmountPhp,
    initialIntervalSec: z.number().int().min(1),
    subsequentChargePhp: tariffAmountPhp,
    subsequentIntervalSec: z.number().int().min(1),
    connectionFeePhp: tariffAmountPhp.default(0),
    minimumChargePhp: tariffAmountPhp.default(0),
    minDurationSec: z.number().int().min(0).default(0),
    subscriberMarkupPct: z.number().min(0).max(300).default(15),
    fixedFeePhp: tariffAmountPhp.default(0),
    roundingMode: z.enum(['ceil', 'proportional']).default('ceil'),
    taxPercent: z.number().min(0).max(50).default(12),
    enabled: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid tariff pattern' });
    return;
  }
  const d = parsed.data;
  const amounts = {
    initialChargeCentavos: phpToCentavos(d.initialChargePhp),
    initialIntervalSec: d.initialIntervalSec,
    subsequentChargeCentavos: phpToCentavos(d.subsequentChargePhp),
    subsequentIntervalSec: d.subsequentIntervalSec,
    connectionFeeCentavos: phpToCentavos(d.connectionFeePhp),
    minimumChargeCentavos: phpToCentavos(d.minimumChargePhp),
    fixedFeeCentavos: phpToCentavos(d.fixedFeePhp),
  };
  if (!safeTariffAmounts(amounts)) {
    res.status(400).json({ error: excessiveTariff });
    return;
  }
  const cleanPattern = d.pattern.trim();
  const regexCheck = isSafeRegexPattern(cleanPattern);
  if (!regexCheck.ok) {
    res.status(400).json({ error: regexCheck.error || 'Invalid digit pattern' });
    return;
  }
  const result = db.transaction(() => {
    const conflict = draftWriteError(d.rateVersionId);
    if (conflict) return conflict;
    const info = db
      .prepare(
        `INSERT INTO digit_patterns (
          rate_version_id, rate_name, call_type, pattern, priority,
          initial_charge_centavos, initial_interval_sec, subsequent_charge_centavos, subsequent_interval_sec,
          connection_fee_centavos, minimum_charge_centavos, min_duration_sec, subscriber_markup_pct, fixed_fee_centavos, rounding_mode, tax_percent, enabled
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.rateVersionId,
        d.rateName.trim(),
        d.callType,
        cleanPattern,
        d.priority,
        amounts.initialChargeCentavos,
        amounts.initialIntervalSec,
        amounts.subsequentChargeCentavos,
        amounts.subsequentIntervalSec,
        amounts.connectionFeeCentavos,
        amounts.minimumChargeCentavos,
        d.minDurationSec,
        d.subscriberMarkupPct,
        amounts.fixedFeeCentavos,
        d.roundingMode,
        d.taxPercent,
        d.enabled ? 1 : 0
      );
    logAudit(req.user!.username, 'CREATE_TARIFF_PATTERN', 'digit_patterns', Number(info.lastInsertRowid), `Created tariff ${d.rateName} (${d.callType})`);
    return { id: Number(info.lastInsertRowid) };
  }).immediate();
  if ('error' in result) res.status(result.status).json({ error: result.error });
  else res.status(201).json(result);
});

apiRouter.put('/tariffs/patterns/:id', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid tariff rule ID' });
    return;
  }
  const schema = z.object({
    rateName: z.string().trim().min(2).max(80).optional(),
    callType: z.enum(['LOCAL', 'NDD', 'MOBILE', 'IDD', 'TOLL_FREE']).optional(),
    pattern: z.string().trim().min(1).max(60).optional(),
    priority: z.number().int().min(1).max(999).optional(),
    initialChargePhp: tariffAmountPhp.optional(),
    initialIntervalSec: z.number().int().min(1).optional(),
    subsequentChargePhp: tariffAmountPhp.optional(),
    subsequentIntervalSec: z.number().int().min(1).optional(),
    connectionFeePhp: tariffAmountPhp.optional(),
    minimumChargePhp: tariffAmountPhp.optional(),
    minDurationSec: z.number().int().min(0).optional(),
    subscriberMarkupPct: z.number().min(0).max(300).optional(),
    fixedFeePhp: tariffAmountPhp.optional(),
    roundingMode: z.enum(['ceil', 'proportional']).optional(),
    taxPercent: z.number().min(0).max(50).optional(),
    enabled: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid tariff pattern update' });
    return;
  }
  const existing = db.prepare('SELECT * FROM digit_patterns WHERE id = ?').get(id) as
    | {
        id: number;
        rate_version_id: number;
        rate_name: string;
        call_type: string;
        pattern: string;
        priority: number;
        initial_charge_centavos: number;
        initial_interval_sec: number;
        subsequent_charge_centavos: number;
        subsequent_interval_sec: number;
        connection_fee_centavos: number;
        minimum_charge_centavos: number;
        min_duration_sec: number;
        subscriber_markup_pct: number;
        fixed_fee_centavos: number;
        rounding_mode: string;
        tax_percent: number;
        enabled: number;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Tariff rule not found' });
    return;
  }
  const d = parsed.data;
  if (d.pattern !== undefined) {
    const regexCheck = isSafeRegexPattern(d.pattern);
    if (!regexCheck.ok) {
      res.status(400).json({ error: regexCheck.error || 'Invalid digit pattern syntax.' });
      return;
    }
  }
  const conflict = db.transaction(() => {
    const blocked = draftWriteError(existing.rate_version_id);
    if (blocked) return blocked;
    const amounts = {
      initialChargeCentavos: d.initialChargePhp !== undefined ? phpToCentavos(d.initialChargePhp) : existing.initial_charge_centavos,
      initialIntervalSec: d.initialIntervalSec ?? existing.initial_interval_sec,
      subsequentChargeCentavos: d.subsequentChargePhp !== undefined ? phpToCentavos(d.subsequentChargePhp) : existing.subsequent_charge_centavos,
      subsequentIntervalSec: d.subsequentIntervalSec ?? existing.subsequent_interval_sec,
      connectionFeeCentavos: d.connectionFeePhp !== undefined ? phpToCentavos(d.connectionFeePhp) : existing.connection_fee_centavos,
      minimumChargeCentavos: d.minimumChargePhp !== undefined ? phpToCentavos(d.minimumChargePhp) : (existing.minimum_charge_centavos ?? 0),
      fixedFeeCentavos: d.fixedFeePhp !== undefined ? phpToCentavos(d.fixedFeePhp) : (existing.fixed_fee_centavos ?? 0),
    };
    if (!safeTariffAmounts(amounts)) return { status: 400, error: excessiveTariff };
    db.prepare(
      `UPDATE digit_patterns
       SET rate_name = ?, call_type = ?, pattern = ?, priority = ?,
           initial_charge_centavos = ?, initial_interval_sec = ?,
           subsequent_charge_centavos = ?, subsequent_interval_sec = ?,
           connection_fee_centavos = ?, minimum_charge_centavos = ?, min_duration_sec = ?,
           subscriber_markup_pct = ?, fixed_fee_centavos = ?, rounding_mode = ?, tax_percent = ?, enabled = ?
       WHERE id = ?`
    ).run(
      d.rateName?.trim() ?? existing.rate_name,
      d.callType ?? existing.call_type,
      d.pattern?.trim() ?? existing.pattern,
      d.priority ?? existing.priority,
      amounts.initialChargeCentavos,
      amounts.initialIntervalSec,
      amounts.subsequentChargeCentavos,
      amounts.subsequentIntervalSec,
      amounts.connectionFeeCentavos,
      amounts.minimumChargeCentavos,
      d.minDurationSec ?? existing.min_duration_sec,
      d.subscriberMarkupPct ?? existing.subscriber_markup_pct,
      amounts.fixedFeeCentavos,
      d.roundingMode ?? existing.rounding_mode,
      d.taxPercent ?? existing.tax_percent,
      d.enabled !== undefined ? (d.enabled ? 1 : 0) : existing.enabled,
      id
    );
    logAudit(req.user!.username, 'UPDATE_TARIFF_PATTERN', 'digit_patterns', id, `Updated rule ${d.rateName ?? existing.rate_name}`);
  }).immediate();
  if (conflict) res.status(conflict.status).json({ error: conflict.error });
  else res.json({ ok: true });
});

apiRouter.delete('/tariffs/patterns/:id', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid tariff rule ID' });
    return;
  }
  const conflict = db.transaction(() => {
    const versionId = db.prepare('SELECT rate_version_id FROM digit_patterns WHERE id = ?').pluck().get(id) as number | undefined;
    if (!versionId) return { status: 404, error: 'Tariff rule not found' };
    const blocked = draftWriteError(versionId);
    if (blocked) return blocked;
    db.prepare('DELETE FROM digit_patterns WHERE id = ?').run(id);
    logAudit(req.user!.username, 'DELETE_TARIFF_PATTERN', 'digit_patterns', id, `Deleted tariff rule #${id}`);
  }).immediate();
  if (conflict) res.status(conflict.status).json({ error: conflict.error });
  else res.json({ deleted: true });
});

const draftPatternInputSchema = z.object({
  rateName: z.string().trim().min(2).max(80),
  callType: z.enum(['LOCAL', 'NDD', 'MOBILE', 'IDD', 'TOLL_FREE']),
  pattern: z.string().trim().min(1).max(60),
  priority: z.number().int().min(1).max(999).default(25),
  initialChargeCentavos: z.number().int().min(0),
  initialIntervalSec: z.number().int().min(1),
  subsequentChargeCentavos: z.number().int().min(0),
  subsequentIntervalSec: z.number().int().min(1),
  connectionFeeCentavos: z.number().int().min(0).default(0),
  minimumChargeCentavos: z.number().int().min(0).default(0),
  minDurationSec: z.number().int().min(0).default(0),
  subscriberMarkupPct: z.number().min(0).max(300).default(15),
  fixedFeeCentavos: z.number().int().min(0).default(0),
  roundingMode: z.enum(['ceil', 'proportional']).default('ceil'),
  taxPercent: z.number().min(0).max(50).default(12),
  enabled: z.boolean().default(true),
}).refine(safeTariffAmounts, { message: excessiveTariff });

function enforcePrivateTieTrunkFree(callId: number, durationSec = 0, peer: string | null = null): boolean {
  const classified = db.prepare(`UPDATE logical_calls
    SET direction = 'PRIVATE_TRUNK', destination_type = 'PRIVATE_TRUNK', billable_duration_sec = 0,
        normalized_number = COALESCE(?, normalized_number),
        classification_reason = 'Inter-PBX call over a private trunk.'
    WHERE id = ? AND (direction != 'PRIVATE_TRUNK' OR destination_type != 'PRIVATE_TRUNK' OR billable_duration_sec != 0)`).run(peer, callId).changes;
  const current = db
    .prepare('SELECT billing_status, base_cost_centavos, subscriber_charge_centavos, tax_centavos FROM logical_calls WHERE id = ?')
    .get(callId) as
    | { billing_status: string; base_cost_centavos: number; subscriber_charge_centavos: number; tax_centavos: number }
    | undefined;
  const latestCharge = db
    .prepare(
      `SELECT digit_pattern_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos
       FROM call_charges WHERE logical_call_id = ? ORDER BY id DESC LIMIT 1`
    )
    .get(callId) as
    | { digit_pattern_id: number | null; base_cost_centavos: number; subscriber_charge_centavos: number; tax_centavos: number }
    | undefined;

  const callNeedsUpdate =
    !current ||
    current.billing_status !== 'FREE' ||
    current.base_cost_centavos !== 0 ||
    current.subscriber_charge_centavos !== 0 ||
    current.tax_centavos !== 0;
  const chargeNeedsUpdate =
    Boolean(latestCharge) &&
    (latestCharge!.digit_pattern_id !== null ||
      latestCharge!.base_cost_centavos !== 0 ||
      latestCharge!.subscriber_charge_centavos !== 0 ||
      latestCharge!.tax_centavos !== 0);

  if (!classified && !callNeedsUpdate && !chargeNeedsUpdate) return false;

  saveRepricedCharge(callId, { tariffPlanId: null, rateVersionId: null }, {
    status: 'FREE',
    reason: 'Private tie-trunk calls are zero-rated',
    matchedPatternId: null,
    matchedRateName: null,
    matchedPattern: null,
    durationSec,
    initialChargeCentavos: 0,
    subsequentUnits: '0',
    subsequentChargeCentavos: 0,
    connectionFeeCentavos: 0,
    baseSubtotalCentavos: 0,
    subscriberChargeCentavos: 0,
    taxPercent: 0,
    taxCentavos: 0,
    totalBaseWithTaxCentavos: 0,
    totalSubscriberWithTaxCentavos: 0,
    traceSteps: [['Billing', 'Private tie-trunk calls are zero-rated']],
  });
  return true;
}

apiRouter.post('/tariffs/impact-preview', requireAuth, (req, res) => {
  const schema = z.object({
    tariffPlanId: z.number().int().positive(),
    effectiveFrom: z.string().trim(),
    effectiveTo: z.string().trim().nullable().optional(),
    patterns: z.array(draftPatternInputSchema).min(1).max(100),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.some(issue => issue.message === excessiveTariff) ? excessiveTariff : 'Invalid tariff impact preview request' });
    return;
  }
  const { tariffPlanId, effectiveFrom, patterns } = parsed.data;
  const effectiveTo = parsed.data.effectiveTo?.trim() ? parsed.data.effectiveTo.trim() : null;
  if (!isValidIsoDate(effectiveFrom) || (effectiveTo && !isValidIsoDate(effectiveTo))) {
    res.status(400).json({ error: 'Enter effective dates as YYYY-MM-DD' });
    return;
  }
  if (effectiveTo && effectiveTo < effectiveFrom) {
    res.status(400).json({ error: 'Effective-to date must be on or after effective-from date' });
    return;
  }
  const plan = db.prepare('SELECT id, local_calls_free FROM tariff_plans WHERE id = ?').get(tariffPlanId) as
    | { id: number; local_calls_free: number }
    | undefined;
  if (!plan) {
    res.status(404).json({ error: 'Tariff plan not found' });
    return;
  }

  const lockedPeriod = db
    .prepare("SELECT period_code, end_date FROM billing_periods WHERE status = 'locked' AND end_date >= ? ORDER BY end_date DESC LIMIT 1")
    .get(effectiveFrom) as { period_code: string; end_date: string } | undefined;
  if (lockedPeriod) {
    res.json({
      closedPeriod: true,
      lockedUntil: lockedPeriod.end_date,
      privateCallsCredited: 0,
      privateCreditCentavos: 0,
      changedCalls: 0,
      deltaSubtotalCentavos: 0,
      deltaTotalCentavos: 0,
    });
    return;
  }

  for (const rule of patterns) {
    const check = isSafeRegexPattern(rule.pattern);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
  }
  const draftRules: RatingPatternRule[] = patterns.map((p, idx) => ({
    id: idx + 1,
    rateName: p.rateName,
    callType: p.callType,
    pattern: p.pattern.trim(),
    priority: p.priority,
    initialChargeCentavos: p.initialChargeCentavos,
    initialIntervalSec: p.initialIntervalSec,
    subsequentChargeCentavos: p.subsequentChargeCentavos,
    subsequentIntervalSec: p.subsequentIntervalSec,
    subscriberMarkupPct: p.subscriberMarkupPct,
    minDurationSec: p.minDurationSec,
    connectionFeeCentavos: p.connectionFeeCentavos,
    minimumChargeCentavos: p.minimumChargeCentavos,
    fixedFeeCentavos: p.fixedFeeCentavos,
    roundingMode: p.roundingMode,
    timeBand: 'all',
    taxPercent: p.taxPercent,
    enabled: p.enabled,
  }));

  const scope = getDepartmentScope(req.user);
  const laterPublishedVersions = db
    .prepare(
      `SELECT effective_from, effective_to
       FROM rate_versions
       WHERE tariff_plan_id = ?
         AND COALESCE(status, 'published') = 'published'
         AND effective_from > ?`
    )
    .all(tariffPlanId, effectiveFrom) as Array<{ effective_from: string; effective_to: string | null }>;

  const calls = db
    .prepare(
      `SELECT lc.id, lc.pbx_id, lc.started_at, lc.trunk_identifier, lc.trunk_group_id, lc.direction, lc.destination_type, lc.outcome,
              lc.billable_duration_sec, lc.normalized_number, lc.subscriber_charge_centavos, lc.tax_centavos
       FROM logical_calls lc
       LEFT JOIN billing_periods bp ON bp.id = lc.billing_period_id
       WHERE COALESCE(bp.status, 'open') = 'open'
         AND substr(lc.started_at, 1, 10) >= ?
         AND (? IS NULL OR substr(lc.started_at, 1, 10) <= ?)
         ${scope.scoped ? 'AND lc.department_id = ?' : ''}`
    )
    .all(effectiveFrom, effectiveTo, effectiveTo, ...(scope.scoped ? [scope.departmentId] : [])) as Array<{
    id: number;
    pbx_id: number;
    started_at: string;
    trunk_identifier: string | null;
    trunk_group_id: number | null;
    direction: string;
    destination_type: string;
    outcome: string;
    billable_duration_sec: number;
    normalized_number: string | null;
    subscriber_charge_centavos: number;
    tax_centavos: number;
  }>;

  let changedCalls = 0;
  let privateCallsCredited = 0;
  let privateCreditCentavos = 0;
  let deltaSubtotalCentavos = 0;
  let deltaTotalCentavos = 0;

  // Controller and trunk mappings are stable for the duration of this preview.
  const mappings = new Map<string, ReturnType<typeof resolvePlanAndTrunkForControllerCall>>();
  for (const c of calls) {
    const callDate = c.started_at.slice(0, 10);
    const supersededByLater = laterPublishedVersions.some(
      (v) => callDate >= v.effective_from && (v.effective_to === null || callDate <= v.effective_to)
    );
    const key = JSON.stringify([c.pbx_id, c.trunk_identifier, c.trunk_group_id]);
    let ctx = mappings.get(key);
    if (!ctx) {
      ctx = resolvePlanAndTrunkForControllerCall({
        pbxId: c.pbx_id, trunkIdentifier: c.trunk_identifier, trunkGroupId: c.trunk_group_id,
      });
      mappings.set(key, ctx);
    }
    // Publication also clears old charges on newly private trunks, even
    // where a later version wins. Keep these separate from rate changes.
    if (ctx.isPrivateTieTrunk || c.direction === 'PRIVATE_TRUNK') {
      const credit = c.subscriber_charge_centavos + c.tax_centavos;
      if (credit > 0) {
        privateCallsCredited++;
        privateCreditCentavos += credit;
      }
      continue;
    }
    if (supersededByLater || ctx.tariffPlanId !== tariffPlanId) continue;
    const trace = rateClassifiedCall({
      direction: c.direction,
      destinationType: c.destination_type,
      outcome: c.outcome,
      durationSec: c.billable_duration_sec,
      normalizedDigits: c.normalized_number ?? '',
      patterns: draftRules,
      localCallsFree: Boolean(plan.local_calls_free),
    });
    const oldTotal = c.subscriber_charge_centavos + c.tax_centavos;
    const newTotal = trace.totalSubscriberWithTaxCentavos;
    if (newTotal !== oldTotal || trace.subscriberChargeCentavos !== c.subscriber_charge_centavos) {
      changedCalls++;
      deltaSubtotalCentavos += trace.subscriberChargeCentavos - c.subscriber_charge_centavos;
      deltaTotalCentavos += newTotal - oldTotal;
    }
  }

  res.json({
    closedPeriod: false,
    lockedUntil: null,
    privateCallsCredited,
    privateCreditCentavos,
    changedCalls,
    deltaSubtotalCentavos,
    deltaTotalCentavos,
  });
});

function reRateOpenCallsForVersion(
  planId: number, versionId: number, effectiveFrom: string, effectiveTo: string | null
): number {
  let rerated = 0;
  const calls = db
    .prepare(
      `SELECT lc.id, lc.pbx_id, lc.started_at, lc.trunk_identifier, lc.trunk_group_id, lc.direction, lc.destination_type, lc.outcome,
              lc.billable_duration_sec, lc.normalized_number
       FROM logical_calls lc
       LEFT JOIN billing_periods bp ON bp.id = lc.billing_period_id
       WHERE COALESCE(bp.status, 'open') = 'open'
         AND NOT EXISTS (
           SELECT 1 FROM billing_periods bp_lock
           WHERE bp_lock.status = 'locked'
             AND substr(lc.started_at, 1, 10) >= bp_lock.start_date
             AND substr(lc.started_at, 1, 10) <= bp_lock.end_date
         )
         AND substr(lc.started_at, 1, 10) >= ?
         AND (? IS NULL OR substr(lc.started_at, 1, 10) <= ?)`
    )
    .all(effectiveFrom, effectiveTo, effectiveTo) as Array<{
    id: number;
    pbx_id: number;
    started_at: string;
    trunk_identifier: string | null;
    trunk_group_id: number | null;
    direction: string;
    destination_type: string;
    outcome: string;
    billable_duration_sec: number;
    normalized_number: string | null;
  }>;

  for (const c of calls) {
    const tariffCtx = resolveEffectiveTariffForCall(
      {
        callId: c.id,
        pbxId: c.pbx_id,
        trunkIdentifier: c.trunk_identifier,
        trunkGroupId: c.trunk_group_id,
        callStartedAt: c.started_at,
      }
    );
    // A later published tariff can supersede part of this date range.
    const isPrivate = tariffCtx.isPrivateTieTrunk || c.direction === 'PRIVATE_TRUNK';
    if (!isPrivate && tariffCtx.rateVersionId !== versionId) continue;
    if (tariffCtx.trunkGroupId !== c.trunk_group_id) {
      db.prepare('UPDATE logical_calls SET trunk_group_id = ? WHERE id = ?').run(tariffCtx.trunkGroupId, c.id);
    }
    if (isPrivate) {
      if (enforcePrivateTieTrunkFree(c.id, c.billable_duration_sec)) rerated++;
      continue;
    }

    const trace = rateStoredCall(c, tariffCtx);
    saveRepricedCharge(c.id, tariffCtx, trace);
    rerated++;
  }
  return rerated;
}

apiRouter.post('/tariffs/versions', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const schema = z.object({
    tariffPlanId: z.number().int().positive(),
    effectiveFrom: z.string().trim(),
    effectiveTo: z.string().trim().nullable().optional(),
    status: z.enum(['draft', 'published']).default('published'),
    expectedDraftRevision: z.string().length(64).nullable().optional(),
    note: z.string().trim().max(240).default(''),
    patterns: z.array(draftPatternInputSchema).min(1).max(100),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.some(issue => issue.message === excessiveTariff) ? excessiveTariff : 'Invalid tariff version payload' });
    return;
  }

  const { tariffPlanId, effectiveFrom, status, note, patterns } = parsed.data;
  const effectiveTo = parsed.data.effectiveTo?.trim() ? parsed.data.effectiveTo.trim() : null;
  if (!isValidIsoDate(effectiveFrom) || (effectiveTo && !isValidIsoDate(effectiveTo))) {
    res.status(400).json({ error: 'Enter effective dates as YYYY-MM-DD' });
    return;
  }
  if (effectiveTo && effectiveTo < effectiveFrom) {
    res.status(400).json({ error: 'Effective-to date must be on or after effective-from date' });
    return;
  }

  const plan = db.prepare('SELECT id, name, local_calls_free FROM tariff_plans WHERE id = ?').get(tariffPlanId) as
    | { id: number; name: string; local_calls_free: number }
    | undefined;
  if (!plan) {
    res.status(404).json({ error: 'Tariff plan not found' });
    return;
  }

  if (status === 'published') {
    const lockedPeriod = db
      .prepare("SELECT period_code, end_date FROM billing_periods WHERE status = 'locked' AND end_date >= ? ORDER BY end_date DESC LIMIT 1")
      .get(effectiveFrom) as { period_code: string; end_date: string } | undefined;
    if (lockedPeriod) {
      res.status(409).json({
        error: `Closed billing periods cannot be re-priced. Use a date after ${lockedPeriod.end_date}.`,
      });
      return;
    }
  }

  for (const p of patterns) {
    const regexCheck = isSafeRegexPattern(p.pattern.trim());
    if (!regexCheck.ok) {
      res.status(400).json({ error: regexCheck.error || `Invalid digit pattern for ${p.rateName}` });
      return;
    }
  }

  const todayIso = getBusinessTodayIso();
  let versionId = 0;
  let versionName = '';
  let replaced = false;
  let rerated = 0;

  const saved = db.transaction(() => {
    // Only a draft can be edited in place. Published versions and their
    // pattern IDs are part of historical charge traces, even for the same day.
    const draft = status === 'draft' ? db.prepare(`
      SELECT id, version_name FROM rate_versions AS draft
      WHERE tariff_plan_id = ? AND effective_from = ? AND status = 'draft'
        AND NOT EXISTS (
          SELECT 1 FROM rate_versions rv WHERE rv.tariff_plan_id = draft.tariff_plan_id
            AND rv.effective_from = draft.effective_from AND rv.status = 'published' AND rv.id > draft.id
        )
      ORDER BY id DESC LIMIT 1
    `).get(tariffPlanId, effectiveFrom) as { id: number; version_name: string } | undefined : undefined;

    // Older API clients omit the precondition. An explicit null means create only.
    const expected = parsed.data.expectedDraftRevision;
    if (status === 'draft' && expected !== undefined && expected !== (draft ? currentDraftRevision(draft.id) : null)) {
      return false;
    }
    if (draft) {
      const conflict = draftWriteError(draft.id);
      if (conflict) return conflict.error;
      replaced = true;
      versionId = draft.id;
      versionName = draft.version_name;
      db.prepare(
        "UPDATE rate_versions SET effective_to = ?, status = ?, note = ?, created_by = ?, created_at = datetime('now') WHERE id = ?"
      ).run(effectiveTo, status, note || 'Tariff update', req.user!.username, versionId);
      db.prepare('DELETE FROM digit_patterns WHERE rate_version_id = ?').run(versionId);
    } else {
      const cnt = (
        db.prepare('SELECT COUNT(*) as c FROM rate_versions WHERE tariff_plan_id = ?').get(tariffPlanId) as { c: number }
      ).c;
      versionName = `Version ${cnt + 1}`;
      const ins = db
        .prepare(
          'INSERT INTO rate_versions (tariff_plan_id, version_name, effective_from, effective_to, is_active, status, note, created_by) VALUES (?, ?, ?, ?, 0, ?, ?, ?)'
        )
        .run(tariffPlanId, versionName, effectiveFrom, effectiveTo, status, note || 'Tariff update', req.user!.username);
      versionId = Number(ins.lastInsertRowid);
    }

    const insPat = db.prepare(
      `INSERT INTO digit_patterns (
        rate_version_id, rate_name, call_type, pattern, priority,
        initial_charge_centavos, initial_interval_sec, subsequent_charge_centavos, subsequent_interval_sec,
        connection_fee_centavos, minimum_charge_centavos, min_duration_sec, subscriber_markup_pct, fixed_fee_centavos,
        rounding_mode, time_band, tax_percent, enabled
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'all', ?, ?)`
    );
    for (const p of patterns) {
      insPat.run(
        versionId,
        p.rateName.trim(),
        p.callType,
        p.pattern.trim(),
        p.priority,
        p.initialChargeCentavos,
        p.initialIntervalSec,
        p.subsequentChargeCentavos,
        p.subsequentIntervalSec,
        p.connectionFeeCentavos,
        p.minimumChargeCentavos,
        p.minDurationSec,
        p.subscriberMarkupPct,
        p.fixedFeeCentavos,
        p.roundingMode,
        p.taxPercent,
        p.enabled ? 1 : 0
      );
    }

    if (status === 'published') {
      refreshActiveRateVersionForPlan(tariffPlanId, todayIso);
      rerated = reRateOpenCallsForVersion(tariffPlanId, versionId, effectiveFrom, effectiveTo);
    }
    logAudit(
      req.user!.username,
      'SAVE_TARIFF_VERSION',
      'rate_versions',
      versionId,
      `${replaced ? 'Updated' : 'Saved'} ${versionName} (${status}) for ${plan.name} (effective ${effectiveFrom}${effectiveTo ? `..${effectiveTo}` : ''}${note ? `: ${note}` : ''}); re-rated ${rerated} open call(s).`
    );
    return true;
  }).immediate();
  if (saved !== true) {
    res.status(409).json({ error: saved || draftConflict });
    return;
  }
  res.status(201).json({ ok: true, versionId, versionName, status, effectiveTo, replaced, rerated });
});

apiRouter.post('/tariffs/versions/:id/publish', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const versionId = parsePositiveInt(req.params.id);
  if (!versionId) {
    res.status(400).json({ error: 'Invalid rate version ID' });
    return;
  }

  const versionRow = db
    .prepare(
      `SELECT rv.id, rv.tariff_plan_id, rv.version_name, rv.effective_from, rv.effective_to, COALESCE(rv.status, 'published') as status,
              tp.name as plan_name
       FROM rate_versions rv
       JOIN tariff_plans tp ON tp.id = rv.tariff_plan_id
       WHERE rv.id = ?`
    )
    .get(versionId) as
    | {
        id: number;
        tariff_plan_id: number;
        version_name: string;
        effective_from: string;
        effective_to: string | null;
        status: string;
        plan_name: string;
      }
    | undefined;

  if (!versionRow) {
    res.status(404).json({ error: 'Tariff version not found' });
    return;
  }

  if (versionRow.status !== 'draft') {
    res.status(409).json({ error: 'This version is already published.' });
    return;
  }
  if (db.prepare(`SELECT 1 FROM rate_versions WHERE tariff_plan_id = ? AND effective_from = ?
      AND status = 'published' AND id > ?`).get(versionRow.tariff_plan_id, versionRow.effective_from, versionId)) {
    res.status(409).json({ error: 'A newer version was published for this date. Review the draft and save it as a new version.' });
    return;
  }

  const lockedPeriod = db
    .prepare("SELECT period_code, end_date FROM billing_periods WHERE status = 'locked' AND end_date >= ? ORDER BY end_date DESC LIMIT 1")
    .get(versionRow.effective_from) as { period_code: string; end_date: string } | undefined;
  if (lockedPeriod) {
    res.status(409).json({
      error: `Closed billing periods cannot be re-priced. Adjust effective date after ${lockedPeriod.end_date}.`,
    });
    return;
  }

  const todayIso = getBusinessTodayIso();
  let rerated = 0;
  const publish = z.object({ expectedDraftRevision: z.string().length(64).optional() }).safeParse(req.body ?? {});
  if (!publish.success) {
    res.status(400).json({ error: 'Invalid draft revision.' });
    return;
  }
  const published = db.transaction(() => {
    const expected = publish.data.expectedDraftRevision;
    if (expected !== undefined && expected !== currentDraftRevision(versionId)) return false;
    const conflict = draftWriteError(versionId);
    if (conflict) return conflict.error;
    if (!db.prepare('SELECT 1 FROM digit_patterns WHERE rate_version_id = ?').get(versionId)) {
      return 'Add at least one rule before publishing this draft.';
    }
    if (!db.prepare("UPDATE rate_versions SET status = 'published' WHERE id = ? AND status = 'draft'").run(versionId).changes) return false;
    refreshActiveRateVersionForPlan(versionRow.tariff_plan_id, todayIso);
    rerated = reRateOpenCallsForVersion(versionRow.tariff_plan_id, versionId, versionRow.effective_from, versionRow.effective_to);
    logAudit(
      req.user!.username,
      'PUBLISH_TARIFF_VERSION',
      'rate_versions',
      versionId,
      `Published ${versionRow.version_name} for ${versionRow.plan_name} (effective ${versionRow.effective_from}${versionRow.effective_to ? `..${versionRow.effective_to}` : ''}); re-rated ${rerated} open call(s).`
    );
    return true;
  }).immediate();
  if (published !== true) {
    res.status(409).json({ error: published || draftConflict });
    return;
  }

  res.json({ ok: true, versionId, rerated });
});

function overlappingPeriod(startDate: string, endDate: string, excludeId = 0) {
  return db.prepare(`SELECT period_code FROM billing_periods
    WHERE id <> ? AND start_date <= ? AND end_date >= ?
    ORDER BY (status = 'locked') DESC, id DESC LIMIT 1`).pluck().get(excludeId, endDate, startDate);
}

apiRouter.post('/accounting/periods', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const schema = z.object({
    periodCode: z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Period code must match YYYY-MM (e.g. 2027-01)'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Period code must match YYYY-MM (e.g. 2027-01).' });
    return;
  }
  const { periodCode } = parsed.data;
  const [yearStr, monthStr] = periodCode.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startDate = `${periodCode}-01`;
  const endDate = `${periodCode}-${String(lastDay).padStart(2, '0')}`;
  const result = db.transaction(() => {
    if (db.prepare('SELECT id FROM billing_periods WHERE period_code = ?').get(periodCode)) {
      return { status: 'duplicate' as const };
    }
    const conflict = overlappingPeriod(startDate, endDate);
    if (conflict) {
      return { status: 'overlap' as const, conflict };
    }
    const info = db
      .prepare("INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES (?, ?, ?, 'open')")
      .run(periodCode, startDate, endDate);
    const id = Number(info.lastInsertRowid);
    db.prepare(
      `UPDATE logical_calls
       SET billing_period_id = ?
       WHERE billing_period_id IS NULL
         AND substr(started_at, 1, 10) >= ?
         AND substr(started_at, 1, 10) <= ?`
    ).run(id, startDate, endDate);
    logAudit(req.user!.username, 'CREATE_BILLING_PERIOD', 'billing_periods', id, `Opened billing period ${periodCode} (${startDate} to ${endDate})`);
    return { status: 'ok' as const, id };
  }).immediate();
  if (result.status === 'duplicate') {
    res.status(409).json({ error: `Billing period ${periodCode} already exists.` });
    return;
  }
  if (result.status === 'overlap') {
    res.status(409).json({ error: `Dates overlap billing period ${result.conflict}. Resolve the overlap before proceeding.` });
    return;
  }
  res.status(201).json({ id: result.id, periodCode, startDate, endDate, status: 'open' });
});

const expectedReviewSchema = z.object({
  expectedReview: z.object({ chargeback: z.string().length(64), reconciliation: z.string().length(64) }).optional(),
}).strict();

apiRouter.post('/accounting/periods/:id/lock', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid billing period ID' });
    return;
  }
  const period = db.prepare('SELECT id, period_code, start_date, end_date, status FROM billing_periods WHERE id = ?').get(id) as
    | { id: number; period_code: string; start_date: string; end_date: string; status: string }
    | undefined;
  if (!period) {
    res.status(404).json({ error: 'Billing period not found' });
    return;
  }
  if (period.status === 'locked') {
    res.status(409).json({ error: `Billing period ${period.period_code} is already locked.` });
    return;
  }
  const conflict = overlappingPeriod(period.start_date, period.end_date, id);
  if (conflict) {
    res.status(409).json({ error: `Dates overlap billing period ${conflict}. Resolve the overlap before proceeding.` });
    return;
  }
  const parsed = expectedReviewSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid billing review. Refresh the period before locking.' });
    return;
  }
  const { expectedReview } = parsed.data;
  const reconciliationSummary = db.transaction(() => {
    const summary = getPeriodReconciliationSummary(id);
    if (expectedReview && (expectedReview.reconciliation !== summary.revision ||
        expectedReview.chargeback !== readChargeback(period, getDepartmentScope(req.user)).revision)) return null;
    const changed = db.prepare("UPDATE billing_periods SET status = 'locked', locked_at = datetime('now'), locked_by = ? WHERE id = ? AND status = 'open'")
      .run(req.user!.username, id);
    if (!changed.changes) return null;
    db.prepare(
      `UPDATE logical_calls
       SET billing_period_id = ?
       WHERE billing_period_id IS NULL
         AND substr(started_at, 1, 10) >= ?
         AND substr(started_at, 1, 10) <= ?`
    ).run(id, period.start_date, period.end_date);
    const reconNote = summary.unreconciledPeriod
      ? ' (no carrier invoice reconciled)'
      : summary.openDiscrepancyCount || summary.disputedCount || summary.skippedCount || summary.unknownSkippedBatches || summary.changedItems || summary.unreviewedCalls
        ? ` (warning: ${summary.openDiscrepancyCount} open, ${summary.disputedCount} disputed reconciliation item(s), ` +
          `${summary.skippedCount} skipped CSV row(s), ${summary.unknownSkippedBatches} batch(es) with unknown skipped count, ` +
          `${summary.unreviewedCalls} unreviewed call(s), ${summary.changedItems} changed item(s))`
        : ' (carrier reconciliation clean)';
    logAudit(
      req.user!.username,
      'LOCK_BILLING_PERIOD',
      'billing_periods',
      id,
      `Finalized and locked billing period ${period.period_code}${reconNote}`
    );
    return summary;
  }).immediate();
  if (!reconciliationSummary) {
    res.status(409).json({ error: 'Billing or reconciliation changed. Review the latest totals and warnings before locking.' });
    return;
  }
  res.json({ locked: true, reconciliationSummary });
});

function readUploadedImportFile(file: Express.Multer.File | undefined): string {
  if (!file) {
    throw Object.assign(new Error('No CSV file was uploaded.'), { status: 400 });
  }
  const resolved = path.resolve(file.path);
  if (!isRegularFileInside(IMPORTS_DIR, resolved)) {
    throw Object.assign(new Error('Invalid upload path.'), { status: 400 });
  }
  return fs.readFileSync(resolved, 'utf8');
}

function cleanupUploadedImportFile(file: Express.Multer.File | undefined): void {
  if (!file) return;
  try {
    const baseDir = path.resolve(IMPORTS_DIR);
    const resolved = path.resolve(file.path);
    if (resolved.startsWith(baseDir + path.sep) && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch {
    // Non-fatal temp cleanup error
  }
}

const carrierMappingSchema = z.object({
  startedAtColumn: z.string().trim().min(1).max(160).optional(),
  dateColumn: z.string().trim().min(1).max(160).optional(),
  timeColumn: z.string().trim().min(1).max(160).optional(),
  calledNumberColumn: z.string().trim().min(1).max(160),
  durationColumn: z.string().trim().min(1).max(160),
  chargeColumn: z.string().trim().min(1).max(160),
  callingNumberColumn: z.string().trim().min(1).max(160).optional(),
  trunkColumn: z.string().trim().min(1).max(160).optional(),
  callTypeColumn: z.string().trim().min(1).max(160).optional(),
  externalRefColumn: z.string().trim().min(1).max(160).optional(),
  durationUnit: z.enum(['auto', 'seconds', 'minutes']).optional(),
  dateOrder: z.enum(['auto', 'mdy', 'dmy']).optional(),
});

function formatCsvFilename(value: string): string {
  const withoutExt = value.replace(/\.csv$/i, '');
  const stem = withoutExt.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 76);
  return `${stem || 'carrier-reconciliation'}.csv`;
}

apiRouter.get(
  '/accounting/reconciliation/summary',
  requireAuth,
  requireRole('Billing Administrator', 'System Administrator', 'Auditor'),
  (req, res) => {
    const periodId = parsePositiveInt(req.query.periodId);
    if (!periodId) {
      res.status(400).json({ error: 'Valid periodId query parameter is required.' });
      return;
    }
    const period = db
      .prepare('SELECT id, period_code, start_date, end_date, status FROM billing_periods WHERE id = ?')
      .get(periodId) as { id: number; period_code: string; start_date: string; end_date: string; status: string } | undefined;
    if (!period) {
      res.status(404).json({ error: 'Billing period not found.' });
      return;
    }
    const result = db.transaction(() => {
      const invoices = listPeriodCarrierInvoices(periodId);
      return { summary: getPeriodReconciliationSummary(periodId, invoices), invoices };
    })();
    res.json({ period, ...result });
  }
);

// Only parser diagnostics are safe to return as CSV validation errors.
function parseInvoiceInput<T>(parse: () => T): T {
  try {
    return parse();
  } catch (err) {
    throw Object.assign(new Error(err instanceof Error ? err.message : 'Invalid invoice CSV.'), { status: 400 });
  }
}

function invoiceUploadError(res: Response, err: unknown) {
  const status = (err as { status?: number })?.status;
  if (err instanceof Error && (status === 400 || status === 409 || status === 422)) {
    res.status(status).json({ error: err.message });
    return;
  }
  console.error('Carrier invoice processing failed', { code: (err as { code?: string })?.code });
  res.status(500).json({ error: 'Could not process the carrier invoice. Check the server logs and retry.' });
}

apiRouter.post(
  '/accounting/reconciliation/preview-csv',
  ...checkedUpload('Billing Administrator', upload.single('file')),
  (req, res) => {
    try {
      const csvText = readUploadedImportFile(req.file);
      const parsed = parseInvoiceInput(() => parseCsvRecords(csvText));
      const suggestedMapping = suggestColumnMapping(parsed.headers);
      res.json({
        filename: sanitizeUploadFilename(req.file?.originalname, 'carrier-invoice.csv'),
        headers: parsed.headers,
        sampleRows: parsed.rows.slice(0, 5),
        totalRows: parsed.totalRows,
        suggestedMapping,
      });
    } catch (err) {
      invoiceUploadError(res, err);
    } finally {
      cleanupUploadedImportFile(req.file);
    }
  }
);

apiRouter.post(
  '/accounting/reconciliation/invoices',
  ...checkedUpload('Billing Administrator', upload.single('file')),
  (req, res) => {
    try {
      const csvText = readUploadedImportFile(req.file);
      const billingPeriodId = parsePositiveInt(req.body?.billingPeriodId);
      if (!billingPeriodId) {
        res.status(400).json({ error: 'Valid billingPeriodId is required.' });
        return;
      }
      const period = db
        .prepare('SELECT id, period_code, start_date, end_date, status FROM billing_periods WHERE id = ?')
        .get(billingPeriodId) as
        | { id: number; period_code: string; start_date: string; end_date: string; status: string }
        | undefined;
      if (!period) {
        res.status(404).json({ error: 'Billing period not found.' });
        return;
      }
      if (period.status === 'locked') {
        res.status(409).json({ error: `Billing period ${period.period_code} is locked. Unlock or select an open period before uploading carrier invoices.` });
        return;
      }

      const metaSchema = z.object({
        providerName: z.string().trim().min(1, 'Provider or carrier label is required.').max(120),
        invoiceNumber: z.string().trim().min(1, 'Invoice number is required.').max(80),
        invoiceDate: z.string().trim().optional().refine((val) => !val || isValidIsoDate(val), {
          message: 'Invoice date must match YYYY-MM-DD.',
        }),
        timeToleranceSec: z.preprocess(
          (val) => (val === '' || val === null ? undefined : val),
          z.coerce.number().int().min(0).max(3600).default(120)
        ),
        durationToleranceSec: z.preprocess(
          (val) => (val === '' || val === null ? undefined : val),
          z.coerce.number().int().min(0).max(600).default(10)
        ),
        amountTolerancePhp: z.preprocess(
          (val) => (val === '' || val === null ? undefined : val),
          z.coerce.number().finite().min(0).max(10000).default(0.5)
        ),
      });
      const metaParsed = metaSchema.safeParse(req.body);
      if (!metaParsed.success) {
        res.status(400).json({ error: metaParsed.error.issues[0]?.message || 'Invalid invoice metadata.' });
        return;
      }

      let rawMapping: unknown;
      try {
        rawMapping = typeof req.body?.mapping === 'string' ? JSON.parse(req.body.mapping) : req.body?.mapping;
      } catch {
        res.status(400).json({ error: 'Invalid column mapping JSON.' });
        return;
      }
      const mappingParsed = carrierMappingSchema.safeParse(rawMapping);
      if (!mappingParsed.success) {
        res.status(400).json({ error: mappingParsed.error.issues[0]?.message || 'Invalid CSV column mapping.' });
        return;
      }
      const mapping: CarrierCsvMapping = mappingParsed.data;

      const checksum = computeCsvChecksum(csvText);
      const parsedCsv = parseInvoiceInput(() => parseCsvRecords(csvText));
      const { lines, skippedErrors } = parseInvoiceInput(() => parseCarrierInvoiceLines(parsedCsv, mapping));
      const tolerances = {
        timeToleranceSec: metaParsed.data.timeToleranceSec,
        durationToleranceSec: metaParsed.data.durationToleranceSec,
        amountToleranceCentavos: phpToCentavos(metaParsed.data.amountTolerancePhp),
      };

      // Keep the checksum, invoice lines and initial matches atomic so a failed upload can be retried.
      const result = db.transaction(() => {
        if (!db.prepare("SELECT 1 FROM billing_periods WHERE id = ? AND status = 'open'").get(billingPeriodId)) {
          throw Object.assign(new Error('This billing period is no longer open.'), { status: 409 });
        }
        const duplicate = db.prepare('SELECT invoice_number FROM carrier_invoices WHERE billing_period_id = ? AND source_checksum = ?')
          .get(billingPeriodId, checksum) as { invoice_number: string } | undefined;
        if (duplicate) {
          throw Object.assign(new Error(`This CSV file was already uploaded to ${period.period_code} as invoice ${duplicate.invoice_number}.`), { status: 409 });
        }
        const info = db
          .prepare(
            `INSERT INTO carrier_invoices (
               billing_period_id, provider_name, invoice_number, invoice_date,
               source_filename, source_checksum, column_mapping_json,
               time_tolerance_sec, duration_tolerance_sec, amount_tolerance_centavos,
               total_lines, skipped_lines, uploaded_by
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            billingPeriodId,
            metaParsed.data.providerName,
            metaParsed.data.invoiceNumber,
            metaParsed.data.invoiceDate || null,
            sanitizeUploadFilename(req.file?.originalname, 'carrier-invoice.csv'),
            checksum,
            JSON.stringify(mapping),
            tolerances.timeToleranceSec,
            tolerances.durationToleranceSec,
            tolerances.amountToleranceCentavos,
            lines.length,
            skippedErrors.length,
            req.user!.username
          );
        const invoiceId = Number(info.lastInsertRowid);

        const insertLine = db.prepare(
          `INSERT INTO carrier_invoice_lines (
             invoice_id, line_number, started_at, started_at_ms,
             called_number_raw, called_number_norm, calling_number,
             trunk_identifier, call_type, external_ref,
             duration_sec, charge_centavos, raw_row_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const line of lines) {
          insertLine.run(
            invoiceId,
            line.lineNumber,
            line.startedAt,
            line.startedAtMs,
            line.calledNumberRaw,
            line.calledNumberNorm,
            line.callingNumber,
            line.trunkIdentifier,
            line.callType,
            line.externalRef,
            line.durationSec,
            line.chargeCentavos,
            line.rawRowJson
          );
        }
        const invoice = runReconciliationForInvoice(invoiceId, tolerances);
        logAudit(req.user!.username, 'UPLOAD_CARRIER_INVOICE', 'carrier_invoices', invoice.id,
          `Uploaded ${metaParsed.data.providerName} invoice ${metaParsed.data.invoiceNumber} (${lines.length} lines, ${skippedErrors.length} skipped) for ${period.period_code}`);
        return { invoice, summary: getPeriodReconciliationSummary(billingPeriodId) };
      }).immediate();

      res.status(201).json({
        ...result,
        skippedCount: skippedErrors.length,
        skippedSamples: skippedErrors.slice(0, 10),
      });
    } catch (err) {
      invoiceUploadError(res, err);
    } finally {
      cleanupUploadedImportFile(req.file);
    }
  }
);

const matchFilter = z.enum(['all', 'discrepancies', 'matched', 'variance', 'carrier_only', 'smdr_only']);
const reviewFilters = z.object({
  expectedVersion: z.string().transform(parseNonNegativeInt).pipe(z.number().int().nonnegative()).optional(),
  matchStatus: matchFilter.optional(),
  filter: matchFilter.optional(), // Older CSV export links.
  resolutionStatus: z.enum(['all', 'open', 'accepted', 'disputed', 'resolved']).default('all'),
  search: z.string().trim().max(100).default(''),
});

function buildReconciliationItemsQuery(invoiceId: number, query: Request['query']) {
  const parsed = reviewFilters.safeParse(query);
  if (!parsed.success) return null;
  const { filter, resolutionStatus, search } = parsed.data;
  if (filter && parsed.data.matchStatus && filter !== parsed.data.matchStatus) return null;
  const matchStatus = parsed.data.matchStatus ?? filter ?? 'all';
  const conditions = ['ri.invoice_id = ?'];
  const params: Array<string | number> = [invoiceId];

  if (matchStatus === 'discrepancies') {
    conditions.push("ri.match_status != 'matched'");
  } else if (['matched', 'variance', 'carrier_only', 'smdr_only'].includes(matchStatus)) {
    conditions.push('ri.match_status = ?');
    params.push(matchStatus);
  }

  if (['open', 'accepted', 'disputed', 'resolved'].includes(resolutionStatus)) {
    conditions.push('ri.resolution_status = ?');
    params.push(resolutionStatus);
  }

  if (search) {
    const fields = ['cil.called_number_raw', 'lc.called_party', 'lc.dialed_digits', 'lc.normalized_number',
      'billed.dialed_digits', 'cil.external_ref', 'lc.extension_number', 'emp.full_name', 'ri.resolution_note', 'ri.match_reason'];
    conditions.push('(' + fields.map(field => `instr(lower(${field}), lower(?)) > 0`).join(' OR ') + ')');
    params.push(...fields.map(() => search));
  }

  return { whereSql: conditions.join(' AND '), params, filter: matchStatus, search, expectedVersion: parsed.data.expectedVersion };
}

interface ReviewDecision {
  id: number;
  resolution_status: string;
  resolution_note: string;
  resolved_by: string | null;
  resolved_at: string | null;
}

function reviewRevision(row: ReviewDecision) {
  return snapshotRevision([row.id, row.resolution_status, row.resolution_note, row.resolved_by, row.resolved_at]);
}

// Re-running matching replaces row IDs. Check every selected row before any write,
// including rows with open notes whose resolved_at is always null.
function saveReview(invoiceId: number, ids: number[], status: string, note: string,
  username: string, bulkInvoice: string | null, revisions?: Record<string, string>) {
  return db.transaction(() => {
    const placeholders = ids.map(() => '?').join(',');
    const rows = db.prepare(`SELECT ri.id, ri.resolution_status, ri.resolution_note, ri.resolved_by, ri.resolved_at
      FROM carrier_reconciliation_items ri JOIN carrier_invoices ci ON ci.id = ri.invoice_id
      JOIN billing_periods bp ON bp.id = ci.billing_period_id
      LEFT JOIN logical_calls lc ON lc.id = ri.logical_call_id
      ${carrierLegJoin}
      WHERE bp.status = 'open' AND NOT ${staleCarrierEvidence} AND ri.invoice_id = ? AND ri.id IN (${placeholders})`)
      .all(invoiceId, ...ids) as ReviewDecision[];
    if (rows.length !== ids.length || (revisions && rows.some(row => revisions[row.id] !== reviewRevision(row)))) return false;
    db.prepare(`UPDATE carrier_reconciliation_items
      SET resolution_status = ?, resolution_note = COALESCE(?, resolution_note), resolved_by = ?, resolved_at = ?
      WHERE invoice_id = ? AND id IN (${placeholders})`)
      .run(status, bulkInvoice !== null && !note ? null : note, status === 'open' ? null : username,
        status === 'open' ? null : new Date().toISOString(), invoiceId, ...ids);
    db.prepare('UPDATE carrier_invoices SET review_version = review_version + 1 WHERE id = ?').run(invoiceId);
    if (bulkInvoice !== null) {
      logAudit(username, 'BULK_RESOLVE_RECONCILIATION', 'carrier_invoices', invoiceId,
        `Marked ${ids.length} item(s) on invoice ${bulkInvoice} as ${status}`);
    } else {
      logAudit(username, 'RESOLVE_RECONCILIATION_ITEM', 'carrier_reconciliation_items', ids[0],
        `Set reconciliation item #${ids[0]} to ${status}${note ? `: ${note}` : ''}`);
    }
    return true;
  }).immediate();
}

const reviewConflict = 'The review queue changed. Refresh the queue and check your selection before saving. Re-run matching if call data changed.';
const reconciliationOrder = `ORDER BY
  CASE ri.resolution_status WHEN 'disputed' THEN 0 WHEN 'open' THEN 1 WHEN 'accepted' THEN 2 ELSE 3 END,
  CASE ri.match_status WHEN 'carrier_only' THEN 0 WHEN 'variance' THEN 1 WHEN 'smdr_only' THEN 2 ELSE 3 END,
  ABS(ri.amount_delta_centavos) DESC, ri.id ASC`;

const reconciliationTables = `FROM carrier_reconciliation_items ri
  LEFT JOIN carrier_invoice_lines cil ON cil.id = ri.invoice_line_id
  LEFT JOIN logical_calls lc ON lc.id = ri.logical_call_id
  ${carrierLegJoin}
  LEFT JOIN employees emp ON emp.id = lc.employee_id
  LEFT JOIN departments dept ON dept.id = lc.department_id`;

// Older links omit the version. For reviewed requests check again after
// reading the rows so a concurrent replacement never produces a mixed CSV.
function reviewVersionChanged(id: number, expected: number | undefined, res: Response) {
  if (expected === undefined) return false;
  const current = db.prepare('SELECT review_version FROM carrier_invoices WHERE id=?').pluck().get(id);
  if (current === expected) return false;
  res.status(409).json({ error: 'Invoice review changed. Refresh the queue before continuing.' });
  return true;
}

apiRouter.get(
  '/accounting/reconciliation/invoices/:id/items',
  requireAuth,
  requireRole('Billing Administrator', 'System Administrator', 'Auditor'),
  (req, res) => {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) {
      res.status(400).json({ error: 'Invalid carrier invoice ID.' });
      return;
    }
    const invoice = db
      .prepare(
        `SELECT ci.*, bp.period_code, bp.status as period_status
         FROM carrier_invoices ci
         JOIN billing_periods bp ON bp.id = ci.billing_period_id
         WHERE ci.id = ?`
      )
      .get(invoiceId) as Record<string, unknown> | undefined;
    if (!invoice) {
      res.status(404).json({ error: 'Carrier invoice not found.' });
      return;
    }

    const requestedPage = Math.max(1, parsePositiveInt(req.query.page) ?? 1);
    const pageSize = Math.min(200, Math.max(1, parsePositiveInt(req.query.pageSize) ?? 50));

    const query = buildReconciliationItemsQuery(invoiceId, req.query);
    if (!query) {
      res.status(400).json({ error: 'Invalid reconciliation filter or search term.' });
      return;
    }
    const { whereSql, params } = query;
    const countTables = query.search ? reconciliationTables : 'FROM carrier_reconciliation_items ri';
    const total = Number(db.prepare(`SELECT COUNT(*) ${countTables} WHERE ${whereSql}`).pluck().get(...params) ?? 0);
    const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
    const offset = (page - 1) * pageSize;

    const items = db
      .prepare(
        `SELECT ri.*, ${staleCarrierEvidence} AS evidence_stale,
                cil.line_number as carrier_line_number,
                cil.started_at as carrier_started_at,
                cil.called_number_raw as carrier_called_number,
                cil.calling_number as carrier_calling_number,
                cil.trunk_identifier as carrier_trunk,
                cil.call_type as carrier_call_type,
                cil.external_ref as carrier_ref,
                cil.duration_sec as carrier_duration_sec,
                ${carrierTime} as smdr_started_at,
                ${carrierNumber} as smdr_called_number,
                lc.dialed_digits as smdr_dialed_digits,
                lc.extension_number as smdr_extension,
                lc.destination_type as smdr_call_type,
                lc.billing_status as smdr_billing_status,
                COALESCE(billed.trunk_number, lc.trunk_identifier) as smdr_trunk,
                ${carrierDuration} as smdr_duration_sec,
                emp.full_name as smdr_employee_name,
                dept.name as smdr_department_name
         ${reconciliationTables}
         WHERE ${whereSql}
         ${reconciliationOrder}
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as ReviewDecision[];

    if (reviewVersionChanged(invoiceId, query.expectedVersion, res)) return;
    res.json({ invoice, items: items.map(row => ({ ...row, reviewRevision: reviewRevision(row) })), total, page, pageSize });
  }
);

const invoiceVersion = z.number().int().nonnegative().optional();
const invoiceConflict = 'Invoice or review decisions changed. Review the latest batch before trying again.';

// Check the reviewed batch under the same write lock as the replacement or deletion.
function changeInvoice<T>(id: number, expectedVersion: number | undefined, change: () => T) {
  return db.transaction(() => {
    const current = db.prepare(`SELECT ci.review_version FROM carrier_invoices ci
      JOIN billing_periods bp ON bp.id = ci.billing_period_id WHERE ci.id = ? AND bp.status = 'open'`).pluck().get(id);
    if (current === undefined || (expectedVersion !== undefined && current !== expectedVersion)) return null;
    return change();
  }).immediate();
}

apiRouter.post(
  '/accounting/reconciliation/invoices/:id/rerun',
  requireAuth,
  requireRole('Billing Administrator'),
  (req, res) => {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) {
      res.status(400).json({ error: 'Invalid carrier invoice ID.' });
      return;
    }
    const existing = db
      .prepare(
        `SELECT ci.id, ci.billing_period_id, ci.invoice_number, bp.status as period_status, bp.period_code
         FROM carrier_invoices ci
         JOIN billing_periods bp ON bp.id = ci.billing_period_id
         WHERE ci.id = ?`
      )
      .get(invoiceId) as
      | { id: number; billing_period_id: number; invoice_number: string; period_status: string; period_code: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Carrier invoice not found.' });
      return;
    }
    if (existing.period_status === 'locked') {
      res.status(409).json({ error: `Billing period ${existing.period_code} is locked.` });
      return;
    }

    const schema = z.object({
      expectedVersion: invoiceVersion,
      timeToleranceSec: z.number().int().min(0).max(3600),
      durationToleranceSec: z.number().int().min(0).max(600),
      amountTolerancePhp: z.number().finite().min(0).max(10000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tolerance values.' });
      return;
    }

    const result = changeInvoice(invoiceId, parsed.data.expectedVersion, () => {
      const invoice = runReconciliationForInvoice(invoiceId, {
        timeToleranceSec: parsed.data.timeToleranceSec,
        durationToleranceSec: parsed.data.durationToleranceSec,
        amountToleranceCentavos: phpToCentavos(parsed.data.amountTolerancePhp),
      });
      const summary = getPeriodReconciliationSummary(existing.billing_period_id);
      logAudit(
        req.user!.username,
        'RERUN_CARRIER_RECONCILIATION',
        'carrier_invoices',
        invoiceId,
        `Re-ran reconciliation for invoice ${existing.invoice_number} (±${parsed.data.timeToleranceSec}s, ±${parsed.data.durationToleranceSec}s, ±₱${parsed.data.amountTolerancePhp.toFixed(2)})`
      );
      return { invoice, summary };
    });
    if (!result) return void res.status(409).json({ error: invoiceConflict });
    res.json(result);
  }
);

apiRouter.patch(
  '/accounting/reconciliation/items/:itemId',
  requireAuth,
  requireRole('Billing Administrator'),
  (req, res) => {
    const itemId = parsePositiveInt(req.params.itemId);
    if (!itemId) {
      res.status(400).json({ error: 'Invalid reconciliation item ID.' });
      return;
    }
    const existing = db
      .prepare(
        `SELECT ri.id, ri.invoice_id, ci.billing_period_id, bp.status as period_status, bp.period_code
         FROM carrier_reconciliation_items ri
         JOIN carrier_invoices ci ON ci.id = ri.invoice_id
         JOIN billing_periods bp ON bp.id = ci.billing_period_id
         WHERE ri.id = ?`
      )
      .get(itemId) as
      | { id: number; invoice_id: number; billing_period_id: number; period_status: string; period_code: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Reconciliation item not found.' });
      return;
    }
    if (existing.period_status === 'locked') {
      res.status(409).json({ error: `Billing period ${existing.period_code} is locked. Reconciliation resolutions are read-only.` });
      return;
    }

    const schema = z.object({
      expectedRevision: z.string().length(64).optional(),
      resolutionStatus: z.enum(['open', 'accepted', 'disputed', 'resolved']),
      resolutionNote: z.string().trim().max(500).default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid resolution payload.' });
      return;
    }

    const { expectedRevision, resolutionStatus, resolutionNote } = parsed.data;
    if (!saveReview(existing.invoice_id, [itemId], resolutionStatus, resolutionNote, req.user!.username,
        null, expectedRevision ? { [itemId]: expectedRevision } : undefined)) {
      res.status(409).json({ error: reviewConflict });
      return;
    }

    const updated = db.prepare('SELECT * FROM carrier_reconciliation_items WHERE id = ?').get(itemId) as ReviewDecision;
    const summary = getPeriodReconciliationSummary(existing.billing_period_id);
    res.json({ item: { ...updated, reviewRevision: reviewRevision(updated) }, summary });
  }
);

apiRouter.post(
  '/accounting/reconciliation/invoices/:id/bulk-resolve',
  requireAuth,
  requireRole('Billing Administrator'),
  (req, res) => {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) {
      res.status(400).json({ error: 'Invalid carrier invoice ID.' });
      return;
    }
    const existing = db
      .prepare(
        `SELECT ci.id, ci.billing_period_id, ci.invoice_number, bp.status as period_status, bp.period_code
         FROM carrier_invoices ci
         JOIN billing_periods bp ON bp.id = ci.billing_period_id
         WHERE ci.id = ?`
      )
      .get(invoiceId) as
      | { id: number; billing_period_id: number; invoice_number: string; period_status: string; period_code: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Carrier invoice not found.' });
      return;
    }
    if (existing.period_status === 'locked') {
      res.status(409).json({ error: `Billing period ${existing.period_code} is locked.` });
      return;
    }

    const schema = z.object({
      itemIds: z.array(z.number().int().positive()).min(1).max(500)
        .refine(ids => new Set(ids).size === ids.length, 'Select each row only once.'),
      expectedRevisions: z.record(z.string(), z.string().length(64)).optional(),
      resolutionStatus: z.enum(['open', 'accepted', 'disputed', 'resolved']),
      resolutionNote: z.string().trim().max(500).default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bulk resolution payload.' });
      return;
    }

    const { itemIds, expectedRevisions, resolutionStatus, resolutionNote } = parsed.data;
    if (!saveReview(invoiceId, itemIds, resolutionStatus, resolutionNote, req.user!.username, existing.invoice_number, expectedRevisions)) {
      res.status(409).json({ error: reviewConflict });
      return;
    }

    const summary = getPeriodReconciliationSummary(existing.billing_period_id);
    res.json({ updatedCount: itemIds.length, summary });
  }
);

apiRouter.delete(
  '/accounting/reconciliation/invoices/:id',
  requireAuth,
  requireRole('Billing Administrator'),
  (req, res) => {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) {
      res.status(400).json({ error: 'Invalid carrier invoice ID.' });
      return;
    }
    const existing = db
      .prepare(
        `SELECT ci.id, ci.billing_period_id, ci.provider_name, ci.invoice_number, bp.status as period_status, bp.period_code
         FROM carrier_invoices ci
         JOIN billing_periods bp ON bp.id = ci.billing_period_id
         WHERE ci.id = ?`
      )
      .get(invoiceId) as
      | { id: number; billing_period_id: number; provider_name: string; invoice_number: string; period_status: string; period_code: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Carrier invoice not found.' });
      return;
    }
    if (existing.period_status === 'locked') {
      res.status(409).json({ error: `Billing period ${existing.period_code} is locked. Cannot delete reconciled invoices.` });
      return;
    }

    const review = z.object({ expectedVersion: invoiceVersion }).safeParse(req.body ?? {});
    if (!review.success) return void res.status(400).json({ error: 'Invalid invoice version.' });
    const summary = changeInvoice(invoiceId, review.data.expectedVersion, () => {
      db.prepare('DELETE FROM carrier_invoices WHERE id = ?').run(invoiceId);
      logAudit(req.user!.username, 'DELETE_CARRIER_INVOICE', 'carrier_invoices', invoiceId,
        `Deleted ${existing.provider_name} invoice ${existing.invoice_number} from ${existing.period_code}`);
      return getPeriodReconciliationSummary(existing.billing_period_id);
    });
    if (!summary) return void res.status(409).json({ error: invoiceConflict });
    res.json({ deleted: true, summary });
  }
);

apiRouter.get(
  '/accounting/reconciliation/invoices/:id/export.csv',
  requireAuth,
  requireRole('Billing Administrator', 'System Administrator', 'Auditor'),
  (req, res) => {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) {
      res.status(400).json({ error: 'Invalid carrier invoice ID.' });
      return;
    }
    const invoice = db
      .prepare(
        `SELECT ci.id, ci.provider_name, ci.invoice_number, bp.period_code
         FROM carrier_invoices ci
         JOIN billing_periods bp ON bp.id = ci.billing_period_id
         WHERE ci.id = ?`
      )
      .get(invoiceId) as { id: number; provider_name: string; invoice_number: string; period_code: string } | undefined;
    if (!invoice) {
      res.status(404).json({ error: 'Carrier invoice not found.' });
      return;
    }

    const query = buildReconciliationItemsQuery(invoiceId, req.query);
    if (!query) {
      res.status(400).json({ error: 'Invalid reconciliation filter or search term.' });
      return;
    }
    const { whereSql, params, filter } = query;

    const rows = db
      .prepare(
        `SELECT ri.match_status,
                ri.resolution_status,
                ri.resolution_note,
                ri.resolved_by,
                ri.resolved_at,
                ri.time_delta_sec,
                ri.duration_delta_sec,
                ri.carrier_charge_centavos,
                ri.smdr_base_cost_centavos,
                ri.amount_delta_centavos,
                ri.match_reason,
                cil.line_number as carrier_line_number,
                cil.started_at as carrier_started_at,
                cil.called_number_raw as carrier_called_number,
                cil.duration_sec as carrier_duration_sec,
                cil.external_ref as carrier_ref,
                ${carrierTime} as smdr_started_at,
                ${carrierNumber} as smdr_called_number,
                lc.extension_number as smdr_extension,
                lc.billing_status as smdr_billing_status,
                ${carrierDuration} as smdr_duration_sec,
                emp.full_name as smdr_employee_name,
                dept.name as smdr_department_name
         ${reconciliationTables}
         WHERE ${whereSql}
         ${reconciliationOrder}`
      )
      .all(...params) as Array<Record<string, string | number | null>>;

    if (reviewVersionChanged(invoiceId, query.expectedVersion, res)) return;
    const headers = [
      'Match Status',
      'Resolution Status',
      'Carrier Line',
      'Carrier Timestamp',
      'Carrier Called Number',
      'Carrier Duration (s)',
      'Carrier Charge (PHP)',
      'Carrier Ref',
      'SMDR Timestamp',
      'SMDR Called Number',
      'SMDR Employee',
      'Department',
      'SMDR Billing Status',
      'SMDR Duration (s)',
      'SMDR Base Cost (PHP)',
      'Time Delta (s)',
      'Duration Delta (s)',
      'Charge Variance (PHP)',
      'Reason',
      'Resolution Note',
      'Resolved By',
      'Resolved At',
    ];

    const csvLines = [headers.map((h) => escapeCsvCell(h)).join(',')];
    for (const r of rows) {
      const empDisplay = r.smdr_employee_name && r.smdr_extension
        ? `${r.smdr_employee_name} (${r.smdr_extension})`
        : r.smdr_employee_name || r.smdr_extension || '';
      const lineCells: Array<string | number> = [
        String(r.match_status ?? ''),
        String(r.resolution_status ?? ''),
        r.carrier_line_number ?? '',
        String(r.carrier_started_at ?? ''),
        String(r.carrier_called_number ?? ''),
        r.carrier_duration_sec ?? '',
        Number(((Number(r.carrier_charge_centavos ?? 0)) / 100).toFixed(2)),
        String(r.carrier_ref ?? ''),
        String(r.smdr_started_at ?? ''),
        String(r.smdr_called_number ?? ''),
        String(empDisplay),
        String(r.smdr_department_name ?? ''),
        String(r.smdr_billing_status ?? ''),
        r.smdr_duration_sec ?? '',
        Number(((Number(r.smdr_base_cost_centavos ?? 0)) / 100).toFixed(2)),
        r.time_delta_sec ?? '',
        r.duration_delta_sec ?? '',
        Number(((Number(r.amount_delta_centavos ?? 0)) / 100).toFixed(2)),
        String(r.match_reason ?? ''),
        String(r.resolution_note ?? ''),
        String(r.resolved_by ?? ''),
        String(r.resolved_at ?? ''),
      ];
      csvLines.push(lineCells.map((c) => escapeCsvCell(c)).join(','));
    }

    const safeName = formatCsvFilename(`reconciliation-${invoice.period_code}-${invoice.invoice_number}-${filter}.csv`);
    logAudit(
      req.user!.username,
      'EXPORT_CARRIER_RECONCILIATION',
      'carrier_invoices',
      invoiceId,
      `Exported ${rows.length} reconciliation row(s) (${filter}) for invoice ${invoice.invoice_number}`
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.send('\uFEFF' + csvLines.join('\r\n'));
  }
);

apiRouter.post('/accounting/adjustments', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const schema = z.object({
    requestKey: z.string().regex(/^[a-f0-9]{32}$/).optional(),
    billingPeriodId: z.number().int().positive(),
    departmentId: z.number().int().positive().nullable().optional(),
    amountPhp: z.number().finite().min(-1000000).max(1000000),
    reason: z.string().trim().min(3).max(200),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid adjustment payload' });
    return;
  }
  const centavos = phpToCentavos(parsed.data.amountPhp);
  if (centavos === 0 || centavos / 100 !== parsed.data.amountPhp) {
    res.status(400).json({ error: 'Enter a non-zero adjustment with at most two decimal places.' });
    return;
  }
  const { billingPeriodId, departmentId = null, requestKey, reason } = parsed.data;
  const actor = req.user!.username;
  const result = db.transaction(() => {
    // A response may have been lost before the operator locked the period.
    // Replaying a receipt is safe, adding a new charge after locking is not.
    if (requestKey) {
      const prior = db.prepare(`SELECT id, billing_period_id, department_id, amount_centavos, reason
        FROM billing_adjustments WHERE created_by = ? AND request_key = ?`).get(actor, requestKey) as
        { id: number; billing_period_id: number; department_id: number | null; amount_centavos: number; reason: string } | undefined;
      if (prior) {
        if (prior.billing_period_id !== billingPeriodId || prior.department_id !== departmentId ||
            prior.amount_centavos !== centavos || prior.reason !== reason) {
          return { status: 409, body: { error: 'This submission was already used. Review the recorded adjustment.' } };
        }
        return { status: 200, body: { id: prior.id, replayed: true } };
      }
    }
    const status = db.prepare('SELECT status FROM billing_periods WHERE id = ?').pluck().get(billingPeriodId);
    if (!status) return { status: 404, body: { error: 'Billing period not found.' } };
    if (status !== 'open') {
      return { status: 409, body: { error: 'Cannot add adjustment to a locked billing period.' } };
    }
    if (departmentId !== null && !db.prepare('SELECT id FROM departments WHERE id = ?').get(departmentId)) {
      return { status: 404, body: { error: 'Selected department not found.' } };
    }
    const info = db.prepare(`INSERT INTO billing_adjustments
      (billing_period_id, department_id, amount_centavos, reason, created_by, request_key)
      VALUES (?, ?, ?, ?, ?, ?)`).run(billingPeriodId, departmentId, centavos, reason, actor, requestKey ?? null);
    const id = Number(info.lastInsertRowid);
    logAudit(actor, 'CREATE_ADJUSTMENT', 'billing_adjustments', id, reason);
    return { status: 201, body: { id } };
  }).immediate();
  res.status(result.status).json(result.body);
});

apiRouter.get('/accounting/chargeback', requireAuth, (req, res) => {
  let periodRow:
    | { id: number; period_code: string; start_date: string; end_date: string; status: string; locked_at: string | null; locked_by: string | null }
    | undefined;

  if (req.query.periodId !== undefined && req.query.periodId !== '') {
    const periodId = parsePositiveInt(req.query.periodId);
    if (!periodId) {
      res.status(400).json({ error: 'Invalid periodId query parameter.' });
      return;
    }
    periodRow = db.prepare('SELECT * FROM billing_periods WHERE id = ?').get(periodId) as typeof periodRow;
    if (!periodRow) {
      res.status(404).json({ error: 'Billing period not found.' });
      return;
    }
  } else {
    periodRow = db.prepare("SELECT * FROM billing_periods ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, period_code DESC LIMIT 1").get() as typeof periodRow;
  }

  if (!periodRow) {
    res.json({ period: null, rows: [], adjustments: [], unallocatedAdjustmentCentavos: 0, totals: null });
    return;
  }

  res.json(readChargeback(periodRow, getDepartmentScope(req.user)));
});

function readChargeback(
  periodRow: { id: number; start_date: string; end_date: string },
  deptScope: ReturnType<typeof getDepartmentScope>
) {
  const deptWhere = deptScope.scoped
    ? deptScope.departmentId
      ? 'WHERE d.id = ?'
      : 'WHERE 1 = 0'
    : '';
  const deptParams = deptScope.scoped && deptScope.departmentId ? [deptScope.departmentId] : [];

  const rows = db
    .prepare(
      `SELECT d.id as departmentId,
              d.name as departmentName,
              d.division as division,
              cc.code as costCenterCode,
              COUNT(lc.id) as totalCalls,
              SUM(CASE WHEN lc.billing_status = 'RATED' THEN 1 ELSE 0 END) as billableCalls,
              COALESCE(SUM(CASE WHEN lc.billing_status = 'RATED' THEN lc.billable_duration_sec ELSE 0 END), 0) as durationSec,
              COALESCE(SUM(lc.total_duration_sec), 0) as totalDurationSec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as subscriberChargeCentavos,
              COALESCE(SUM(lc.tax_centavos), 0) as taxCentavos,
              COALESCE(SUM(CASE WHEN lc.destination_type = 'LOCAL' THEN lc.subscriber_charge_centavos ELSE 0 END), 0) as localCentavos,
              COALESCE(SUM(CASE WHEN lc.destination_type = 'NDD' THEN lc.subscriber_charge_centavos ELSE 0 END), 0) as nddCentavos,
              COALESCE(SUM(CASE WHEN lc.destination_type = 'MOBILE' THEN lc.subscriber_charge_centavos ELSE 0 END), 0) as mobileCentavos,
              COALESCE(SUM(CASE WHEN lc.destination_type = 'IDD' THEN lc.subscriber_charge_centavos ELSE 0 END), 0) as iddCentavos,
              COALESCE((
                SELECT SUM(ba.amount_centavos)
                FROM billing_adjustments ba
                WHERE ba.billing_period_id = ? AND ba.department_id = d.id
              ), 0) as adjustmentCentavos
       FROM (
         SELECT id, name, division FROM departments
         UNION ALL SELECT NULL, 'Unassigned', 'No department'
       ) d
       -- Join at most one label per department so each call contributes once.
       LEFT JOIN (
         SELECT department_id, CASE WHEN COUNT(*) = 1 THEN MIN(code) ELSE 'Multiple' END as code
         FROM cost_centers GROUP BY department_id
       ) cc ON cc.department_id = d.id
       LEFT JOIN logical_calls lc ON lc.department_id IS d.id
         AND (lc.billing_period_id = ? OR (lc.billing_period_id IS NULL AND lc.started_at >= ? AND lc.started_at <= ?))
       ${deptWhere}
       GROUP BY d.id
       HAVING d.id IS NOT NULL OR COUNT(lc.id) > 0
       ORDER BY subscriberChargeCentavos DESC, d.name ASC, d.id ASC`
    )
    .all(periodRow.id, periodRow.id, periodRow.start_date, `${periodRow.end_date}T23:59:59Z`, ...deptParams) as Array<{
    departmentId: number | null;
    departmentName: string;
    division: string;
    costCenterCode: string | null;
    totalCalls: number;
    billableCalls: number;
    durationSec: number;
    totalDurationSec: number;
    baseCostCentavos: number;
    subscriberChargeCentavos: number;
    taxCentavos: number;
    localCentavos: number;
    nddCentavos: number;
    mobileCentavos: number;
    iddCentavos: number;
    adjustmentCentavos: number;
  }>;

  const catSqlWhere = deptScope.scoped
    ? deptScope.departmentId
      ? 'AND lc.department_id = ?'
      : 'AND 1 = 0'
    : '';
  const catRows = db
    .prepare(
      `SELECT lc.department_id as departmentId,
              lc.destination_type as callType,
              COUNT(lc.id) as calls,
              COALESCE(SUM(lc.billable_duration_sec), 0) as durationSec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as subscriberChargeCentavos,
              COALESCE(SUM(lc.tax_centavos), 0) as taxCentavos
       FROM logical_calls lc
       WHERE lc.billing_status = 'RATED'
         AND (lc.billing_period_id = ? OR (lc.billing_period_id IS NULL AND lc.started_at >= ? AND lc.started_at <= ?))
         ${catSqlWhere}
       GROUP BY lc.department_id, lc.destination_type
       ORDER BY subscriberChargeCentavos DESC, calls DESC, lc.destination_type ASC`
    )
    .all(periodRow.id, periodRow.start_date, `${periodRow.end_date}T23:59:59Z`, ...deptParams) as Array<{
    departmentId: number | null;
    callType: string;
    calls: number;
    durationSec: number;
    baseCostCentavos: number;
    subscriberChargeCentavos: number;
    taxCentavos: number;
  }>;

  const categoriesByDept = new Map<number | null, typeof catRows>();
  for (const cr of catRows) {
    const list = categoriesByDept.get(cr.departmentId) ?? [];
    list.push(cr);
    categoriesByDept.set(cr.departmentId, list);
  }

  const adjSqlWhere = deptScope.scoped
    ? deptScope.departmentId
      ? 'AND ba.department_id = ?'
      : 'AND 1 = 0'
    : '';
  const periodAdjustments = db
    .prepare(
      `SELECT ba.id, ba.billing_period_id, ba.department_id, ba.employee_id, ba.amount_centavos,
              ba.reason, ba.created_by, ba.created_at, bp.period_code, d.name as department_name
       FROM billing_adjustments ba
       JOIN billing_periods bp ON bp.id = ba.billing_period_id
       LEFT JOIN departments d ON d.id = ba.department_id
       WHERE ba.billing_period_id = ?
       ${adjSqlWhere}
       ORDER BY ba.id DESC`
    )
    .all(periodRow.id, ...deptParams);

  const mapped = rows.map((r) => ({
    ...r,
    departmentId: r.departmentId ?? 'unassigned',
    totalDueCentavos: r.subscriberChargeCentavos + r.taxCentavos + r.adjustmentCentavos,
    categories: categoriesByDept.get(r.departmentId) ?? [],
  }));

  const unallocatedRow = !deptScope.scoped
    ? (db
        .prepare(
          'SELECT COALESCE(SUM(amount_centavos), 0) as amt FROM billing_adjustments WHERE billing_period_id = ? AND department_id IS NULL'
        )
        .get(periodRow.id) as { amt: number })
    : { amt: 0 };

  const totals = mapped.reduce(
    (acc, r) => ({
      totalCalls: acc.totalCalls + r.totalCalls,
      billableCalls: acc.billableCalls + r.billableCalls,
      durationSec: acc.durationSec + r.durationSec,
      baseCostCentavos: acc.baseCostCentavos + r.baseCostCentavos,
      subscriberChargeCentavos: acc.subscriberChargeCentavos + r.subscriberChargeCentavos,
      taxCentavos: acc.taxCentavos + r.taxCentavos,
      adjustmentCentavos: acc.adjustmentCentavos + r.adjustmentCentavos,
      totalDueCentavos: acc.totalDueCentavos + r.totalDueCentavos,
    }),
    {
      totalCalls: 0,
      billableCalls: 0,
      durationSec: 0,
      baseCostCentavos: 0,
      subscriberChargeCentavos: 0,
      taxCentavos: 0,
      adjustmentCentavos: 0,
      totalDueCentavos: unallocatedRow.amt,
    }
  );

  return {
    revision: snapshotRevision([mapped, periodAdjustments]),
    period: periodRow,
    rows: mapped,
    adjustments: periodAdjustments,
    unallocatedAdjustmentCentavos: unallocatedRow.amt,
    totals,
  };
}

apiRouter.get('/accounting/volume-trends', requireAuth, (req, res) => {
  let periodRow:
    | { id: number; period_code: string; start_date: string; end_date: string; status: string; locked_at: string | null; locked_by: string | null }
    | undefined;

  if (req.query.periodId !== undefined && req.query.periodId !== '') {
    const periodId = parsePositiveInt(req.query.periodId);
    if (!periodId) {
      res.status(400).json({ error: 'Invalid periodId query parameter.' });
      return;
    }
    periodRow = db.prepare('SELECT * FROM billing_periods WHERE id = ?').get(periodId) as typeof periodRow;
    if (!periodRow) {
      res.status(404).json({ error: 'Billing period not found.' });
      return;
    }
  } else {
    periodRow = db
      .prepare("SELECT * FROM billing_periods ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, period_code DESC LIMIT 1")
      .get() as typeof periodRow;
  }

  if (!periodRow) {
    res.json({
      period: null,
      filters: { departmentId: null, extension: null, metric: 'calls' },
      summary: {
        totalCalls: 0,
        billableCalls: 0,
        answeredCalls: 0,
        unansweredCalls: 0,
        totalDurationSec: 0,
        billableDurationSec: 0,
        nonBillableDurationSec: 0,
        baseCostCentavos: 0,
        subscriberChargeCentavos: 0,
        billableChargeCentavos: 0,
        nonBillableChargeCentavos: 0,
        activeExtensions: 0,
        peakHour: null,
        peakHourCalls: 0,
        peakHourValue: 0,
        busiestExtension: null,
        busiestExtensionCalls: 0,
        busiestExtensionValue: 0,
      },
      topSeries: [],
      hourly: [],
      extensions: [],
    });
    return;
  }

  const deptScope = getDepartmentScope(req.user);
  let activeDeptId: number | 'unassigned' | null = null;
  const baseWhere = ['(lc.billing_period_id = ? OR (lc.billing_period_id IS NULL AND lc.started_at >= ? AND lc.started_at <= ?))'];
  const baseParams: unknown[] = [periodRow.id, periodRow.start_date, `${periodRow.end_date}T23:59:59Z`];

  if (['departmentId', 'extension', 'metric'].some(key => req.query[key] !== undefined && typeof req.query[key] !== 'string')) {
    res.status(400).json({ error: 'Supply a single department, extension and metric.' });
    return;
  }
  const rawDeptParam = typeof req.query.departmentId === 'string' ? req.query.departmentId.trim() : '';
  if (deptScope.scoped) {
    if (!deptScope.departmentId) {
      baseWhere.push('1 = 0');
    } else {
      if (rawDeptParam !== '' && rawDeptParam !== String(deptScope.departmentId)) {
        res.status(403).json({ error: 'Access denied for the requested department.' });
        return;
      }
      activeDeptId = deptScope.departmentId;
      baseWhere.push('lc.department_id = ?');
      baseParams.push(deptScope.departmentId);
    }
  } else if (rawDeptParam !== '') {
    if (rawDeptParam === 'unassigned') {
      activeDeptId = 'unassigned';
      baseWhere.push('lc.department_id IS NULL');
    } else {
      const parsedDeptId = parsePositiveInt(rawDeptParam);
      if (!parsedDeptId) {
        res.status(400).json({ error: 'Invalid departmentId query parameter.' });
        return;
      }
      activeDeptId = parsedDeptId;
      baseWhere.push('lc.department_id = ?');
      baseParams.push(parsedDeptId);
    }
  }

  const rawExt = typeof req.query.extension === 'string' ? req.query.extension.trim() : '';
  if (rawExt.length > 64) {
    res.status(400).json({ error: 'Invalid extension query parameter.' });
    return;
  }
  const activeExtension = rawExt !== '' ? rawExt : null;

  const rawMetric = typeof req.query.metric === 'string' && req.query.metric.trim() !== ''
    ? req.query.metric.trim().toLowerCase()
    : 'calls';
  if (rawMetric !== 'calls' && rawMetric !== 'minutes' && rawMetric !== 'charge') {
    res.status(400).json({ error: 'Invalid metric query parameter (expected calls, minutes, or charge).' });
    return;
  }
  const activeMetric: 'calls' | 'minutes' | 'charge' = rawMetric;

  const baseWhereSql = baseWhere.join(' AND ');
  const extExpr = "COALESCE(NULLIF(TRIM(lc.extension_number), ''), 'Unassigned')";
  // Internal transfer legs add talk time but do not extend the rated trunk leg.
  const billedSeconds = "CASE WHEN lc.billing_status = 'RATED' THEN lc.billable_duration_sec ELSE 0 END";
  const hourExpr = "CASE WHEN length(lc.started_at) >= 13 THEN CAST(substr(lc.started_at, 12, 2) AS INTEGER) ELSE 0 END";
  const extOrderSql =
    activeMetric === 'minutes'
      ? 'totalDurationSec DESC, totalCalls DESC, subscriberChargeCentavos DESC, extension ASC'
      : activeMetric === 'charge'
        ? 'subscriberChargeCentavos DESC, totalDurationSec DESC, totalCalls DESC, extension ASC'
        : 'totalCalls DESC, subscriberChargeCentavos DESC, extension ASC';
  const peakMetricSql =
    activeMetric === 'minutes'
      ? 'COALESCE(SUM(lc.total_duration_sec), 0)'
      : activeMetric === 'charge'
        ? 'COALESCE(SUM(lc.subscriber_charge_centavos), 0)'
        : 'COUNT(lc.id)';

  // Extension totals stay unfiltered by the selected extension so the operator can switch bars interactively.
  const extRows = db
    .prepare(
      `SELECT ${extExpr} as extension,
              CASE WHEN COUNT(DISTINCT COALESCE(lc.employee_id, -1)) > 1 THEN 'Multiple owners'
                   WHEN COUNT(DISTINCT lc.pbx_id) > 1 AND MAX(lc.employee_id) IS NULL THEN 'Multiple controllers'
                   ELSE MAX(NULLIF(TRIM(COALESCE(emp.full_name, CASE WHEN ${callIsOpenSql} THEN ext.label END, '')), '')) END as label,
              CASE WHEN COUNT(DISTINCT COALESCE(lc.department_id, -1)) > 1 THEN 'Multiple departments'
                   ELSE COALESCE(MAX(dep.name), 'Unassigned') END as departmentName,
              COUNT(lc.id) as totalCalls,
              COALESCE(SUM(CASE WHEN lc.billing_status = 'RATED' THEN 1 ELSE 0 END), 0) as billableCalls,
              COALESCE(SUM(CASE WHEN lc.outcome = 'ANSWERED' THEN 1 ELSE 0 END), 0) as answeredCalls,
              COALESCE(SUM(CASE WHEN lc.outcome != 'ANSWERED' THEN 1 ELSE 0 END), 0) as unansweredCalls,
              COALESCE(SUM(lc.total_duration_sec), 0) as totalDurationSec,
              COALESCE(SUM(${billedSeconds}), 0) as billableDurationSec,
              COALESCE(SUM(lc.total_duration_sec - (${billedSeconds})), 0) as nonBillableDurationSec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as subscriberChargeCentavos
       FROM logical_calls lc
       LEFT JOIN extensions ext ON ext.pbx_id = lc.pbx_id AND ext.extension_number = lc.extension_number
       LEFT JOIN employees emp ON emp.id = lc.employee_id
       LEFT JOIN departments dep ON dep.id = lc.department_id
       WHERE ${baseWhereSql}
       GROUP BY ${extExpr}
       ORDER BY ${extOrderSql}`
    )
    .all(...baseParams) as Array<{
    extension: string;
    label: string | null;
    departmentName: string;
    totalCalls: number;
    billableCalls: number;
    answeredCalls: number;
    unansweredCalls: number;
    totalDurationSec: number;
    billableDurationSec: number;
    nonBillableDurationSec: number;
    baseCostCentavos: number;
    subscriberChargeCentavos: number;
  }>;

  const peakHourByExtRows = db
    .prepare(
      `SELECT ${extExpr} as extension,
              ${hourExpr} as hour,
              ${peakMetricSql} as metricValue
       FROM logical_calls lc
       WHERE ${baseWhereSql}
       GROUP BY ${extExpr}, hour
       ORDER BY extension ASC, metricValue DESC, hour ASC`
    )
    .all(...baseParams) as Array<{ extension: string; hour: number; metricValue: number }>;

  const peakHourByExt = new Map<string, number>();
  for (const r of peakHourByExtRows) {
    if (!peakHourByExt.has(r.extension) && r.hour >= 0 && r.hour <= 23 && r.metricValue > 0) {
      peakHourByExt.set(r.extension, r.hour);
    }
  }

  const hourlyWhere = [...baseWhere];
  const hourlyParams = [...baseParams];
  if (activeExtension !== null) {
    if (activeExtension === 'Unassigned') {
      hourlyWhere.push("(lc.extension_number IS NULL OR TRIM(lc.extension_number) = '')");
    } else {
      hourlyWhere.push('TRIM(lc.extension_number) = ?');
      hourlyParams.push(activeExtension);
    }
  }
  const hourlyWhereSql = hourlyWhere.join(' AND ');

  const hourlyBaseRows = db
    .prepare(
      `SELECT ${hourExpr} as hour,
              COUNT(lc.id) as totalCalls,
              COALESCE(SUM(CASE WHEN lc.billing_status = 'RATED' THEN 1 ELSE 0 END), 0) as billableCalls,
              COALESCE(SUM(CASE WHEN lc.outcome = 'ANSWERED' THEN 1 ELSE 0 END), 0) as answeredCalls,
              COALESCE(SUM(CASE WHEN lc.outcome != 'ANSWERED' THEN 1 ELSE 0 END), 0) as unansweredCalls,
              COALESCE(SUM(lc.total_duration_sec), 0) as totalDurationSec,
              COALESCE(SUM(${billedSeconds}), 0) as billableDurationSec,
              COALESCE(SUM(lc.total_duration_sec - (${billedSeconds})), 0) as nonBillableDurationSec,
              COALESCE(SUM(lc.base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as subscriberChargeCentavos,
              COALESCE(SUM(CASE WHEN lc.billing_status = 'RATED' THEN lc.subscriber_charge_centavos ELSE 0 END), 0) as billableChargeCentavos,
              COALESCE(SUM(CASE WHEN lc.billing_status != 'RATED' THEN lc.subscriber_charge_centavos ELSE 0 END), 0) as nonBillableChargeCentavos
       FROM logical_calls lc
       WHERE ${hourlyWhereSql}
       GROUP BY hour
       ORDER BY hour ASC`
    )
    .all(...hourlyParams) as Array<{
    hour: number;
    totalCalls: number;
    billableCalls: number;
    answeredCalls: number;
    unansweredCalls: number;
    totalDurationSec: number;
    billableDurationSec: number;
    nonBillableDurationSec: number;
    baseCostCentavos: number;
    subscriberChargeCentavos: number;
    billableChargeCentavos: number;
    nonBillableChargeCentavos: number;
  }>;

  const hourlyExtRows = db
    .prepare(
      `SELECT ${hourExpr} as hour,
              ${extExpr} as extension,
              COUNT(lc.id) as calls,
              COALESCE(SUM(lc.total_duration_sec), 0) as durationSec,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as chargeCentavos
       FROM logical_calls lc
       WHERE ${hourlyWhereSql}
       GROUP BY hour, ${extExpr}`
    )
    .all(...hourlyParams) as Array<{
    hour: number;
    extension: string;
    calls: number;
    durationSec: number;
    chargeCentavos: number;
  }>;

  const seriesSource = activeExtension !== null
    ? extRows.filter((e) => e.extension === activeExtension)
    : extRows.slice(0, 5);

  const extKeyMap = new Map<string, string>();
  const topSeries = seriesSource.map((item, idx) => {
    const key = `ext_${idx}`;
    extKeyMap.set(item.extension, key);
    return {
      key,
      extension: item.extension,
      label: item.label,
      totalCalls: item.totalCalls,
      totalDurationSec: item.totalDurationSec,
      subscriberChargeCentavos: item.subscriberChargeCentavos,
    };
  });

  const hasOtherSeries = activeExtension === null && extRows.length > 5;
  if (hasOtherSeries) {
    const otherSlice = extRows.slice(5);
    const otherCalls = otherSlice.reduce((sum, e) => sum + e.totalCalls, 0);
    if (otherCalls > 0) {
      topSeries.push({
        key: 'ext_other',
        extension: 'Other',
        label: `${otherSlice.length} other extension(s)`,
        totalCalls: otherCalls,
        totalDurationSec: otherSlice.reduce((sum, e) => sum + e.totalDurationSec, 0),
        subscriberChargeCentavos: otherSlice.reduce((sum, e) => sum + e.subscriberChargeCentavos, 0),
      });
    }
  }

  const hourlyBuckets: Array<Record<string, number | string>> = Array.from({ length: 24 }, (_, hour) => {
    const row: Record<string, number | string> = {
      hour,
      label: `${String(hour).padStart(2, '0')}:00`,
      totalCalls: 0,
      billableCalls: 0,
      nonBillableCalls: 0,
      answeredCalls: 0,
      unansweredCalls: 0,
      totalDurationSec: 0,
      durationMinutes: 0,
      billableDurationSec: 0,
      nonBillableDurationSec: 0,
      billableDurationMinutes: 0,
      nonBillableDurationMinutes: 0,
      baseCostCentavos: 0,
      subscriberChargeCentavos: 0,
      subscriberChargePhp: 0,
      billableChargeCentavos: 0,
      nonBillableChargeCentavos: 0,
      billableChargePhp: 0,
      nonBillableChargePhp: 0,
    };
    for (const s of topSeries) {
      row[s.key] = 0;
      row[`${s.key}_min`] = 0;
      row[`${s.key}_php`] = 0;
    }
    return row;
  });

  for (const r of hourlyBaseRows) {
    if (r.hour < 0 || r.hour > 23) continue;
    const b = hourlyBuckets[r.hour];
    b.totalCalls = r.totalCalls;
    b.billableCalls = r.billableCalls;
    b.nonBillableCalls = Math.max(0, r.totalCalls - r.billableCalls);
    b.answeredCalls = r.answeredCalls;
    b.unansweredCalls = r.unansweredCalls;
    b.totalDurationSec = r.totalDurationSec;
    b.durationMinutes = r.totalDurationSec / 60;
    b.billableDurationSec = r.billableDurationSec;
    b.nonBillableDurationSec = r.nonBillableDurationSec;
    b.billableDurationMinutes = r.billableDurationSec / 60;
    b.nonBillableDurationMinutes = r.nonBillableDurationSec / 60;
    b.baseCostCentavos = r.baseCostCentavos;
    b.subscriberChargeCentavos = r.subscriberChargeCentavos;
    b.subscriberChargePhp = Math.round(r.subscriberChargeCentavos) / 100;
    b.billableChargeCentavos = r.billableChargeCentavos;
    b.nonBillableChargeCentavos = r.nonBillableChargeCentavos;
    b.billableChargePhp = Math.round(r.billableChargeCentavos) / 100;
    b.nonBillableChargePhp = Math.round(r.nonBillableChargeCentavos) / 100;
  }

  // Accumulate raw seconds and centavos first to avoid cumulative rounding drift in the Other series.
  const hourlyRawExtTotals = Array.from({ length: 24 }, () => new Map<string, { calls: number; durationSec: number; chargeCentavos: number }>());
  for (const r of hourlyExtRows) {
    if (r.hour < 0 || r.hour > 23) continue;
    const key = extKeyMap.get(r.extension) ?? (hasOtherSeries ? 'ext_other' : null);
    if (!key) continue;
    const bucketMap = hourlyRawExtTotals[r.hour];
    const current = bucketMap.get(key) ?? { calls: 0, durationSec: 0, chargeCentavos: 0 };
    current.calls += r.calls;
    current.durationSec += r.durationSec;
    current.chargeCentavos += r.chargeCentavos;
    bucketMap.set(key, current);
  }
  for (let hour = 0; hour < 24; hour++) {
    const b = hourlyBuckets[hour];
    for (const [key, tot] of hourlyRawExtTotals[hour]) {
      b[key] = tot.calls;
      b[`${key}_min`] = tot.durationSec / 60;
      b[`${key}_php`] = Math.round(tot.chargeCentavos) / 100;
    }
  }

  let totalCalls = 0;
  let billableCalls = 0;
  let answeredCalls = 0;
  let unansweredCalls = 0;
  let totalDurationSec = 0;
  let billableDurationSec = 0;
  let nonBillableDurationSec = 0;
  let baseCostCentavos = 0;
  let subscriberChargeCentavos = 0;
  let billableChargeCentavos = 0;
  let nonBillableChargeCentavos = 0;
  let peakHour: number | null = null;
  let peakHourCalls = 0;
  let peakHourValue = -1;

  for (const b of hourlyBuckets) {
    const calls = Number(b.totalCalls);
    const dur = Number(b.totalDurationSec);
    const charge = Number(b.subscriberChargeCentavos);
    totalCalls += calls;
    billableCalls += Number(b.billableCalls);
    answeredCalls += Number(b.answeredCalls);
    unansweredCalls += Number(b.unansweredCalls);
    totalDurationSec += dur;
    billableDurationSec += Number(b.billableDurationSec);
    nonBillableDurationSec += Number(b.nonBillableDurationSec);
    baseCostCentavos += Number(b.baseCostCentavos);
    subscriberChargeCentavos += charge;
    billableChargeCentavos += Number(b.billableChargeCentavos);
    nonBillableChargeCentavos += Number(b.nonBillableChargeCentavos);

    const candidateVal = activeMetric === 'minutes' ? dur : activeMetric === 'charge' ? charge : calls;
    if (candidateVal > 0 && candidateVal > peakHourValue) {
      peakHourValue = candidateVal;
      peakHourCalls = calls;
      peakHour = Number(b.hour);
    }
  }

  const busiest = activeExtension !== null
    ? extRows.find((e) => e.extension === activeExtension) ?? null
    : extRows[0] ?? null;

  res.json({
    period: periodRow,
    filters: { departmentId: activeDeptId, extension: activeExtension, metric: activeMetric },
    summary: {
      totalCalls,
      billableCalls,
      answeredCalls,
      unansweredCalls,
      totalDurationSec,
      billableDurationSec,
      nonBillableDurationSec,
      baseCostCentavos,
      subscriberChargeCentavos,
      billableChargeCentavos,
      nonBillableChargeCentavos,
      activeExtensions: activeExtension === null ? extRows.length : seriesSource.length,
      peakHour,
      peakHourCalls,
      peakHourValue:
        peakHour === null
          ? 0
          : activeMetric === 'minutes'
            ? peakHourValue / 60
            : activeMetric === 'charge'
              ? Math.round(peakHourValue) / 100
              : peakHourValue,
      busiestExtension: busiest?.extension ?? null,
      busiestExtensionCalls: busiest?.totalCalls ?? 0,
      busiestExtensionValue: !busiest
        ? 0
        : activeMetric === 'minutes'
          ? busiest.totalDurationSec / 60
          : activeMetric === 'charge'
            ? Math.round(busiest.subscriberChargeCentavos) / 100
            : busiest.totalCalls,
    },
    topSeries,
    hourly: hourlyBuckets,
    extensions: extRows.slice(0, 15).map((e) => ({
      ...e,
      durationMinutes: e.totalDurationSec / 60,
      subscriberChargePhp: Math.round(e.subscriberChargeCentavos) / 100,
      peakHour: peakHourByExt.get(e.extension) ?? null,
    })),
  });
});

type MarkupCall = {
  id: number;
  pbx_id: number;
  started_at: string;
  direction: string;
  destination_type: string;
  outcome: string;
  billable_duration_sec: number;
  normalized_number: string | null;
  trunk_identifier: string | null;
  trunk_group_id: number | null;
  subscriber_charge_centavos: number;
  tax_centavos: number;
  locked: number;
};

function markupCalls(
  callType: string,
  period: { id: number; start_date: string; end_date: string } | undefined,
  scope: ReturnType<typeof getDepartmentScope>
) {
  return db.prepare(`
    SELECT lc.id, lc.pbx_id, lc.started_at, lc.direction, lc.destination_type, lc.outcome,
           lc.billable_duration_sec, lc.normalized_number, lc.trunk_identifier, lc.trunk_group_id,
           lc.subscriber_charge_centavos, lc.tax_centavos,
           EXISTS (
             SELECT 1 FROM billing_periods bp WHERE bp.status = 'locked'
               AND (bp.id = lc.billing_period_id OR substr(lc.started_at, 1, 10) BETWEEN bp.start_date AND bp.end_date)
           ) AS locked
    FROM logical_calls lc
    WHERE lc.billing_status = 'RATED' AND lc.destination_type = ?
      ${period ? 'AND (lc.billing_period_id = ? OR (lc.billing_period_id IS NULL AND lc.started_at >= ? AND lc.started_at <= ?))' : 'AND NOT locked'}
      ${scope.scoped ? 'AND lc.department_id = ?' : ''}
    ORDER BY lc.id
  `).all(callType, ...(period ? [period.id, period.start_date, `${period.end_date}T23:59:59Z`] : []),
    ...(scope.scoped ? [scope.departmentId] : [])) as MarkupCall[];
}

type MarkupTariff = ReturnType<typeof resolveEffectiveTariffForCall>;

// Resolve once per route and call date. Both review and apply use the proposed
// prices, without changing the stored trunk assignment during review.
function prepareMarkup(callType: string, newMarkupPct: number, periodId: number | undefined, calls: MarkupCall[]) {
  const activePatterns = db.prepare(`
    SELECT dp.*, tp.local_calls_free
    FROM digit_patterns dp
    JOIN rate_versions rv ON rv.id = dp.rate_version_id AND rv.id IN (SELECT value FROM json_each(?))
    JOIN tariff_plans tp ON tp.id = rv.tariff_plan_id
    WHERE dp.call_type = ? AND dp.enabled = 1
    ORDER BY tp.is_default DESC, dp.priority DESC, dp.id ASC
  `).all(JSON.stringify(currentPublishedVersionIds()), callType) as Array<{ id: number; subscriber_markup_pct: number }>;
  const proposedIds = new Set(activePatterns.map(rule => rule.id));
  const tariffs = new Map<string, { ctx: MarkupTariff; revision: string }>();
  function resolve(c: MarkupCall) {
    const key = JSON.stringify([c.pbx_id, c.trunk_identifier, c.trunk_group_id, c.started_at.slice(0, 10)]);
    const cached = tariffs.get(key);
    if (cached) return cached;
    const ctx = resolveEffectiveTariffForCall({
      pbxId: c.pbx_id, trunkIdentifier: c.trunk_identifier,
      trunkGroupId: c.trunk_group_id, callStartedAt: c.started_at,
    });
    ctx.patterns = ctx.patterns.map(rule => proposedIds.has(rule.id)
      ? { ...rule, subscriberMarkupPct: newMarkupPct } : rule);
    const result = { ctx, revision: snapshotRevision(ctx) };
    if (tariffs.size >= 512) tariffs.clear();
    tariffs.set(key, result);
    return result;
  }

  // Keep the wire field name for existing clients. Include the reviewed scope
  // and call inputs so that even equal totals cannot hide changed attribution.
  const review = crypto.createHash('sha256').update(JSON.stringify([periodId, callType, newMarkupPct, activePatterns]));
  for (const c of calls) review.update(JSON.stringify(c)).update(resolve(c).revision);
  return { activePatterns, rulesRevision: review.digest('hex'), resolve };
}

apiRouter.post('/accounting/markup-preview', requireAuth, (req, res) => {
  const schema = z.object({
    periodId: z.number().int().positive().optional(),
    callType: z.enum(['LOCAL', 'NDD', 'MOBILE', 'IDD']),
    newMarkupPct: z.number().min(0).max(300),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid markup preview request' });
    return;
  }

  const { periodId, callType, newMarkupPct } = parsed.data;
  const periodRow = (
    periodId
      ? db.prepare('SELECT * FROM billing_periods WHERE id = ?').get(periodId)
      : db.prepare("SELECT * FROM billing_periods ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, period_code DESC LIMIT 1").get()
  ) as
    | { id: number; period_code: string; start_date: string; end_date: string; status: string }
    | undefined;

  if (!periodRow) {
    res.status(404).json({ error: 'Billing period not found.' });
    return;
  }

  // Apply changes only active, published versions. Historical versions can
  // still be effective for individual calls and must keep their original markup.
  const calls = markupCalls(callType, periodRow, getDepartmentScope(req.user));
  const { activePatterns, rulesRevision, resolve } = prepareMarkup(callType, newMarkupPct, periodRow.id, calls);
  let currentSubtotalCentavos = 0;
  let currentTaxCentavos = 0;
  let projectedSubtotalCentavos = 0;
  let projectedTaxCentavos = 0;

  for (const c of calls) {
    currentSubtotalCentavos += c.subscriber_charge_centavos;
    currentTaxCentavos += c.tax_centavos;
    const { ctx } = resolve(c);
    if (c.locked || (!ctx.tariffPlanId && !ctx.isPrivateTieTrunk)) {
      projectedSubtotalCentavos += c.subscriber_charge_centavos;
      projectedTaxCentavos += c.tax_centavos;
    } else if (!ctx.isPrivateTieTrunk) {
      const trace = rateStoredCall(c, ctx);
      projectedSubtotalCentavos += trace.subscriberChargeCentavos;
      projectedTaxCentavos += trace.taxCentavos;
    }
  }

  const currentTotalCentavos = currentSubtotalCentavos + currentTaxCentavos;
  const projectedTotalCentavos = projectedSubtotalCentavos + projectedTaxCentavos;

  res.json({
    periodId: periodRow.id,
    periodCode: periodRow.period_code,
    periodStatus: periodRow.status,
    callType,
    callCount: calls.length,
    currentMarkupPct: activePatterns[0]?.subscriber_markup_pct ?? 15,
    rulesRevision,
    activeMarkups: [...new Set(activePatterns.map(p => p.subscriber_markup_pct))].sort((a, b) => a - b),
    rulesToChange: activePatterns.filter((p) => p.subscriber_markup_pct !== newMarkupPct).length,
    newMarkupPct,
    currentSubtotalCentavos,
    currentTaxCentavos,
    currentTotalCentavos,
    projectedSubtotalCentavos,
    projectedTaxCentavos,
    projectedTotalCentavos,
    deltaSubtotalCentavos: projectedSubtotalCentavos - currentSubtotalCentavos,
    deltaTotalCentavos: projectedTotalCentavos - currentTotalCentavos,
  });
});

apiRouter.post('/accounting/apply-markup', requireAuth, requireRole('Billing Administrator'), (req, res) => {
  const schema = z.object({
    periodId: z.number().int().positive().optional(),
    expectedRulesRevision: z.string().length(64).optional(),
    callType: z.enum(['LOCAL', 'NDD', 'MOBILE', 'IDD']),
    newMarkupPct: z.number().min(0).max(300),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid markup update request' });
    return;
  }

  const { periodId, callType, newMarkupPct, expectedRulesRevision } = parsed.data;
  // A reviewed request must never fall back to the legacy all-open-calls scope.
  if (expectedRulesRevision && !periodId) {
    res.status(400).json({ error: 'Select the billing period shown in the markup preview.' });
    return;
  }

  const result = db.transaction(() => {
    const periodRow = periodId ? db.prepare(
      'SELECT id, period_code, start_date, end_date, status FROM billing_periods WHERE id = ?'
    ).get(periodId) as { id: number; period_code: string; start_date: string; end_date: string; status: string } | undefined : undefined;
    if (periodId && !periodRow) return { status: 404, error: 'Billing period not found.' };
    if (periodRow?.status === 'locked') {
      return { status: 409, error: `Billing period ${periodRow.period_code} is locked. Locked periods cannot be re-rated.` };
    }
    const calls = markupCalls(callType, periodRow, getDepartmentScope(req.user));
    const { activePatterns, rulesRevision, resolve } = prepareMarkup(callType, newMarkupPct, periodId, calls);
    if (expectedRulesRevision && expectedRulesRevision !== rulesRevision) {
      return { status: 409, error: 'The markup proposal, calls or tariff rules changed. Refresh the preview and review the new prices before applying.' };
    }
    let rerated = 0;
    const upd = db
      .prepare(
        `UPDATE digit_patterns
         SET subscriber_markup_pct = ?
         WHERE call_type = ? AND enabled = 1 AND subscriber_markup_pct != ?
           AND id IN (SELECT value FROM json_each(?))`
      )
      .run(newMarkupPct, callType, newMarkupPct, JSON.stringify(activePatterns.map(p => p.id)));
    const patternsUpdated = upd.changes;
    const syncTrunk = db.prepare('UPDATE logical_calls SET trunk_group_id = ? WHERE id = ?');
    for (const c of calls) {
      if (c.locked) continue;
      const { ctx: tariffCtx } = resolve(c);
      if (tariffCtx.trunkGroupId !== c.trunk_group_id) syncTrunk.run(tariffCtx.trunkGroupId, c.id);
      if (tariffCtx.isPrivateTieTrunk) {
        if (enforcePrivateTieTrunkFree(c.id, c.billable_duration_sec)) rerated++;
        continue;
      }
      if (!tariffCtx.tariffPlanId) continue;

      const trace = rateStoredCall(c, tariffCtx);
      saveRepricedCharge(c.id, tariffCtx, trace);
      rerated++;
    }
    logAudit(
      req.user!.username,
      'APPLY_MARKUP',
      'digit_patterns',
      null,
      `Set ${callType} markup to ${newMarkupPct}% (${patternsUpdated} rule(s) updated, ${rerated} open-period call(s) re-rated).`
    );
    return { patternsUpdated, rerated };
  }).immediate();
  if (result.status !== undefined) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true, callType, newMarkupPct, ...result });
});

// Enterprise & Organization Management
// The workspace filter uses the same site list as Organization. Loading it
// should not scan call history for unmapped trunks or fetch employee records.
apiRouter.get('/organization/sites', requireAuth, (_req, res) => {
  const sites = db.prepare('SELECT id, name FROM sites ORDER BY id').all();
  res.json({ sites });
});

// Only include persisted mapping fields and the group size seen when confirming
// an unlink. Joined display labels may change independently of the mapping.
const mappingFields = {
  department: ['id', 'name', 'site_id', 'division', 'manager_name', 'cost_center_id', 'cost_center_code', 'cost_center_count'],
  'cost center': ['id', 'code', 'name', 'department_id'],
  'trunk group': ['id', 'pbx_id', 'group_code', 'name', 'trunk_type', 'tariff_plan_id',
    'sip_host', 'pilot_did', 'channel_count', 'transport', 'notes', 'trunk_count'],
  trunk: ['id', 'pbx_id', 'trunk_identifier', 'description', 'trunk_group_id'],
  'account code': ['id', 'code', 'description', 'cost_center_id', 'billable'],
};
type MappingKind = keyof typeof mappingFields;

function mappingRevision(kind: MappingKind, row: Record<string, unknown>) {
  return snapshotRevision([kind, ...mappingFields[kind].map(field => row[field])]);
}

// Run after reading the current row inside the immediate write transaction.
function checkMappingRevision(kind: MappingKind, row: Record<string, unknown>, expected: unknown) {
  if (expected === undefined) return; // Older clients omit the review.
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
    throw Object.assign(new Error('Invalid mapping revision.'), { status: 400 });
  }
  if (mappingRevision(kind, row) !== expected) {
    throw Object.assign(new Error(`This ${kind} changed. Review the latest mapping before continuing.`), { status: 409 });
  }
}

const groupForUpdate = `SELECT tg.*, (SELECT COUNT(*) FROM trunks t WHERE t.trunk_group_id = tg.id) AS trunk_count
  FROM trunk_groups tg WHERE tg.id = ?`;

// The department shortcut may manage one link. Additional links are
// independent entries, edited explicitly in the cost center directory.
const departmentFields = `d.*, cc.id AS cost_center_id, cc.code AS cost_center_code,
  (SELECT COUNT(*) FROM cost_centers linked WHERE linked.department_id=d.id) AS cost_center_count`;
const departmentFrom = `FROM departments d LEFT JOIN cost_centers cc ON cc.id = (
  SELECT MIN(linked.id) FROM cost_centers linked WHERE linked.department_id=d.id
)`;
const departmentForUpdate = `SELECT ${departmentFields} ${departmentFrom} WHERE d.id=?`;

type EnterpriseProfile = { id: number; name: string; currency: string; timezone: string };

function enterpriseRevision(profile: EnterpriseProfile) {
  return snapshotRevision([profile.id, profile.name, profile.currency, profile.timezone]);
}

// Exclude collector counters. Area synchronization writes every assigned PBX.
const siteSettings = `s.id, s.name, s.site_code, s.home_area_code, s.timezone,
  (SELECT json_group_array(json_array(p.id, p.home_area_code) ORDER BY p.id)
   FROM pbx_systems p WHERE p.site_id = s.id) AS controllerAreas`;
type SiteSettings = {
  id: number; name: string; site_code: string; home_area_code: string; timezone: string; controllerAreas: string;
};

function siteRevision(site: SiteSettings) {
  return snapshotRevision([site.id, site.name, site.site_code, site.home_area_code, site.timezone, site.controllerAreas]);
}

// Build each confirmation and its revision from the same snapshot. A replacement
// employee can change the deletion scope even when all three counts stay equal.
function sitesWithRemovalReview(siteId: number | null = null) {
  const rows = db.prepare(`
    WITH owners AS (
      SELECT e.id, COALESCE(e.site_id, d.site_id) AS site_id
      FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    ), affected(site_id, kind, id) AS (
      SELECT site_id, 'department', id FROM departments
      UNION ALL SELECT d.site_id, 'center', c.id FROM cost_centers c JOIN departments d ON d.id = c.department_id
      UNION ALL SELECT site_id, 'employee', id FROM owners
      UNION ALL SELECT o.site_id, 'assignment', a.id FROM extension_assignments a JOIN owners o ON o.id = a.employee_id
      UNION ALL SELECT d.site_id, 'operator', u.id FROM users u JOIN departments d ON d.id = u.department_id
      UNION ALL SELECT d.site_id, 'account', a.id FROM account_codes a
        JOIN cost_centers c ON c.id = a.cost_center_id JOIN departments d ON d.id = c.department_id
    )
    SELECT ${siteSettings}, s.enterprise_id, s.created_at, COUNT(*) FILTER (WHERE kind = 'department') AS departmentCount,
      COUNT(*) FILTER (WHERE kind = 'center') AS centerCount,
      COUNT(*) FILTER (WHERE kind = 'employee') AS employeeCount,
      json_group_array(json_array(a.kind, a.id) ORDER BY a.kind, a.id) AS members
    FROM sites s LEFT JOIN affected a ON a.site_id = s.id
    WHERE @siteId IS NULL OR s.id = @siteId
    GROUP BY s.id
  `).all({ siteId }) as Array<SiteSettings & {
    departmentCount: number; centerCount: number; employeeCount: number; members: string;
  }>;
  return rows.map(row => {
    const { members, controllerAreas, departmentCount, centerCount, employeeCount, ...site } = row;
    return {
      ...site, revision: siteRevision(row),
      hasAreaOverrides: (JSON.parse(controllerAreas) as [number, string][]).some(([, area]) => area !== site.home_area_code),
      removal: { departmentCount, centerCount, employeeCount, revision: snapshotRevision([site.id, site.name, site.site_code, members]) },
    };
  });
}

apiRouter.get('/organization', requireAuth, (req, res) => {
  const scope = getDepartmentScope(req.user);
  const deptParams = scope.scoped ? [scope.departmentId] : [];
  const enterprise = db.prepare('SELECT * FROM enterprises ORDER BY id LIMIT 1').get() as EnterpriseProfile | undefined;
  const departments = db
    .prepare(
      `SELECT ${departmentFields}, s.name as site_name
       ${departmentFrom}
       LEFT JOIN sites s ON s.id = d.site_id
       ${scope.scoped ? 'WHERE d.id = ?' : ''}`
    )
    .all(...deptParams) as Record<string, unknown>[];
  const costCenters = db
    .prepare(
      `SELECT cc.*, d.name as department_name
       FROM cost_centers cc
       LEFT JOIN departments d ON d.id = cc.department_id
       ${scope.scoped ? 'WHERE cc.department_id = ?' : ''}
       ORDER BY cc.code ASC`
    )
    .all(...deptParams) as Record<string, unknown>[];
  const { asOf, timeZone: assignmentTimeZone } = businessCalendarDate(new Date(), getBusinessTimezone());
  const editable = req.user!.role === 'System Administrator' || req.user!.role === 'Super Administrator';
  const sites = editable ? sitesWithRemovalReview() : db.prepare('SELECT * FROM sites').all();
  const { employees, extensions } = db.transaction(() => directoryHolders(asOf, scope, editable))();
  const billingEditor = editable || req.user!.role === 'Billing Administrator';
  if (editable) for (const row of departments) row.revision = mappingRevision('department', row);
  if (billingEditor) for (const row of costCenters) row.revision = mappingRevision('cost center', row);
  const trunkGroups = db
    .prepare(
      `SELECT tg.*, p.name as pbx_name, tp.name as tariff_plan_name,
              COUNT(t.id) as trunk_count
       FROM trunk_groups tg
       JOIN pbx_systems p ON p.id = tg.pbx_id
       LEFT JOIN tariff_plans tp ON tp.id = tg.tariff_plan_id
       LEFT JOIN trunks t ON t.trunk_group_id = tg.id
       GROUP BY tg.id
       ORDER BY tg.pbx_id ASC, tg.group_code ASC`
    )
    .all() as Record<string, unknown>[];
  if (billingEditor) for (const row of trunkGroups) row.revision = mappingRevision('trunk group', row);
  const trunks = db
    .prepare(
      `SELECT t.*, p.name as pbx_name,
              tg.group_code as trunk_group_code, tg.name as trunk_group_name, tg.trunk_type
       FROM trunks t
       JOIN pbx_systems p ON p.id = t.pbx_id
       LEFT JOIN trunk_groups tg ON tg.id = t.trunk_group_id
       ORDER BY t.pbx_id ASC, t.trunk_identifier ASC`
    )
    .all() as Record<string, unknown>[];
  if (editable) for (const row of trunks) row.revision = mappingRevision('trunk', row);
  const unmappedTrunks = scope.scoped ? [] : db
    .prepare(
      `SELECT src.pbx_id, p.name as pbx_name, UPPER(TRIM(src.value)) AS trunk_identifier,
              COUNT(DISTINCT src.call_id) as call_count, MAX(src.started_at) as last_seen_at
       FROM (${observedTrunksSql}) src
       JOIN pbx_systems p ON p.id = src.pbx_id
       WHERE TRIM(src.value) != '' AND UPPER(TRIM(src.value)) NOT IN ('UNKNOWN', 'SYSTEM')
         AND NOT EXISTS (
           SELECT 1 FROM trunks t
           WHERE t.pbx_id = src.pbx_id AND UPPER(TRIM(t.trunk_identifier)) = UPPER(TRIM(src.value))
         )
       GROUP BY src.pbx_id, UPPER(TRIM(src.value))
       ORDER BY call_count DESC
       LIMIT 30`
    )
    .all();
  const areaCodes = db.prepare('SELECT * FROM area_codes ORDER BY area_code').all();
  const accountCodes = db
    .prepare(
      `SELECT ac.*, cc.code as cost_center_code, cc.name as cost_center_name
       FROM account_codes ac
       LEFT JOIN cost_centers cc ON cc.id = ac.cost_center_id
       ${scope.scoped ? 'WHERE cc.department_id = ?' : ''}
       ORDER BY ac.code ASC`
    )
    .all(...deptParams) as Record<string, unknown>[];
  if (billingEditor) for (const row of accountCodes) row.revision = mappingRevision('account code', row);
  const unmappedAccountCodes = scope.scoped ? [] : db
    .prepare(
      `SELECT src.code, COUNT(DISTINCT src.call_ref) as call_count, MAX(src.started_at) as last_seen_at
       FROM (
         SELECT TRIM(lc.account_code) as code, lc.id as call_ref, lc.started_at
         FROM logical_calls lc
         WHERE lc.account_code IS NOT NULL AND TRIM(lc.account_code) != ''
         UNION ALL
         SELECT TRIM(cl.account_code) as code, COALESCE(cl.logical_call_id, -cl.raw_record_id) as call_ref, cl.started_at
         FROM call_legs cl
         WHERE cl.account_code IS NOT NULL AND TRIM(cl.account_code) != ''
       ) src
       WHERE NOT EXISTS (
         SELECT 1 FROM account_codes ac
         WHERE LOWER(TRIM(ac.code)) = LOWER(src.code)
       )
       GROUP BY LOWER(src.code)
       ORDER BY call_count DESC
       LIMIT 30`
    )
    .all();

  res.json({
    enterprise: editable && enterprise ? { ...enterprise, revision: enterpriseRevision(enterprise) } : enterprise,
    sites,
    departments,
    costCenters,
    asOf,
    assignmentTimeZone,
    employees,
    extensions,
    trunkGroups,
    trunks,
    unmappedTrunks,
    areaCodes,
    accountCodes,
    unmappedAccountCodes,
  });
});

apiRouter.put('/organization/enterprise', requireAuth, requireRole('System Administrator'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(120),
    currency: z.string().trim().min(3).max(6).optional(),
    timezone: timezoneSchema.optional(),
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: profileError(parsed.error, 'Invalid enterprise profile details'), issues: parsed.error.issues });
    return;
  }
  const d = parsed.data;
  const result = db.transaction(() => {
    const existing = db.prepare('SELECT id, name, currency, timezone FROM enterprises ORDER BY id LIMIT 1')
      .get() as EnterpriseProfile | undefined;
    if (!existing) return { status: 404, error: 'Enterprise record not found' };
    if (d.expectedRevision && d.expectedRevision !== enterpriseRevision(existing)) {
      return { status: 409, error: 'The company profile changed. Review the latest values before saving.' };
    }
    const nextCurrency = (d.currency ?? existing.currency).toUpperCase();
    const nextTimezone = d.timezone ?? existing.timezone;
    db.prepare('UPDATE enterprises SET name = ?, currency = ?, timezone = ?, commissioned = 1 WHERE id = ?').run(
      d.name,
      nextCurrency,
      nextTimezone,
      existing.id
    );
    logAudit(req.user!.username, 'UPDATE_ENTERPRISE', 'enterprises', existing.id, `Updated company profile to ${d.name} (${nextCurrency}, ${nextTimezone})`);
    const enterprise = { id: existing.id, name: d.name, currency: nextCurrency, timezone: nextTimezone };
    return { enterprise: { ...enterprise, revision: enterpriseRevision(enterprise) } };
  }).immediate();
  if (result.error) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ enterprise: result.enterprise });
});

apiRouter.post('/organization/sites', requireAuth, requireRole('System Administrator'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(80),
    siteCode: z.string().trim().min(2).max(20),
    homeAreaCode: z.string().trim().regex(/^0\d{1,3}$/).default('02'),
    timezone: timezoneSchema.default('Asia/Manila'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: profileError(parsed.error, 'Invalid site payload') });
    return;
  }
  const d = parsed.data;
  const cleanCode = d.siteCode.toUpperCase();
  const result = db.transaction(() => {
    const duplicate = db.prepare('SELECT id FROM sites WHERE site_code = ?').get(cleanCode);
    if (duplicate) return { status: 409 as const, error: `Site code ${cleanCode} already exists.` };
    const ent = db.prepare('SELECT id FROM enterprises LIMIT 1').get() as { id: number } | undefined;
    if (!ent) return { status: 400 as const, error: 'Enterprise record not initialized.' };
    const info = db
      .prepare('INSERT INTO sites (enterprise_id, name, site_code, home_area_code, timezone) VALUES (?, ?, ?, ?, ?)')
      .run(ent.id, d.name, cleanCode, d.homeAreaCode, d.timezone);
    const siteId = Number(info.lastInsertRowid);
    logAudit(req.user!.username, 'CREATE_SITE', 'sites', siteId, `Added site ${d.name} (${cleanCode}, area ${d.homeAreaCode})`);
    return { status: 201 as const, id: siteId };
  }).immediate();
  if (result.status !== 201) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(201).json({ id: result.id });
});

apiRouter.put('/organization/sites/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid site ID.' });
    return;
  }
  const schema = z.object({
    name: z.string().trim().min(2).max(80),
    siteCode: z.string().trim().min(2).max(20),
    homeAreaCode: z.string().trim().regex(/^0\d{1,3}$/),
    timezone: timezoneSchema.default('Asia/Manila'),
    syncControllers: z.boolean().default(true),
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: profileError(parsed.error, 'Invalid site update details'), issues: parsed.error.issues });
    return;
  }

  const d = parsed.data;
  const cleanCode = d.siteCode.toUpperCase();
  const result = db.transaction(() => {
    const existing = db.prepare(`SELECT ${siteSettings} FROM sites s WHERE s.id = ?`).get(id) as SiteSettings | undefined;
    if (!existing) return { status: 404 as const, error: 'Site not found.' };
    if (d.expectedRevision && d.expectedRevision !== siteRevision(existing)) {
      return { status: 409 as const, error: 'The site or its controller settings changed. Review the latest values before saving.' };
    }
    const duplicate = db.prepare('SELECT id FROM sites WHERE site_code = ? AND id != ?').get(cleanCode, id);
    if (duplicate) return { status: 409 as const, error: `Site code ${cleanCode} is already assigned to another site.` };
    let syncedControllers = 0;
    db.prepare('UPDATE sites SET name = ?, site_code = ?, home_area_code = ?, timezone = ? WHERE id = ?').run(
      d.name,
      cleanCode,
      d.homeAreaCode,
      d.timezone,
      id
    );
    if (d.syncControllers) {
      const info = db.prepare('UPDATE pbx_systems SET home_area_code = ? WHERE site_id = ?').run(d.homeAreaCode, id);
      syncedControllers = info.changes;
    }
    logAudit(
      req.user!.username,
      'UPDATE_SITE',
      'sites',
      id,
      `Updated site ${d.name} (${cleanCode}, Area=${d.homeAreaCode}${d.syncControllers ? `, synced ${syncedControllers} MiVB controller(s)` : ''})`
    );
    return { status: 200 as const, syncedControllers };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true, syncedControllers: result.syncedControllers });
});

// A directory deletion can clear billing references even for calls recorded
// at a different site. Check both period assignments and historical dates.
function lockedDeletionError(
  kind: 'site' | 'employee' | 'department' | 'cost_center' | 'trunk_group',
  id: number
): string | null {
  const siteDepartments = 'SELECT id FROM departments WHERE site_id = @id';
  const siteEmployees = `SELECT id FROM employees WHERE site_id = @id OR (site_id IS NULL AND department_id IN (${siteDepartments}))`;
  const siteReferences = `department_id IN (${siteDepartments}) OR employee_id IN (${siteEmployees})`;
  const callFilter = kind === 'site'
    ? `${siteReferences} OR cost_center_id IN (SELECT id FROM cost_centers WHERE department_id IN (${siteDepartments}))`
    : `${kind}_id = @id`;
  const adjustmentFilter = kind === 'site' ? siteReferences
    : kind === 'department' || kind === 'employee' ? `${kind}_id = @id` : '0';
  const locked = db.prepare(`
    SELECT bp.period_code FROM logical_calls lc
    JOIN billing_periods bp ON bp.status = 'locked'
      AND (bp.id = lc.billing_period_id OR substr(lc.started_at, 1, 10) BETWEEN bp.start_date AND bp.end_date)
    WHERE ${callFilter}
    UNION ALL
    SELECT bp.period_code FROM billing_adjustments ba
    JOIN billing_periods bp ON bp.id = ba.billing_period_id AND bp.status = 'locked'
    WHERE ${adjustmentFilter}
    LIMIT 1
  `).pluck().get({ id });
  if (!locked) return null;
  return `Cannot delete this ${kind.replace('_', ' ')} because it is referenced by locked billing period ${locked}.`;
}

apiRouter.delete('/organization/sites/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid site ID.' });
    return;
  }
  const result = db.transaction(() => {
    const totalSites = (db.prepare('SELECT COUNT(*) as c FROM sites').get() as { c: number }).c;
    if (totalSites <= 1) return { status: 409 as const, error: 'Cannot delete the last remaining enterprise site.' };
    if (!db.prepare('SELECT id FROM sites WHERE id = ?').get(id)) return { status: 404 as const, error: 'Site not found.' };
    // Older API clients omit the revision. The web UI always submits the reviewed scope.
    const expected = req.body?.expectedRevision;
    if (expected !== undefined && expected !== sitesWithRemovalReview(id)[0]?.removal.revision) {
      return { status: 409 as const, error: 'The site or its linked records changed. Review the updated counts before removing it.' };
    }
    const hasPbx = (db.prepare('SELECT COUNT(*) as c FROM pbx_systems WHERE site_id = ?').get(id) as { c: number }).c;
    const hasCalls = (db.prepare('SELECT COUNT(*) as c FROM logical_calls WHERE site_id = ?').get(id) as { c: number }).c;
    if (hasPbx > 0 || hasCalls > 0) {
      return { status: 409 as const, error: 'Remove or reassign PBX controllers and call history on this site before deleting it.' };
    }
    const lockErr = lockedDeletionError('site', id);
    if (lockErr) return { status: 409 as const, error: lockErr };
    db.prepare('UPDATE users SET department_id = NULL, token_version = token_version + 1 WHERE department_id IN (SELECT id FROM departments WHERE site_id = ?)').run(id);
    db.prepare(
      'UPDATE account_codes SET cost_center_id = NULL WHERE cost_center_id IN (SELECT id FROM cost_centers WHERE department_id IN (SELECT id FROM departments WHERE site_id = ?))'
    ).run(id);
    const deletedEmployees =
      'SELECT id FROM employees WHERE site_id = ? OR (site_id IS NULL AND department_id IN (SELECT id FROM departments WHERE site_id = ?))';
    db.prepare(
      `UPDATE logical_calls
       SET employee_id = CASE WHEN employee_id IN (${deletedEmployees}) THEN NULL ELSE employee_id END,
           department_id = CASE WHEN department_id IN (SELECT id FROM departments WHERE site_id = ?) THEN NULL ELSE department_id END,
           cost_center_id = CASE WHEN cost_center_id IN (SELECT id FROM cost_centers WHERE department_id IN (SELECT id FROM departments WHERE site_id = ?)) THEN NULL ELSE cost_center_id END
       WHERE employee_id IN (${deletedEmployees})
          OR department_id IN (SELECT id FROM departments WHERE site_id = ?)
          OR cost_center_id IN (SELECT id FROM cost_centers WHERE department_id IN (SELECT id FROM departments WHERE site_id = ?))`
    ).run(id, id, id, id, id, id, id, id);
    // Preserve open credits and debits as unallocated when their owner is removed.
    db.prepare(`UPDATE billing_adjustments SET department_id = NULL
      WHERE department_id IN (SELECT id FROM departments WHERE site_id = ?)`).run(id);
    db.prepare(`UPDATE billing_adjustments SET employee_id = NULL
      WHERE employee_id IN (${deletedEmployees})`).run(id, id);
    db.prepare(`UPDATE employees SET cost_center_id = NULL WHERE cost_center_id IN (
      SELECT id FROM cost_centers WHERE department_id IN (SELECT id FROM departments WHERE site_id = ?)
    )`).run(id);
    db.prepare(`UPDATE employees SET department_id = NULL
      WHERE site_id IS NOT NULL AND site_id != ?
        AND department_id IN (SELECT id FROM departments WHERE site_id = ?)`).run(id, id);
    clearHolderLabels('site', id);
    db.prepare(`DELETE FROM extension_assignments WHERE employee_id IN (${deletedEmployees})`).run(id, id);
    db.prepare(`DELETE FROM employees WHERE id IN (${deletedEmployees})`).run(id, id);
    db.prepare('DELETE FROM cost_centers WHERE department_id IN (SELECT id FROM departments WHERE site_id = ?)').run(id);
    db.prepare('DELETE FROM departments WHERE site_id = ?').run(id);
    db.prepare('DELETE FROM sites WHERE id = ?').run(id);
    logAudit(req.user!.username, 'DELETE_SITE', 'sites', id, `Deleted site #${id}`);
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ deleted: true });
});

apiRouter.put('/organization/trunk-groups/:id/tariff-plan', requireAuth, requireRole('Billing Administrator', 'System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid trunk group ID' });
    return;
  }
  const schema = z.object({ tariffPlanId: z.number().int().nullable() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid tariff plan selection' });
    return;
  }
  const result = db.transaction(() => {
    const group = db.prepare(groupForUpdate).get(id) as { trunk_type: string } | undefined;
    if (!group) return { status: 404 as const, error: 'Trunk group not found' };
    checkMappingRevision('trunk group', group, req.body?.expectedRevision);
    if (group.trunk_type === 'private' && parsed.data.tariffPlanId !== null) {
      return { status: 409 as const, error: 'Private tie trunks are zero-rated and cannot use a tariff plan.' };
    }
    if (parsed.data.tariffPlanId !== null && !db.prepare('SELECT id FROM tariff_plans WHERE id = ?').get(parsed.data.tariffPlanId)) {
      return { status: 404 as const, error: 'Selected tariff plan not found' };
    }
    db.prepare('UPDATE trunk_groups SET tariff_plan_id = ? WHERE id = ?').run(parsed.data.tariffPlanId, id);
    logAudit(req.user!.username, 'UPDATE_TRUNK_GROUP_PLAN', 'trunk_groups', id, `Assigned tariff plan #${parsed.data.tariffPlanId}`);
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

const trunkGroupMutationSchema = z.object({
  pbxId: z.number().int().positive(),
  groupCode: z.string().trim().min(1).max(20),
  name: z.string().trim().min(2).max(100),
  trunkType: z.enum(['public', 'private']).default('public'),
  tariffPlanId: z.number().int().positive().nullable().optional(),
  sipHost: z.string().trim().max(120).optional().default(''),
  pilotDid: z.string().trim().max(40).optional().default(''),
  channelCount: z.number().int().min(0).max(5000).optional().default(30),
  transport: z.enum(['UDP', 'TCP', 'TLS', 'PRI']).optional().default('UDP'),
  notes: z.string().trim().max(240).optional().default(''),
});

apiRouter.post('/organization/trunk-groups', requireAuth, requireRole('System Administrator'), (req, res) => {
  const parsed = trunkGroupMutationSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid trunk group configuration', issues: parsed.error.issues });
    return;
  }
  const d = parsed.data;
  const cleanCode = d.groupCode.toUpperCase();
  const effectivePlanId = d.trunkType === 'private' ? null : (d.tariffPlanId ?? null);
  const result = db.transaction(() => {
    if (!db.prepare('SELECT id FROM pbx_systems WHERE id = ?').get(d.pbxId)) {
      return { status: 404 as const, error: 'Selected PBX controller not found.' };
    }
    if (effectivePlanId !== null && !db.prepare('SELECT id FROM tariff_plans WHERE id = ?').get(effectivePlanId)) {
      return { status: 404 as const, error: 'Selected tariff plan not found.' };
    }
    if (db.prepare('SELECT id FROM trunk_groups WHERE pbx_id = ? AND UPPER(group_code) = ?').get(d.pbxId, cleanCode)) {
      return { status: 409 as const, error: `Trunk group code "${cleanCode}" already exists on this controller.` };
    }
    const info = db
      .prepare(
        `INSERT INTO trunk_groups (
           pbx_id, group_code, name, trunk_type, tariff_plan_id,
           sip_host, pilot_did, channel_count, transport, notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.pbxId,
        cleanCode,
        d.name,
        d.trunkType,
        effectivePlanId,
        d.sipHost,
        d.pilotDid,
        d.channelCount,
        d.transport,
        d.notes
      );
    const newId = Number(info.lastInsertRowid);
    logAudit(
      req.user!.username,
      'CREATE_TRUNK_GROUP',
      'trunk_groups',
      newId,
      `Created ${d.trunkType} trunk group ${cleanCode} (${d.name}, ${d.transport}${d.sipHost ? ` @ ${d.sipHost}` : ''})`
    );
    return { status: 201 as const, id: newId };
  }).immediate();
  if (result.status !== 201) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(201).json({ id: result.id });
});

apiRouter.put('/organization/trunk-groups/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid trunk group ID.' });
    return;
  }
  const parsed = trunkGroupMutationSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid trunk group configuration', issues: parsed.error.issues });
    return;
  }
  const d = parsed.data;
  const cleanCode = d.groupCode.toUpperCase();
  const effectivePlanId = d.trunkType === 'private' ? null : (d.tariffPlanId ?? null);
  const result = db.transaction(() => {
    const existing = db.prepare(groupForUpdate).get(id) as
      | { id: number; pbx_id: number; group_code: string; trunk_count: number }
      | undefined;
    if (!existing) return { status: 404 as const, error: 'Trunk group not found.' };
    checkMappingRevision('trunk group', existing, req.body?.expectedRevision);
    if (!db.prepare('SELECT id FROM pbx_systems WHERE id = ?').get(d.pbxId)) {
      return { status: 404 as const, error: 'Selected PBX controller not found.' };
    }
    if (d.pbxId !== existing.pbx_id) {
      if (existing.trunk_count > 0) {
        return {
          status: 409 as const,
          error: 'Reassign or remove mapped trunks in this trunk group before moving it to another controller.',
        };
      }
    }
    if (effectivePlanId !== null && !db.prepare('SELECT id FROM tariff_plans WHERE id = ?').get(effectivePlanId)) {
      return { status: 404 as const, error: 'Selected tariff plan not found.' };
    }
    if (
      db
        .prepare('SELECT id FROM trunk_groups WHERE pbx_id = ? AND UPPER(group_code) = ? AND id != ?')
        .get(d.pbxId, cleanCode, id)
    ) {
      return { status: 409 as const, error: `Trunk group code "${cleanCode}" is already assigned on this controller.` };
    }
    db.prepare(
      `UPDATE trunk_groups
       SET pbx_id = ?, group_code = ?, name = ?, trunk_type = ?, tariff_plan_id = ?,
           sip_host = ?, pilot_did = ?, channel_count = ?, transport = ?, notes = ?
       WHERE id = ?`
    ).run(
      d.pbxId,
      cleanCode,
      d.name,
      d.trunkType,
      effectivePlanId,
      d.sipHost,
      d.pilotDid,
      d.channelCount,
      d.transport,
      d.notes,
      id
    );
    logAudit(
      req.user!.username,
      'UPDATE_TRUNK_GROUP',
      'trunk_groups',
      id,
      `Updated trunk group ${cleanCode} (${d.name}, ${d.trunkType}, ${d.transport}${d.sipHost ? ` @ ${d.sipHost}` : ''})`
    );
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

apiRouter.delete('/organization/trunk-groups/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid trunk group ID.' });
    return;
  }
  const result = db.transaction(() => {
    const existing = db.prepare(groupForUpdate).get(id) as
      | { id: number; group_code: string; name: string }
      | undefined;
    if (!existing) return { status: 404 as const, error: 'Trunk group not found.' };
    checkMappingRevision('trunk group', existing, req.body?.expectedRevision);
    const lockErr = lockedDeletionError('trunk_group', id);
    if (lockErr) return { status: 409 as const, error: lockErr };
    db.prepare('UPDATE logical_calls SET trunk_group_id = NULL WHERE trunk_group_id = ?').run(id);
    db.prepare('UPDATE trunks SET trunk_group_id = NULL WHERE trunk_group_id = ?').run(id);
    db.prepare('DELETE FROM trunk_groups WHERE id = ?').run(id);
    logAudit(req.user!.username, 'DELETE_TRUNK_GROUP', 'trunk_groups', id, `Deleted trunk group ${existing.group_code} (${existing.name})`);
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ deleted: true });
});

const trunkMutationSchema = z.object({
  pbxId: z.number().int().positive(),
  trunkGroupId: z.number().int().positive().nullable(),
  trunkIdentifier: z.string().trim().min(1).max(20),
  description: z.string().trim().max(120).optional().default(''),
});

function syncTrunkGroup(pbxId: number, identifier: string, groupId: number | null) {
  return db.prepare(`
    UPDATE logical_calls AS lc SET trunk_group_id = ?
    WHERE lc.pbx_id = ? AND lc.trunk_identifier IS NOT NULL AND UPPER(TRIM(lc.trunk_identifier)) = ?
      AND lc.trunk_group_id IS NOT ?
      AND COALESCE((SELECT status FROM billing_periods WHERE id = lc.billing_period_id), 'open') = 'open'
      AND ${callIsOpenSql}
  `).run(groupId, pbxId, identifier.trim().toUpperCase(), groupId).changes;
}

apiRouter.post('/organization/trunks', requireAuth, requireRole('System Administrator'), (req, res) => {
  const parsed = trunkMutationSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid trunk channel mapping payload', issues: parsed.error.issues });
    return;
  }
  const d = parsed.data;
  const cleanTrunkId = d.trunkIdentifier.toUpperCase();
  const result = db.transaction(() => {
    if (!db.prepare('SELECT id FROM pbx_systems WHERE id = ?').get(d.pbxId)) {
      return { status: 404 as const, error: 'Selected PBX controller not found.' };
    }
    if (d.trunkGroupId !== null) {
      const tg = db.prepare('SELECT id, pbx_id FROM trunk_groups WHERE id = ?').get(d.trunkGroupId) as
        | { id: number; pbx_id: number }
        | undefined;
      if (!tg) return { status: 404 as const, error: 'Selected trunk group not found.' };
      if (tg.pbx_id !== d.pbxId) {
        return { status: 400 as const, error: 'Selected trunk group belongs to a different PBX controller.' };
      }
    }
    if (db.prepare('SELECT id FROM trunks WHERE pbx_id = ? AND UPPER(TRIM(trunk_identifier)) = ?').get(d.pbxId, cleanTrunkId)) {
      return { status: 409 as const, error: `Trunk identifier "${cleanTrunkId}" is already configured on this controller.` };
    }
    const info = db
      .prepare('INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier, description) VALUES (?, ?, ?, ?)')
      .run(d.pbxId, d.trunkGroupId, cleanTrunkId, d.description);
    const newId = Number(info.lastInsertRowid);
    const syncedCalls = syncTrunkGroup(d.pbxId, cleanTrunkId, d.trunkGroupId);
    logAudit(
      req.user!.username,
      'CREATE_TRUNK',
      'trunks',
      newId,
      `Mapped SMDR trunk "${cleanTrunkId}" to trunk group #${d.trunkGroupId ?? 'Unassigned'} (synced ${syncedCalls} open calls)`
    );
    return { status: 201 as const, id: newId, syncedCalls };
  }).immediate();
  if (result.status !== 201) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(201).json({ id: result.id, syncedCalls: result.syncedCalls });
});

apiRouter.put('/organization/trunks/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid trunk ID.' });
    return;
  }
  const parsed = trunkMutationSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid trunk channel mapping payload', issues: parsed.error.issues });
    return;
  }
  const d = parsed.data;
  const cleanTrunkId = d.trunkIdentifier.toUpperCase();
  const result = db.transaction(() => {
    const existing = db.prepare('SELECT * FROM trunks WHERE id = ?').get(id) as
      | { id: number; pbx_id: number; trunk_identifier: string }
      | undefined;
    if (!existing) return { status: 404 as const, error: 'Trunk configuration not found.' };
    checkMappingRevision('trunk', existing, req.body?.expectedRevision);
    if (!db.prepare('SELECT id FROM pbx_systems WHERE id = ?').get(d.pbxId)) {
      return { status: 404 as const, error: 'Selected PBX controller not found.' };
    }
    if (d.trunkGroupId !== null) {
      const tg = db.prepare('SELECT id, pbx_id FROM trunk_groups WHERE id = ?').get(d.trunkGroupId) as
        | { id: number; pbx_id: number }
        | undefined;
      if (!tg) return { status: 404 as const, error: 'Selected trunk group not found.' };
      if (tg.pbx_id !== d.pbxId) {
        return { status: 400 as const, error: 'Selected trunk group belongs to a different PBX controller.' };
      }
    }
    if (
      db
        .prepare('SELECT id FROM trunks WHERE pbx_id = ? AND UPPER(TRIM(trunk_identifier)) = ? AND id != ?')
        .get(d.pbxId, cleanTrunkId, id)
    ) {
      return { status: 409 as const, error: `Trunk identifier "${cleanTrunkId}" is already configured on this controller.` };
    }
    db.prepare('UPDATE trunks SET pbx_id = ?, trunk_group_id = ?, trunk_identifier = ?, description = ? WHERE id = ?').run(
      d.pbxId,
      d.trunkGroupId,
      cleanTrunkId,
      d.description,
      id
    );
    let syncedCalls = 0;
    if (existing.pbx_id !== d.pbxId || existing.trunk_identifier.trim().toUpperCase() !== cleanTrunkId) {
      syncedCalls += syncTrunkGroup(existing.pbx_id, existing.trunk_identifier, null);
    }
    syncedCalls += syncTrunkGroup(d.pbxId, cleanTrunkId, d.trunkGroupId);
    logAudit(
      req.user!.username,
      'UPDATE_TRUNK',
      'trunks',
      id,
      `Updated SMDR trunk "${cleanTrunkId}" -> trunk group #${d.trunkGroupId ?? 'Unassigned'} (synced ${syncedCalls} open calls)`
    );
    return { status: 200 as const, syncedCalls };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true, syncedCalls: result.syncedCalls });
});

apiRouter.delete('/organization/trunks/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid trunk ID.' });
    return;
  }
  const result = db.transaction(() => {
    const existing = db.prepare('SELECT * FROM trunks WHERE id = ?').get(id) as
      | { id: number; pbx_id: number; trunk_identifier: string }
      | undefined;
    if (!existing) return { status: 404 as const, error: 'Trunk configuration not found.' };
    checkMappingRevision('trunk', existing, req.body?.expectedRevision);
    syncTrunkGroup(existing.pbx_id, existing.trunk_identifier, null);
    db.prepare('DELETE FROM trunks WHERE id = ?').run(id);
    logAudit(req.user!.username, 'DELETE_TRUNK', 'trunks', id, `Removed SMDR trunk "${existing.trunk_identifier}"`);
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ deleted: true });
});

const accountCodeMutationSchema = z.object({
  code: z.string().trim().min(1).max(30),
  description: z.string().trim().min(2).max(120),
  costCenterId: z.number().int().positive().nullable().optional(),
  billable: z.boolean().default(true),
});

// An account mapping overrides the employee default. Releasing the mapping
// restores that default, without disturbing separately assigned cost centers.
function syncAccountCenter(code: string, previous: number | null, next: number | null): number {
  // An older database can have another alias left after a rename or deletion.
  if (next === null) {
    const remaining = db.prepare(accountCenterSql).get(code) as { cost_center_id: number | null } | undefined;
    next = remaining?.cost_center_id ?? null;
  }
  if (previous === null && next === null) return 0;
  const inherited = '(SELECT e.cost_center_id FROM employees e WHERE e.id = lc.employee_id)';
  return db.prepare(`
    UPDATE logical_calls AS lc
    SET cost_center_id = COALESCE(@next, ${inherited})
    WHERE lc.account_code IS NOT NULL AND LOWER(TRIM(lc.account_code)) = LOWER(TRIM(@code))
      AND (lc.cost_center_id = @previous OR
           (@next IS NOT NULL AND (lc.cost_center_id IS NULL OR lc.cost_center_id = ${inherited})))
      AND lc.cost_center_id IS NOT COALESCE(@next, ${inherited})
      AND ${callIsOpenSql}
  `).run({ code, previous, next }).changes;
}

apiRouter.post('/organization/account-codes', requireAuth, requireRole('System Administrator', 'Billing Administrator'), (req, res) => {
  const parsed = accountCodeMutationSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid account code configuration', issues: parsed.error.issues });
    return;
  }
  const d = parsed.data;
  const cleanCode = d.code.trim();
  const costCenterId = d.costCenterId ?? null;
  const result = db.transaction(() => {
    if (costCenterId !== null && !db.prepare('SELECT id FROM cost_centers WHERE id = ?').get(costCenterId)) {
      return { status: 404 as const, error: 'Selected cost center not found.' };
    }
    if (db.prepare('SELECT id FROM account_codes WHERE LOWER(TRIM(code)) = LOWER(?)').get(cleanCode)) {
      return { status: 409 as const, error: `Account code "${cleanCode}" already exists.` };
    }
    const info = db
      .prepare('INSERT INTO account_codes (code, description, cost_center_id, billable) VALUES (?, ?, ?, ?)')
      .run(cleanCode, d.description, costCenterId, d.billable ? 1 : 0);
    const newId = Number(info.lastInsertRowid);
    const syncedCalls = syncAccountCenter(cleanCode, null, costCenterId);
    logAudit(
      req.user!.username,
      'CREATE_ACCOUNT_CODE',
      'account_codes',
      newId,
      `Created account code ${cleanCode} (${d.description}, ${d.billable ? 'billable' : 'non-billable'}${syncedCalls > 0 ? `, synced ${syncedCalls} open calls` : ''})`
    );
    return { status: 201 as const, id: newId, syncedCalls };
  }).immediate();
  if (result.status !== 201) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(201).json({ id: result.id, syncedCalls: result.syncedCalls });
});

apiRouter.put('/organization/account-codes/:id', requireAuth, requireRole('System Administrator', 'Billing Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid account code ID.' });
    return;
  }
  const parsed = accountCodeMutationSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid account code configuration', issues: parsed.error.issues });
    return;
  }
  const d = parsed.data;
  const cleanCode = d.code.trim();
  const costCenterId = d.costCenterId ?? null;
  const result = db.transaction(() => {
    const existing = db.prepare('SELECT * FROM account_codes WHERE id = ?').get(id) as
      | { id: number; code: string; cost_center_id: number | null }
      | undefined;
    if (!existing) return { status: 404 as const, error: 'Account code not found.' };
    checkMappingRevision('account code', existing, req.body?.expectedRevision);
    if (costCenterId !== null && !db.prepare('SELECT id FROM cost_centers WHERE id = ?').get(costCenterId)) {
      return { status: 404 as const, error: 'Selected cost center not found.' };
    }
    if (db.prepare('SELECT id FROM account_codes WHERE LOWER(TRIM(code)) = LOWER(?) AND id != ?').get(cleanCode, id)) {
      return { status: 409 as const, error: `Account code "${cleanCode}" is already assigned to another entry.` };
    }
    let syncedCalls = 0;
    db.prepare('UPDATE account_codes SET code = ?, description = ?, cost_center_id = ?, billable = ? WHERE id = ?').run(
      cleanCode,
      d.description,
      costCenterId,
      d.billable ? 1 : 0,
      id
    );
    const renamed = cleanCode.toLowerCase() !== existing.code.trim().toLowerCase();
    if (renamed) syncedCalls += syncAccountCenter(existing.code, existing.cost_center_id, null);
    syncedCalls += syncAccountCenter(cleanCode, renamed ? null : existing.cost_center_id, costCenterId);
    logAudit(
      req.user!.username,
      'UPDATE_ACCOUNT_CODE',
      'account_codes',
      id,
      `Updated account code ${cleanCode} (${d.description}, ${d.billable ? 'billable' : 'non-billable'}${syncedCalls > 0 ? `, synced ${syncedCalls} open calls` : ''})`
    );
    return { status: 200 as const, syncedCalls };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true, syncedCalls: result.syncedCalls });
});

apiRouter.delete('/organization/account-codes/:id', requireAuth, requireRole('System Administrator', 'Billing Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid account code ID.' });
    return;
  }
  const result = db.transaction(() => {
    const existing = db.prepare('SELECT * FROM account_codes WHERE id = ?').get(id) as
      | { id: number; code: string; description: string; cost_center_id: number | null }
      | undefined;
    if (!existing) return { status: 404 as const, error: 'Account code not found.' };
    checkMappingRevision('account code', existing, req.body?.expectedRevision);
    db.prepare('DELETE FROM account_codes WHERE id = ?').run(id);
    const syncedCalls = syncAccountCenter(existing.code, existing.cost_center_id, null);
    logAudit(
      req.user!.username,
      'DELETE_ACCOUNT_CODE',
      'account_codes',
      id,
      `Deleted account code ${existing.code} (${existing.description}), synced ${syncedCalls} open calls`
    );
    return { status: 200 as const, syncedCalls };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ deleted: true, syncedCalls: result.syncedCalls });
});

apiRouter.post('/organization/area-codes', requireAuth, requireRole('System Administrator', 'Billing Administrator'), (req, res) => {
  const schema = z.object({
    areaCode: z.string().regex(/^0\d{1,3}$/),
    areaName: z.string().min(2).max(80),
    region: z.string().min(2).max(80).optional().default('Custom Regional Area'),
    subscriberLength: z.number().int().min(5).max(9),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid area code definition' });
    return;
  }
  const d = parsed.data;
  db.transaction(() => {
    db.prepare(
      "INSERT OR REPLACE INTO area_codes (country, country_code, area_code, area_name, region, subscriber_length, verified, source_reference, status) VALUES ('Philippines', '63', ?, ?, ?, ?, 1, 'Added in Admin', 'active')"
    ).run(d.areaCode, d.areaName, d.region, d.subscriberLength);
    logAudit(req.user!.username, 'UPSERT_AREA_CODE', 'area_codes', d.areaCode, `${d.areaName} (${d.subscriberLength} digits)`);
  }).immediate();
  res.status(201).json({ ok: true });
});

function resolveDefaultEffectiveFrom(extensionId: number, pbxId: number, extensionNumber: string): string {
  const todayIso = assignmentDay();
  const priorAssign = db
    .prepare('SELECT id FROM extension_assignments WHERE extension_id = ? LIMIT 1')
    .get(extensionId) as { id: number } | undefined;
  if (priorAssign) {
    return todayIso;
  }
  const earliestOpenCall = db
    .prepare(`SELECT MIN(substr(lc.started_at, 1, 10)) as min_date FROM logical_calls lc
       WHERE lc.pbx_id = ? AND ${callExtExpr} = ? AND ${callIsOpenSql}`)
    .get(pbxId, extensionNumber.trim()) as { min_date: string | null } | undefined;
  if (earliestOpenCall?.min_date && earliestOpenCall.min_date < todayIso) {
    return earliestOpenCall.min_date;
  }
  return todayIso;
}

function getActiveExtensionHolderNames(extensionId: number): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT emp.full_name
       FROM extension_assignments ea
       JOIN employees emp ON emp.id = ea.employee_id
       WHERE ea.extension_id = @extensionId AND ${activeAssignment}`
    )
    .all({ extensionId, day: assignmentDay() }) as Array<{ full_name: string }>;
  return rows.map((r) => r.full_name);
}

function syncExtensionLabelForHolder(extensionId: number, newEmployeeName: string, previousHolderNames: string[] = []): void {
  const cleanNewName = newEmployeeName.trim();
  if (!cleanNewName) return;
  const ext = db
    .prepare('SELECT id, extension_number, label FROM extensions WHERE id = ?')
    .get(extensionId) as { id: number; extension_number: string; label: string | null } | undefined;
  if (!ext) return;

  const currentLabel = (ext.label ?? '').trim();
  const extNum = ext.extension_number.trim();
  const normalizedPrev = new Set(previousHolderNames.map((n) => n.trim().toLowerCase()).filter(Boolean));
  const shouldSync =
    currentLabel === '' ||
    currentLabel === extNum ||
    normalizedPrev.has(currentLabel.toLowerCase());

  if (shouldSync && currentLabel !== cleanNewName) {
    db.prepare('UPDATE extensions SET label = ? WHERE id = ?').run(cleanNewName, extensionId);
  }
}

function syncOpenCallsForExtension(pbxId: number, extensionNumber: string, from = '0001-01-01', to = '9999-12-31'): number {
  const cleanExt = extensionNumber.trim();
  if (!cleanExt) return 0;
  return db.prepare(syncExtensionCallsSql).run({ pbxId, number: cleanExt, start: from, end: to }).changes;
}

const employeeSchema = z.object({
  employeeCode: z.string().trim().min(2).max(30),
  fullName: z.string().trim().min(2).max(80),
  email: z.string().trim().email().optional().or(z.literal('')),
  departmentId: z.number().int().positive().nullable(),
  siteId: z.number().int().positive(),
  pbxId: z.number().int().positive().optional(),
  extensionNumber: z.string().trim().min(2).max(16).optional(),
  effectiveFrom: z.string().refine(isValidIsoDate).optional(),
});

// Employee forms can claim a free number. Transfers require a deliberate
// effective date or the dedicated extension editor.
function requireFreeExtension(extensionId: number) {
  if (db.prepare(`SELECT 1 FROM extension_assignments ea
      WHERE ea.extension_id = @extensionId AND ${activeAssignment}`).get({ extensionId, day: assignmentDay() })) {
    throw Object.assign(new Error('Extension already assigned. Use Extensions & History to change the holder.'), { status: 409 });
  }
}

// Both individual and bulk creation run inside their caller's transaction.
function insertEmployee(d: z.infer<typeof employeeSchema>) {
  const newId = Number(
    db
      .prepare('INSERT INTO employees (employee_code, full_name, email, department_id, site_id) VALUES (?, ?, ?, ?, ?)')
      .run(d.employeeCode.trim(), d.fullName.trim(), d.email || null, d.departmentId, d.siteId).lastInsertRowid
  );
  if (d.pbxId && d.extensionNumber) {
    const cleanExt = d.extensionNumber.trim();
    const extRow = db
      .prepare('SELECT id FROM extensions WHERE pbx_id = ? AND TRIM(extension_number) = ?')
      .get(d.pbxId, cleanExt) as { id: number } | undefined;
    const extId = extRow
      ? extRow.id
      : Number(
          db
            .prepare("INSERT INTO extensions (pbx_id, extension_number, label, extension_type) VALUES (?, ?, ?, 'station')")
            .run(d.pbxId, cleanExt, d.fullName.trim()).lastInsertRowid
        );
    if (extRow && !d.effectiveFrom) requireFreeExtension(extId);
    const priorHolderNames = extRow ? getActiveExtensionHolderNames(extId) : [];
    const effFrom = d.effectiveFrom || resolveDefaultEffectiveFrom(extId, d.pbxId, cleanExt);
    setExtensionHolder(extId, newId, effFrom);
    syncExtensionLabelForHolder(extId, d.fullName.trim(), priorHolderNames);
    syncOpenCallsForExtension(d.pbxId, cleanExt);
  }
  return newId;
}

// Fill an unassigned date range without transferring an existing holder or erasing later history.
apiRouter.post('/organization/extensions/resolve', requireAuth, requireRole('System Administrator'), (req, res) => {
  const parsed = z.object({
    pbxId: z.number().int().positive(),
    extensionNumber: z.string().trim().min(2).max(16),
    effectiveFrom: z.string().refine(isValidIsoDate),
    owner: z.union([
      z.object({ employeeId: z.number().int().positive() }),
      employeeSchema.pick({ employeeCode: true, fullName: true }).extend({
        department: z.union([z.number().int().positive(), z.string().trim().min(2).max(80)]),
      }),
    ]),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Check the extension, employee, department and effective date.' });
    return;
  }
  const { pbxId, extensionNumber, effectiveFrom, owner } = parsed.data;
  const pbx = db.prepare('SELECT site_id FROM pbx_systems WHERE id = ?').get(pbxId) as { site_id: number } | undefined;
  if (!pbx) {
    res.status(404).json({ error: 'PBX controller not found.' });
    return;
  }
  const username = req.user!.username;
  const result = db.transaction(() => {
    const ext = db.prepare('SELECT id FROM extensions WHERE pbx_id = ? AND TRIM(extension_number) = ?')
      .get(pbxId, extensionNumber) as { id: number } | undefined;
    const next = ext && db.prepare(`SELECT effective_from, date(effective_from, '-1 day') AS until
      FROM extension_assignments WHERE extension_id = ? AND (effective_to IS NULL OR effective_to >= ?)
      ORDER BY effective_from LIMIT 1`).get(ext.id, effectiveFrom) as { effective_from: string; until: string } | undefined;
    if (next && next.effective_from <= effectiveFrom) {
      return { error: 'This extension already has an owner on that date. Refresh the list or choose another date.' };
    }

    let employeeId: number;
    let name: string;
    if ('employeeId' in owner) {
      const emp = db.prepare('SELECT full_name FROM employees WHERE id = ?').get(owner.employeeId) as { full_name: string } | undefined;
      if (!emp) return { error: 'Employee no longer exists.' };
      employeeId = owner.employeeId;
      name = emp.full_name;
    } else {
      if (db.prepare('SELECT 1 FROM employees WHERE LOWER(TRIM(employee_code)) = LOWER(?)').get(owner.employeeCode)) {
        return { error: 'Employee code already exists. Select the employee from the list.' };
      }
      let departmentId: number;
      if (typeof owner.department === 'number') {
        departmentId = owner.department;
        if (!db.prepare('SELECT 1 FROM departments WHERE id = ? AND site_id = ?').get(departmentId, pbx.site_id)) {
          return { error: 'Choose a department at this PBX site.' };
        }
      } else {
        if (db.prepare('SELECT 1 FROM departments WHERE site_id = ? AND LOWER(TRIM(name)) = LOWER(?)').get(pbx.site_id, owner.department)) {
          return { error: 'Department already exists. Select it from the list.' };
        }
        departmentId = Number(db.prepare("INSERT INTO departments (site_id, name, division) VALUES (?, ?, 'Operations')")
          .run(pbx.site_id, owner.department).lastInsertRowid);
        logAudit(username, 'CREATE_DEPARTMENT', 'departments', departmentId, owner.department);
      }
      name = owner.fullName;
      employeeId = insertEmployee({ fullName: name, employeeCode: owner.employeeCode, departmentId, siteId: pbx.site_id });
      logAudit(username, 'CREATE_EMPLOYEE', 'employees', employeeId, name);
    }
    const id = ext?.id ?? Number(db.prepare('INSERT INTO extensions (pbx_id, extension_number, label) VALUES (?, ?, ?)')
      .run(pbxId, extensionNumber, name).lastInsertRowid);
    if (!ext) logAudit(username, 'CREATE_EXTENSION', 'extensions', id, extensionNumber);
    const effectiveTo = next?.until ?? null;
    db.prepare('INSERT INTO extension_assignments (extension_id, employee_id, effective_from, effective_to) VALUES (?, ?, ?, ?)')
      .run(id, employeeId, effectiveFrom, effectiveTo);
    if (!next) syncExtensionLabelForHolder(id, name);
    const syncedCalls = syncOpenCallsForExtension(pbxId, extensionNumber, effectiveFrom, effectiveTo ?? undefined);
    logAudit(username, 'ASSIGN_EXTENSION', 'extensions', id,
      `Assigned ${extensionNumber} to employee #${employeeId} from ${effectiveFrom} through ${effectiveTo ?? 'present'} (${syncedCalls} open calls)`);
    return { id, employeeId, effectiveTo, syncedCalls };
  }).immediate();
  res.status('error' in result ? 409 : 201).json(result);
});

apiRouter.post('/organization/employees', requireAuth, requireRole('System Administrator'), (req, res) => {
  const parsed = employeeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid employee payload' });
    return;
  }
  const d = parsed.data;
  const result = db.transaction(() => {
    if (db.prepare('SELECT id FROM employees WHERE LOWER(TRIM(employee_code)) = LOWER(?)').get(d.employeeCode.trim())) {
      return { status: 409 as const, error: `Employee code "${d.employeeCode.trim()}" already exists.` };
    }
    if (!db.prepare('SELECT id FROM sites WHERE id = ?').get(d.siteId)) {
      return { status: 404 as const, error: 'Target enterprise site not found.' };
    }
    if (d.departmentId !== null && !db.prepare('SELECT id FROM departments WHERE id = ?').get(d.departmentId)) {
      return { status: 404 as const, error: 'Selected department not found.' };
    }
    if (d.extensionNumber && !d.pbxId) {
      return { status: 400 as const, error: 'Select a PBX controller for the extension.' };
    }
    if (d.pbxId && d.extensionNumber) {
      const pbx = db.prepare('SELECT site_id FROM pbx_systems WHERE id = ?').get(d.pbxId) as { site_id: number } | undefined;
      if (!pbx) {
        return { status: 404 as const, error: 'Selected PBX controller not found.' };
      }
      if (pbx.site_id !== d.siteId) {
        return { status: 400 as const, error: 'Selected PBX controller belongs to a different site.' };
      }
    }
    const id = insertEmployee(d);
    logAudit(req.user!.username, 'CREATE_EMPLOYEE', 'employees', id, `${d.fullName} (${d.employeeCode})`);
    return { status: 201 as const, id };
  }).immediate();
  if ('error' in result) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(201).json({ id: result.id });
});

apiRouter.put('/organization/employees/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid employee ID.' });
    return;
  }
  const schema = z.object({
    employeeCode: z.string().trim().min(2).max(30),
    fullName: z.string().trim().min(2).max(80),
    email: z.string().trim().email().optional().or(z.literal('')).or(z.null()),
    departmentId: z.number().int().positive().nullable(),
    costCenterId: z.number().int().positive().nullable().optional(),
    siteId: z.number().int().positive().nullable(),
    pbxId: z.number().int().positive().nullable().optional(),
    expectedAssignmentId: z.number().int().positive().nullable().optional(),
    extensionNumber: z.string().trim().max(16).optional().or(z.literal('')).or(z.null()),
    effectiveFrom: z.string().refine(isValidIsoDate).optional().or(z.literal('')),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid employee payload' });
    return;
  }
  const d = parsed.data;
  const cleanCode = d.employeeCode.trim();
  const cleanName = d.fullName.trim();
  const cleanExt = d.extensionNumber === undefined ? undefined : (d.extensionNumber ?? '').trim();
  if (cleanExt !== undefined && cleanExt !== '' && cleanExt.length < 2) {
    res.status(400).json({ error: 'Extension number must be at least 2 characters.' });
    return;
  }
  if (cleanExt && !d.pbxId) {
    res.status(400).json({ error: 'Select a PBX controller for the extension.' });
    return;
  }

  let syncedCalls = 0;
  const conflict = db.transaction(() => {
    const existing = db.prepare('SELECT id, employee_code, full_name, department_id, cost_center_id, site_id FROM employees WHERE id = ?').get(id) as
      | { id: number; employee_code: string; full_name: string; department_id: number | null; cost_center_id: number | null; site_id: number | null }
      | undefined;
    if (!existing) {
      return { status: 404 as const, error: 'Employee not found.' };
    }
    checkDirectoryRevision('employee', id, req.body?.expectedRevision);
    if (db.prepare('SELECT id FROM employees WHERE LOWER(TRIM(employee_code)) = LOWER(?) AND id != ?').get(cleanCode, id)) {
      return { status: 409 as const, error: `Employee code "${cleanCode}" is already assigned to another employee.` };
    }
    if (d.siteId === null && existing.site_id !== null) {
      return { status: 400 as const, error: 'Choose a site for this employee.' };
    }
    if (d.siteId !== null && !db.prepare('SELECT id FROM sites WHERE id = ?').get(d.siteId)) {
      return { status: 404 as const, error: 'Target enterprise site not found.' };
    }
    const department = d.departmentId === null ? null :
      db.prepare('SELECT site_id FROM departments WHERE id = ?').get(d.departmentId) as { site_id: number | null } | undefined;
    if (d.departmentId !== null && !department) {
      return { status: 404 as const, error: 'Selected department not found.' };
    }
    if (d.costCenterId !== undefined && d.costCenterId !== null && !db.prepare('SELECT id FROM cost_centers WHERE id = ?').get(d.costCenterId)) {
      return { status: 404 as const, error: 'Selected cost center not found.' };
    }
    if (cleanExt && d.pbxId) {
      const pbx = db.prepare('SELECT site_id FROM pbx_systems WHERE id = ?').get(d.pbxId) as { site_id: number } | undefined;
      if (!pbx) {
        return { status: 404 as const, error: 'Selected PBX controller not found.' };
      }
      if (pbx.site_id !== (d.siteId ?? department?.site_id)) {
        return { status: 400 as const, error: 'Selected PBX controller belongs to a different site.' };
      }
    }
    const costCenterUpdate = d.costCenterId === undefined ? existing.cost_center_id : d.costCenterId;

    db.prepare(
      'UPDATE employees SET employee_code = ?, full_name = ?, email = ?, department_id = ?, cost_center_id = ?, site_id = ? WHERE id = ?'
    ).run(cleanCode, cleanName, d.email ? d.email.trim() : null, d.departmentId, costCenterUpdate, d.siteId, id);

    // A profile change follows the employee across past and present desks.
    // Only inherited costs follow a changed default. Project mappings take priority.
    if (existing.department_id !== d.departmentId || existing.cost_center_id !== costCenterUpdate) {
      syncedCalls += db.prepare(`UPDATE logical_calls AS lc SET department_id = @department,
          cost_center_id = CASE WHEN @previous IS NOT @center
              AND (lc.cost_center_id IS NULL OR lc.cost_center_id IS @previous)
            THEN COALESCE((SELECT ac.cost_center_id FROM account_codes ac
              WHERE LOWER(TRIM(ac.code)) = LOWER(NULLIF(TRIM(lc.account_code), ''))
              ORDER BY ac.id LIMIT 1), @center)
            ELSE lc.cost_center_id END
        WHERE lc.employee_id = @id AND ${callIsOpenSql}`)
        .run({ id, department: d.departmentId, previous: existing.cost_center_id, center: costCenterUpdate }).changes;
    }

    const currentAssigns = db
      .prepare(
        `SELECT ea.id AS assignment_id, ea.extension_id, ext.pbx_id, ext.extension_number
         FROM extension_assignments ea
         JOIN extensions ext ON ext.id = ea.extension_id
         WHERE ea.employee_id = @id AND ${activeAssignment}`
      )
      .all({ id, day: assignmentDay() }) as Array<{
      assignment_id: number;
      extension_id: number;
      pbx_id: number;
      extension_number: string;
    }>;

    if (cleanExt !== undefined && d.expectedAssignmentId !== undefined &&
        (currentAssigns.length > 1 || (currentAssigns[0]?.assignment_id ?? null) !== d.expectedAssignmentId)) {
      throw Object.assign(new Error('This employee’s assignment changed. Refresh the directory and reopen the employee.'), { status: 409 });
    }
    const current = currentAssigns.find(a => a.pbx_id === d.pbxId && a.extension_number.trim() === cleanExt);
    if (cleanExt !== undefined && !current && currentAssigns.length > 1) {
      throw Object.assign(new Error('This employee has multiple extensions. Edit the specific extension in Extensions & History.'), { status: 409 });
    }
    // Match the new profile name before a same-day move removes its history row.
    if (cleanName !== existing.full_name) {
      for (const cur of currentAssigns) {
        syncExtensionLabelForHolder(cur.extension_id, cleanName, [existing.full_name]);
      }
    }
    if (current && d.effectiveFrom && setExtensionHolder(current.extension_id, id, d.effectiveFrom, true)) {
      syncedCalls += syncOpenCallsForExtension(current.pbx_id, current.extension_number);
    }
    if (cleanExt !== undefined && !current) {
      // Moving an employee should not backdate the transfer to an unrelated
      // historical call on the new extension.
      const transferDate = d.effectiveFrom || assignmentDay();
      for (const cur of currentAssigns) {
        setExtensionHolder(cur.extension_id, null, transferDate);
        syncedCalls += syncOpenCallsForExtension(cur.pbx_id, cur.extension_number);
      }
      if (cleanExt && d.pbxId) {
        const extRow = db.prepare('SELECT id FROM extensions WHERE pbx_id = ? AND TRIM(extension_number) = ?')
          .get(d.pbxId, cleanExt) as { id: number } | undefined;
        const targetExtId = extRow?.id ?? Number(db
          .prepare("INSERT INTO extensions (pbx_id, extension_number, label, extension_type) VALUES (?, ?, ?, 'station')")
          .run(d.pbxId, cleanExt, cleanName).lastInsertRowid);
        if (extRow && !d.effectiveFrom) requireFreeExtension(targetExtId);
        const priorHolderNames = getActiveExtensionHolderNames(targetExtId);
        const effFrom = d.effectiveFrom || (currentAssigns.length ? transferDate : resolveDefaultEffectiveFrom(targetExtId, d.pbxId, cleanExt));
        setExtensionHolder(targetExtId, id, effFrom);
        syncExtensionLabelForHolder(targetExtId, cleanName, priorHolderNames);
        syncedCalls += syncOpenCallsForExtension(d.pbxId, cleanExt);
      }
    }

    if (cleanName !== existing.full_name) {
      db.prepare(
        `UPDATE extensions
         SET label = ?
         WHERE LOWER(TRIM(COALESCE(label, ''))) = LOWER(?)
           AND NOT EXISTS (
             SELECT 1 FROM extension_assignments active_ea
             WHERE active_ea.extension_id = extensions.id AND active_ea.effective_to IS NULL
           )
           AND (
             SELECT hist.employee_id FROM extension_assignments hist
             WHERE hist.extension_id = extensions.id
             ORDER BY hist.effective_to DESC, hist.id DESC LIMIT 1
           ) = ?`
      ).run(cleanName, existing.full_name.trim(), id);
    }
    logAudit(req.user!.username, 'UPDATE_EMPLOYEE', 'employees', id, `Updated employee ${cleanName} (${cleanCode})`);
  }).immediate();
  if (conflict) {
    res.status(conflict.status).json({ error: conflict.error });
    return;
  }
  res.json({ ok: true, syncedCalls });
});

apiRouter.delete('/organization/employees/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid employee ID.' });
    return;
  }
  const result = db.transaction(() => {
    checkDirectoryRevision('employee', id, req.body?.expectedRevision);
    const existing = db.prepare('SELECT id, employee_code, full_name FROM employees WHERE id = ?').get(id) as
      | { id: number; employee_code: string; full_name: string }
      | undefined;
    if (!existing) return { status: 404 as const, error: 'Employee not found.' };
    const lockErr = lockedDeletionError('employee', id);
    if (lockErr) return { status: 409 as const, error: lockErr };
    const affectedExtensions = db
      .prepare(
        `SELECT DISTINCT ext.pbx_id, ext.extension_number
         FROM extension_assignments ea
         JOIN extensions ext ON ext.id = ea.extension_id
         WHERE ea.employee_id = ?`
      )
      .all(id) as Array<{ pbx_id: number; extension_number: string }>;

    db.prepare('UPDATE logical_calls SET employee_id = NULL WHERE employee_id = ?').run(id);
    db.prepare('UPDATE billing_adjustments SET employee_id = NULL WHERE employee_id = ?').run(id);
    clearHolderLabels('employee', id);
    db.prepare('DELETE FROM employees WHERE id = ?').run(id);

    for (const ext of affectedExtensions) {
      syncOpenCallsForExtension(ext.pbx_id, ext.extension_number);
    }
    logAudit(
      req.user!.username,
      'DELETE_EMPLOYEE',
      'employees',
      id,
      `Deleted employee ${existing.full_name} (${existing.employee_code})`
    );
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ deleted: true });
});

apiRouter.post('/organization/departments', requireAuth, requireRole('System Administrator'), (req, res) => {
  const schema = z.object({
    siteId: z.number().int().positive(),
    name: z.string().trim().min(2).max(80),
    division: z.string().trim().min(2).max(80).default('Operations'),
    managerName: z.string().trim().max(80).optional().or(z.literal('')),
    costCenterCode: z.string().trim().max(30).optional().or(z.literal('')),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid department details' });
    return;
  }
  const d = parsed.data;
  const ccCode = d.costCenterCode?.trim().toUpperCase() || '';
  const result = db.transaction(() => {
    if (!db.prepare('SELECT id FROM sites WHERE id = ?').get(d.siteId)) {
      return { status: 404 as const, error: 'Target site not found.' };
    }
    if (ccCode && db.prepare('SELECT id FROM cost_centers WHERE UPPER(code) = ?').get(ccCode)) {
      return { status: 409 as const, error: `Cost center code "${ccCode}" already exists.` };
    }
    const ins = db
      .prepare('INSERT INTO departments (site_id, name, division, manager_name) VALUES (?, ?, ?, ?)')
      .run(d.siteId, d.name, d.division, d.managerName?.trim() || null);
    const id = Number(ins.lastInsertRowid);
    if (ccCode) {
      db.prepare('INSERT INTO cost_centers (code, name, department_id) VALUES (?, ?, ?)').run(ccCode, d.name, id);
    }
    logAudit(req.user!.username, 'CREATE_DEPARTMENT', 'departments', id, `Created department ${d.name} (${d.division})`);
    return { status: 201 as const, id };
  }).immediate();
  if (result.status !== 201) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(201).json({ id: result.id });
});

apiRouter.put('/organization/departments/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid department ID.' });
    return;
  }
  const schema = z.object({
    siteId: z.number().int().positive(),
    name: z.string().trim().min(2).max(80),
    division: z.string().trim().min(2).max(80).default('Operations'),
    managerName: z.string().trim().max(80).optional().or(z.literal('')),
    costCenterCode: z.string().trim().max(30).optional().or(z.literal('')),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid department details' });
    return;
  }
  const d = parsed.data;
  const ccCode = d.costCenterCode?.trim().toUpperCase() || '';
  const result = db.transaction(() => {
    const current = db.prepare(departmentForUpdate).get(id) as {
      cost_center_count: number; cost_center_id: number | null; cost_center_code: string | null;
    } | undefined;
    if (!current) return { status: 404 as const, error: 'Department not found.' };
    checkMappingRevision('department', current, req.body?.expectedRevision);
    const changeLink = d.costCenterCode !== undefined && ccCode !== (current.cost_center_code ?? '').toUpperCase();
    if (!db.prepare('SELECT id FROM sites WHERE id = ?').get(d.siteId)) {
      return { status: 404 as const, error: 'Target site not found.' };
    }
    let unlinkedExistingCcId: number | null = null;
    if (changeLink && ccCode) {
      const existingCc = db.prepare('SELECT id, department_id FROM cost_centers WHERE UPPER(code) = ?').get(ccCode) as
        | { id: number; department_id: number | null }
        | undefined;
      if (existingCc && existingCc.department_id !== null && existingCc.department_id !== id) {
        return { status: 409 as const, error: `Cost center code "${ccCode}" is already assigned to another department.` };
      }
      if (existingCc && existingCc.department_id === null) {
        unlinkedExistingCcId = existingCc.id;
      }
    }
    if (changeLink && current.cost_center_count > 1 && unlinkedExistingCcId === null) {
      return { status: 409 as const, error: 'This department has multiple cost centers. Edit individual links in Cost Centers.' };
    }
    db.prepare('UPDATE departments SET site_id = ?, name = ?, division = ?, manager_name = ? WHERE id = ?').run(
      d.siteId,
      d.name,
      d.division,
      d.managerName?.trim() || null,
      id
    );
    if (changeLink) {
      // A department label is not a replacement for a separately named center.
      if (current.cost_center_count === 1 && (!ccCode || unlinkedExistingCcId !== null)) {
        db.prepare('UPDATE cost_centers SET department_id=NULL WHERE id=?').run(current.cost_center_id);
      }
      if (unlinkedExistingCcId !== null) {
        db.prepare('UPDATE cost_centers SET department_id=? WHERE id=?').run(id, unlinkedExistingCcId);
      } else if (ccCode && current.cost_center_id) {
        db.prepare('UPDATE cost_centers SET code=? WHERE id=?').run(ccCode, current.cost_center_id);
      } else if (ccCode) {
        db.prepare('INSERT INTO cost_centers (code, name, department_id) VALUES (?, ?, ?)').run(ccCode, d.name, id);
      }
    }
    logAudit(req.user!.username, 'UPDATE_DEPARTMENT', 'departments', id, `Updated department ${d.name} (${d.division})`);
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

apiRouter.delete('/organization/departments/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid department ID.' });
    return;
  }
  const result = db.transaction(() => {
    const existing = db.prepare(departmentForUpdate).get(id) as
      | { id: number; name: string }
      | undefined;
    if (!existing) return { status: 404 as const, error: 'Department not found.' };
    checkMappingRevision('department', existing, req.body?.expectedRevision);
    const lockErr = lockedDeletionError('department', id);
    if (lockErr) return { status: 409 as const, error: lockErr };
    db.prepare('UPDATE users SET department_id = NULL, token_version = token_version + 1 WHERE department_id = ?').run(id);
    db.prepare('UPDATE employees SET department_id = NULL WHERE department_id = ?').run(id);
    db.prepare('UPDATE logical_calls SET department_id = NULL WHERE department_id = ?').run(id);
    db.prepare('UPDATE billing_adjustments SET department_id = NULL WHERE department_id = ?').run(id);
    db.prepare('UPDATE cost_centers SET department_id = NULL WHERE department_id = ?').run(id);
    db.prepare('DELETE FROM departments WHERE id = ?').run(id);
    logAudit(req.user!.username, 'DELETE_DEPARTMENT', 'departments', id, `Deleted department ${existing.name}`);
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ deleted: true });
});

apiRouter.post('/organization/cost-centers', requireAuth, requireRole('System Administrator', 'Billing Administrator'), (req, res) => {
  const schema = z.object({
    code: z.string().trim().min(2).max(30),
    name: z.string().trim().min(2).max(100),
    departmentId: z.number().int().positive().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid cost center configuration.' });
    return;
  }
  const d = parsed.data;
  const cleanCode = d.code.trim().toUpperCase();
  const departmentId = d.departmentId ?? null;
  const result = db.transaction(() => {
    if (departmentId !== null && !db.prepare('SELECT id FROM departments WHERE id = ?').get(departmentId)) {
      return { status: 404 as const, error: 'Selected department not found.' };
    }
    if (db.prepare('SELECT id FROM cost_centers WHERE UPPER(code) = ?').get(cleanCode)) {
      return { status: 409 as const, error: `Cost center code "${cleanCode}" already exists.` };
    }
    const info = db
      .prepare('INSERT INTO cost_centers (code, name, department_id) VALUES (?, ?, ?)')
      .run(cleanCode, d.name, departmentId);
    const newId = Number(info.lastInsertRowid);
    logAudit(req.user!.username, 'CREATE_COST_CENTER', 'cost_centers', newId, `Created cost center ${cleanCode} (${d.name})`);
    return { status: 201 as const, id: newId };
  }).immediate();
  if (result.status !== 201) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(201).json({ id: result.id });
});

apiRouter.put('/organization/cost-centers/:id', requireAuth, requireRole('System Administrator', 'Billing Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid cost center ID.' });
    return;
  }
  const schema = z.object({
    code: z.string().trim().min(2).max(30),
    name: z.string().trim().min(2).max(100),
    departmentId: z.number().int().positive().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid cost center configuration.' });
    return;
  }
  const d = parsed.data;
  const cleanCode = d.code.trim().toUpperCase();
  const departmentId = d.departmentId ?? null;
  const result = db.transaction(() => {
    const current = db.prepare('SELECT * FROM cost_centers WHERE id=?').get(id) as Record<string, unknown> | undefined;
    if (!current) return { status: 404 as const, error: 'Cost center not found.' };
    checkMappingRevision('cost center', current, req.body?.expectedRevision);
    if (departmentId !== null && !db.prepare('SELECT id FROM departments WHERE id = ?').get(departmentId)) {
      return { status: 404 as const, error: 'Selected department not found.' };
    }
    if (db.prepare('SELECT id FROM cost_centers WHERE UPPER(code) = ? AND id != ?').get(cleanCode, id)) {
      return { status: 409 as const, error: `Cost center code "${cleanCode}" is already assigned.` };
    }
    db.prepare('UPDATE cost_centers SET code = ?, name = ?, department_id = ? WHERE id = ?').run(cleanCode, d.name, departmentId, id);
    logAudit(req.user!.username, 'UPDATE_COST_CENTER', 'cost_centers', id, `Updated cost center ${cleanCode} (${d.name})`);
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

apiRouter.delete('/organization/cost-centers/:id', requireAuth, requireRole('System Administrator', 'Billing Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid cost center ID.' });
    return;
  }
  const result = db.transaction(() => {
    const existing = db.prepare('SELECT * FROM cost_centers WHERE id = ?').get(id) as
      | { id: number; code: string; name: string }
      | undefined;
    if (!existing) return { status: 404 as const, error: 'Cost center not found.' };
    checkMappingRevision('cost center', existing, req.body?.expectedRevision);
    const lockErr = lockedDeletionError('cost_center', id);
    if (lockErr) return { status: 409 as const, error: lockErr };
    db.prepare('UPDATE account_codes SET cost_center_id = NULL WHERE cost_center_id = ?').run(id);
    db.prepare('UPDATE employees SET cost_center_id = NULL WHERE cost_center_id = ?').run(id);
    // Recompute affected open calls after releasing the deleted mapping.
    db.prepare(`UPDATE logical_calls AS lc SET cost_center_id = COALESCE(
        (SELECT cost_center_id FROM account_codes WHERE LOWER(TRIM(code)) = LOWER(NULLIF(TRIM(lc.account_code), ''))
          ORDER BY id LIMIT 1),
        (SELECT cost_center_id FROM employees WHERE id = lc.employee_id)
      ) WHERE lc.cost_center_id = ? AND ${callIsOpenSql}`).run(id);
    db.prepare('DELETE FROM cost_centers WHERE id = ?').run(id);
    logAudit(req.user!.username, 'DELETE_COST_CENTER', 'cost_centers', id, `Deleted cost center ${existing.code}`);
    return { status: 200 as const };
  }).immediate();
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ deleted: true });
});

apiRouter.get('/organization/extensions/:id/history', requireAuth, (req, res) => {
  if (getDepartmentScope(req.user).scoped) {
    res.status(403).json({ error: 'Assignment history can include employees from other departments.' });
    return;
  }
  const id = parsePositiveInt(req.params.id);
  if (!id || !db.prepare('SELECT 1 FROM extensions WHERE id = ?').get(id)) {
    res.status(404).json({ error: 'Extension not found.' });
    return;
  }
  const { asOf: day, timeZone } = businessCalendarDate(new Date(), getBusinessTimezone());
  const assignments = db.prepare(`SELECT ea.id, e.full_name, e.employee_code, ea.effective_from, ea.effective_to,
    CASE WHEN ea.effective_from > @day THEN 'scheduled' WHEN ea.effective_to < @day THEN 'past' ELSE 'current' END AS status
    FROM extension_assignments ea JOIN employees e ON e.id = ea.employee_id
    WHERE ea.extension_id = @id ORDER BY ea.effective_from DESC, ea.id DESC`).all({ id, day });
  res.json({ asOf: day, timeZone, assignments });
});

apiRouter.post('/organization/extensions', requireAuth, requireRole('System Administrator'), (req, res) => {
  const schema = z.object({
    pbxId: z.number().int().positive(),
    extensionNumber: z.string().trim().min(2).max(16),
    label: z.string().trim().max(80).optional().or(z.literal('')),
    extensionType: z.enum(['station', 'hunt', 'fax', 'conference', 'hotdesk']).default('station'),
    employeeId: z.number().int().positive().nullable().optional(),
    effectiveFrom: z.string().refine(isValidIsoDate).optional().or(z.literal('')),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid extension payload' });
    return;
  }
  const d = parsed.data;
  if (!db.prepare('SELECT id FROM pbx_systems WHERE id = ?').get(d.pbxId)) {
    res.status(404).json({ error: 'PBX controller not found.' });
    return;
  }
  const cleanExt = d.extensionNumber.trim();
  if (db.prepare('SELECT id FROM extensions WHERE pbx_id = ? AND TRIM(extension_number) = ?').get(d.pbxId, cleanExt)) {
    res.status(409).json({ error: `Extension ${cleanExt} already exists on this PBX controller.` });
    return;
  }
  const assignedEmp = d.employeeId
    ? (db.prepare('SELECT id, full_name FROM employees WHERE id = ?').get(d.employeeId) as
        | { id: number; full_name: string }
        | undefined)
    : undefined;
  if (d.employeeId && !assignedEmp) {
    res.status(404).json({ error: 'Employee not found.' });
    return;
  }
  const extId = db.transaction(() => {
    const initialLabel = d.label?.trim() || assignedEmp?.full_name || cleanExt;
    const info = db
      .prepare('INSERT INTO extensions (pbx_id, extension_number, label, extension_type) VALUES (?, ?, ?, ?)')
      .run(d.pbxId, cleanExt, initialLabel, d.extensionType);
    const createdId = Number(info.lastInsertRowid);
    if (assignedEmp) {
      const effFrom = d.effectiveFrom?.trim() || resolveDefaultEffectiveFrom(createdId, d.pbxId, cleanExt);
      setExtensionHolder(createdId, assignedEmp.id, effFrom);
      syncOpenCallsForExtension(d.pbxId, cleanExt, effFrom);
    }
    logAudit(req.user!.username, 'CREATE_EXTENSION', 'extensions', createdId, `Added ext ${d.extensionNumber} on PBX #${d.pbxId}`);
    return createdId;
  }).immediate();
  res.status(201).json({ id: extId });
});

apiRouter.put('/organization/extensions/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid extension ID.' });
    return;
  }
  const existing = db.prepare('SELECT id, pbx_id, extension_number, label, extension_type FROM extensions WHERE id = ?').get(id) as
    | { id: number; pbx_id: number; extension_number: string; label: string | null; extension_type: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Extension not found.' });
    return;
  }
  const schema = z.object({
    pbxId: z.number().int().positive(),
    extensionNumber: z.string().trim().min(2).max(16),
    label: z.string().trim().max(80).optional().or(z.literal('')).or(z.null()),
    extensionType: z.enum(['station', 'hunt', 'fax', 'conference', 'hotdesk']).default('station'),
    expectedAssignmentId: z.number().int().positive().nullable().optional(),
    employeeId: z.number().int().positive().nullable().optional(),
    effectiveFrom: z.string().refine(isValidIsoDate).optional().or(z.literal('')),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid extension payload' });
    return;
  }
  const d = parsed.data;
  if (!db.prepare('SELECT id FROM pbx_systems WHERE id = ?').get(d.pbxId)) {
    res.status(404).json({ error: 'PBX controller not found.' });
    return;
  }
  const cleanExt = d.extensionNumber.trim();
  if (db.prepare('SELECT id FROM extensions WHERE pbx_id = ? AND TRIM(extension_number) = ? AND id != ?').get(d.pbxId, cleanExt, id)) {
    res.status(409).json({ error: `Extension ${cleanExt} already exists on this PBX controller.` });
    return;
  }
  const assignedEmp =
    d.employeeId !== undefined && d.employeeId !== null
      ? (db.prepare('SELECT id, full_name FROM employees WHERE id = ?').get(d.employeeId) as
          | { id: number; full_name: string }
          | undefined)
      : undefined;
  if (d.employeeId !== undefined && d.employeeId !== null && !assignedEmp) {
    res.status(404).json({ error: 'Selected employee not found.' });
    return;
  }

  let syncedCalls = 0;
  db.transaction(() => {
    checkDirectoryRevision('extension', id, req.body?.expectedRevision);
    if (d.expectedAssignmentId !== undefined) {
      const current = db.prepare(`SELECT ea.id FROM extension_assignments ea
        WHERE extension_id = @id AND ${activeAssignment}
        ORDER BY effective_from DESC, id DESC LIMIT 1`).pluck().get({ id, day: assignmentDay() });
      if ((current ?? null) !== d.expectedAssignmentId) {
        throw Object.assign(new Error('The current holder changed. Refresh the directory and reopen this extension.'), { status: 409 });
      }
    }
    const nextLabel = d.label?.trim() || assignedEmp?.full_name || cleanExt;
    db.prepare('UPDATE extensions SET pbx_id = ?, extension_number = ?, label = ?, extension_type = ? WHERE id = ?').run(
      d.pbxId,
      cleanExt,
      nextLabel,
      d.extensionType,
      id
    );

    if (d.employeeId !== undefined) {
      const effFrom = d.employeeId === null ? assignmentDay()
        : d.effectiveFrom || resolveDefaultEffectiveFrom(id, d.pbxId, cleanExt);
      setExtensionHolder(id, d.employeeId, effFrom, Boolean(d.effectiveFrom));
    }

    const moved = existing.pbx_id !== d.pbxId || existing.extension_number.trim() !== cleanExt;
    if (moved || d.employeeId !== undefined) {
      syncedCalls += syncOpenCallsForExtension(existing.pbx_id, existing.extension_number);
    }
    if (moved) {
      syncedCalls += syncOpenCallsForExtension(d.pbxId, cleanExt);
    }
    logAudit(req.user!.username, 'UPDATE_EXTENSION', 'extensions', id, `Updated ext ${d.extensionNumber} on PBX #${d.pbxId}`);
  }).immediate();
  res.json({ ok: true, syncedCalls });
});

apiRouter.delete('/organization/extensions/:id', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid extension ID.' });
    return;
  }
  const existing = db.prepare('SELECT id, pbx_id, extension_number FROM extensions WHERE id = ?').get(id) as
    | { id: number; pbx_id: number; extension_number: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Extension not found.' });
    return;
  }
  let syncedCalls = 0;
  db.transaction(() => {
    checkDirectoryRevision('extension', id, req.body?.expectedRevision);
    db.prepare('DELETE FROM extensions WHERE id = ?').run(id);
    syncedCalls = syncOpenCallsForExtension(existing.pbx_id, existing.extension_number);
    logAudit(
      req.user!.username,
      'DELETE_EXTENSION',
      'extensions',
      id,
      `Deleted extension ${existing.extension_number} from PBX #${existing.pbx_id}`
    );
  }).immediate();
  res.json({ deleted: true, syncedCalls });
});

apiRouter.post('/organization/extensions/:id/assign', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid extension ID.' });
    return;
  }
  const schema = z.object({
    employeeId: z.number().int().positive(),
    effectiveFrom: z.string().refine(isValidIsoDate).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Select a valid employee to assign.' });
    return;
  }
  const ext = db.prepare('SELECT id, pbx_id, extension_number FROM extensions WHERE id = ?').get(id) as
    | { id: number; pbx_id: number; extension_number: string }
    | undefined;
  if (!ext) {
    res.status(404).json({ error: 'Extension not found.' });
    return;
  }
  const emp = db.prepare('SELECT id, full_name FROM employees WHERE id = ?').get(parsed.data.employeeId) as
    | { id: number; full_name: string }
    | undefined;
  if (!emp) {
    res.status(404).json({ error: 'Employee not found.' });
    return;
  }
  let syncedCalls = 0;
  db.transaction(() => {
    checkDirectoryRevision('extension', id, req.body?.expectedRevision);
    const priorHolderNames = getActiveExtensionHolderNames(id);
    const effFrom = parsed.data.effectiveFrom || resolveDefaultEffectiveFrom(id, ext.pbx_id, ext.extension_number);
    setExtensionHolder(id, emp.id, effFrom, Boolean(parsed.data.effectiveFrom));
    syncExtensionLabelForHolder(id, emp.full_name, priorHolderNames);
    syncedCalls = syncOpenCallsForExtension(ext.pbx_id, ext.extension_number);
    logAudit(req.user!.username, 'ASSIGN_EXTENSION', 'extensions', id, `Assigned ext ${ext.extension_number} to ${emp.full_name}`);
  }).immediate();
  res.json({ assigned: true, syncedCalls });
});

apiRouter.post('/organization/extensions/:id/unassign', requireAuth, requireRole('System Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid extension ID.' });
    return;
  }
  const ext = db.prepare('SELECT id, pbx_id, extension_number FROM extensions WHERE id = ?').get(id) as
    | { id: number; pbx_id: number; extension_number: string }
    | undefined;
  if (!ext) {
    res.status(404).json({ error: 'Extension not found.' });
    return;
  }
  let changes = 0;
  let syncedCalls = 0;
  db.transaction(() => {
    checkDirectoryRevision('extension', id, req.body?.expectedRevision);
    const todayIso = assignmentDay();
    changes = setExtensionHolder(id, null, todayIso);
    syncedCalls = syncOpenCallsForExtension(ext.pbx_id, ext.extension_number);
    logAudit(req.user!.username, 'UNASSIGN_EXTENSION', 'extensions', id, `Closed ${changes} active assignment(s) for ext ${ext.extension_number}`);
  }).immediate();
  res.json({ unassigned: changes > 0, syncedCalls });
});

apiRouter.post('/organization/employees/import', requireAuth, requireRole('System Administrator'), (req, res) => {
  const schema = z.object({
    rowsText: z.string().min(1).max(200000),
    siteId: z.number().int().positive(),
    pbxId: z.number().int().positive().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid CSV/TSV import payload.' });
    return;
  }
  const { rowsText, siteId, pbxId } = parsed.data;

  const firstLine = rowsText.split(/\r?\n|\r/).find(line => line.trim()) ?? '';
  const delimiter = firstLine.replace(/"(?:[^"]|"")*"/g, '').includes('\t') ? '\t' : ',';
  let rows: ReturnType<typeof parseDelimitedRows>;
  try {
    rows = parseDelimitedRows(rowsText, delimiter);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to read the employee rows.' });
    return;
  }
  const fields = ['employeecode', 'fullname', 'email', 'department', 'extension'];
  const headings = rows[0]?.values.map(value => value.toLowerCase().replace(/[ _-]/g, '')) ?? [];
  const header = headings.includes('employeecode') || headings.includes('fullname') ? rows.shift() : undefined;
  if (header && (!headings.includes('employeecode') || !headings.includes('fullname') ||
      headings.some(key => !fields.includes(key)) || new Set(headings).size !== headings.length)) {
    res.status(400).json({ error: 'Check the column names. Use employeeCode, fullName, email, department and extension once each. Only the first two are required.' });
    return;
  }
  if (!rows.length) {
    res.status(400).json({ error: 'Include at least one employee row.' });
    return;
  }

  // Avoid a full employee table scan for each pasted row. Keep SQLite's
  // case folding consistent with the single-employee duplicate check.
  const foldCode = db.prepare('SELECT LOWER(?)').pluck();
  const findDepartments = db.prepare('SELECT id FROM departments WHERE site_id = ? AND LOWER(TRIM(name)) = LOWER(?) LIMIT 2');
  const assigned = db.prepare(`SELECT 1 FROM extensions ext JOIN extension_assignments ea ON ext.id = ea.extension_id
    WHERE ext.pbx_id = ? AND TRIM(ext.extension_number) = ? AND (ea.effective_to IS NULL OR ea.effective_to >= ?)`);
  const importDay = assignmentDay();
  const errors: string[] = [];
  const rejected: string[] = [];
  const columnOrder = fields.map((key, index) => header ? headings.indexOf(key) : index);

  const txResult = db.transaction(() => {
    if (!db.prepare('SELECT id FROM sites WHERE id = ?').get(siteId)) {
      return { status: 404 as const, error: 'Target site not found.' };
    }
    if (pbxId) {
      const pbx = db.prepare('SELECT site_id FROM pbx_systems WHERE id = ?').get(pbxId) as { site_id: number } | undefined;
      if (!pbx) {
        return { status: 404 as const, error: 'Target PBX controller not found.' };
      }
      if (pbx.site_id !== siteId) {
        return { status: 400 as const, error: 'Target PBX controller belongs to a different site.' };
      }
    }
    const knownCodes = new Set(db.prepare('SELECT LOWER(TRIM(employee_code)) FROM employees').pluck().all());
    for (const { values, raw, line } of rows) {
      const skip = (reason: string) => {
        if (errors.length < 20) errors.push(`Line ${line}: ${reason}`);
        rejected.push(raw);
      };
      if (values.length > (header ? headings.length : fields.length)) {
        skip('Too many columns. Put names containing commas in double quotes.');
        continue;
      }
      const [employeeCode, fullName, email, department, extension] = columnOrder.map(index => values[index] ?? '');
      const employee = employeeSchema.safeParse({
        employeeCode, fullName, email, siteId, pbxId, departmentId: null, extensionNumber: extension || undefined,
      });
      if (!employee.success) {
        const issue = employee.error.issues[0];
        skip(`Check ${String(issue.path[0])}. ${issue.message}`);
        continue;
      }
      const code = foldCode.get(employeeCode);
      if (knownCodes.has(code)) {
        skip(`Duplicate employee code "${employeeCode}".`);
        continue;
      }
      if (extension && !pbxId) {
        skip('Select a controller to assign the extension.');
        continue;
      }
      if (extension && pbxId && assigned.get(pbxId, extension, importDay)) {
        skip(`Extension ${extension} is already assigned. Use Extensions & History to change the holder.`);
        continue;
      }
      if (department) {
        if (department.length < 2 || department.length > 80) {
          skip('Department names must contain 2 to 80 characters.');
          continue;
        }
        const matches = findDepartments.all(siteId, department) as Array<{ id: number }>;
        if (matches.length > 1) {
          skip(`Multiple departments named "${department}" at this site. Select the department manually.`);
          continue;
        }
        employee.data.departmentId = matches[0]?.id ?? Number(db
          .prepare("INSERT INTO departments (site_id, name, division) VALUES (?, ?, 'Operations')")
          .run(siteId, department).lastInsertRowid);
      }
      insertEmployee(employee.data);
      knownCodes.add(code);
    }
    const skipped = rejected.length;
    const imported = rows.length - skipped;
    logAudit(req.user!.username, 'IMPORT_EMPLOYEES', 'employees', null, `Bulk imported ${imported} employee(s), skipped ${skipped}`);
    return { status: 201 as const, imported };
  }).immediate();
  if ('error' in txResult) {
    res.status(txResult.status).json({ error: txResult.error });
    return;
  }
  const skipped = rejected.length;
  const retryText = skipped && header ? [header.raw, ...rejected].join('\n') : rejected.join('\n');
  res.status(201).json({ imported: txResult.imported, skipped, errors, retryText });
});

// Reports & Exports

const reportSettingsSchema = z.object({
  ...scheduleFilters.shape,
  startDate: z.string().refine(isValidIsoDate).optional(),
  endDate: z.string().refine(isValidIsoDate).optional(),
  departmentId: z.union([z.number().int().positive(), z.literal('unassigned')]).optional(),
}).refine((settings) => !settings.startDate || !settings.endDate || settings.startDate <= settings.endDate,
  { message: 'Start date must be on or before end date.' })
  .refine((settings) => !(typeof settings.departmentId === 'number' && settings.departmentUnassigned));

function scopeReportSettings(settings: z.infer<typeof reportSettingsSchema>, req: Request): ReportFilterInput {
  const { departmentId, departmentUnassigned, ...filters } = settings;
  const scope = getDepartmentScope(req.user);
  return {
    ...filters,
    departmentId: scope.scoped ? scope.departmentId ?? -1 : typeof departmentId === 'number' ? departmentId : undefined,
    departmentUnassigned: !scope.scoped && (departmentId === 'unassigned' || Boolean(departmentUnassigned)),
  };
}

apiRouter.post('/reports/compare', requireAuth, (req, res) => {
  const parsed = z.object({
    reportType: z.string().default('detailed_calls'),
    filters: reportSettingsSchema,
    metric: z.enum(['calls', 'carrierCost', 'internalCharges', 'unanswered']).optional(),
    period: z.enum(['current', 'previous']).default('current'),
    page: z.number().int().min(1).max(1_000_000).default(1),
  }).safeParse(req.body);
  if (!parsed.success || !REPORT_ID_SET.has(parsed.data.reportType) ||
      !parsed.data.filters.startDate || !parsed.data.filters.endDate) {
    res.status(400).json({ error: 'Select a start and end date to compare periods.' });
    return;
  }
  const data = parsed.data;
  const filters = scopeReportSettings(data.filters, req);
  const dates = { startDate: data.filters.startDate!, endDate: data.filters.endDate! };
  if (!data.metric) {
    res.json(compareReportPeriods(data.reportType, { ...filters, ...dates }));
    return;
  }
  // Paging through contributing calls only needs the chosen date window.
  const range = comparisonRanges(dates)[data.period];
  res.json(queryReportDrilldownCalls({
    reportType: data.reportType, page: data.page,
    filters: { ...filters, startDate: range.startDate, endDate: range.endDate, comparisonMetric: data.metric },
  }));
});

const savedReportSettings = reportSettingsSchema.strict();

apiRouter.get('/reports/saved', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT id, name, report_type, filters_json FROM saved_reports WHERE owner_id = ? ORDER BY name, id')
    .all(req.user!.id) as Array<{ id: number; name: string; report_type: string; filters_json: string }>;
  res.json({ reports: rows.map(({ id, name, report_type, filters_json }) => {
    const report = { id, name, reportType: report_type };
    try {
      const parsed = savedReportSettings.safeParse(JSON.parse(filters_json));
      if (parsed.success && REPORT_ID_SET.has(report_type)) {
        const { departmentUnassigned, ...filters } = parsed.data;
        if (departmentUnassigned) filters.departmentId = 'unassigned';
        return { ...report, filters };
      }
    } catch {
      // Keep the entry removable, but never offer it as an unrestricted template.
    }
    return { ...report, filters: {}, unavailable: true };
  }) });
});

apiRouter.post('/reports/saved', requireAuth, (req, res) => {
  const parsed = z.object({
    name: z.string().trim().min(1).max(100), reportType: z.string(), filters: savedReportSettings,
  }).safeParse(req.body);
  if (!parsed.success || !REPORT_ID_SET.has(parsed.data.reportType)) {
    res.status(400).json({ error: 'Invalid saved report settings.' });
    return;
  }
  const { name, reportType, filters } = parsed.data;
  if (filters.columns) resolveReportLayout(reportType, scopeReportSettings(filters, req));
  const inserted = db.prepare('INSERT OR IGNORE INTO saved_reports (owner_id, name, report_type, filters_json) VALUES (?, ?, ?, ?)')
    .run(req.user!.id, name, reportType, JSON.stringify(filters));
  if (!inserted.changes) {
    res.status(409).json({ error: 'You already have a saved report with this name.' });
    return;
  }
  res.status(201).json({ id: Number(inserted.lastInsertRowid) });
});

apiRouter.delete('/reports/saved/:id', requireAuth, (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid saved report ID.' });
    return;
  }
  const result = db.prepare('DELETE FROM saved_reports WHERE id = ? AND owner_id = ?').run(id, req.user!.id);
  res.status(result.changes ? 200 : 404).json(result.changes ? { ok: true } : { error: 'Saved report not found.' });
});

// The unassigned filter takes precedence in SQL. Older jobs may also
// carry a department ID, which alone cannot prove the file is scoped.
function isDepartmentReport(filtersJson: string, departmentId: number | null): boolean {
  if (!departmentId) return false;
  try {
    const filters = JSON.parse(filtersJson);
    return filters?.departmentId === departmentId && !filters.departmentUnassigned;
  } catch {
    return false;
  }
}

// Database snapshots contain job metadata, but the files live separately.
// Check only authorized rows, and recheck at download time.
async function reportFilePath(name: string | null): Promise<string | null> {
  if (!name || name !== path.basename(name) || name.includes('\\') || name.startsWith('.')) return null;
  const file = path.resolve(REPORTS_DIR, name);
  if (path.dirname(file) !== REPORTS_DIR) return null;
  try {
    return (await fs.promises.lstat(file)).isFile() ? file : null;
  } catch {
    return null;
  }
}

async function withReportAvailability<T extends { file_name: string | null }>(rows: T[]) {
  return Promise.all(rows.map(async row => ({
    ...row, file_available: Boolean(await reportFilePath(row.file_name)),
  })));
}

const accessDepartmentSql = `SELECT d.id, d.name, d.division, d.site_id, s.name AS site_name
  FROM departments d LEFT JOIN sites s ON s.id = d.site_id`;

apiRouter.get('/reports/catalog', requireAuth, asyncHandler(async (req, res) => {
  const deptScope = getDepartmentScope(req.user);
  // Limit the visible archive after applying the same scope as downloads.
  const jobs = [];
  if (!deptScope.scoped || deptScope.departmentId) {
    // The index narrows candidates only. Apply the download authorization check
    // before counting results, including for ambiguous legacy filters.
    const recent = (deptScope.scoped
      ? db.prepare(`SELECT * FROM report_jobs WHERE ${REPORT_JOB_DEPARTMENT_SQL} = ? ORDER BY id DESC`).iterate(deptScope.departmentId)
      : db.prepare('SELECT * FROM report_jobs ORDER BY id DESC LIMIT 30').iterate()
    ) as Iterable<{ filters_json: string; file_name: string | null }>;
    for (const job of recent) {
      if (deptScope.scoped && !isDepartmentReport(job.filters_json, deptScope.departmentId)) continue;
      jobs.push(job);
      if (jobs.length === 30) break;
    }
  }
  const schedules = ['Super Administrator', 'System Administrator', 'Billing Administrator'].includes(req.user!.role)
    ? listReportSchedules()
    : [];
  const sites = db.prepare('SELECT id, name, site_code FROM sites ORDER BY id ASC').all();
  const departments = deptScope.scoped
    ? deptScope.departmentId
      ? db.prepare(accessDepartmentSql + ' WHERE d.id = ?').all(deptScope.departmentId)
      : []
    : db.prepare(accessDepartmentSql + ' ORDER BY d.name, s.name, d.id').all();
  res.json({
    catalog: REPORT_CATALOG,
    groupOptions: REPORT_GROUP_OPTIONS,
    sites,
    departments,
    jobs: await withReportAvailability(jobs),
    schedules,
  });
}));

// Older clients submit blank selectors and string IDs. Normalize them once
// so previews, drill-downs and downloads all validate the same filters.
function parseReportRequest(req: Request, res: Response) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    res.status(400).json({ error: 'Expected report settings.' });
    return;
  }
  const { reportType = 'detailed_calls', ...input } = req.body;
  if (!REPORT_ID_SET.has(reportType)) {
    res.status(400).json({ error: 'Unknown report template.' });
    return;
  }
  for (const key of ['startDate', 'endDate', 'siteId', 'departmentId', 'direction', 'destinationType', 'trunkKey', 'groupBy']) {
    if (input[key] === '' || input[key] === null) delete input[key];
  }
  for (const key of ['siteId', 'departmentId']) {
    if (typeof input[key] === 'string') input[key] = parsePositiveInt(input[key]) ?? input[key];
  }
  const parsed = reportSettingsSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    res.status(400).json({ error: issue.path.length ? `Invalid ${String(issue.path[0])} filter.` : issue.message });
    return;
  }
  return { reportType, filters: scopeReportSettings(parsed.data, req) };
}

apiRouter.post('/reports/preview', requireAuth, (req, res) => {
  const request = parseReportRequest(req, res);
  if (request) res.json(buildReportDataset(request.reportType, request.filters));
});

apiRouter.post('/reports/drilldown', requireAuth, (req, res) => {
  const request = parseReportRequest(req, res);
  if (!request) return;
  const positiveId = z.preprocess((value) => value == null || value === '' ? undefined : parsePositiveInt(value),
    z.number().int().positive().optional());
  const drill = z.object({
    page: positiveId, limit: positiveId, pbxId: positiveId, trunkGroupId: positiveId,
    primaryTrunkKey: scheduleFilters.shape.trunkKey,
    trunkIdentifier: z.string().trim().max(40).nullish(),
  }).safeParse(req.body);
  if (!drill.success) {
    res.status(400).json({ error: 'Invalid drill-down pagination or trunk filter.' });
    return;
  }
  const { page, limit, pbxId, trunkGroupId, trunkIdentifier, primaryTrunkKey } = drill.data;
  res.json(queryReportDrilldownCalls({
    reportType: request.reportType, page, limit,
    filters: { ...request.filters, pbxId, primaryTrunkKey, trunkGroupId, trunkIdentifier: trunkIdentifier || undefined },
  }));
});

apiRouter.post('/reports/generate', requireAuth, asyncHandler(async (req, res) => {
  const format = z.enum(['csv', 'xlsx', 'pdf']).safeParse(req.body?.format);
  if (!format.success || !req.body?.reportType) {
    res.status(400).json({ error: 'Choose a report template and export format.' });
    return;
  }
  const request = parseReportRequest(req, res);
  if (!request) return;
  const key = z.string().regex(/^[a-f0-9]{32}$/).optional().safeParse(req.body.requestKey);
  if (!key.success) {
    res.status(400).json({ error: 'Invalid export request key.' });
    return;
  }
  try {
    const result = await writeReportExportFile({
      ...request, format: format.data, generatedBy: req.user!.username, audit: true,
      receipt: key.data ? {
        key: snapshotRevision([req.user!.id, key.data]),
        signature: snapshotRevision([request.reportType, format.data, request.filters]),
      } : undefined,
    });
    res.json(result);
  } catch (error) {
    if (!(error instanceof ExportRequestConflict)) throw error;
    res.status(409).json({ error: error.message });
  }
}));

const manageReportSchedules = requireRole('System Administrator', 'Billing Administrator');

apiRouter.post('/reports/schedules', requireAuth, manageReportSchedules, (req, res) => {
  const parsed = z.object({
    requestKey: z.string().regex(/^[a-f0-9]{32}$/).optional(),
    name: z.string().trim().min(2).max(100),
    reportType: z.string(),
    frequency: z.string().trim().min(2).max(80),
    format: z.enum(['csv', 'xlsx', 'pdf']).default('pdf'),
    recipients: z.string().trim().max(1000),
    enabled: z.boolean().default(true),
    filters: reportSettingsSchema.strict().optional(),
    activateExecution: z.boolean().default(false),
  }).safeParse(req.body);
  if (!parsed.success || !REPORT_ID_SET.has(parsed.data.reportType) || !reportRecipients(parsed.data.recipients)) {
    res.status(400).json({ error: 'Choose a report, cadence, and valid recipient email addresses.' });
    return;
  }
  const d = parsed.data;
  const cadence = normalizeReportCadence(d.frequency);
  if (d.activateExecution && !cadence) {
    res.status(400).json({ error: 'Choose a daily, weekly, or monthly cadence.' });
    return;
  }
  const { startDate, endDate, ...filters } = scopeReportSettings(d.filters ?? {}, req);
  const checked = scheduleFilters.safeParse(filters);
  if (!checked.success) {
    res.status(400).json({ error: 'Invalid scheduled report filters.' });
    return;
  }
  if (filters.columns) resolveReportLayout(d.reportType, filters);
  const frequency = d.activateExecution ? cadence! : d.frequency;
  const creationKey = d.requestKey ? snapshotRevision([req.user!.id, d.requestKey]) : null;
  const signature = creationKey ? snapshotRevision([d.name, d.reportType, frequency, d.format,
    d.recipients, d.enabled, d.activateExecution, filters]) : null;
  const result = db.transaction(() => {
    if (creationKey) {
      const previous = db.prepare('SELECT schedule_id, creation_signature FROM report_schedule_settings WHERE creation_key=?')
        .get(creationKey) as { schedule_id: number; creation_signature: string } | undefined;
      if (previous) {
        return previous.creation_signature === signature
          ? { status: 200, body: { id: previous.schedule_id, replayed: true } }
          : { status: 409, body: { error: 'This request already created a different schedule. Review the schedule list.' } };
      }
    }
    const scopeError = scheduleScopeErrors([checked.data]).get(0);
    if (scopeError) return { status: 409, body: { error: scopeError } };
    const inserted = db.prepare(
      'INSERT INTO report_schedules (name, report_type, frequency, format, recipients, enabled) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(d.name, d.reportType, frequency, d.format, d.recipients, Number(d.enabled));
    const id = Number(inserted.lastInsertRowid);
    db.prepare(`INSERT INTO report_schedule_settings
      (schedule_id, filters_json, configured, creation_key, creation_signature) VALUES (?, ?, ?, ?, ?)`)
      .run(id, JSON.stringify(filters), Number(d.activateExecution), creationKey, signature);
    logAudit(req.user!.username, 'CREATE_REPORT_SCHEDULE', 'report_schedules', id, `Created ${d.frequency} schedule "${d.name}"`);
    return { status: 201, body: { id } };
  }).immediate();
  res.status(result.status).json(result.body);
});

apiRouter.put('/reports/schedules/:id', requireAuth, manageReportSchedules, (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid report schedule ID.' });
    return;
  }
  const existing = getReportSchedule(id);
  if (!existing) {
    res.status(404).json({ error: 'Report schedule not found.' });
    return;
  }
  const parsed = z.object({
    expectedRecipients: z.string().optional(),
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    enabled: z.boolean().optional(),
    frequency: z.string().trim().min(2).max(80).optional(),
    recipients: z.string().trim().max(1000).optional(),
    activateExecution: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid scheduled report update.' });
    return;
  }
  const d = parsed.data;
  const frequency = d.frequency ?? existing.frequency;
  const recipients = d.recipients ?? existing.recipients;
  if ((d.activateExecution || d.recipients !== undefined) && !reportRecipients(recipients)) {
    res.status(400).json({ error: 'Enter valid report recipient addresses.' });
    return;
  }
  const cadence = normalizeReportCadence(frequency);
  if ((d.activateExecution || d.frequency !== undefined) && !cadence &&
      (d.activateExecution || db.prepare('SELECT 1 FROM report_schedule_settings WHERE schedule_id = ? AND configured = 1').get(id))) {
    res.status(400).json({ error: 'Choose a supported cadence before activating this schedule.' });
    return;
  }
  const enabled = d.enabled ?? Boolean(existing.enabled);
  if (d.expectedRecipients !== undefined && d.expectedRecipients !== existing.recipients) {
    res.status(409).json({ error: RECIPIENT_CONFLICT });
    return;
  }
  const revision = scheduleRevision(existing);
  if (d.expectedRevision && d.expectedRevision !== revision) {
    res.status(409).json({ error: SCHEDULE_CONFLICT });
    return;
  }
  const changingRecipients = recipients !== existing.recipients;
  const conflict = db.transaction(() => {
    const current = getReportSchedule(id);
    if (!current || scheduleRevision(current) !== revision) return SCHEDULE_CONFLICT;
    if (d.activateExecution || (enabled && !current.enabled)) {
      const issue = scheduleActivationError(current);
      if (issue) return issue;
    }
    if (changingRecipients && db.prepare('SELECT 1 FROM report_schedule_runs WHERE schedule_id = ? AND finished_at IS NULL').get(id)) {
      return 'Wait for the current run to finish before changing recipients.';
    }
    if (changingRecipients) {
      // Retire only unsent copies for removed addresses. Re-adding an address
      // must not resurrect attachments from earlier reporting periods.
      db.prepare(`UPDATE notification_deliveries SET status='failed', retired_at=datetime('now'),
          last_error='Recipient removed from report schedule.', updated_at=datetime('now')
        WHERE event_type='report' AND channel IN ('smtp','sendmail') AND status!='sent' AND retired_at IS NULL
          AND source_id IN (SELECT 'schedule-run:' || id FROM report_schedule_runs WHERE schedule_id=?)
          AND LOWER(TRIM(target)) NOT IN (SELECT value FROM json_each(?))`)
        .run(id, JSON.stringify(reportRecipients(recipients)));
    }
    db.prepare('UPDATE report_schedules SET enabled = ?, frequency = ?, recipients = ? WHERE id = ?')
      .run(Number(enabled), d.activateExecution ? cadence : frequency, recipients, id);
    if (d.activateExecution) db.prepare(
      `INSERT INTO report_schedule_settings (schedule_id, filters_json) VALUES (?, '{}')
       ON CONFLICT(schedule_id) DO UPDATE SET configured = 1, activated_at = datetime('now')
       WHERE configured = 0`
    ).run(id);
    if (enabled && (!existing.enabled || frequency !== existing.frequency)) {
      db.prepare("UPDATE report_schedule_settings SET activated_at = datetime('now') WHERE schedule_id = ?").run(id);
    }
    logAudit(req.user!.username, 'UPDATE_REPORT_SCHEDULE', 'report_schedules', id, `Updated schedule "${existing.name}"`);
    return null;
  }).immediate();
  if (conflict) {
    res.status(409).json({ error: conflict });
    return;
  }
  res.json({ ok: true, enabled });
});

apiRouter.get('/reports/schedules/:id/runs', requireAuth, manageReportSchedules, asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid report schedule ID.' });
    return;
  }
  if (!getReportSchedule(id)) {
    res.status(404).json({ error: 'Report schedule not found.' });
    return;
  }
  const rows = db.prepare(`SELECT runs.*, jobs.file_name FROM report_schedule_runs runs
    LEFT JOIN report_jobs jobs ON jobs.id = runs.job_id
    WHERE runs.schedule_id = ? ORDER BY runs.id DESC LIMIT 100`)
    .all(id) as Array<{
      id: number; status: string; error: string | null; finished_at: string | null;
      delivery_json: string; file_name: string | null;
    }>;
  const runs = withScheduleDeliveries(rows);
  res.json({ runs: await withReportAvailability(runs) });
}));

apiRouter.post('/reports/schedules/:id/run', requireAuth, manageReportSchedules, asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid report schedule ID.' });
    return;
  }
  const input = z.object({
    requestKey: z.string().regex(/^[a-f0-9]{32}$/).optional(),
    expectedRecipients: z.string().optional(),
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).safeParse(req.body ?? {});
  if (!input.success) {
    res.status(400).json({ error: 'Invalid schedule run request.' });
    return;
  }
  const { requestKey, ...review } = input.data;
  // Reuse the scheduler's unique (schedule_id, run_key) claim. A lost HTTP
  // response must not submit the same message to the transport twice.
  const manualKey = requestKey ? 'manual:' + snapshotRevision([req.user!.id, requestKey]) : undefined;
  const runId = await runReportSchedule(id, true, new Date(), { ...review, manualKey, requestedBy: req.user!.username });
  if (!runId) {
    if (manualKey) {
      const previous = scheduleRunReceipt(id, manualKey);
      if (previous) {
        res.status(previous.finished ? 200 : 202).json(previous.receipt);
        return;
      }
    }
    if (!getReportSchedule(id)) {
      res.status(404).json({ error: 'Report schedule not found.' });
      return;
    }
    if (db.prepare('SELECT 1 FROM report_schedule_runs WHERE schedule_id = ? AND finished_at IS NULL').get(id)) {
      res.status(409).json({ error: 'A run for this schedule is already in progress.' });
      return;
    }
    res.status(400).json({ error: 'Activate the schedule before executing it.' });
    return;
  }
  // The scheduler waits for export and initial delivery attempts before returning.
  const outcome = db.prepare('SELECT status, error FROM report_schedule_runs WHERE id = ?').get(runId) as
    { status: string; error: string | null };
  res.status(201).json({ runId, ...outcome });
}));

apiRouter.get('/reports/:id/download', requireAuth, asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid report job ID' });
    return;
  }
  const job = db.prepare('SELECT file_name, filters_json FROM report_jobs WHERE id = ?').get(id) as
    | { file_name: string; filters_json: string }
    | undefined;
  if (!job?.file_name) {
    res.status(404).json({ error: 'Report artifact not found' });
    return;
  }
  const deptScope = getDepartmentScope(req.user);
  if (deptScope.scoped && !isDepartmentReport(job.filters_json, deptScope.departmentId)) {
    res.status(403).json({ error: 'Insufficient permissions for this report artifact.' });
    return;
  }
  const safePath = await reportFilePath(job.file_name);
  if (!safePath) {
    res.status(404).json({ error: 'Report file missing' });
    return;
  }
  res.download(safePath, job.file_name);
}));

// Alerts
apiRouter.get('/alerts/count', requireAuth, (req, res) => {
  const rawSiteId = req.query.siteId;
  const siteId = rawSiteId === undefined ? null : parsePositiveInt(rawSiteId);
  if (rawSiteId !== undefined && !siteId) {
    res.status(400).json({ error: 'Invalid siteId query parameter' });
    return;
  }
  res.json({ openAlerts: countOpenAlerts(siteId, getDepartmentScope(req.user)) });
});

function readAlertRuleStats(siteId: number | null, deptScope: ReturnType<typeof getDepartmentScope>) {
  const scopeConds: string[] = [];
  const scopeParams: unknown[] = [];
  if (deptScope.scoped) {
    if (deptScope.departmentId) {
      scopeConds.push('lc.department_id = ?');
      scopeParams.push(deptScope.departmentId);
    } else {
      scopeConds.push('1 = 0');
    }
  }
  if (siteId) {
    scopeConds.push('lc.site_id = ?');
    scopeParams.push(siteId);
  }
  const scopeWhere = scopeConds.length > 0 ? scopeConds.join(' AND ') : '1 = 1';

  const rawRules = db.prepare('SELECT * FROM alert_rules ORDER BY id ASC').all() as Array<{
    id: number;
    name: string;
    rule_type: string;
    threshold_value: number;
    severity: string;
    enabled: number;
    description: string;
  }>;

  const deptSpendConditions: string[] = [];
  const deptSpendJoinConds: string[] = ['lc.department_id = d.id'];
  const deptSpendParams: unknown[] = [];
  if (siteId) {
    deptSpendJoinConds.push('lc.site_id = ?');
    deptSpendParams.push(siteId);
  }
  if (deptScope.scoped) {
    if (deptScope.departmentId) {
      deptSpendConditions.push('d.id = ?');
      deptSpendParams.push(deptScope.departmentId);
    } else {
      deptSpendConditions.push('1 = 0');
    }
  }
  if (siteId) {
    // Keep zero-spend local departments and historical calls from teams that moved.
    // The join already limits every matched call to the requested site.
    deptSpendConditions.push('(d.site_id = ? OR lc.id IS NOT NULL)');
    deptSpendParams.push(siteId);
  }
  const deptSpendWhere = deptSpendConditions.length > 0 ? `WHERE ${deptSpendConditions.join(' AND ')}` : '';
  const departmentSpend = db
    .prepare(
      `SELECT d.id as departmentId,
              d.name as departmentName,
              d.division,
              COUNT(lc.id) as callCount,
              COALESCE(SUM(lc.base_cost_centavos), 0) as baseCostCentavos,
              COALESCE(SUM(lc.subscriber_charge_centavos), 0) as subscriberChargeCentavos
       FROM departments d
       LEFT JOIN logical_calls lc ON ${deptSpendJoinConds.join(' AND ')}
       ${deptSpendWhere}
       GROUP BY d.id
       ORDER BY subscriberChargeCentavos DESC, d.name ASC`
    )
    .all(...deptSpendParams) as Array<{
    departmentId: number;
    departmentName: string;
    division: string;
    callCount: number;
    baseCostCentavos: number;
    subscriberChargeCentavos: number;
  }>;

  const countsQuery = callRuleCountsSql(rawRules, scopeWhere);
  const counts = countsQuery
    ? db.prepare(countsQuery.sql).get(...countsQuery.thresholds, ...scopeParams) as Record<string, number>
    : {};
  const rules = rawRules.map((rule, index) => {
    let matchingCount = counts[`rule_${index}`] ?? 0;
    let sampleTarget: string | null = null;
    if (rule.rule_type === 'repeated_destination') {
      const minRep = Math.max(2, rule.threshold_value);
      const repeated = db.prepare(`SELECT COUNT(*) AS count, MIN(target) AS sample
        FROM (${repeatedDestinationsSql(scopeWhere)})`).get(...scopeParams, minRep) as { count: number; sample: string | null };
      matchingCount = repeated.count;
      sampleTarget = repeated.sample;
    } else if (rule.rule_type === 'dept_spend_limit') {
      matchingCount = departmentSpend.filter((d) => d.subscriberChargeCentavos >= rule.threshold_value).length;
    }
    return { ...rule, matchingCount, sampleTarget };
  });

  return { rules, departmentSpend };
}

const reviewedRevision = z.string().regex(/^[a-f0-9]{64}$/).optional();
const alertFeedChanged = 'Alerts changed since you reviewed them. Refresh the feed and review the open alerts again.';

function readAlertSnapshot(siteId: number | null, deptScope: ReturnType<typeof getDepartmentScope>, limitId: number | null) {
  const { conditions, params } = getAlertEventScope(siteId, deptScope);
  if (limitId) {
    conditions.push('ae.id <= ?');
    params.push(limitId);
  }
  const where = `WHERE ${conditions.join(' AND ') || '1=1'}`;
  // Below the upper ID, global events can only be acknowledged or removed.
  // In filtered feeds, calls can also move in or out without changing counts.
  // Include ordered IDs and their state there to catch equal-size swaps.
  // Order the input by the primary key so SQLite can stream the IDs
  // without building a second temporary index for the aggregate.
  const filtered = siteId !== null || deptScope.scoped;
  const membership = filtered ? 'group_concat(CASE WHEN acknowledged = 0 THEN id ELSE -id END)' : 'NULL';
  const { count, open, throughId, members } = db.prepare(`
    SELECT COUNT(*) AS count, COUNT(*) FILTER (WHERE acknowledged = 0) AS open,
           MAX(id) AS throughId, ${membership} AS members
    FROM (SELECT ae.id, ae.acknowledged ${alertEventSource(siteId, deptScope.scoped)}
          ${where} ${filtered ? 'ORDER BY ae.id' : ''})
  `).get(...params) as { count: number; open: number; throughId: number | null; members: string | null };
  const revision = snapshotRevision([siteId, deptScope, throughId, count, open, members]);
  return { count, open, throughId, revision, where, params };
}

apiRouter.get('/alerts', requireAuth, (req, res) => {
  const { siteId: rawSiteId, status = 'all', includeRules = '1', includeEvents = '1' } = req.query;
  const siteId = !rawSiteId || rawSiteId === 'all' ? null : parsePositiveInt(rawSiteId);
  const requestedPage = req.query.page === undefined ? 1 : parsePositiveInt(req.query.page);
  const limitId = parsePositiveInt(req.query.throughId);
  const expected = reviewedRevision.safeParse(req.query.expectedRevision);
  if ((rawSiteId && rawSiteId !== 'all' && !siteId) || !requestedPage ||
      (includeRules !== '0' && includeRules !== '1') || (includeEvents !== '0' && includeEvents !== '1') ||
      !expected.success || (req.query.throughId !== undefined && !limitId) ||
      (!!limitId !== !!expected.data) || (limitId && includeEvents === '0') ||
      (status !== 'open' && status !== 'ack' && status !== 'all')) {
    res.status(400).json({ error: 'Invalid alert site, status, page, revision or display option.' });
    return;
  }

  const deptScope = getDepartmentScope(req.user);
  const result = db.transaction(() => {
    const stats = includeRules === '1'
      ? readAlertRuleStats(siteId, deptScope) : { rules: [], departmentSpend: undefined };
    if (includeEvents === '0') return { ...stats, events: [], openAlerts: countOpenAlerts(siteId, deptScope) };
    const { count, open, throughId, revision, where, params: eventParams } = readAlertSnapshot(siteId, deptScope, limitId);
    if (expected.data && expected.data !== revision) return null;
    const newOpen = limitId ? countOpenAlerts(siteId, deptScope, limitId) : 0;
    const total = status === 'open' ? open : status === 'ack' ? count - open : count;
    const pages = Math.max(1, Math.ceil(total / 100));
    const page = Math.min(requestedPage, pages);
    const filter = status === 'all' ? '' : ' AND ae.acknowledged = ?';
    // Stored aggregate messages describe the entire PBX or the department at
    // ingestion. A call can move departments later. Keep the event and drill-down
    // without returning those totals (including for retired or unknown rules).
    const eventFields = deptScope.scoped ? `ae.id, ae.alert_rule_id, ae.pbx_id, ae.logical_call_id,
      ae.severity, ae.title, ae.acknowledged, ae.acknowledged_by, ae.acknowledged_at, ae.created_at,
      CASE
        WHEN ae.alert_rule_id IN (SELECT id FROM alert_rules WHERE rule_type IN
          ('long_duration_sec','high_cost_centavos','idd_call','after_hours','unrated_call')) THEN ae.details
        ELSE 'Review call #' || ae.logical_call_id || ' for details within your department.'
      END AS details` : 'ae.*';
    const events = db.prepare(`SELECT ${eventFields}, p.name AS pbx_name
      ${alertEventSource(siteId, deptScope.scoped, true)} ${where}${filter}
      ORDER BY ae.acknowledged ASC, ae.id DESC LIMIT 100 OFFSET ?`)
      .all(...eventParams, ...(filter ? [status === 'ack' ? 1 : 0] : []), (page - 1) * 100);

    return { ...stats, events, pagination: { total, open, newOpen, page, pages, throughId, revision } };
  })();
  if (!result) {
    res.status(409).json({ error: alertFeedChanged });
    return;
  }
  res.json(result);
});

apiRouter.put(
  '/alerts/rules/:id',
  requireAuth,
  requireRole('System Administrator', 'Billing Administrator'),
  (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid alert rule ID' });
      return;
    }
    const existing = db.prepare('SELECT * FROM alert_rules WHERE id = ?').get(id) as
      | { id: number; name: string; rule_type: string; threshold_value: number; enabled: number }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Alert rule not found' });
      return;
    }
    const schema = z.object({
      expectedEnabled: z.boolean().optional(),
      expectedThresholdValue: z.number().int().optional(),
      enabled: z.boolean().optional(),
      thresholdValue: z.number().int().min(existing.rule_type === 'repeated_destination' ? 2 : 1).max(100000000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || (parsed.data.enabled === undefined && parsed.data.thresholdValue === undefined)) {
      res.status(400).json({ error: 'Choose an alert rule setting to update.' });
      return;
    }
    const changes = parsed.data;
    const nextEnabled = changes.enabled === undefined ? existing.enabled : Number(changes.enabled);
    const nextThreshold = changes.thresholdValue ?? existing.threshold_value;
    const saved = db.transaction(() => {
      const result = db.prepare(`UPDATE alert_rules SET enabled = ?, threshold_value = ?
        WHERE id = ? AND enabled = ? AND threshold_value = ?`).run(
        nextEnabled, nextThreshold, id, Number(changes.expectedEnabled ?? existing.enabled),
        changes.expectedThresholdValue ?? existing.threshold_value
      );
      if (!result.changes) return false;
      logAudit(req.user!.username, 'UPDATE_ALERT_RULE', 'alert_rules', id,
        `${existing.name}: enabled=${Boolean(nextEnabled)}, threshold=${nextThreshold}`);
      return true;
    }).immediate();
    if (!saved) {
      res.status(409).json({ error: 'This rule changed. Review the latest settings before saving.' });
      return;
    }
    res.json({ ok: true, enabled: Boolean(nextEnabled), thresholdValue: nextThreshold });
  }
);

apiRouter.post(
  '/alerts/acknowledge-all',
  requireAuth,
  requireRole('System Administrator', 'Billing Administrator', 'Department Manager', 'Supervisor'),
  (req, res) => {
    const rawSiteId = req.body?.siteId;
    const siteId = rawSiteId !== undefined && rawSiteId !== null && rawSiteId !== '' && rawSiteId !== 'all'
      ? parsePositiveInt(rawSiteId)
      : null;
    if (rawSiteId !== undefined && rawSiteId !== null && rawSiteId !== '' && rawSiteId !== 'all' && !siteId) {
      res.status(400).json({ error: 'Invalid siteId filter.' });
      return;
    }

    const throughId = parsePositiveInt(req.body?.throughId);
    const expected = reviewedRevision.safeParse(req.body?.expectedRevision);
    if (!expected.success || (expected.data && !throughId)) {
      res.status(400).json({ error: 'Invalid alert selection. Refresh the feed and try again.' });
      return;
    }
    if (req.body?.throughId !== undefined && req.body?.throughId !== null && !throughId) {
      res.status(400).json({ error: 'Invalid last alert ID.' });
      return;
    }
    const deptScope = getDepartmentScope(req.user);
    if (deptScope.scoped && !deptScope.departmentId) {
      res.json({ ok: true, updated: 0 });
      return;
    }

    const { conditions, params } = getAlertEventScope(siteId, deptScope);
    if (throughId) {
      conditions.push('ae.id <= ?');
      params.push(throughId);
    }
    const updated = db.transaction(() => {
      if (expected.data && readAlertSnapshot(siteId, deptScope, throughId).revision !== expected.data) return null;
      const info = db.prepare(`
        UPDATE alert_events SET acknowledged = 1, acknowledged_by = ?, acknowledged_at = datetime('now')
        WHERE id IN (
          SELECT ae.id ${alertEventSource(siteId, deptScope.scoped)}
          WHERE ${['ae.acknowledged = 0', ...conditions].join(' AND ')}
        )`).run(req.user!.username, ...params);

      if (info.changes) logAudit(req.user!.username, 'ACK_ALL_ALERTS', 'alert_events', null, `Acknowledged ${info.changes} alert(s)`);
      return info.changes;
    }).immediate();
    if (updated === null) {
      res.status(409).json({ error: alertFeedChanged });
      return;
    }
    res.json({ ok: true, updated });
  }
);

apiRouter.post(
  '/alerts/:id/acknowledge',
  requireAuth,
  requireRole('System Administrator', 'Billing Administrator', 'Department Manager', 'Supervisor'),
  (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid alert ID' });
      return;
    }
    const siteId = parsePositiveInt(req.body?.siteId);
    if (req.body?.siteId !== undefined && !siteId) {
      res.status(400).json({ error: 'Invalid siteId filter.' });
      return;
    }
    const deptScope = getDepartmentScope(req.user);
    const outcome = db.transaction(() => {
      const row = db.prepare(`SELECT lc.department_id, COALESCE(lc.site_id, p.site_id) AS site_id
        ${alertEventSource(siteId, true, true)} WHERE ae.id = ?`)
        .get(id) as { department_id: number | null; site_id: number | null } | undefined;
      if (!row) return { status: 404, error: 'Alert event not found' };
      if (deptScope.scoped && (!deptScope.departmentId || row.department_id !== deptScope.departmentId)) {
        return { status: 403, error: 'Insufficient permissions for this alert event.' };
      }
      if (siteId && row.site_id !== siteId) return { status: 409, error: alertFeedChanged };
      const result = db.prepare(`UPDATE alert_events SET acknowledged = 1, acknowledged_by = ?, acknowledged_at = datetime('now')
        WHERE id = ? AND acknowledged = 0`).run(req.user!.username, id);
      if (result.changes) logAudit(req.user!.username, 'ACK_ALERT', 'alert_events', id, 'Alert acknowledged');
      return { updated: result.changes };
    }).immediate();
    if (outcome.status !== undefined) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.json({ ok: true, updated: outcome.updated });
  }
);

// Administration, Users, Backups & Native Linux Deployment Console
function checkAccessDepartment(id: number, expected?: string) {
  const department = db.prepare(accessDepartmentSql + ' WHERE d.id = ?').get(id);
  if (!department) return { status: 404, error: 'Selected department not found.' };
  if (expected !== undefined && expected !== snapshotRevision(department)) {
    return { status: 409, error: 'Selected department changed. Review its site and name before continuing.' };
  }
}

apiRouter.get('/admin/overview', requireAuth, requireRole('System Administrator', 'Auditor'), (req, res) => {
  const { includeAudit = '1' } = req.query;
  if (includeAudit !== '1' && includeAudit !== '0') {
    res.status(400).json({ error: 'Invalid audit history option.' });
    return;
  }
  const accounts = db.prepare(`SELECT id, username, full_name, email, role, department_id, active,
    last_login_at, password_changed_at, created_at, token_version FROM users ORDER BY id`).all() as AccountVersion[];
  const users = accounts.map(({ token_version, ...user }) => ({
    ...user,
    accessRevision: accessRevision({ ...user, token_version }),
  }));
  const departments = db.prepare<[], Record<string, unknown>>(accessDepartmentSql + ' ORDER BY d.name, s.name, d.id')
    .all().map(row => ({ ...row, revision: snapshotRevision(row) }));
  const auditLogs = includeAudit === '1' ? db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 80').all() : [];
  const retentionPolicy = getDataRetentionPolicy();
  const archives = listArchiveFiles();
  const backups = fs.existsSync(BACKUPS_DIR)
    ? fs
        .readdirSync(BACKUPS_DIR)
        .filter((f) => isAllowedBackupFileName(f))
        .map((f) => {
          const st = fs.lstatSync(path.join(BACKUPS_DIR, f), { throwIfNoEntry: false });
          return st && st.isFile()
            ? {
                fileName: f,
                sizeBytes: st.size,
                createdAt: st.mtime.toISOString(),
                contents: f.toLowerCase().endsWith('.tar.gz') ? 'Backup archive'
                  : f.toLowerCase().endsWith('.db.enc') ? 'Encrypted database snapshot'
                  : f.includes('pre-restore') ? 'Pre-restore database checkpoint' : 'Database snapshot',
                status: !st.size ? 'Empty file' : f.toLowerCase().endsWith('.tar.gz') ? 'Archive only'
                  : f.toLowerCase().endsWith('.db.enc') ? 'Encrypted (decrypt to restore)'
                  : st.size > BACKUP_LIMIT ? 'Exceeds upload limit' : 'Check on upload',
              }
            : null;
        })
        .filter(
          (
            item
          ): item is { fileName: string; sizeBytes: number; createdAt: string; contents: string; status: string } =>
            item !== null
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    : [];

  const { spoolSizeBytes } = getSpoolStorageStats();

  const pbxStats = db
    .prepare(
      `SELECT COUNT(*) as total,
              SUM(CASE WHEN collection_enabled = 1 THEN 1 ELSE 0 END) as enabled,
              SUM(CASE WHEN status = 'connected' THEN 1 ELSE 0 END) as connected
       FROM pbx_systems`
    )
    .get() as { total: number; enabled: number; connected: number };
  const parseStats = db
    .prepare(
      `SELECT COUNT(*) as rawCount,
              (SELECT COUNT(*) FROM smdr_parse_errors WHERE resolved = 0) as unresolvedErrors
       FROM raw_smdr_records`
    )
    .get() as { rawCount: number; unresolvedErrors: number };
  const schedStats = db
    .prepare(`SELECT COUNT(*) as total, SUM(CASE WHEN s.enabled = 1 AND c.configured = 1 THEN 1 ELSE 0 END) AS active
              FROM report_schedules s LEFT JOIN report_schedule_settings c ON c.schedule_id = s.id`)
    .get() as { total: number; active: number };
  const simStatus = getSimulatorStatus();
  const dbSizeBytes = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
  const uptimeSec = Math.floor(process.uptime());
  const uptimeH = Math.floor(uptimeSec / 3600);
  const uptimeM = Math.floor((uptimeSec % 3600) / 60);
  const uptimeLabel = uptimeH > 0 ? `${uptimeH} h ${uptimeM} m` : `${uptimeM} m ${uptimeSec % 60} s`;

  const services = [
    {
      unit: 'smdr-insight-collector',
      fn: 'Persistent PBX TCP connections',
      state: pbxStats.connected > 0 ? 'active' : pbxStats.enabled > 0 ? 'reconnecting' : 'standby',
      detail: `${pbxStats.connected ?? 0}/${pbxStats.enabled ?? 0} connected (${pbxStats.total ?? 0} controllers)`,
    },
    {
      unit: 'smdr-insight-worker',
      fn: 'Parsing, correlation and rating',
      state: 'active',
      detail: `${parseStats.rawCount.toLocaleString()} captured · ${parseStats.unresolvedErrors} quarantine`,
    },
    {
      unit: 'smdr-insight-api',
      fn: 'Backend API and web console',
      state: 'active',
      detail: `uptime ${uptimeLabel}`,
    },
    {
      unit: 'smdr-insight-scheduler',
      fn: 'Scheduled report execution',
      state: schedStats.active ? 'active' : 'standby',
      detail: `${schedStats.active ?? 0}/${schedStats.total ?? 0} enabled · Mail transport ${isSmtpEnabled() ? 'Direct SMTP' : process.env.SMDR_REPORT_SENDMAIL && process.env.SMDR_REPORT_FROM ? 'Sendmail' : 'unconfigured'}`,
    },
    {
      unit: 'smdr-insight-backup',
      fn: 'Database snapshots and recovery',
      state: 'active',
      detail: `${backups.length} snapshot(s) · ${(dbSizeBytes / 1024).toFixed(0)} KiB DB`,
    },
    {
      unit: 'sqlite-wal',
      fn: 'Transactional database engine',
      state: 'active',
      detail: `WAL verified · ${(dbSizeBytes / 1024).toFixed(1)} KiB`,
    },
    {
      unit: 'smdr-disk-spool',
      fn: 'Durable raw capture spool buffer',
      state: simStatus.listening ? 'active' : 'standby',
      detail: `${(spoolSizeBytes / 1024).toFixed(1)} KiB · TCP sim ${simStatus.listening ? `:${simStatus.port}` : 'off'}`,
    },
  ];

  res.json({
    users,
    departments,
    auditLogs,
    backups,
    archives,
    retentionPolicy,
    retentionRevision: retentionPolicyRevision(retentionPolicy),
    spoolSizeBytes,
    services,
    uiTheme: getUiThemeSettings(),
  });
});

apiRouter.post('/admin/users', requireAuth, requireRole('Super Administrator'), requireRecentAuth(600), (req, res) => {
  const minPwdLen = getMinPasswordLength();
  const schema = z.object({
    username: z.string().trim().min(3).max(40),
    fullName: z.string().trim().min(2).max(80),
    email: z.string().trim().email(),
    role: z.enum([
      'Super Administrator',
      'System Administrator',
      'Billing Administrator',
      'Department Manager',
      'Supervisor',
      'Auditor',
      'Report Viewer',
      'Employee',
    ]),
    departmentId: z.number().int().positive().nullable().optional(),
    expectedDepartmentRevision: reviewedRevision,
    password: z.string().min(minPwdLen).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.path[0] === 'password' ? `Password must be at least ${minPwdLen} characters.` : 'Invalid user details' });
    return;
  }
  const d = parsed.data;
  if (isDepartmentScopedRole(d.role) && !d.departmentId) {
    res.status(400).json({ error: `Please assign a department for ${d.role} accounts.` });
    return;
  }
  const hash = hashPassword(d.password);
  const result = db.transaction(() => {
    if (db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(d.username)) {
      return { status: 409 as const, error: `Username "${d.username}" already exists.` };
    }
    if (d.departmentId) {
      const conflict = checkAccessDepartment(d.departmentId, d.expectedDepartmentRevision);
      if (conflict) return conflict;
    }
    const info = db.prepare(
      'INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, ?, ?, ?, ?, ?, 1)'
    ).run(d.username, d.fullName, d.email, d.role, d.departmentId ?? null, hash);
    const id = Number(info.lastInsertRowid);
    logAudit(req.user!.username, 'CREATE_USER', 'users', id, `Created ${d.username} with role ${d.role}`);
    return { id };
  }).immediate();
  if ('error' in result) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  if (isPrivilegedRole(d.role)) {
    notifySecurityEvent({
      username: req.user!.username,
      action: 'CREATE_USER',
      entityType: 'users',
      entityId: result.id,
      details: `Created privileged operator account "${d.username}" with role ${d.role}.`,
      severity: 'warning',
      title: 'Privileged Account Created',
    });
  }
  res.status(201).json(result);
});

apiRouter.patch('/admin/users/:id/department', requireAuth, requireRole('Super Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  const parsed = z.object({
    departmentId: z.number().int().positive(),
    expectedRevision: reviewedRevision,
    expectedDepartmentRevision: reviewedRevision,
    expectedDepartmentId: z.number().int().positive().nullable().optional(),
  }).strict().safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'A valid operator and department are required.' });
    return;
  }
  const { departmentId, expectedDepartmentId, expectedDepartmentRevision, expectedRevision } = parsed.data;
  const conflict = db.transaction(() => {
    const target = db.prepare('SELECT id, username, role, department_id, token_version FROM users WHERE id = ?').get(id) as
      (AccountVersion & { role: UserRole; department_id: number | null }) | undefined;
    if (!target) return { status: 404, error: 'Operator account not found.' };
    if (!isDepartmentScopedRole(target.role)) return { status: 400, error: 'This role has enterprise-wide access.' };
    if ((expectedDepartmentId !== undefined && target.department_id !== expectedDepartmentId) ||
        (expectedRevision && expectedRevision !== accessRevision(target))) {
      return { status: 409, error: 'Account changed. Review the latest assignment before saving again.' };
    }
    const problem = checkAccessDepartment(departmentId, expectedDepartmentRevision);
    if (problem) return problem;
    if (target.department_id !== departmentId) {
      db.prepare('UPDATE users SET department_id = ?, token_version = token_version + 1 WHERE id = ?').run(departmentId, id);
      logAudit(req.user!.username, 'ASSIGN_USER_DEPARTMENT', 'users', id,
        `${target.username} department changed from ${target.department_id ?? 'unassigned'} to ${departmentId}`);
    }
  }).immediate();
  if (conflict) {
    res.status(conflict.status).json({ error: conflict.error });
    return;
  }
  res.json({ departmentId });
});

apiRouter.patch('/admin/users/:id/toggle', requireAuth, requireRole('Super Administrator'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid user ID' });
    return;
  }
  if (req.user!.id === id) {
    res.status(409).json({ error: 'You cannot deactivate your own active administrator session.' });
    return;
  }
  // Inverting the stored flag can restore access after a duplicate deactivation.
  const parsed = z.object({ active: z.boolean(), expectedRevision: reviewedRevision }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Specify the desired active status. Refresh the page and try again.' });
    return;
  }
  const { active, expectedRevision } = parsed.data;
  const toggleResult = db.transaction(() => {
    const target = db.prepare('SELECT id, username, role, active, token_version FROM users WHERE id = ?').get(id) as
      (AccountVersion & { role: UserRole; active: number }) | undefined;
    if (!target) return { status: 404, error: 'Operator account not found.' };
    // Repeating a completed action is safe and must not revoke another session.
    if (Boolean(target.active) === active) return { changed: false as const, target };
    if (expectedRevision && expectedRevision !== accessRevision(target)) {
      return { status: 409, error: 'Account changed. Review the current access settings before trying again.' };
    }
    if (!active && target.role === 'Super Administrator' &&
        !db.prepare("SELECT 1 FROM users WHERE role='Super Administrator' AND active=1 AND id!=?").get(id)) {
      return { status: 409, error: 'Cannot deactivate the last active Super Administrator account.' };
    }
    db.prepare('UPDATE users SET active = ?, token_version = token_version + 1 WHERE id = ?').run(Number(active), id);
    logAudit(req.user!.username, 'TOGGLE_USER_ACTIVE', 'users', id, `${target.username} ${active ? 'activated' : 'deactivated'}`);
    return { changed: true as const, target };
  }).immediate();
  if ('error' in toggleResult) {
    res.status(toggleResult.status ?? 409).json({ error: toggleResult.error });
    return;
  }
  if (toggleResult.changed && (isPrivilegedRole(toggleResult.target.role) || !active)) {
    notifySecurityEvent({
      username: req.user!.username,
      action: 'TOGGLE_USER_ACTIVE',
      entityType: 'users',
      entityId: id,
      details: `${toggleResult.target.username} (${toggleResult.target.role}) was ${active ? 'activated' : 'deactivated'}.`,
      severity: isPrivilegedRole(toggleResult.target.role) ? 'warning' : 'info',
      title: `Operator Account ${active ? 'Activated' : 'Deactivated'}`,
    });
  }
  res.json({ active });
});

apiRouter.post('/admin/users/:id/reset-password', requireAuth, requireRole('Super Administrator'), requireRecentAuth(600), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid user ID' });
    return;
  }
  const minPwdLen = getMinPasswordLength();
  const schema = z.object({
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    newPassword: z.string().min(minPwdLen, `New password must be at least ${minPwdLen} characters.`).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reset password payload.' });
    return;
  }

  const target = db
    .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE id = ?')
    .get(id) as
    | {
        id: number;
        username: string;
        full_name: string;
        email: string;
        role: UserRole;
        department_id: number | null;
        token_version: number;
      }
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'Operator account not found' });
    return;
  }

  if ((parsed.data.expectedRevision && parsed.data.expectedRevision !== accessRevision(target)) ||
      !savePassword(target, parsed.data.newPassword, req.user!.username, 'RESET_USER_PASSWORD')) {
    res.status(409).json({ error: accountConflict });
    return;
  }

  let selfToken: string | undefined;
  if (req.user && req.user.id === target.id) {
    selfToken = signToken({
      id: target.id,
      username: target.username,
      fullName: target.full_name,
      email: target.email,
      role: target.role,
      departmentId: target.department_id,
      tokenVersion: target.token_version + 1,
    });
    setSessionCookie(req, res, selfToken);
  }

  notifySecurityEvent({
    username: req.user!.username,
    action: 'RESET_USER_PASSWORD',
    entityType: 'users',
    entityId: target.id,
    details: `Password reset for operator account "${target.username}" (${target.role}).`,
    severity: isPrivilegedRole(target.role) ? 'warning' : 'info',
    title: 'Operator Password Reset',
  });

  res.json({ ok: true, username: target.username, token: selfToken });
});

apiRouter.post('/admin/backup', requireAuth, requireRole('Super Administrator'), asyncHandler(async (req, res) => {
  const { fileName } = await createDatabaseBackup();
  logAudit(req.user!.username, 'CREATE_BACKUP', 'backup', fileName, `Database snapshot created (${DB_PATH})`);
  res.json({ fileName });
}));

apiRouter.get('/admin/backup/download', requireAuth, requireRole('Super Administrator'), asyncHandler(async (req, res) => {
  // Preserve explicit legacy API downloads. A link preview or implicit
  // HEAD must never create a snapshot. The web UI uses POST /admin/backup.
  if (req.method === 'HEAD') {
    res.set('Allow', 'GET').sendStatus(405);
    return;
  }
  if (!req.headers.authorization?.startsWith('Bearer ') &&
      (req.get('X-Requested-With') !== 'MiCAS' || !verifyCookieCsrf(req))) {
    res.status(403).json({ error: 'Create a snapshot from Administration before downloading it.' });
    return;
  }
  const { fileName, dest } = await createDatabaseBackup();
  logAudit(req.user!.username, 'DOWNLOAD_BACKUP', 'backup', fileName, `Created database snapshot and received a download request`);
  res.download(dest, fileName);
}));

apiRouter.get('/admin/backups/:fileName', requireAuth, requireRole('Super Administrator'), (req, res) => {
  const rawName = String(req.params.fileName);
  const cleanName = path.basename(rawName);
  if (
    !cleanName ||
    rawName !== cleanName ||
    rawName.includes('\\') ||
    rawName.includes('..') ||
    !isAllowedBackupFileName(cleanName)
  ) {
    res.status(400).json({ error: 'Invalid backup filename' });
    return;
  }
  const target = path.resolve(BACKUPS_DIR, cleanName);
  if (!isRegularFileInside(BACKUPS_DIR, target, true)) {
    res.status(404).json({ error: 'Backup not found' });
    return;
  }
  logAudit(req.user!.username, 'DOWNLOAD_BACKUP', 'backup', cleanName, `Requested database snapshot download`);
  res.download(target, cleanName);
});

apiRouter.post(
  '/admin/backups/restore',
  ...checkedUpload('Super Administrator', backupUpload.single('backup')),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Select a SQLite database backup file (.db) to restore.' });
      return;
    }

    const resolvedUpload = path.resolve(req.file.path);
    const originalName = sanitizeUploadFilename(req.file.originalname, 'uploaded-backup.db');
    const ext = path.extname(originalName).toLowerCase();

    if (!isRegularFileInside(IMPORTS_DIR, resolvedUpload)) {
      res.status(400).json({ error: 'Invalid upload path' });
      return;
    }

    if (Date.now() - (req.sessionAuthTimeMs ?? req.user?.authTimeMs ?? 0) > 600 * 1000) {
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        try { fs.rmSync(resolvedUpload + suffix, { force: true }); } catch { /* ignore */ }
      }
      res.status(403).json({
        error: 'Recent authentication required for database restore.',
        reauthRequired: true,
      });
      return;
    }

    try {
      if (!['.db', '.sqlite', '.sqlite3'].includes(ext)) {
        res.status(400).json({ error: 'Unsupported file format. Upload a .db or .sqlite database backup.' });
        return;
      }

      let paused = false;
      const restart = () => {
        if (!paused) return true;
        paused = false;
        try {
          smdrCollector.startAll();
          return true;
        } catch (err) {
          console.error('[SMDR] Collector restart after restore failed', { code: (err as NodeJS.ErrnoException).code });
          return false;
        }
      };
      try {
        const result = await restoreDatabaseFromBackupFile(resolvedUpload, {
          recordAudit: (staged, { counts, preRestoreFileName }) => {
            logAudit(req.user!.username, 'RESTORE_BACKUP', 'backup', originalName,
              `Restored database from uploaded backup "${originalName}" (${counts.calls} calls, ${counts.pbxSystems} PBX systems). Pre-restore checkpoint: ${preRestoreFileName}`,
              staged);
          },
          beforeCheckpoint: () => {
            paused = true;
            smdrCollector.stopAll();
          },
        });
        notifySecurityEvent({
          username: req.user!.username,
          action: 'RESTORE_BACKUP',
          entityType: 'backup',
          entityId: originalName,
          details: `Database restored from uploaded backup "${originalName}".`,
          severity: 'critical',
          title: 'Database Restored from Backup',
        });
        const collectorsStarted = restart();
        clearSessionCookie(req, res);
        res.json({ ok: true, restoredFrom: originalName, ...result, collectorsStarted });
      } catch (err) {
        if (err instanceof BackupValidationError) {
          res.status(400).json({ error: 'This file is not a valid, compatible MiCAS SQLite backup. Check the file and try again.' });
        } else if ((err as { status?: number })?.status === 409) {
          res.status(409).json({ error: 'The database is busy. Wait for active operations to finish before restoring.' });
        } else {
          console.error('[DB] Restore failed', { code: (err as NodeJS.ErrnoException)?.code });
          res.status(500).json({ error: 'Database restore failed. Check the server logs and database status before retrying.' });
        }
      } finally {
        restart();
      }
    } finally {
      // SQLite can create sidecars even for read-only validation of WAL databases.
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        try {
          fs.rmSync(resolvedUpload + suffix, { force: true });
        } catch {
          // Ignore temporary upload cleanup errors
        }
      }
    }
  })
);

apiRouter.get('/admin/doctor', requireAuth, requireRole('System Administrator', 'Auditor'), (_req, res) => {
  const checks: Array<{ name: string; status: 'pass' | 'warn' | 'fail'; detail: string }> = [];

  try {
    const integrity = db.pragma('quick_check', { simple: true });
    const journalMode = db.pragma('journal_mode', { simple: true });
    const dbSize = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    checks.push({
      name: 'SQLite Database Integrity',
      status: integrity === 'ok' ? 'pass' : 'fail',
      detail: `quick_check=${String(integrity)}, journal=${String(journalMode)}, size=${Math.round(dbSize / 1024)} KB`,
    });
  } catch (err) {
    checks.push({
      name: 'SQLite Database Integrity',
      status: 'fail',
      detail: err instanceof Error ? err.message : 'Unable to run SQLite quick_check',
    });
  }

  for (const [label, dir] of [
    ['Disk Spool Directory', SPOOL_DIR],
    ['Backups Directory', BACKUPS_DIR],
    ['Archives Directory', ARCHIVES_DIR],
    ['Reports Export Directory', REPORTS_DIR],
  ] as const) {
    try {
      fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
      checks.push({ name: label, status: 'pass', detail: `Accessible & writable: ${dir}` });
    } catch {
      checks.push({ name: label, status: 'fail', detail: `Not writable: ${dir}` });
    }
  }

  const retentionPolicy = getDataRetentionPolicy();
  checks.push({
    name: 'Data Retention & Archival',
    status: retentionPolicy.enabled ? 'pass' : 'warn',
    detail: retentionPolicy.enabled
      ? `Enabled · Raw ${retentionPolicy.rawRecordsDays || '∞'}d · Calls ${retentionPolicy.callRecordsDays || '∞'}d · Spool ${retentionPolicy.spoolRetentionDays || '∞'}d · Backups max ${retentionPolicy.backupRetentionCount || '∞'}`
      : 'Automatic daily retention disabled (manual archival available)',
  });

  const pbxStats = db
    .prepare(
      `SELECT COUNT(*) as total,
              SUM(CASE WHEN collection_enabled = 1 THEN 1 ELSE 0 END) as enabled,
              SUM(CASE WHEN status = 'connected' THEN 1 ELSE 0 END) as connected
       FROM pbx_systems`
    )
    .get() as { total: number; enabled: number; connected: number };
  checks.push({
    name: 'PBX TCP Collectors',
    status: pbxStats.total === 0 ? 'warn' : pbxStats.connected > 0 ? 'pass' : 'warn',
    detail: `${pbxStats.connected}/${pbxStats.enabled} enabled controller(s) connected (${pbxStats.total} configured)`,
  });

  const qCount = (db.prepare('SELECT COUNT(*) as c FROM smdr_parse_errors WHERE resolved = 0').get() as { c: number }).c;
  checks.push({
    name: 'SMDR Quarantine Queue',
    status: qCount === 0 ? 'pass' : 'warn',
    detail: qCount === 0 ? '0 unresolved parse errors' : `${qCount} unresolved SMDR parse error(s) queued`,
  });

  const openPeriods = (db.prepare("SELECT COUNT(*) as c FROM billing_periods WHERE status = 'open'").get() as { c: number }).c;
  const activePlans = currentPublishedVersionIds().length;
  checks.push({
    name: 'Tariff & Billing State',
    status: activePlans > 0 && openPeriods > 0 ? 'pass' : 'warn',
    detail: `${activePlans} active rate version(s), ${openPeriods} open billing period(s)`,
  });

  const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
  checks.push({
    name: 'Node.js Runtime',
    status: nodeMajor >= 26 ? 'pass' : nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 12) ? 'warn' : 'fail',
    detail:
      nodeMajor >= 26
        ? `${process.version} (Active LTS target met)`
        : nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 12)
          ? `${process.version} (supported; Node.js 26 LTS recommended)`
          : `${process.version} (unsupported; upgrade to Node.js 26 LTS)`,
  });

  const hasSessionSecret = (process.env.SMDR_SESSION_SECRET?.trim().length ?? 0) >= 16;
  const hasSecretsKey = (process.env.SMDR_SECRETS_KEY?.trim().length ?? 0) >= 16;
  checks.push({
    name: 'Session & Credential Encryption Keys',
    status: hasSessionSecret && hasSecretsKey ? 'pass' : 'warn',
    detail: `SMDR_SESSION_SECRET=${hasSessionSecret ? 'configured' : 'missing/ephemeral'} · SMDR_SECRETS_KEY=${hasSecretsKey ? 'configured' : 'missing/ephemeral'}`,
  });

  const duplicateUsers = db
    .prepare(
      `SELECT LOWER(username) AS uname, GROUP_CONCAT(username, ', ') AS variants, COUNT(*) AS cnt
       FROM users
       GROUP BY LOWER(username)
       HAVING COUNT(*) > 1
       ORDER BY uname`
    )
    .all() as Array<{ uname: string; variants: string; cnt: number }>;
  checks.push({
    name: 'Operator Username Uniqueness',
    status: duplicateUsers.length === 0 ? 'pass' : 'warn',
    detail:
      duplicateUsers.length === 0
        ? 'No case-insensitive duplicate usernames detected'
        : `${duplicateUsers.length} legacy mixed-case duplicate group(s): ${duplicateUsers
            .slice(0, 5)
            .map((d) => d.variants)
            .join('; ')}`,
  });

  const privWithoutMfa = (
    db.prepare(
      `SELECT COUNT(*) AS c FROM users
       WHERE active = 1 AND mfa_enabled = 0
         AND role IN ('Super Administrator', 'System Administrator', 'Billing Administrator')`
    ).get() as { c: number }
  ).c;
  checks.push({
    name: 'Privileged Operator MFA',
    status: privWithoutMfa === 0 ? 'pass' : 'warn',
    detail:
      privWithoutMfa === 0
        ? 'All active privileged operators have MFA enabled'
        : `${privWithoutMfa} active privileged account(s) do not have MFA enabled${isAdminMfaRequired() ? ' (enrollment prompt enabled)' : ''}`,
  });

  checks.push({
    name: 'Initial Setup Authorization',
    status: hasAdminUser() || isBootstrapTokenConfigured() ? 'pass' : 'fail',
    detail: hasAdminUser()
      ? 'Super Administrator already claimed (bootstrap locked)'
      : isBootstrapTokenConfigured()
        ? 'SMDR_BOOTSTRAP_TOKEN required for initial administrator setup'
        : 'SMDR_BOOTSTRAP_TOKEN must be set before first-time setup',
  });

  checks.push({
    name: 'Session & Password Policy',
    status: getMinPasswordLength() >= 14 && getSessionIdleTimeoutMinutes() > 0 ? 'pass' : 'warn',
    detail: `Min password=${getMinPasswordLength()} chars · Absolute session=${getSessionMaxAgeHours()}h · Idle timeout=${getSessionIdleTimeoutMinutes() > 0 ? `${getSessionIdleTimeoutMinutes()}m` : 'disabled'}`,
  });

  const backupEncrypted = process.env.SMDR_BACKUP_ENCRYPT === 'true' && Boolean(process.env.SMDR_BACKUP_PASSPHRASE?.trim());
  checks.push({
    name: 'Backup & Data-at-Rest Encryption',
    status: backupEncrypted && hasSecretsKey ? 'pass' : 'warn',
    detail: backupEncrypted
      ? 'Automated backup encryption enabled (verify host volume encryption separately)'
      : 'SMDR_BACKUP_ENCRYPT disabled (enable with SMDR_BACKUP_PASSPHRASE and host full-disk encryption)',
  });

  const secureNotifEnforced = shouldEnforceSecureNotifications();
  const smtpPlain = getSmtpSettingsPublic().enabled && getSmtpSettingsPublic().security === 'none';
  const unsignedWebhooks = listWebhooks(false).filter((w) => w.enabled && !w.hasSecret).length;
  checks.push({
    name: 'Notification Transport Security',
    status: secureNotifEnforced && !smtpPlain && unsignedWebhooks === 0 ? 'pass' : 'warn',
    detail: `Enforced=${secureNotifEnforced ? 'yes' : 'no'} · SMTP=${smtpPlain ? 'plaintext' : 'encrypted/disabled'} · Unsigned active webhooks=${unsignedWebhooks}`,
  });

  const frameAncestors = process.env.SMDR_FRAME_ANCESTORS?.trim() || "'self' (production default)";
  checks.push({
    name: 'Browser Embedding Policy',
    status: frameAncestors === '*' ? 'warn' : 'pass',
    detail: `CSP frame-ancestors: ${frameAncestors}`,
  });

  const nonLoopbackPbx = (
    db.prepare(
      `SELECT COUNT(*) AS c FROM pbx_systems
       WHERE collection_enabled = 1 AND ip_address NOT IN ('127.0.0.1', 'localhost', '::1')`
    ).get() as { c: number }
  ).c;
  checks.push({
    name: 'SMDR Collector Transport Posture',
    status: nonLoopbackPbx === 0 ? 'pass' : 'warn',
    detail:
      nonLoopbackPbx === 0
        ? 'No non-loopback plain-TCP SMDR collectors active'
        : `${nonLoopbackPbx} active remote SMDR TCP link(s) — isolate on a dedicated management VLAN/VPN or TLS tunnel`,
  });

  res.json({ checkedAt: new Date().toISOString(), checks });
});

apiRouter.get('/admin/security-summary', requireAuth, requireRole('System Administrator', 'Auditor'), (_req, res) => {
  const privilegedTotal = (
    db.prepare(
      "SELECT COUNT(*) AS c FROM users WHERE active = 1 AND role IN ('Super Administrator', 'System Administrator', 'Billing Administrator')"
    ).get() as { c: number }
  ).c;
  const privilegedWithMfa = (
    db.prepare(
      "SELECT COUNT(*) AS c FROM users WHERE active = 1 AND mfa_enabled = 1 AND role IN ('Super Administrator', 'System Administrator', 'Billing Administrator')"
    ).get() as { c: number }
  ).c;
  const recentSecurityEvents = db
    .prepare(
      `SELECT id, username, action, entity_type, entity_id, details, created_at
       FROM audit_logs
       WHERE action IN (
         'LOGIN_LOCKOUT', 'LOGIN_MFA_FAILED', 'LOGIN_MFA_RECOVERY_USED', 'MFA_RECOVERY_CODE_ALERT',
         'MFA_ENROLLED', 'MFA_DISABLED', 'BOOTSTRAP_TOKEN_REJECTED', 'ADMIN_BOOTSTRAP',
         'CREATE_USER', 'RESET_USER_PASSWORD', 'TOGGLE_USER_ACTIVE', 'RESTORE_BACKUP', 'SESSION_REAUTH'
       )
       ORDER BY id DESC LIMIT 20`
    )
    .all();
  const failedEvents24h = (
    db.prepare(
      `SELECT COUNT(*) AS c FROM audit_logs
       WHERE action IN ('LOGIN_LOCKOUT', 'LOGIN_MFA_FAILED', 'BOOTSTRAP_TOKEN_REJECTED')
         AND created_at >= datetime('now', '-24 hours')`
    ).get() as { c: number }
  ).c;
  const retention = getDataRetentionPolicy();
  const smtp = getSmtpSettingsPublic();
  const webhooks = listWebhooks(false);

  res.json({
    generatedAt: new Date().toISOString(),
    failedSecurityEvents24h: failedEvents24h,
    privilegedAccounts: { total: privilegedTotal, withMfa: privilegedWithMfa },
    policies: {
      bootstrapTokenRequired: isBootstrapTokenRequired(),
      adminMfaRequired: isAdminMfaRequired(),
      minPasswordLength: getMinPasswordLength(),
      sessionIdleTimeoutMinutes: getSessionIdleTimeoutMinutes(),
      sessionMaxAgeHours: getSessionMaxAgeHours(),
      secureNotificationsEnforced: shouldEnforceSecureNotifications(),
      backupEncryptionEnabled:
        process.env.SMDR_BACKUP_ENCRYPT === 'true' && Boolean(process.env.SMDR_BACKUP_PASSPHRASE?.trim()),
      secretsKeyConfigured: isSecretsKeyConfigured(),
      frameAncestors: process.env.SMDR_FRAME_ANCESTORS?.trim() || "'self'",
      retentionEnabled: retention.enabled,
      auditRetentionDays: retention.auditLogsDays,
      archiveBeforePurge: retention.archiveBeforePurge,
      smtpEncryptedOrDisabled: !smtp.enabled || smtp.security !== 'none',
      unsignedActiveWebhooks: webhooks.filter((w) => w.enabled && !w.hasSecret).length,
    },
    recentEvents: recentSecurityEvents,
  });
});

const checklistSections = z.object({
  wizard: z.record(z.string(), z.boolean()).optional(),
  acceptance: z.record(z.string(), z.boolean()).optional(),
});
const storedChecklist = checklistSections.extend({ updatedAt: z.string().optional() });
const checklistChange = z.object({
  section: z.enum(['wizard', 'acceptance']),
  key: z.string(),
  checked: z.boolean(),
}).strict().refine(({ section, key }) =>
  (section === 'wizard' ? WIZARD_STEPS : ACCEPTANCE_ITEMS).some(item => item.id === key));
const checklistConflict = 'The saved commissioning checklist is unreadable. Have an administrator recover it from a backup.';

function readChecklist(): CommissioningState | null {
  const row = db.prepare("SELECT value FROM system_settings WHERE key = 'commissioning_state'").get() as { value: string } | undefined;
  if (!row) return { wizard: {}, acceptance: {} };
  try {
    const parsed = storedChecklist.parse(JSON.parse(row.value));
    return { wizard: parsed.wizard ?? {}, acceptance: parsed.acceptance ?? {}, updatedAt: parsed.updatedAt };
  } catch {
    return null;
  }
}

apiRouter.get('/admin/commissioning', requireAuth, requireRole('System Administrator', 'Auditor'), (_req, res) => {
  const state = readChecklist();
  if (!state) res.status(409).json({ error: checklistConflict });
  else res.json(state);
});

// Preserve the full-section PUT API for existing clients. Interactive updates
// change only one checkbox against the latest state inside a write transaction.
const saveChecklist: RequestHandler = (req, res) => {
  const parsed = req.method === 'PATCH' ? checklistChange.safeParse(req.body) : checklistSections.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    res.status(400).json({ error: 'Invalid commissioning checklist payload' });
    return;
  }
  const change = parsed.data;
  const saved = db.transaction(() => {
    const state = readChecklist();
    if (!state) return null;
    let detail = 'Updated commissioning and acceptance checklist';
    if ('section' in change) {
      const { section, key, checked } = change;
      if (Boolean(state[section][key]) === checked) return state;
      state[section][key] = checked;
      detail = `${checked ? 'Checked' : 'Unchecked'} ${section} item ${key}`;
    } else {
      state.wizard = change.wizard ?? state.wizard;
      state.acceptance = change.acceptance ?? state.acceptance;
    }
    state.updatedAt = new Date().toISOString();
    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('commissioning_state', ?)").run(JSON.stringify(state));
    logAudit(req.user!.username, 'UPDATE_COMMISSIONING', 'system_settings', 'commissioning_state', detail);
    return state;
  }).immediate();
  if (!saved) res.status(409).json({ error: checklistConflict });
  else res.json(saved);
};

apiRouter.put('/admin/commissioning', requireAuth, requireRole('System Administrator'), saveChecklist);
apiRouter.patch('/admin/commissioning', requireAuth, requireRole('System Administrator'), saveChecklist);

const retentionPolicySchema = z.object({
  enabled: z.boolean().optional(),
  rawRecordsDays: z.number().int().min(0).max(3650).optional(),
  callRecordsDays: z.number().int().min(0).max(3650).optional(),
  eventsAndAlertsDays: z.number().int().min(0).max(3650).optional(),
  auditLogsDays: z.number().int().min(0).max(3650).optional(),
  spoolRetentionDays: z.number().int().min(0).max(3650).optional(),
  backupRetentionCount: z.number().int().min(0).max(365).optional(),
  archiveBeforePurge: z.boolean().optional(),
});

const retentionDraftSchema = retentionPolicySchema.extend({
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
const retentionConflict = 'The saved retention policy changed. Review the latest settings before continuing.';

apiRouter.get('/admin/retention', requireAuth, requireRole('System Administrator', 'Auditor'), (_req, res) => {
  const policy = getDataRetentionPolicy();
  res.json({
    policy,
    retentionRevision: retentionPolicyRevision(policy),
    archives: listArchiveFiles(),
    preview: previewDataRetention(),
  });
});

apiRouter.put('/admin/retention', requireAuth, requireRole('System Administrator'), (req, res) => {
  const parsed = retentionDraftSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid retention policy configuration', issues: parsed.error.issues });
    return;
  }
  const { expectedRevision, ...changes } = parsed.data;
  const saved = db.transaction(() => {
    if (expectedRevision && expectedRevision !== retentionPolicyRevision(getDataRetentionPolicy())) return null;
    const policy = saveDataRetentionPolicy(changes);
    logAudit(
      req.user!.username,
      'UPDATE_DATA_RETENTION',
      'system_settings',
      'data_retention_policy',
      `Enabled=${policy.enabled}, Raw=${policy.rawRecordsDays}d, Calls=${policy.callRecordsDays}d, Events=${policy.eventsAndAlertsDays}d, Audit=${policy.auditLogsDays}d, Spool=${policy.spoolRetentionDays}d, Backups=${policy.backupRetentionCount}, ArchiveBeforePurge=${policy.archiveBeforePurge}`
    );
    return { policy, retentionRevision: retentionPolicyRevision(policy), preview: previewDataRetention() };
  }).immediate();
  if (!saved) {
    res.status(409).json({ error: retentionConflict });
    return;
  }
  res.json(saved);
});

apiRouter.post('/admin/retention/preview', requireAuth, requireRole('System Administrator', 'Auditor'), (req, res) => {
  const parsed = retentionDraftSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid retention preview configuration', issues: parsed.error.issues });
    return;
  }
  const { expectedRevision, ...changes } = parsed.data;
  if (expectedRevision && expectedRevision !== retentionPolicyRevision(getDataRetentionPolicy())) {
    res.status(409).json({ error: retentionConflict });
    return;
  }
  res.json(previewDataRetention(changes));
});

apiRouter.post('/admin/retention/run', requireAuth, requireRole('System Administrator'), requireRecentAuth(600), (req, res) => {
  const parsed = retentionPolicySchema.extend({ previewId: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'A valid retention preview is required. Review a fresh preview before confirming.', issues: parsed.error.issues });
    return;
  }
  try {
    const { previewId, ...policyOverride } = parsed.data;
    const result = runDataRetention({
      previewId,
      triggeredBy: req.user!.username,
      policyOverride: Object.keys(policyOverride).length > 0 ? policyOverride : undefined,
    });
    const policy = getDataRetentionPolicy();
    let preview = null;
    let archives;
    try {
      archives = listArchiveFiles();
      preview = previewDataRetention();
    } catch (err) {
      console.error('[Retention] Post-run refresh failed', err);
      result.warning = [result.warning, 'The run completed but results could not be refreshed. Reload Backups.'].filter(Boolean).join(' ');
    }
    res.json({ result, policy, retentionRevision: retentionPolicyRevision(policy), archives, preview });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Data retention job failed.';
    if (err instanceof RetentionPreviewChanged || msg.includes('already running')) {
      res.status(409).json({ error: msg });
      return;
    }
    console.error('[Retention] Run failed', err);
    res.status(500).json({ error: 'Retention failed. Check the server logs and review a new preview before retrying.' });
  }
});

apiRouter.get('/admin/archives/:fileName', requireAuth, requireRole('System Administrator'), (req, res) => {
  const cleanName = String(req.params.fileName);
  if (!isArchiveFileName(cleanName)) {
    res.status(400).json({ error: 'Invalid archive filename' });
    return;
  }
  const target = path.resolve(ARCHIVES_DIR, cleanName);
  if (!isRegularFileInside(ARCHIVES_DIR, target, true)) {
    res.status(404).json({ error: 'Archive file not found' });
    return;
  }
  logAudit(req.user!.username, 'DOWNLOAD_ARCHIVE', 'backup', cleanName, 'Requested archived SMDR data download');
  res.download(target, cleanName);
});

const AUDIT_CATEGORY_FILTERS: Record<string, string> = {
  users: "al.entity_type IN ('users', 'user')",
  tariffs: "al.entity_type IN ('tariff_plans', 'digit_patterns', 'rate_versions')",
  accounting: "al.entity_type IN ('billing_periods', 'billing_adjustments', 'logical_calls', 'carrier_invoices', 'carrier_reconciliation_items')",
  pbx: "al.entity_type IN ('pbx_system', 'smdr_parse_errors', 'simulator')",
  organization:
    "al.entity_type IN ('enterprises', 'sites', 'trunk_groups', 'trunks', 'account_codes', 'area_codes', 'employees', 'departments', 'cost_centers', 'extensions')",
  reports: "al.entity_type IN ('report_jobs', 'report_schedules')",
  alerts: "al.entity_type IN ('alert_rules', 'alert_events', 'notification_webhooks', 'notification_deliveries')",
  system: "al.entity_type IN ('system_settings', 'backup', 'audit_logs')",
  auth: "(al.entity_type = 'session' OR al.action IN ('LOGIN', 'LOGOUT', 'ADMIN_BOOTSTRAP'))",
};

function parseAuditQueryFilters(req: Request, res: Response): {
  throughId: number;
  contextWhereSql: string;
  contextParams: unknown[];
  whereSql: string;
  params: unknown[];
  scope: 'all' | 'others' | 'mine';
  excludeLogins: boolean;
  category: string;
  usernameFilter: string;
} | null {
  // Repeated or structured filters must never silently expand a CSV or list.
  for (const key of ['scope', 'category', 'username', 'startDate', 'endDate', 'search', 'excludeLogins', 'throughId']) {
    const value = req.query[key];
    if (value !== undefined && typeof value !== 'string') {
      res.status(400).json({ error: `Provide a single value for ${key}.` });
      return null;
    }
  }
  if (typeof req.query.excludeLogins === 'string' && !['', '0', '1', 'false', 'true'].includes(req.query.excludeLogins)) {
    res.status(400).json({ error: 'Invalid excludeLogins query parameter (expected 0, 1, false, or true).' });
    return null;
  }
  const rawScope = typeof req.query.scope === 'string' && req.query.scope !== '' ? req.query.scope : 'all';
  if (rawScope !== 'all' && rawScope !== 'others' && rawScope !== 'mine') {
    res.status(400).json({ error: 'Invalid scope query parameter (expected all, others, or mine)' });
    return null;
  }
  const scope = rawScope as 'all' | 'others' | 'mine';

  const rawCategory =
    typeof req.query.category === 'string' && req.query.category !== '' ? req.query.category.trim().toLowerCase() : 'all';
  if (rawCategory !== 'all' && !Object.hasOwn(AUDIT_CATEGORY_FILTERS, rawCategory)) {
    res.status(400).json({ error: 'Invalid category query parameter' });
    return null;
  }

  const startDate = typeof req.query.startDate === 'string' ? req.query.startDate.trim() : '';
  if (startDate !== '' && !isValidIsoDate(startDate)) {
    res.status(400).json({ error: 'Invalid startDate query parameter (expected YYYY-MM-DD)' });
    return null;
  }
  const endDate = typeof req.query.endDate === 'string' ? req.query.endDate.trim() : '';
  if (endDate !== '' && !isValidIsoDate(endDate)) {
    res.status(400).json({ error: 'Invalid endDate query parameter (expected YYYY-MM-DD)' });
    return null;
  }

  if (startDate && endDate && startDate > endDate) {
    res.status(400).json({ error: 'Start date must be on or before end date.' });
    return null;
  }

  // New events, including the export itself, must not shift pages already under review.
  const latest = db.prepare('SELECT COALESCE(MAX(id), 0) FROM audit_logs').pluck().get() as number;
  const requested = req.query.throughId === undefined ? latest : parseNonNegativeInt(req.query.throughId);
  if (requested === null) {
    res.status(400).json({ error: 'Invalid audit event cutoff.' });
    return null;
  }
  const throughId = Math.min(latest, requested);
  const contextWhere = ['al.id <= ?'];
  const contextParams: unknown[] = [throughId];
  if (startDate !== '') {
    contextWhere.push('al.created_at >= ?');
    contextParams.push(startDate);
  }
  if (endDate !== '' && endDate !== '9999-12-31') {
    contextWhere.push("al.created_at < date(?, '+1 day')");
    contextParams.push(endDate);
  }
  if (rawCategory !== 'all') {
    contextWhere.push(AUDIT_CATEGORY_FILTERS[rawCategory]);
  }
  if (typeof req.query.search === 'string' && req.query.search.trim() !== '') {
    // Audit text often contains underscores in action names or percentages in rate changes.
    const term = literalSearch(req.query.search);
    const fields = ['al.username', 'u.full_name', 'al.action', 'al.entity_type', 'al.entity_id', 'al.details'];
    contextWhere.push('(' + fields.map(field => `${field} ${likeLiteral}`).join(' OR ') + ')');
    contextParams.push(...fields.map(() => term));
  }

  const where = [...contextWhere];
  const params = [...contextParams];
  const currentUsername = req.user!.username;

  if (scope === 'others') {
    where.push('TRIM(al.username) != TRIM(?)');
    params.push(currentUsername);
  } else if (scope === 'mine') {
    where.push('TRIM(al.username) = TRIM(?)');
    params.push(currentUsername);
  }

  // Sign-in treats usernames as case-sensitive. Omit the filter for all
  // operators so that an account literally named "all" is selectable too.
  const usernameFilter = typeof req.query.username === 'string' ? req.query.username.trim() : '';
  if (usernameFilter !== '') {
    where.push('TRIM(al.username) = TRIM(?)');
    params.push(usernameFilter);
  }

  const excludeLogins = req.query.excludeLogins === '1' || req.query.excludeLogins === 'true';
  if (excludeLogins) {
    where.push("al.action NOT IN ('LOGIN', 'LOGOUT')");
  }

  return {
    throughId,
    contextWhereSql: contextWhere.join(' AND '),
    contextParams,
    whereSql: where.join(' AND '),
    params,
    scope,
    excludeLogins,
    category: rawCategory,
    usernameFilter,
  };
}

apiRouter.get('/audit-logs', requireAuth, requireRole('System Administrator', 'Auditor'), (req, res) => {
  let page = 1;
  if (req.query.page !== undefined && req.query.page !== '') {
    const parsedPage = parsePositiveInt(req.query.page);
    if (!parsedPage) {
      res.status(400).json({ error: 'Invalid page query parameter' });
      return;
    }
    page = parsedPage;
  }
  let limit = 30;
  if (req.query.limit !== undefined && req.query.limit !== '') {
    const parsedLimit = parsePositiveInt(req.query.limit);
    if (!parsedLimit) {
      res.status(400).json({ error: 'Invalid limit query parameter' });
      return;
    }
    limit = Math.min(100, Math.max(10, parsedLimit));
  }
  const filters = parseAuditQueryFilters(req, res);
  if (!filters) return;

  const currentUsername = req.user!.username;
  const currentUserNorm = currentUsername.trim();

  const summaryRow = db
    .prepare(
      `SELECT COUNT(*) as totalEvents,
              COALESCE(SUM(CASE WHEN TRIM(al.username) != TRIM(?) THEN 1 ELSE 0 END), 0) as otherUsersEvents,
              COALESCE(SUM(CASE WHEN al.action NOT IN ('LOGIN', 'LOGOUT') THEN 1 ELSE 0 END), 0) as changeEvents,
              COALESCE(SUM(CASE WHEN TRIM(al.username) != TRIM(?) AND al.action NOT IN ('LOGIN', 'LOGOUT') THEN 1 ELSE 0 END), 0) as otherUsersChangeEvents,
              COUNT(DISTINCT TRIM(al.username)) as distinctActors
       FROM audit_logs al
       LEFT JOIN users u ON u.username = TRIM(al.username)
       WHERE ${filters.contextWhereSql}`
    )
    .get(currentUsername, currentUsername, ...filters.contextParams) as {
    totalEvents: number;
    otherUsersEvents: number;
    changeEvents: number;
    otherUsersChangeEvents: number;
    distinctActors: number;
  };

  // The summary already partitions matching events by actor and login status.
  // Only a named operator narrows the results beyond those partitions.
  const all = filters.excludeLogins ? summaryRow.changeEvents : summaryRow.totalEvents;
  const others = filters.excludeLogins ? summaryRow.otherUsersChangeEvents : summaryRow.otherUsersEvents;
  let total = all;
  if (filters.usernameFilter) {
    total = (db.prepare(`SELECT COUNT(*) as cnt FROM audit_logs al
      LEFT JOIN users u ON u.username = TRIM(al.username)
      WHERE ${filters.whereSql}`).get(...filters.params) as { cnt: number }).cnt;
  } else if (filters.scope === 'others') {
    total = others;
  } else if (filters.scope === 'mine') {
    total = all - others;
  }

  const maxPage = Math.max(1, Math.ceil(total / limit));
  const clampedPage = Math.min(page, maxPage);
  const offset = (clampedPage - 1) * limit;

  const rawItems = db
    .prepare(
      `SELECT al.id, al.username, u.full_name as actor_full_name, u.role as actor_role,
              al.action, al.entity_type, al.entity_id, al.details, al.created_at
       FROM audit_logs al
       LEFT JOIN users u ON u.username = TRIM(al.username)
       WHERE ${filters.whereSql}
       ORDER BY al.created_at DESC, al.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...filters.params, limit, offset) as Array<{
    id: number;
    username: string;
    actor_full_name: string | null;
    actor_role: UserRole | null;
    action: string;
    entity_type: string;
    entity_id: string | null;
    details: string;
    created_at: string;
  }>;

  const items = rawItems.map((row) => ({
    ...row,
    is_other_user: row.username.trim() !== currentUserNorm,
  }));

  const rawActors = db
    .prepare(
      `SELECT MIN(TRIM(al.username)) as username,
              MAX(u.full_name) as fullName,
              MAX(u.role) as role,
              COUNT(*) as eventCount
       FROM audit_logs al
       LEFT JOIN users u ON u.username = TRIM(al.username)
       WHERE al.id <= ?
       GROUP BY TRIM(al.username)
       ORDER BY eventCount DESC, username ASC`
    )
    .all(filters.throughId) as Array<{
    username: string;
    fullName: string | null;
    role: UserRole | null;
    eventCount: number;
  }>;

  const actors = rawActors.map((a) => ({
    ...a,
    isOtherUser: a.username.trim() !== currentUserNorm,
  }));

  res.json({
    items,
    total,
    page: clampedPage,
    throughId: filters.throughId,
    limit,
    currentUsername,
    summary: {
      totalEvents: Number(summaryRow?.totalEvents ?? 0),
      otherUsersEvents: Number(summaryRow?.otherUsersEvents ?? 0),
      changeEvents: Number(summaryRow?.changeEvents ?? 0),
      otherUsersChangeEvents: Number(summaryRow?.otherUsersChangeEvents ?? 0),
      distinctActors: Number(summaryRow?.distinctActors ?? 0),
    },
    actors,
  });
});

apiRouter.get('/audit-logs/export', requireAuth, requireRole('System Administrator', 'Auditor'), (req, res) => {
  const filters = parseAuditQueryFilters(req, res);
  if (!filters) return;

  const currentUserNorm = req.user!.username.trim();
  const rows = db
    .prepare(
      `SELECT al.id, al.created_at, al.username, u.full_name as actor_full_name, u.role as actor_role,
              al.action, al.entity_type, al.entity_id, al.details
       FROM audit_logs al
       LEFT JOIN users u ON u.username = TRIM(al.username)
       WHERE ${filters.whereSql}
       ORDER BY al.created_at DESC, al.id DESC
       LIMIT 5000`
    )
    .all(...filters.params) as Array<{
    id: number;
    created_at: string;
    username: string;
    actor_full_name: string | null;
    actor_role: string | null;
    action: string;
    entity_type: string;
    entity_id: string | null;
    details: string;
  }>;

  const header = ['Event ID', 'Timestamp (UTC)', 'Username', 'Operator Name', 'Role', 'Other User', 'Action', 'Target Type', 'Target ID', 'Details'];
  const csvLines = [
    header.map(escapeCsvCell).join(','),
    ...rows.map((r) =>
      [
        r.id,
        r.created_at,
        r.username,
        r.actor_full_name || '',
        r.actor_role || '',
        r.username.trim() !== currentUserNorm ? 'Yes' : 'No',
        r.action,
        r.entity_type,
        r.entity_id || '',
        r.details,
      ]
        .map(escapeCsvCell)
        .join(',')
    ),
  ];

  logAudit(
    req.user!.username,
    'EXPORT_AUDIT_LOGS',
    'audit_logs',
    null,
    `Exported ${rows.length} audit event(s) (scope=${filters.scope}, category=${filters.category}, excludeLogins=${filters.excludeLogins})`
  );

  const stamp = getBusinessTodayIso();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="smdr-audit-logs-${stamp}.csv"`);
  res.send(`\uFEFF${csvLines.join('\r\n')}`);
});

// Notification Settings, Webhooks, Test Sends, and Delivery Outbox / Retry Logs
apiRouter.get(
  '/notifications/settings',
  requireAuth,
  requireRole('System Administrator', 'Billing Administrator', 'Auditor'),
  (req, res) => {
    res.json({
      smtp: getSmtpSettingsPublic(),
      webhooks: listWebhooks(['System Administrator', 'Super Administrator'].includes(req.user!.role)),
    });
  }
);

apiRouter.put(
  '/notifications/smtp',
  requireAuth,
  requireRole('System Administrator'),
  (req, res) => {
    const parsed = smtpSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid SMTP configuration.' });
      return;
    }
    try {
      const smtp = db.transaction(() => {
        const smtp = saveSmtpSettings(parsed.data);
        logAudit(
          req.user!.username,
          'UPDATE_SMTP_SETTINGS',
          'system_settings',
          'smtp',
          `Updated SMTP configuration (enabled=${smtp.enabled}, host=${smtp.host || 'none'}, port=${smtp.port}, security=${smtp.security})`
        );
        return smtp;
      }).immediate();
      res.json({ smtp });
    } catch (err) {
      if (err instanceof SmtpSettingsError) res.status(err.status).json({ error: err.message });
      else res.status(500).json({ error: 'Unable to save SMTP settings. No changes were applied.' });
    }
  }
);

apiRouter.post(
  '/notifications/smtp/test',
  requireAuth,
  requireRole('System Administrator'),
  asyncHandler(async (req, res) => {
    const parsed = smtpSettingsSchema.pick({ expectedRevision: true }).extend({
      recipient: z.string().trim().email('Enter a valid test recipient email.'),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid test recipient email.' });
      return;
    }
    try {
      const delivery = await sendTestSmtp(parsed.data.recipient, parsed.data.expectedRevision, req.user!.username);
      const { payload_json: _payload, ...summary } = delivery;
      res.status(delivery.status === 'sent' ? 200 : 502).json({
        delivery: summary,
        ...(delivery.status !== 'sent' ? { error: delivery.last_error || 'SMTP test delivery failed.' } : {}),
      });
    } catch (err) {
      if (err instanceof SmtpSettingsError) res.status(err.status).json({ error: err.message });
      else res.status(500).json({ error: 'Unable to complete the SMTP test. Check the delivery log before trying again.' });
    }
  })
);

function webhookError(res: Response, err: unknown) {
  if (err instanceof WebhookRequestError) res.status(err.status).json({ error: err.message });
  else res.status(500).json({ error: 'Unable to complete the webhook operation. Reload and check its status.' });
}

apiRouter.post(
  '/notifications/webhooks',
  requireAuth,
  requireRole('System Administrator'),
  asyncHandler(async (req, res) => {
    const parsed = webhookInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid webhook configuration.' });
      return;
    }
    try {
      const webhook = await runDatabaseTask(() => createWebhook(parsed.data, req.user!.username));
      res.status(201).json({ webhook });
    } catch (err) {
      webhookError(res, err);
    }
  })
);

apiRouter.put(
  '/notifications/webhooks/:id',
  requireAuth,
  requireRole('System Administrator'),
  asyncHandler(async (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid webhook ID.' });
      return;
    }
    const parsed = webhookInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid webhook configuration.' });
      return;
    }
    try {
      const webhook = await runDatabaseTask(() => updateWebhook(id, parsed.data, req.user!.username));
      if (!webhook) {
        res.status(404).json({ error: 'Webhook not found.' });
        return;
      }
      res.json({ webhook });
    } catch (err) {
      webhookError(res, err);
    }
  })
);

apiRouter.delete(
  '/notifications/webhooks/:id',
  requireAuth,
  requireRole('System Administrator'),
  (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid webhook ID.' });
      return;
    }
    const review = webhookReviewSchema.safeParse(req.body ?? {});
    if (!review.success) return void res.status(400).json({ error: 'Invalid webhook revision.' });
    try {
      if (!deleteWebhook(id, req.user!.username, review.data.expectedRevision)) {
        res.status(404).json({ error: 'Webhook not found.' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      webhookError(res, err);
    }
  }
);

apiRouter.post(
  '/notifications/webhooks/:id/test',
  requireAuth,
  requireRole('System Administrator'),
  asyncHandler(async (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid webhook ID.' });
      return;
    }
    const review = webhookReviewSchema.safeParse(req.body ?? {});
    if (!review.success) return void res.status(400).json({ error: 'Invalid webhook revision.' });
    try {
      const delivery = await sendTestWebhook(id, review.data.expectedRevision, req.user!.username);
      const { payload_json: _payload, ...summary } = delivery;
      res.status(delivery.status === 'sent' ? 200 : 502).json({
        delivery: summary,
        ...(delivery.status !== 'sent' ? { error: delivery.last_error || 'Webhook test delivery failed.' } : {}),
      });
    } catch (err) {
      webhookError(res, err);
    }
  })
);

apiRouter.get(
  '/notifications/deliveries',
  requireAuth,
  requireRole('System Administrator', 'Billing Administrator', 'Auditor'),
  (req, res) => {
    const filters = z.object({
      status: z.enum(['all', 'pending', 'retrying', 'sent', 'failed']).optional(),
      channel: z.enum(['all', 'smtp', 'sendmail', 'webhook']).optional(),
      eventType: z.enum(['all', 'report', 'alert', 'collector', 'test']).optional(),
    }).safeParse(req.query);
    const page = req.query.page === undefined ? 1 : parsePositiveInt(req.query.page);
    const size = req.query.pageSize === undefined ? 25 : parsePositiveInt(req.query.pageSize);
    if (!filters.success || !page || !size) {
      res.status(400).json({ error: 'Invalid delivery status, channel, event type or page.' });
      return;
    }
    const { status, channel, eventType } = filters.data;
    const pageSize = Math.min(200, size);
    const offset = (page - 1) * pageSize;
    const result = listNotificationDeliveries({ status, channel, eventType, limit: pageSize, offset });
    res.json({ ...result, page: Math.min(page, Math.max(1, Math.ceil(result.total / pageSize))), pageSize });
  }
);

apiRouter.post(
  '/notifications/deliveries/:id/retry',
  requireAuth,
  requireRole('System Administrator', 'Billing Administrator'),
  asyncHandler(async (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid delivery ID.' });
      return;
    }
    const review = z.object({ expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional() }).safeParse(req.body ?? {});
    if (!review.success) {
      res.status(400).json({ error: 'Invalid delivery revision.' });
      return;
    }
    let delivery;
    try {
      delivery = await retryDeliveryManually(id, req.user!.username, review.data.expectedRevision);
    } catch (err) {
      if (err instanceof Error && 'status' in err && err.status === 409) {
        res.status(409).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to complete the retry. Check the delivery log before trying again.' });
      return;
    }
    if (!delivery) {
      res.status(404).json({ error: 'Delivery record not found.' });
      return;
    }
    const { payload_json: _payload, ...summary } = delivery;
    res.json({ delivery: summary });
  })
);

