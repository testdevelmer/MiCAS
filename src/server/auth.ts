import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { db, spoolScope as databaseScope } from './db.ts';

export type UserRole =
  | 'Super Administrator'
  | 'System Administrator'
  | 'Billing Administrator'
  | 'Department Manager'
  | 'Supervisor'
  | 'Auditor'
  | 'Report Viewer'
  | 'Employee';

export interface SessionUser {
  id: number;
  username: string;
  fullName: string;
  email: string;
  role: UserRole;
  departmentId: number | null;
  tokenVersion?: number;
  mfaEnabled?: boolean;
  authTimeMs?: number;
  sessionId?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
      sessionId?: string;
      sessionAuthTimeMs?: number;
    }
  }
}

const hasConfiguredSecret =
  Boolean(process.env.SMDR_SESSION_SECRET && process.env.SMDR_SESSION_SECRET.trim().length >= 16);

if (process.env.NODE_ENV === 'production' && !hasConfiguredSecret) {
  console.warn(
    '[MiCAS] SMDR_SESSION_SECRET is missing or shorter than 16 chars; using an ephemeral in-memory secret (sessions will reset on restart).'
  );
}

const SESSION_SECRET = hasConfiguredSecret
  ? (process.env.SMDR_SESSION_SECRET as string)
  : crypto.randomBytes(32).toString('hex');

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const LOGIN_MAX_IP_FAILURES = 50;
const loginFailures = new Map<string, number[]>();
const ipLoginFailures = new Map<string, number[]>();
let lastLoginMapPruneAt = 0;

function pruneLoginWindow(timestamps: number[], now: number): number[] {
  return timestamps.filter((ts) => now - ts < LOGIN_WINDOW_MS);
}

export function checkLoginRateLimit(
  clientIp: string,
  username: string,
  now = Date.now()
): { allowed: boolean; retryAfterSec: number } {
  const ipKey = clientIp.trim() || 'unknown';
  const userKey = `${ipKey}|${username.trim().toLowerCase()}`;

  const recentIp = pruneLoginWindow(ipLoginFailures.get(ipKey) ?? [], now);
  if (recentIp.length === 0) {
    ipLoginFailures.delete(ipKey);
  } else {
    ipLoginFailures.set(ipKey, recentIp);
  }

  const recentUser = pruneLoginWindow(loginFailures.get(userKey) ?? [], now);
  if (recentUser.length === 0) {
    loginFailures.delete(userKey);
  } else {
    loginFailures.set(userKey, recentUser);
  }

  const ipBlocked = recentIp.length >= LOGIN_MAX_IP_FAILURES;
  const userBlocked = recentUser.length >= LOGIN_MAX_FAILURES;

  if (ipBlocked || userBlocked) {
    const ipRetry = ipBlocked
      ? Math.max(1, Math.ceil((recentIp[0] + LOGIN_WINDOW_MS - now) / 1000))
      : 0;
    const userRetry = userBlocked
      ? Math.max(1, Math.ceil((recentUser[0] + LOGIN_WINDOW_MS - now) / 1000))
      : 0;
    return { allowed: false, retryAfterSec: Math.max(ipRetry, userRetry) };
  }

  return { allowed: true, retryAfterSec: 0 };
}

export function recordLoginFailure(clientIp: string, username: string, now = Date.now()): void {
  const ipKey = clientIp.trim() || 'unknown';
  const userKey = `${ipKey}|${username.trim().toLowerCase()}`;

  const recentUser = pruneLoginWindow(loginFailures.get(userKey) ?? [], now);
  recentUser.push(now);
  loginFailures.set(userKey, recentUser);

  const recentIp = pruneLoginWindow(ipLoginFailures.get(ipKey) ?? [], now);
  recentIp.push(now);
  ipLoginFailures.set(ipKey, recentIp);

  // Prevent unbounded growth on distributed probes or high-cardinality username floods
  const maxEntries = 5000;
  const pruneMap = (map: Map<string, number[]>, allowSweep: boolean) => {
    if (allowSweep && map.size > 2000) {
      for (const [k, tsList] of map.entries()) {
        if (pruneLoginWindow(tsList, now).length === 0) {
          map.delete(k);
        }
      }
    }
    if (map.size > maxEntries) {
      const overflow = map.size - maxEntries;
      let removed = 0;
      for (const k of map.keys()) {
        map.delete(k);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  };
  const shouldSweep = now - lastLoginMapPruneAt >= 10_000 || now < lastLoginMapPruneAt;
  if (shouldSweep) lastLoginMapPruneAt = now;
  pruneMap(loginFailures, shouldSweep);
  pruneMap(ipLoginFailures, shouldSweep);
}

export function clearLoginFailures(clientIp: string, username: string): void {
  const ipKey = clientIp.trim() || 'unknown';
  loginFailures.delete(`${ipKey}|${username.trim().toLowerCase()}`);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(32).toString('hex'));

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    const [salt, expectedHex] = storedHash.split(':');
    if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function getMinPasswordLength(): number {
  const raw = process.env.SMDR_MIN_PASSWORD_LENGTH?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 8 && parsed <= 64) {
      return parsed;
    }
  }
  return process.env.NODE_ENV === 'production' ? 14 : 8;
}

export function getSessionMaxAgeHours(): number {
  const raw = process.env.SMDR_SESSION_MAX_AGE_HOURS?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 72) {
      return parsed;
    }
  }
  return process.env.NODE_ENV === 'production' ? 8 : 12;
}

export function getSessionMaxAgeSec(): number {
  return getSessionMaxAgeHours() * 60 * 60;
}

export function getSessionIdleTimeoutMinutes(): number {
  const raw = process.env.SMDR_SESSION_IDLE_MINUTES?.trim();
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 480) {
      return parsed;
    }
  }
  return process.env.NODE_ENV === 'production' ? 30 : 0;
}

export function isBootstrapTokenConfigured(): boolean {
  return Boolean(process.env.SMDR_BOOTSTRAP_TOKEN?.trim());
}

export function isBootstrapTokenRequired(): boolean {
  return process.env.NODE_ENV === 'production' || isBootstrapTokenConfigured();
}

export function verifyBootstrapToken(provided: unknown): boolean {
  const expected = process.env.SMDR_BOOTSTRAP_TOKEN?.trim() ?? '';
  if (!expected) return process.env.NODE_ENV !== 'production';
  if (typeof provided !== 'string' || !provided.trim()) return false;
  const a = crypto.createHash('sha256').update(provided.trim(), 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function isAdminMfaRequired(): boolean {
  return process.env.SMDR_REQUIRE_ADMIN_MFA === 'true';
}

export function signToken(user: SessionUser, options?: { authTimeMs?: number }): string {
  let tokenVersion = user.tokenVersion;
  if (tokenVersion === undefined) {
    try {
      const row = db.prepare('SELECT token_version FROM users WHERE id = ?').get(user.id) as
        | { token_version: number }
        | undefined;
      tokenVersion = row?.token_version ?? 1;
    } catch {
      tokenVersion = 1;
    }
  }
  const now = Date.now();
  const authTimeMs = options?.authTimeMs ?? now;
  const sid = crypto.randomUUID();
  const expiresAtMs = now + 1000 * getSessionMaxAgeSec();
  try {
    db.prepare('DELETE FROM session_activity WHERE expires_at_ms <= ?').run(now);
    db.prepare(
      'INSERT OR REPLACE INTO session_activity (sid, user_id, last_seen_at_ms, auth_time_ms, expires_at_ms) VALUES (?, ?, ?, ?, ?)'
    ).run(sid, user.id, now, authTimeMs, expiresAtMs);
  } catch {
    // Non-fatal in isolated unit tests without session_activity initialized
  }
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      username: user.username,
      role: user.role,
      // This per-database identifier rotates on restore and first-run reset.
      scope: databaseScope,
      tv: tokenVersion,
      sid,
      iat: authTimeMs,
      exp: expiresAtMs,
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifiedSession(
  token: string,
  options?: { touchIdle?: boolean }
): { user: SessionUser; expiresAt: number; digest: string; sid?: string } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  let parsed: { sub: number; scope: string; tv: number; sid?: string; iat?: number; exp: number };
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const now = Date.now();
  if (!parsed || !databaseScope || parsed.scope !== databaseScope || !Number.isSafeInteger(parsed.sub)
      || !Number.isSafeInteger(parsed.exp) || parsed.exp <= now) return null;
  const digest = crypto.createHash('sha256').update(token).digest('hex');
  const row = db
    .prepare(`SELECT id, username, full_name, email, role, department_id, token_version, active, mfa_enabled
      FROM users WHERE id = ? AND NOT EXISTS (SELECT 1 FROM revoked_sessions WHERE token_digest = ?)`)
    .get(parsed.sub, digest) as
    | {
        id: number;
        username: string;
        full_name: string;
        email: string;
        role: UserRole;
        department_id: number | null;
        token_version: number;
        active: number;
        mfa_enabled: number;
      }
    | undefined;
  if (!row || !row.active) return null;
  if (parsed.tv !== row.token_version) {
    return null;
  }

  let authTimeMs = Number.isSafeInteger(parsed.iat) ? (parsed.iat as number) : now;
  const idleMinutes = getSessionIdleTimeoutMinutes();
  const sid = typeof parsed.sid === 'string' && parsed.sid.length > 0 ? parsed.sid : undefined;
  if (sid) {
    try {
      const activity = db
        .prepare('SELECT last_seen_at_ms, auth_time_ms FROM session_activity WHERE sid = ? AND user_id = ?')
        .get(sid, row.id) as { last_seen_at_ms: number; auth_time_ms: number } | undefined;
      if (activity) {
        if (idleMinutes > 0 && now - activity.last_seen_at_ms > idleMinutes * 60_000) {
          db.prepare('DELETE FROM session_activity WHERE sid = ?').run(sid);
          db.prepare('DELETE FROM revoked_sessions WHERE expires_at_ms <= ?').run(now);
          db.prepare('INSERT OR IGNORE INTO revoked_sessions (token_digest, expires_at_ms) VALUES (?, ?)').run(digest, parsed.exp);
          return null;
        }
        authTimeMs = activity.auth_time_ms;
        if (options?.touchIdle !== false && now - activity.last_seen_at_ms >= 60_000) {
          db.prepare('UPDATE session_activity SET last_seen_at_ms = ? WHERE sid = ?').run(now, sid);
        }
      } else if (options?.touchIdle !== false) {
        db.prepare(
          'INSERT OR IGNORE INTO session_activity (sid, user_id, last_seen_at_ms, auth_time_ms, expires_at_ms) VALUES (?, ?, ?, ?, ?)'
        ).run(sid, row.id, now, authTimeMs, parsed.exp);
      }
    } catch {
      // Tolerate isolated DBs without session_activity table
    }
  }

  const user: SessionUser = {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    email: row.email,
    role: row.role,
    departmentId: row.department_id,
    tokenVersion: row.token_version,
    mfaEnabled: Boolean(row.mfa_enabled),
    authTimeMs,
    sessionId: sid,
  };
  return { user, expiresAt: parsed.exp, digest, sid };
}

export function verifyToken(token: string): SessionUser | null {
  return verifiedSession(token)?.user ?? null;
}

// Signing out one browser must not revoke another browser or store session credentials.
export function revokeSession(token: string): void {
  db.transaction(() => {
    const session = verifiedSession(token, { touchIdle: false });
    if (!session) return;
    db.prepare('DELETE FROM revoked_sessions WHERE expires_at_ms <= ?').run(Date.now());
    db.prepare('INSERT OR IGNORE INTO revoked_sessions (token_digest, expires_at_ms) VALUES (?, ?)').run(session.digest, session.expiresAt);
    if (session.sid) {
      db.prepare('DELETE FROM session_activity WHERE sid = ?').run(session.sid);
    }
    logAudit(session.user.username, 'LOGOUT', 'session', session.user.id, 'User signed out');
  }).immediate();
}

export function hasAdminUser(): boolean {
  const row = db
    .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'Super Administrator' AND active = 1")
    .get() as { cnt: number };
  return row.cnt > 0;
}

export function envPasscodeConfigured(): boolean {
  return process.env.NODE_ENV !== 'production' && Boolean(process.env.ADMIN_PASSCODE?.trim());
}

export function logAudit(
  username: string,
  action: string,
  entityType: string,
  entityId: string | number | null,
  details: string,
  connection = db
): void {
  connection.prepare(
    'INSERT INTO audit_logs (username, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?)'
  ).run(username, action, entityType, entityId !== null ? String(entityId) : null, details);
}

export const SESSION_COOKIE_NAME = 'smdr_session';

export type SecurityEventNotifier = (event: {
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  details?: Record<string, string | number | boolean | null>;
}) => void;

let securityEventNotifier: SecurityEventNotifier | null = null;

export function setSecurityEventNotifier(notifier: SecurityEventNotifier | null): void {
  securityEventNotifier = notifier;
}

export function notifySecurityEvent(opts: {
  username: string;
  action: string;
  entityType: string;
  entityId: string | number | null;
  details: string;
  severity?: 'info' | 'warning' | 'critical';
  title?: string;
}): void {
  if (!securityEventNotifier) return;
  try {
    securityEventNotifier({
      severity: opts.severity ?? 'warning',
      title: opts.title ?? `Security Event: ${opts.action}`,
      message: opts.details,
      details: {
        Actor: opts.username,
        Action: opts.action,
        Target: opts.entityId !== null ? `${opts.entityType}#${opts.entityId}` : opts.entityType,
      },
    });
  } catch {
    // Never break auth flows on notification enqueue failure
  }
}

export function recordSecurityEvent(opts: {
  username: string;
  action: string;
  entityType: string;
  entityId: string | number | null;
  details: string;
  severity?: 'info' | 'warning' | 'critical';
  notify?: boolean;
  title?: string;
}): void {
  try {
    logAudit(opts.username, opts.action, opts.entityType, opts.entityId, opts.details);
  } catch {
    // Do not interrupt request handling if audit logging fails in degraded state
  }
  if (opts.notify !== false) {
    notifySecurityEvent(opts);
  }
}

export function isHttpsRequest(req: Request): boolean {
  // Express considers X-Forwarded-Proto only for the configured trusted proxy.
  return req.secure;
}

function buildSessionCookieHeader(req: Request, value: string, maxAgeSec: number): string {
  const base = `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly`;
  if (isHttpsRequest(req)) {
    return `${base}; Secure; SameSite=None; Partitioned`;
  }
  return `${base}; SameSite=Lax`;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  res.append('Set-Cookie', buildSessionCookieHeader(req, token, getSessionMaxAgeSec()));
}

export function clearSessionCookie(req: Request, res: Response): void {
  res.append('Set-Cookie', buildSessionCookieHeader(req, '', 0));
}

export function extractCookieToken(req: Request, cookieName = SESSION_COOKIE_NAME): string | null {
  const rawCookie = req.headers.cookie;
  if (!rawCookie) return null;
  for (const part of rawCookie.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name !== cookieName) continue;
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!rawVal) return null;
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return rawVal;
    }
  }
  return null;
}

function isLoopbackRemoteAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const normalized = addr.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === '::ffff:127.0.0.1';
}

export function verifyCookieCsrf(req: Request): boolean {
  const allowedHosts = new Set<string>();
  if (isLoopbackRemoteAddress(req.socket?.remoteAddress)) {
    const fwdHost = req.get('x-forwarded-host');
    if (fwdHost) {
      const first = fwdHost.split(',')[0].trim().toLowerCase();
      if (first) allowedHosts.add(first);
    }
  }
  const host = req.get('host');
  if (host) {
    allowedHosts.add(host.trim().toLowerCase());
  }

  const origin = req.get('origin');
  if (origin) {
    try {
      const parsedOrigin = new URL(origin);
      return allowedHosts.size > 0 && allowedHosts.has(parsedOrigin.host.toLowerCase());
    } catch {
      return false;
    }
  }

  // If Origin is omitted (e.g. non-browser client), require explicit X-Requested-With custom header
  const requestedWith = req.get('x-requested-with');
  return Boolean(requestedWith && requestedWith.trim().length > 0);
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  let authMethod: 'bearer' | 'cookie' | null = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
    authMethod = 'bearer';
  } else {
    token = extractCookieToken(req);
    if (token) {
      authMethod = 'cookie';
    }
  }

  if (!token || !authMethod) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  if (authMethod === 'cookie' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    if (!verifyCookieCsrf(req)) {
      res.status(403).json({ error: 'Cross-origin request blocked' });
      return;
    }
  }

  const user = verifyToken(token);
  if (!user) {
    if (authMethod === 'cookie') {
      clearSessionCookie(req, res);
    }
    res.status(401).json({ error: 'Invalid or expired session token' });
    return;
  }
  req.user = user;
  req.sessionId = user.sessionId;
  req.sessionAuthTimeMs = user.authTimeMs;
  next();
}

export function requireRecentAuth(maxAgeSec = 600) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const authTimeMs = req.sessionAuthTimeMs ?? req.user.authTimeMs ?? 0;
    if (Date.now() - authTimeMs > maxAgeSec * 1000) {
      res.status(403).json({
        error: 'Recent authentication required for this sensitive operation.',
        reauthRequired: true,
      });
      return;
    }
    next();
  };
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.user.role === 'Super Administrator' || allowedRoles.includes(req.user.role)) {
      next();
      return;
    }
    res.status(403).json({ error: 'Insufficient permissions for this action' });
  };
}
