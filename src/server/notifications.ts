import { logAudit, setSecurityEventNotifier } from './auth.ts';
import { decryptSecret, encryptSecret, isSecretsKeyConfigured } from './secrets.ts';
import { snapshotRevision } from './revision.ts';
import { submitSendmailMessage } from './sendmail.ts';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { lstat, readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import { db, isDatabaseRestoreInProgress, REPORTS_DIR, runDatabaseTask } from './db.ts';

export type NotificationEventType = 'report' | 'alert' | 'collector' | 'test';
export type WebhookFormat = 'json' | 'slack' | 'teams';
export type SmtpSecurityMode = 'none' | 'starttls' | 'smtps';
export type DeliveryStatus = 'pending' | 'retrying' | 'sent' | 'failed';
export type DeliveryChannel = 'smtp' | 'sendmail' | 'webhook';

export interface SmtpSettingsPublic {
  revision: string;
  enabled: boolean;
  host: string;
  port: number;
  security: SmtpSecurityMode;
  username: string;
  fromAddress: string;
  alertRecipients: string;
  hasPassword: boolean;
  passwordSource: 'env' | 'stored' | 'none' | 'unavailable';
  sendmailFallbackConfigured: boolean;
  secretsKeyConfigured: boolean;
}

interface SmtpSettingsInternal extends Omit<SmtpSettingsPublic, 'revision' | 'hasPassword' | 'passwordSource' | 'sendmailFallbackConfigured' | 'secretsKeyConfigured'> {
  password: string | null;
  passwordSource: 'env' | 'stored' | 'none' | 'unavailable';
}

export interface WebhookPublic {
  revision?: string;
  id: number;
  name: string;
  url: string;
  format: WebhookFormat;
  events: NotificationEventType[];
  enabled: boolean;
  hasSecret: boolean;
  secretSource: 'stored' | 'env' | 'none' | 'unavailable';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface WebhookRow {
  id: number;
  name: string;
  url: string;
  format: WebhookFormat;
  events_json: string;
  signing_secret_enc: string | null;
  enabled: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface NotificationDeliveryRow {
  id: number;
  channel: DeliveryChannel;
  webhook_id: number | null;
  event_type: NotificationEventType;
  source_id: string | null;
  target: string;
  subject: string;
  payload_json: string;
  attachment_filename: string | null;
  status: DeliveryStatus;
  attempts: number;
  max_attempts: number;
  manual_retries: number;
  next_attempt_at: string;
  last_error: string | null;
  response_code: number | null;
  created_at: string;
  sent_at: string | null;
  retired_at: string | null;
  updated_at: string;
}

const notificationPayload = z.object({
  eventType: z.enum(['report', 'alert', 'collector', 'test']),
  title: z.string(),
  severity: z.enum(['info', 'warning', 'critical']),
  message: z.string(),
  occurredAt: z.string().min(1),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});
export type NotificationPayload = z.infer<typeof notificationPayload>;

const DEFAULT_MAX_ATTEMPTS = 3;
const RETRY_BACKOFF_SECONDS = [30, 120, 600];

export { decryptSecret, encryptSecret };

export function shouldEnforceSecureNotifications(): boolean {
  if (process.env.SMDR_REQUIRE_SECURE_NOTIFICATIONS === 'false') return false;
  if (process.env.SMDR_REQUIRE_SECURE_NOTIFICATIONS === 'true') return true;
  return process.env.NODE_ENV === 'production';
}

export function parseEmailList(value: string): string[] | null {
  const trimmed = value.trim();
  if (!trimmed) return [];
  const addresses = trimmed.split(/[;,]/).map((a) => a.trim()).filter(Boolean);
  if (addresses.length > 20) return null;
  const emailRegex = /^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i;
  const valid = addresses.every((address) => {
    if (address.length > 254 || !emailRegex.test(address)) return false;
    const at = address.indexOf('@');
    const local = address.slice(0, at);
    return local.length >= 1 && local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..');
  });
  if (!valid) return null;
  return [...new Set(addresses.map((a) => a.toLowerCase()))];
}

export function isSingleEmailAddress(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /[;,]/.test(trimmed)) return false;
  const parsed = parseEmailList(trimmed);
  return parsed !== null && parsed.length === 1 && parsed[0] === trimmed.toLowerCase();
}

function getSetting(key: string): string {
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? '';
}

function setSetting(key: string, value: string): void {
  db.prepare(
    "INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))"
  ).run(key, value);
}

export class SmtpSettingsError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const smtpSettingsSchema = z.object({
  expectedRevision: z.string().max(36).optional(),
  enabled: z.boolean(),
  host: z.string().trim().max(255),
  port: z.number().int().min(1).max(65535),
  security: z.enum(['none', 'starttls', 'smtps']),
  username: z.string().trim().max(255),
  password: z.string().max(500).optional(),
  clearPassword: z.boolean().optional(),
  fromAddress: z.string().trim().max(255),
  alertRecipients: z.string().trim().max(1000),
});

export class WebhookRequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const webhookReviewSchema = z.object({ expectedRevision: z.string().length(64).optional() });
export const webhookInputSchema = webhookReviewSchema.extend({
  name: z.string().trim().min(1, 'Webhook name is required.').max(100),
  url: z.string().trim().min(1, 'Webhook URL is required.').max(1000),
  format: z.enum(['json', 'slack', 'teams']),
  events: z.array(z.enum(['report', 'alert', 'collector'])).min(1, 'Select at least one event type.'),
  enabled: z.boolean().default(true),
  signingSecret: z.string().max(500).optional(),
  clearSecret: z.boolean().optional(),
});

function getSmtpSettingsInternal(): SmtpSettingsInternal {
  const enabled = getSetting('notif_smtp_enabled') === '1';
  const host = getSetting('notif_smtp_host');
  const portRaw = Number(getSetting('notif_smtp_port'));
  const port = Number.isInteger(portRaw) && portRaw >= 1 && portRaw <= 65535 ? portRaw : 587;
  const securityRaw = getSetting('notif_smtp_security');
  const security: SmtpSecurityMode =
    securityRaw === 'none' || securityRaw === 'smtps' || securityRaw === 'starttls' ? securityRaw : 'starttls';
  const username = getSetting('notif_smtp_username');
  const fromAddress = getSetting('notif_smtp_from') || (process.env.SMDR_REPORT_FROM?.trim() ?? '');
  const alertRecipients = getSetting('notif_alert_recipients');

  const envPass = process.env.SMDR_SMTP_PASSWORD?.trim() || '';
  if (envPass) {
    return { enabled, host, port, security, username, fromAddress, alertRecipients, password: envPass, passwordSource: 'env' };
  }
  const storedEnc = getSetting('notif_smtp_password_enc');
  const decrypted = decryptSecret(storedEnc);
  if (decrypted) {
    return { enabled, host, port, security, username, fromAddress, alertRecipients, password: decrypted, passwordSource: 'stored' };
  }
  return { enabled, host, port, security, username, fromAddress, alertRecipients, password: null, passwordSource: storedEnc ? 'unavailable' : 'none' };
}

export function getSmtpSettingsPublic(): SmtpSettingsPublic {
  const internal = getSmtpSettingsInternal();
  const sendmailConfigured = Boolean(
    process.env.SMDR_REPORT_SENDMAIL?.trim() &&
      process.env.SMDR_REPORT_FROM?.trim() &&
      isSingleEmailAddress(process.env.SMDR_REPORT_FROM)
  );
  return {
    revision: getSetting('notif_smtp_revision'),
    enabled: internal.enabled,
    host: internal.host,
    port: internal.port,
    security: internal.security,
    username: internal.username,
    fromAddress: internal.fromAddress,
    alertRecipients: internal.alertRecipients,
    hasPassword: Boolean(internal.password),
    passwordSource: internal.passwordSource,
    sendmailFallbackConfigured: sendmailConfigured,
    secretsKeyConfigured: isSecretsKeyConfigured(),
  };
}

const ALERT_RECIPIENT_REMOVED = 'Recipient removed from alert settings.';

export function saveSmtpSettings(input: z.infer<typeof smtpSettingsSchema>): SmtpSettingsPublic {
  if (input.fromAddress && !isSingleEmailAddress(input.fromAddress)) {
    throw new SmtpSettingsError('From address must be a single valid email address.');
  }
  const recipients = parseEmailList(input.alertRecipients);
  if (!recipients) {
    throw new SmtpSettingsError('Alert recipients must be comma-separated valid email addresses (max 20).');
  }
  if (input.enabled && (!input.host || !input.fromAddress)) {
    throw new SmtpSettingsError('SMTP host and From address are required when SMTP is enabled.');
  }
  if (input.host && (/[\s\r\n\0]/.test(input.host) || isBlockedServiceHostLiteral(input.host))) {
    throw new SmtpSettingsError('SMTP host cannot contain whitespace or target metadata, link-local, unspecified, or multicast addresses.');
  }
  if (input.enabled && input.security === 'none' && shouldEnforceSecureNotifications()) {
    throw new SmtpSettingsError(
      'Encrypted SMTP transport (STARTTLS or SMTPS) is required in production. Set SMDR_REQUIRE_SECURE_NOTIFICATIONS=false only for an isolated relay.'
    );
  }

  return db.transaction(() => {
    if (input.expectedRevision !== undefined && input.expectedRevision !== getSetting('notif_smtp_revision')) {
      throw new SmtpSettingsError('SMTP settings changed. Reload the latest settings and review the recipients before saving.', 409);
    }
    setSetting('notif_smtp_revision', crypto.randomUUID());
    setSetting('notif_smtp_enabled', input.enabled ? '1' : '0');
    setSetting('notif_smtp_host', input.host);
    setSetting('notif_smtp_port', String(input.port));
    setSetting('notif_smtp_security', input.security);
    setSetting('notif_smtp_username', input.username);
    setSetting('notif_smtp_from', input.fromAddress);
    setSetting('notif_alert_recipients', input.alertRecipients);
    // Removing and later re-adding an address must not resurrect old events.
    db.prepare(`UPDATE notification_deliveries SET status='failed', retired_at=datetime('now'),
        last_error=?, updated_at=datetime('now')
      WHERE channel='smtp' AND event_type IN ('alert','collector')
        AND status != 'sent' AND retired_at IS NULL
        AND lower(trim(target)) NOT IN (SELECT value FROM json_each(?))`)
      .run(ALERT_RECIPIENT_REMOVED, JSON.stringify(recipients));

    if (input.clearPassword) {
      setSetting('notif_smtp_password_enc', '');
    } else if (input.password && input.password.length > 0) {
      if (process.env.NODE_ENV === 'production' && !isSecretsKeyConfigured()) {
        throw new SmtpSettingsError(
          'Set SMDR_SECRETS_KEY (at least 16 characters) before saving an SMTP password in production, or supply SMDR_SMTP_PASSWORD via server env.',
          400
        );
      }
      setSetting('notif_smtp_password_enc', encryptSecret(input.password));
    }
    return getSmtpSettingsPublic();
  }).immediate();
}

// Include the encrypted secret so a rotation invalidates open editors even within one second.
function webhookRevision(row: WebhookRow) {
  return snapshotRevision([row.id, row.name, row.url, row.format, row.events_json, row.enabled,
    row.signing_secret_enc, row.updated_at]);
}

function checkWebhookRevision(row: WebhookRow, expected?: string) {
  if (expected !== undefined && expected !== webhookRevision(row)) {
    throw new WebhookRequestError('Webhook changed. Reload and review the latest destination before continuing.', 409);
  }
}

function webhookEvents(row: WebhookRow): NotificationEventType[] {
  try {
    const parsed: unknown = JSON.parse(row.events_json);
    return Array.isArray(parsed) ? parsed.filter((e): e is NotificationEventType =>
      e === 'report' || e === 'alert' || e === 'collector') : [];
  } catch {
    return [];
  }
}

function mapWebhookRow(row: WebhookRow, editable = true): WebhookPublic {
  const events = webhookEvents(row);
  const hasStoredSecret = Boolean(decryptSecret(row.signing_secret_enc));
  const hasEnvSecret = Boolean(process.env.SMDR_WEBHOOK_SECRET?.trim());
  const secretSource: WebhookPublic['secretSource'] = hasStoredSecret ? 'stored'
    : row.signing_secret_enc ? 'unavailable' : hasEnvSecret ? 'env' : 'none';
  return {
    id: row.id,
    name: row.name,
    url: editable ? row.url : maskUrlTarget(row.url),
    revision: editable ? webhookRevision(row) : undefined,
    format: row.format,
    events,
    enabled: Boolean(row.enabled),
    hasSecret: secretSource === 'env' || secretSource === 'stored',
    secretSource,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listWebhooks(includeEndpoint = false): WebhookPublic[] {
  const rows = db.prepare('SELECT * FROM notification_webhooks ORDER BY id DESC').all() as WebhookRow[];
  return rows.map(row => mapWebhookRow(row, includeEndpoint));
}

function isAlwaysBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 127) return true; // Unspecified & loopback
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateOrBlockedIpv4(ip: string): boolean {
  if (isAlwaysBlockedIpv4(ip)) return true;
  const parts = ip.split('.').map(Number);
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function expandIpv6ToGroups(ip: string): number[] | null {
  const clean = ip.trim().toLowerCase().split('%')[0];
  if (!clean) return null;

  let working = clean;
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1 or ::127.0.0.1) into two hex groups
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.includes('.')) {
    const ipv4Tail = working.slice(lastColon + 1);
    if (net.isIP(ipv4Tail) !== 4) return null;
    const octets = ipv4Tail.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = working.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const missing = parts.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (parts.length === 1 && left.length !== 8)) return null;

  const full = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups = full.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return groups.some((n) => Number.isNaN(n)) ? null : groups;
}

export function isAlwaysBlockedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(normalized);
  if (version === 4) return isAlwaysBlockedIpv4(normalized);
  if (version === 6) {
    const g = expandIpv6ToGroups(normalized);
    if (!g) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g;
    const isZeroPrefix5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
    // Unspecified (::), loopback (::1), and deprecated IPv4-compatible (::/96)
    if (isZeroPrefix5 && g5 === 0) return true;
    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (isZeroPrefix5 && g5 === 0xffff) {
      const ipv4 = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
      return isAlwaysBlockedIpv4(ipv4);
    }
    // NAT64 well-known prefix (64:ff9b::/96)
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true;
    // Discard-only prefix (100::/64)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
    // Teredo (2001:0000::/32) and Documentation (2001:db8::/32)
    if (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8)) return true;
    // 6to4 (2002::/16)
    if (g0 === 0x2002) return true;
    // Link-local (fe80::/10)
    if ((g0 & 0xffc0) === 0xfe80) return true;
    // Multicast (ff00::/8)
    if ((g0 & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

function isMetadataOrNonRoutableIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // Unspecified
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

export function isMetadataHostname(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  return (
    host === 'metadata' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.metadata.google.internal')
  );
}

/**
 * Blocks cloud metadata, link-local, unspecified, and multicast IPs while
 * permitting loopback (for local SMTP relays / SMDR simulator) and RFC 1918 LANs.
 */
export function isMetadataOrNonRoutableIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(normalized);
  if (version === 4) return isMetadataOrNonRoutableIpv4(normalized);
  if (version === 6) {
    const g = expandIpv6ToGroups(normalized);
    if (!g) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g;
    const isZeroPrefix5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
    // Unspecified (::) — allow loopback (::1)
    if (isZeroPrefix5 && g5 === 0 && g6 === 0 && g7 === 0) return true;
    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (isZeroPrefix5 && g5 === 0xffff) {
      const ipv4 = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
      return isMetadataOrNonRoutableIpv4(ipv4);
    }
    // Link-local (fe80::/10)
    if ((g0 & 0xffc0) === 0xfe80) return true;
    // Multicast (ff00::/8)
    if ((g0 & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export function isBlockedServiceHostLiteral(rawHost: string): boolean {
  const clean = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!clean) return true;
  if (isMetadataHostname(clean)) return true;
  if (net.isIP(clean)) return isMetadataOrNonRoutableIp(clean);
  return false;
}

export function isPrivateOrBlockedIp(ip: string): boolean {
  if (isAlwaysBlockedIp(ip)) return true;
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(normalized);
  if (version === 4) return isPrivateOrBlockedIpv4(normalized);
  if (version === 6) {
    const g = expandIpv6ToGroups(normalized);
    if (!g) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g;
    const isZeroPrefix5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (isZeroPrefix5 && g5 === 0xffff) {
      const ipv4 = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
      return isPrivateOrBlockedIpv4(ipv4);
    }
    // Unique local (fc00::/7)
    if ((g0 & 0xfe00) === 0xfc00) return true;
    return false;
  }
  return true;
}

interface ValidatedWebhookTarget {
  url: URL;
  pinnedAddress?: { address: string; family: 4 | 6 };
}

async function resolveValidatedWebhookTarget(rawUrl: string): Promise<ValidatedWebhookTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new WebhookRequestError('Webhook URL must be a valid http:// or https:// URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new WebhookRequestError('Webhook URL must use https:// or http://.');
  }
  if (parsed.username || parsed.password) {
    throw new WebhookRequestError('Webhook URL must not embed credentials.');
  }

  const allowPrivate = process.env.SMDR_ALLOW_PRIVATE_WEBHOOKS === 'true';
  if (parsed.protocol !== 'https:' && shouldEnforceSecureNotifications() && !allowPrivate) {
    throw new WebhookRequestError(
      'HTTPS webhook URLs are required in production. Set SMDR_REQUIRE_SECURE_NOTIFICATIONS=false only for approved internal HTTP endpoints.'
    );
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  const isAlwaysBlockedHost =
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === 'metadata' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.metadata.google.internal');
  if (isAlwaysBlockedHost || (!allowPrivate && host.endsWith('.internal'))) {
    throw new WebhookRequestError(
      allowPrivate
        ? 'Webhook URL cannot target loopback or metadata hostnames.'
        : 'Webhook URL cannot target loopback or internal hostnames.'
    );
  }

  const isBlockedIp = allowPrivate ? isAlwaysBlockedIp : isPrivateOrBlockedIp;
  const literalVersion = net.isIP(host);
  if (literalVersion) {
    if (isBlockedIp(host)) {
      throw new WebhookRequestError(
        allowPrivate
          ? 'Webhook URL cannot target loopback, link-local, metadata, unspecified, or multicast IP addresses.'
          : 'Webhook URL cannot target private, loopback, or link-local IP addresses.'
      );
    }
    return {
      url: parsed,
      pinnedAddress: { address: host, family: literalVersion === 6 ? 6 : 4 },
    };
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await dns.lookup(host, { all: true });
  } catch {
    throw new WebhookRequestError(`Could not resolve webhook hostname "${host}".`);
  }
  if (resolved.length === 0 || resolved.some((entry) => isBlockedIp(entry.address))) {
    throw new WebhookRequestError(
      allowPrivate
        ? 'Webhook URL resolves to a blocked loopback, link-local, metadata, unspecified, or multicast address.'
        : 'Webhook URL resolves to a blocked private, loopback, or link-local address.'
    );
  }
  const primary = resolved[0];
  const family: 4 | 6 = primary.family === 6 || net.isIP(primary.address) === 6 ? 6 : 4;
  return {
    url: parsed,
    pinnedAddress: { address: primary.address, family },
  };
}

export async function validateWebhookUrl(rawUrl: string): Promise<URL> {
  const target = await resolveValidatedWebhookTarget(rawUrl);
  return target.url;
}

export function buildWebhookBody(format: WebhookFormat, payload: NotificationPayload): Record<string, unknown> {
  const detailLines = Object.entries(payload.details ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}: ${String(v)}`);

  if (format === 'slack') {
    const emoji = payload.severity === 'critical' ? '[CRITICAL]' : payload.severity === 'warning' ? '[WARNING]' : '[INFO]';
    return {
      text: `${emoji} ${payload.title} — ${payload.message}`,
      blocks: [
        {
          type: 'header',
          text: { type: 'plain_text', text: `${emoji} ${payload.title}`.slice(0, 150) },
        },
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `${payload.message}${detailLines.length ? `\n\n${detailLines.map((l) => `• ${l}`).join('\n')}` : ''}` },
        },
        {
          type: 'context',
          elements: [{ type: 'mrkdwn', text: `MiCAS · ${payload.eventType.toUpperCase()} · ${payload.occurredAt}` }],
        },
      ],
    };
  }

  if (format === 'teams') {
    const themeColor = payload.severity === 'critical' ? 'DC2626' : payload.severity === 'warning' ? 'D97706' : '2563EB';
    return {
      '@type': 'MessageCard',
      '@context': 'https://schema.org/extensions',
      themeColor,
      summary: payload.title,
      title: payload.title,
      text: payload.message,
      sections: [
        {
          facts: [
            { name: 'Event', value: payload.eventType.toUpperCase() },
            { name: 'Severity', value: payload.severity.toUpperCase() },
            { name: 'Time', value: payload.occurredAt },
            ...Object.entries(payload.details ?? {})
              .filter(([, v]) => v !== null && v !== undefined && v !== '')
              .map(([k, v]) => ({ name: k, value: String(v) })),
          ],
        },
      ],
    };
  }

  return {
    source: 'MiCAS',
    event: payload.eventType,
    severity: payload.severity,
    title: payload.title,
    message: payload.message,
    occurredAt: payload.occurredAt,
    details: payload.details ?? {},
  };
}

export function signWebhookBody(bodyText: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(bodyText, 'utf8').digest('hex')}`;
}

function getWebhookSigningSecret(row: WebhookRow): string | null {
  const stored = decryptSecret(row.signing_secret_enc);
  if (stored) return stored;
  if (row.signing_secret_enc) {
    throw new Error('Saved webhook signing secret is unavailable. Restore the server key or replace the secret.');
  }
  const envSecret = process.env.SMDR_WEBHOOK_SECRET?.trim();
  return envSecret || null;
}

export async function createWebhook(
  input: z.infer<typeof webhookInputSchema>,
  createdBy: string
): Promise<WebhookPublic> {
  if (input.signingSecret && input.signingSecret.length > 0 && process.env.NODE_ENV === 'production' && !isSecretsKeyConfigured()) {
    throw new WebhookRequestError(
      'Set SMDR_SECRETS_KEY (at least 16 characters) before saving a webhook signing secret in production, or supply SMDR_WEBHOOK_SECRET via server env.',
      400
    );
  }
  const hasEffectiveSecret = Boolean(
    (input.signingSecret && input.signingSecret.trim().length > 0) || process.env.SMDR_WEBHOOK_SECRET?.trim()
  );
  if (input.enabled && shouldEnforceSecureNotifications() && !hasEffectiveSecret) {
    throw new WebhookRequestError(
      'A webhook signing secret (per webhook or SMDR_WEBHOOK_SECRET) is required when secure notifications are enforced.',
      400
    );
  }
  await validateWebhookUrl(input.url);
  const enc = input.signingSecret && input.signingSecret.length > 0 ? encryptSecret(input.signingSecret) : null;
  return db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO notification_webhooks (name, url, format, events_json, signing_secret_enc, enabled, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.name,
        input.url,
        input.format,
        JSON.stringify(input.events),
        enc,
        input.enabled ? 1 : 0,
        createdBy
      );
    const row = db.prepare('SELECT * FROM notification_webhooks WHERE id = ?').get(Number(info.lastInsertRowid)) as WebhookRow;
    logAudit(createdBy, 'CREATE_NOTIFICATION_WEBHOOK', 'notification_webhooks', row.id,
      `Created ${row.format} webhook "${row.name}" for [${input.events.join(', ')}]`);
    return mapWebhookRow(row);
  }).immediate();
}

// A queued event belongs to the original address and subscription. Detach
// obsolete work so neither the worker nor a manual retry can redirect it.
function retireWebhookDeliveries(id: number, reason: string, keepEvents: string[] = []) {
  db.prepare(`UPDATE notification_deliveries SET webhook_id = NULL, status = 'failed',
      last_error = ?, updated_at = datetime('now')
    WHERE webhook_id = ? AND status != 'sent'
      AND event_type NOT IN (SELECT value FROM json_each(?))`)
    .run(reason, id, JSON.stringify(keepEvents));
}

export async function updateWebhook(
  id: number,
  input: z.infer<typeof webhookInputSchema>,
  username: string
): Promise<WebhookPublic | null> {
  if (!input.clearSecret && input.signingSecret && process.env.NODE_ENV === 'production' && !isSecretsKeyConfigured()) {
    throw new WebhookRequestError(
      'Set SMDR_SECRETS_KEY (at least 16 characters) before saving a webhook signing secret in production, or supply SMDR_WEBHOOK_SECRET via server env.',
      400
    );
  }
  if (input.enabled && input.clearSecret && shouldEnforceSecureNotifications() && !process.env.SMDR_WEBHOOK_SECRET?.trim()) {
    throw new WebhookRequestError(
      'A webhook signing secret (per webhook or SMDR_WEBHOOK_SECRET) is required when secure notifications are enforced.',
      400
    );
  }
  await validateWebhookUrl(input.url);
  return db.transaction(() => {
    const existing = db.prepare('SELECT * FROM notification_webhooks WHERE id = ?').get(id) as WebhookRow | undefined;
    if (!existing) return null;
    checkWebhookRevision(existing, input.expectedRevision);
    const nextSecretEnc = input.clearSecret ? null : input.signingSecret
      ? encryptSecret(input.signingSecret) : existing.signing_secret_enc;
    const hasEffectiveSecret = Boolean(nextSecretEnc || process.env.SMDR_WEBHOOK_SECRET?.trim());
    if (input.enabled && shouldEnforceSecureNotifications() && !hasEffectiveSecret) {
      throw new WebhookRequestError(
        'A webhook signing secret (per webhook or SMDR_WEBHOOK_SECRET) is required when secure notifications are enforced.',
        400
      );
    }
    if (existing.url !== input.url) {
      retireWebhookDeliveries(id, 'Delivery stopped because the webhook URL changed.');
    } else {
      retireWebhookDeliveries(id, 'Delivery stopped because the event subscription was removed.', [...input.events, 'test']);
    }
    const row = db.prepare(
      `UPDATE notification_webhooks
       SET name = ?, url = ?, format = ?, events_json = ?, signing_secret_enc = ?, enabled = ?, updated_at = datetime('now')
       WHERE id = ? RETURNING *`
    ).get(input.name, input.url, input.format, JSON.stringify(input.events), nextSecretEnc, input.enabled ? 1 : 0, id) as WebhookRow;
    logAudit(username, 'UPDATE_NOTIFICATION_WEBHOOK', 'notification_webhooks', row.id,
      `Updated ${row.format} webhook "${row.name}" (enabled=${Boolean(row.enabled)})`);
    return mapWebhookRow(row);
  }).immediate();
}

export function deleteWebhook(id: number, username: string, expectedRevision?: string): boolean {
  return db.transaction(() => {
    const existing = db.prepare('SELECT * FROM notification_webhooks WHERE id = ?').get(id) as WebhookRow | undefined;
    if (!existing) return false;
    checkWebhookRevision(existing, expectedRevision);
    retireWebhookDeliveries(id, 'Delivery stopped because the webhook was removed.');
    logAudit(username, 'DELETE_NOTIFICATION_WEBHOOK', 'notification_webhooks', id, `Deleted webhook #${id}`);
    return db.prepare('DELETE FROM notification_webhooks WHERE id = ?').run(id).changes > 0;
  }).immediate();
}

// Test hooks to verify real delivery, signatures, retries, and backoff without external servers.
type SmtpTransportFn = (opts: {
  settings: SmtpSettingsInternal;
  to: string;
  subject: string;
  text: string;
  attachment?: { filename: string; content: Buffer };
}) => Promise<void>;

type WebhookTransportFn = (opts: {
  url: string;
  headers: Record<string, string>;
  body: string;
}) => Promise<{ status: number; ok: boolean }>;

let smtpTransportOverride: SmtpTransportFn | null = null;
let webhookTransportOverride: WebhookTransportFn | null = null;

export function setNotificationTransportsForTest(overrides: {
  smtp?: SmtpTransportFn | null;
  webhook?: WebhookTransportFn | null;
}): void {
  if ('smtp' in overrides) smtpTransportOverride = overrides.smtp ?? null;
  if ('webhook' in overrides) webhookTransportOverride = overrides.webhook ?? null;
}

async function sendViaSmtp(opts: {
  settings: SmtpSettingsInternal;
  to: string;
  subject: string;
  text: string;
  attachment?: { filename: string; content: Buffer };
}): Promise<void> {
  if (opts.settings.username && opts.settings.passwordSource === 'unavailable') {
    throw new Error('Saved SMTP password is unavailable. Restore the server key or replace the password.');
  }
  if (smtpTransportOverride) {
    await smtpTransportOverride(opts);
    return;
  }
  const { settings } = opts;
  if (!settings.host || !settings.fromAddress) {
    throw new Error('SMTP host and From address must be configured.');
  }
  if (/[\s\r\n\0]/.test(settings.host) || isBlockedServiceHostLiteral(settings.host)) {
    throw new Error('SMTP host cannot target metadata, link-local, unspecified, or multicast addresses.');
  }
  const cleanHost = settings.host.replace(/^\[|\]$/g, '');
  let smtpTargetHost = cleanHost;
  if (!net.isIP(cleanHost)) {
    let resolved: Array<{ address: string; family: number }>;
    try {
      resolved = await dns.lookup(cleanHost, { all: true });
    } catch {
      throw new Error(`Could not resolve SMTP hostname "${cleanHost}".`);
    }
    if (resolved.length === 0 || resolved.some((entry) => isMetadataOrNonRoutableIp(entry.address))) {
      throw new Error('SMTP host resolves to a blocked metadata, link-local, unspecified, or multicast address.');
    }
    smtpTargetHost = resolved[0].address;
  }
  const transporter = nodemailer.createTransport({
    host: smtpTargetHost,
    port: settings.port,
    secure: settings.security === 'smtps',
    requireTLS: settings.security === 'starttls',
    tls: !net.isIP(cleanHost) ? { servername: cleanHost } : undefined,
    auth: settings.username
      ? { user: settings.username, pass: settings.password ?? '' }
      : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  try {
    await transporter.sendMail({
      from: settings.fromAddress,
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
      attachments: opts.attachment ? [opts.attachment] : undefined,
    });
  } finally {
    transporter.close();
  }
}

async function sendViaSendmail(opts: {
  to: string;
  subject: string;
  text: string;
  attachment?: { filename: string; content: Buffer };
}): Promise<boolean> {
  return submitSendmailMessage(
    { ...opts, transportLabel: 'Sendmail transport' },
    isSingleEmailAddress
  );
}

function postPinnedWebhook(
  target: ValidatedWebhookTarget,
  headers: Record<string, string>,
  bodyText: string
): Promise<number> {
  const { url, pinnedAddress } = target;
  const isHttps = url.protocol === 'https:';
  const transport = isHttps ? https : http;
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const bodyBuf = Buffer.from(bodyText, 'utf8');

  return new Promise<number>((resolve, reject) => {
    const reqOpts: https.RequestOptions = {
      protocol: url.protocol,
      hostname,
      port: url.port ? Number(url.port) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: 'POST',
      headers: {
        ...headers,
        Host: url.host,
        'Content-Length': String(bodyBuf.byteLength),
      },
      timeout: 10_000,
    };
    if (isHttps && !net.isIP(hostname)) {
      reqOpts.servername = hostname;
    }
    if (pinnedAddress) {
      reqOpts.lookup = (_host, opts, cb) => {
        if (opts && opts.all) {
          cb(null, [{ address: pinnedAddress.address, family: pinnedAddress.family }]);
          return;
        }
        cb(null, pinnedAddress.address, pinnedAddress.family);
      };
    }

    const req = transport.request(reqOpts, (res) => {
      res.resume();
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        reject(Object.assign(new Error(`Webhook redirect blocked (HTTP ${status}).`), { statusCode: status }));
        return;
      }
      if (status < 200 || status >= 300) {
        reject(Object.assign(new Error(`Webhook returned HTTP ${status}.`), { statusCode: status }));
        return;
      }
      resolve(status);
    });
    req.on('timeout', () => {
      req.destroy(new Error('Webhook request timed out after 10 seconds.'));
    });
    req.on('error', reject);
    req.end(bodyBuf);
  });
}

async function sendViaWebhook(row: WebhookRow, deliveryId: number, payload: NotificationPayload): Promise<number> {
  const transport = webhookTransportOverride;
  const target = await (transport ? null : resolveValidatedWebhookTarget(row.url));
  // DNS can outlive an edit or removal. Recheck the queued destination after
  // the await, with no asynchronous work between this check and dispatch.
  const current = db.prepare(`SELECT w.* FROM notification_webhooks w
    JOIN notification_deliveries d ON d.webhook_id=w.id
    WHERE d.id=? AND d.retired_at IS NULL AND w.id=?`).get(deliveryId, row.id) as WebhookRow | undefined;
  if (!current) throw new Error('Webhook destination no longer available.');
  if (payload.eventType !== 'test' && !webhookEvents(current).includes(payload.eventType)) {
    retireWebhookDeliveries(current.id, 'Delivery stopped because the event subscription was removed.',
      [...webhookEvents(current), 'test']);
    throw new Error('Webhook subscription removed.');
  }
  checkWebhookRevision(current, webhookRevision(row));
  const secret = getWebhookSigningSecret(current);
  const bodyObj = buildWebhookBody(row.format, payload);
  const bodyText = JSON.stringify(bodyObj);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'MiCAS-Notifier/1.0',
    'X-MiCAS-Event': payload.eventType,
    'X-MiCAS-Delivery-Id': String(deliveryId),
  };
  if (secret) {
    headers['X-MiCAS-Signature'] = signWebhookBody(bodyText, secret);
  }

  if (transport) {
    const res = await transport({ url: row.url, headers, body: bodyText });
    if (!res.ok) {
      throw Object.assign(new Error(`Webhook returned HTTP ${res.status}.`), { statusCode: res.status });
    }
    return res.status;
  }

  return postPinnedWebhook(target!, headers, bodyText);
}

export function enqueueDelivery(opts: {
  channel: DeliveryChannel;
  webhookId?: number | null;
  eventType: NotificationEventType;
  sourceId?: string | null;
  target: string;
  subject: string;
  payload: NotificationPayload;
  attachmentFilename?: string | null;
  maxAttempts?: number;
}): number {
  const info = db
    .prepare(
      `INSERT INTO notification_deliveries (
         channel, webhook_id, event_type, source_id, target, subject,
         payload_json, attachment_filename, status, attempts, max_attempts, next_attempt_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, datetime('now'))`
    )
    .run(
      opts.channel,
      opts.webhookId ?? null,
      opts.eventType,
      opts.sourceId ?? null,
      opts.target,
      opts.subject.slice(0, 200),
      JSON.stringify(opts.payload),
      opts.attachmentFilename ?? null,
      opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
    );
  return Number(info.lastInsertRowid);
}

function getEnabledWebhooksForEvent(eventType: NotificationEventType): WebhookRow[] {
  const rows = db.prepare('SELECT * FROM notification_webhooks WHERE enabled = 1 ORDER BY id ASC').all() as WebhookRow[];
  return rows.filter(row => webhookEvents(row).includes(eventType));
}

function maskUrlTarget(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin;
  } catch {
    return 'Webhook';
  }
}

export function enqueueEventNotifications(
  payload: NotificationPayload,
  opts?: { sourceId?: string | null; skipEmail?: boolean }
): number[] {
  if (!db.open) return [];
  const ids: number[] = [];
  const sourceId = opts?.sourceId ?? null;

  if (!opts?.skipEmail) {
    const smtp = getSmtpSettingsInternal();
    const recipients = parseEmailList(smtp.alertRecipients) ?? [];
    if (smtp.enabled && smtp.host && smtp.fromAddress && recipients.length > 0) {
      for (const recipient of recipients) {
        ids.push(
          enqueueDelivery({
            channel: 'smtp',
            eventType: payload.eventType,
            sourceId,
            target: recipient,
            subject: `[MiCAS] ${payload.title}`,
            payload,
          })
        );
      }
    }
  }

  const webhooks = getEnabledWebhooksForEvent(payload.eventType);
  for (const wh of webhooks) {
    ids.push(
      enqueueDelivery({
        channel: 'webhook',
        webhookId: wh.id,
        eventType: payload.eventType,
        sourceId,
        target: `${wh.name} (${maskUrlTarget(wh.url)})`,
        subject: payload.title,
        payload,
      })
    );
  }
  return ids;
}

// Prevent flapping PBX sockets from flooding email/webhooks.
const collectorCooldown = new Map<string, number>();
const COLLECTOR_COOLDOWN_MS = 10 * 60 * 1000;

export function notifyCollectorEvent(
  pbxId: number,
  eventType: 'connected' | 'disconnected',
  message: string
): number[] {
  try {
    if (!db.open) return [];
    const pbx = db
      .prepare('SELECT name, ip_address, smdr_port FROM pbx_systems WHERE id = ?')
      .get(pbxId) as { name: string; ip_address: string; smdr_port: number } | undefined;
    if (!pbx) return [];

    const key = `${pbxId}:${eventType}`;
    const lastSent = collectorCooldown.get(key) ?? 0;
    const now = Date.now();
    if (now - lastSent < COLLECTOR_COOLDOWN_MS) return [];
    if (collectorCooldown.size > 200) {
      for (const [k, ts] of collectorCooldown) {
        if (now - ts >= COLLECTOR_COOLDOWN_MS) collectorCooldown.delete(k);
      }
    }
    collectorCooldown.set(key, now);

    return enqueueEventNotifications(
      {
        eventType: 'collector',
        severity: eventType === 'disconnected' ? 'critical' : 'info',
        title:
          eventType === 'disconnected'
            ? `PBX Collector Disconnected: ${pbx.name}`
            : `PBX Collector Connected: ${pbx.name}`,
        message,
        occurredAt: new Date(now).toISOString(),
        details: {
          PBX: pbx.name,
          Endpoint: `${pbx.ip_address}:${pbx.smdr_port}`,
          State: eventType,
        },
      },
      { sourceId: `pbx:${pbxId}:${eventType}` }
    );
  } catch {
    return [];
  }
}

export function resetCollectorCooldownForTest(): void {
  collectorCooldown.clear();
}

const inFlightDeliveries = new Set<number>();

export function processDeliveryById(deliveryId: number): Promise<NotificationDeliveryRow | null> {
  // Manual retries and test sends also span asynchronous work outside the worker.
  return runDatabaseTask(() => deliver(deliveryId));
}

// Existing queues and restored snapshots may predate recipient retirement.
// Recheck the appropriate recipient list for workers and manual retries.
function isRetiredDelivery(row: NotificationDeliveryRow): boolean {
  if (row.retired_at) return true;
  let recipients: string | undefined;
  let reason: string;
  if (row.channel === 'smtp' && (row.event_type === 'alert' || row.event_type === 'collector')) {
    recipients = getSetting('notif_alert_recipients');
    reason = ALERT_RECIPIENT_REMOVED;
  } else if (row.event_type === 'report' && row.channel !== 'webhook' && row.source_id?.startsWith('schedule-run:')) {
    recipients = db.prepare(`SELECT s.recipients FROM report_schedule_runs r
      JOIN report_schedules s ON s.id=r.schedule_id WHERE r.id=?`)
      .pluck().get(row.source_id.slice('schedule-run:'.length)) as string | undefined;
    reason = 'Recipient removed from report schedule.';
  } else {
    return false;
  }
  if (recipients && parseEmailList(recipients)?.includes(row.target.trim().toLowerCase())) return false;
  db.prepare(`UPDATE notification_deliveries SET status='failed', retired_at=datetime('now'),
    last_error=?, updated_at=datetime('now') WHERE id=?`).run(reason, row.id);
  return true;
}

function invalidDelivery(id: number, reason: string) {
  // Permanent queue errors cannot be fixed by retrying the same stored data.
  return db.prepare(`UPDATE notification_deliveries SET status='failed', retired_at=datetime('now'),
    updated_at=datetime('now'), response_code=NULL, last_error=? WHERE id=? RETURNING *`)
    .get(reason, id) as NotificationDeliveryRow;
}

async function readReportAttachment(filename: string) {
  if (path.basename(filename) !== filename || filename.includes('\\')) throw new Error('Invalid report attachment name.');
  const file = path.resolve(REPORTS_DIR, filename);
  if (path.dirname(file) !== path.resolve(REPORTS_DIR)) throw new Error('Invalid report attachment path.');
  try {
    if ((await lstat(file)).isFile()) return { filename, content: await readFile(file) };
  } catch {
    // The filesystem error includes the installation path. Keep it out of the delivery log.
  }
  throw new Error('Report attachment unavailable. Check the export archive before retrying.');
}

async function deliver(deliveryId: number): Promise<NotificationDeliveryRow | null> {
  if (inFlightDeliveries.has(deliveryId)) {
    return (db.prepare('SELECT * FROM notification_deliveries WHERE id = ?').get(deliveryId) as NotificationDeliveryRow | undefined) ?? null;
  }
  const row = db
    .prepare('SELECT * FROM notification_deliveries WHERE id = ?')
    .get(deliveryId) as NotificationDeliveryRow | undefined;
  if (!row || row.status === 'sent') return row ?? null;
  if (isRetiredDelivery(row)) {
    return db.prepare('SELECT * FROM notification_deliveries WHERE id=?').get(deliveryId) as NotificationDeliveryRow;
  }

  inFlightDeliveries.add(deliveryId);
  try {
    if (!['smtp', 'sendmail', 'webhook'].includes(row.channel)) {
      return invalidDelivery(deliveryId, 'Unsupported delivery channel.');
    }
    if (row.channel !== 'webhook' && !isSingleEmailAddress(row.target)) {
      return invalidDelivery(deliveryId, 'Invalid delivery recipient.');
    }
    let payload: NotificationPayload;
    try {
      payload = notificationPayload.parse(JSON.parse(row.payload_json));
    } catch {
      return invalidDelivery(deliveryId, 'Corrupted delivery payload.');
    }
    if (payload.eventType !== row.event_type) {
      return invalidDelivery(deliveryId, 'Delivery event does not match the stored payload.');
    }

  let attachment: { filename: string; content: Buffer } | undefined;
  try {
    if (row.attachment_filename) {
      attachment = await readReportAttachment(row.attachment_filename);
      // A recipient can be removed while the attachment is being read.
      const current = db.prepare('SELECT * FROM notification_deliveries WHERE id=?').get(deliveryId) as NotificationDeliveryRow;
      if (!current || current.retired_at) return current ?? null;
    }

    const detailLines = Object.entries(payload.details ?? {})
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(([k, v]) => `${k}: ${String(v)}`);
    const bodyText = [
      payload.title,
      '',
      payload.message,
      ...(detailLines.length ? ['', ...detailLines] : []),
      '',
      `Event: ${payload.eventType.toUpperCase()} | Severity: ${payload.severity.toUpperCase()} | Time: ${payload.occurredAt}`,
    ].join('\n');

    let responseCode: number | null = null;
    if (row.channel === 'smtp') {
      const smtp = getSmtpSettingsInternal();
      if (!smtp.enabled) throw new Error('SMTP delivery is disabled.');
      await sendViaSmtp({ settings: smtp, to: row.target, subject: row.subject, text: bodyText, attachment });
    } else if (row.channel === 'sendmail') {
      const sent = await sendViaSendmail({ to: row.target, subject: row.subject, text: bodyText, attachment });
      if (!sent) throw new Error('Local sendmail transport is not configured.');
    } else if (row.channel === 'webhook') {
      if (!row.webhook_id) throw new Error('Webhook endpoint was removed.');
      const wh = db.prepare('SELECT * FROM notification_webhooks WHERE id = ?').get(row.webhook_id) as WebhookRow | undefined;
      if (!wh) throw new Error('Webhook endpoint no longer exists.');
      if (!wh.enabled && row.event_type !== 'test') throw new Error('Webhook endpoint is disabled.');
      responseCode = await sendViaWebhook(wh, deliveryId, payload);
    }

    db.prepare(
      `UPDATE notification_deliveries
       SET status = 'sent', attempts = attempts + 1, last_error = NULL,
           response_code = ?, sent_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ?`
    ).run(responseCode, deliveryId);
  } catch (err) {
    const nextAttempts = row.attempts + 1;
    const statusCode = typeof (err as { statusCode?: number })?.statusCode === 'number'
      ? (err as { statusCode: number }).statusCode
      : null;
    const errMessage = err instanceof Error ? err.message.slice(0, 400) : 'Delivery failed.';
    // A destination can be retired while the transport is awaiting a response.
    const destination = db.prepare('SELECT webhook_id, retired_at FROM notification_deliveries WHERE id=?')
      .get(deliveryId) as Pick<NotificationDeliveryRow, 'webhook_id' | 'retired_at'> | undefined;
    if (!destination) {
      return null;
    }
    if (destination.retired_at || (row.channel === 'webhook' && !destination.webhook_id)) {
      const removedMessage = row.channel === 'webhook'
        ? 'Webhook endpoint was removed.'
        : 'Delivery recipient was removed.';
      db.prepare(`UPDATE notification_deliveries SET status='failed', attempts=?,
        last_error=COALESCE(last_error, ?), updated_at=datetime('now') WHERE id=?`)
        .run(nextAttempts, removedMessage, deliveryId);
    } else if (nextAttempts >= row.max_attempts) {
      db.prepare(
        `UPDATE notification_deliveries
         SET status = 'failed', attempts = ?, last_error = ?, response_code = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextAttempts, errMessage, statusCode, deliveryId);
    } else {
      const delaySec = RETRY_BACKOFF_SECONDS[Math.min(nextAttempts - 1, RETRY_BACKOFF_SECONDS.length - 1)];
      db.prepare(
        `UPDATE notification_deliveries
         SET status = 'retrying', attempts = ?, last_error = ?, response_code = ?,
             next_attempt_at = datetime('now', ?), updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextAttempts, errMessage, statusCode, `+${delaySec} seconds`, deliveryId);
    }
  }

    return db.prepare('SELECT * FROM notification_deliveries WHERE id = ?').get(deliveryId) as NotificationDeliveryRow;
  } finally {
    inFlightDeliveries.delete(deliveryId);
  }
}

export async function processDueNotificationDeliveries(limit = 25, signal?: AbortSignal): Promise<number> {
  if (!db.open || isDatabaseRestoreInProgress()) return 0;
  const due = db
    .prepare(
      `SELECT id FROM notification_deliveries
       WHERE status IN ('pending', 'retrying') AND next_attempt_at <= datetime('now')
       ORDER BY next_attempt_at ASC, id ASC
       LIMIT ?`
    )
    .all(limit) as Array<{ id: number }>;

  // An operator may have sent or rescheduled a later item while we awaited an earlier one.
  const stillDue = db.prepare(`SELECT 1 FROM notification_deliveries
    WHERE id = ? AND status IN ('pending', 'retrying') AND next_attempt_at <= datetime('now')`);
  let processed = 0;
  for (const item of due) {
    if (signal?.aborted || !db.open || isDatabaseRestoreInProgress()) break;
    if (inFlightDeliveries.has(item.id) || !stillDue.get(item.id)) continue;
    await processDeliveryById(item.id);
    processed++;
  }
  return processed;
}

type DeliverySummary = Omit<NotificationDeliveryRow, 'payload_json'>;

function deliveryRevision(row: DeliverySummary) {
  return snapshotRevision([row.id, row.channel, row.event_type, row.target, row.webhook_id, row.source_id,
    row.status, row.attempts, row.manual_retries, row.max_attempts, row.next_attempt_at, row.updated_at, row.retired_at]);
}

export async function retryDeliveryManually(deliveryId: number, username?: string, expectedRevision?: string): Promise<NotificationDeliveryRow | null> {
  const result = db.transaction(() => {
    const existing = db.prepare('SELECT * FROM notification_deliveries WHERE id = ?')
      .get(deliveryId) as NotificationDeliveryRow | undefined;
    if (!existing) return null;
    if (inFlightDeliveries.has(deliveryId)) return 'Delivery is already in progress.';
    if (existing.status === 'sent') return 'This delivery was already sent.';
    if (expectedRevision !== undefined && expectedRevision !== deliveryRevision(existing)) {
      return 'Delivery changed. Review the latest attempt before retrying.';
    }
    // Return conflicts so retirement of a legacy recipient is committed.
    if (isRetiredDelivery(existing)) {
      if (existing.retired_at) return existing.last_error || 'This delivery is no longer eligible for retry.';
      return existing.event_type === 'report' ? 'This recipient was removed from the schedule.' : ALERT_RECIPIENT_REMOVED;
    }
    if (existing.channel === 'webhook' && !existing.webhook_id) return 'The original webhook destination is no longer available.';

    db.prepare(`UPDATE notification_deliveries
      SET status='pending', attempts=0, manual_retries=manual_retries+1,
          last_error=NULL, response_code=NULL, next_attempt_at=datetime('now'), updated_at=datetime('now')
      WHERE id=?`).run(deliveryId);
    if (username) logAudit(username, 'RETRY_NOTIFICATION_DELIVERY', 'notification_deliveries', deliveryId,
      `Requested manual retry of ${existing.channel} delivery #${deliveryId} after ${existing.attempts} attempt(s).`);
    return true;
  }).immediate();
  if (result === null) return null;
  if (typeof result === 'string') throw Object.assign(new Error(result), { status: 409 });
  return processDeliveryById(deliveryId);
}

export async function sendTestSmtp(recipient: string, expectedRevision: string | undefined, username: string): Promise<NotificationDeliveryRow> {
  const normalized = parseEmailList(recipient);
  if (!normalized || normalized.length !== 1) {
    throw new SmtpSettingsError('Provide a single valid recipient email address for the test.');
  }
  const id = db.transaction(() => {
    if (expectedRevision !== undefined && expectedRevision !== getSetting('notif_smtp_revision')) {
      throw new SmtpSettingsError('SMTP settings changed. Reload and review them before sending a test.', 409);
    }
    const smtp = getSmtpSettingsInternal();
    if (!smtp.enabled || !smtp.host || !smtp.fromAddress) {
      throw new SmtpSettingsError('Enable and save SMTP host and From address before sending a test email.');
    }
    const deliveryId = enqueueDelivery({
      channel: 'smtp',
      eventType: 'test',
      target: normalized[0],
      subject: '[MiCAS] SMTP Delivery Test',
      payload: {
        eventType: 'test',
        severity: 'info',
        title: 'SMTP Delivery Test',
        message: 'This is a test message confirming your MiCAS SMTP notification configuration.',
        occurredAt: new Date().toISOString(),
      },
      maxAttempts: 1,
    });
    logAudit(username, 'TEST_SMTP_DELIVERY', 'notification_deliveries', deliveryId,
      `Requested SMTP test delivery #${deliveryId}.`);
    return deliveryId;
  }).immediate();
  return (await processDeliveryById(id)) as NotificationDeliveryRow;
}

export async function sendTestWebhook(webhookId: number, expectedRevision?: string, username?: string): Promise<NotificationDeliveryRow> {
  const id = db.transaction(() => {
    const wh = db.prepare('SELECT * FROM notification_webhooks WHERE id = ?').get(webhookId) as WebhookRow | undefined;
    if (!wh) throw new WebhookRequestError('Webhook endpoint not found.', 404);
    checkWebhookRevision(wh, expectedRevision);
    const deliveryId = enqueueDelivery({
      channel: 'webhook',
      webhookId: wh.id,
      eventType: 'test',
      target: `${wh.name} (${maskUrlTarget(wh.url)})`,
      subject: 'MiCAS Webhook Delivery Test',
      payload: {
        eventType: 'test',
        severity: 'info',
        title: 'Webhook Delivery Test',
        message: `Test notification dispatched from MiCAS to "${wh.name}".`,
        occurredAt: new Date().toISOString(),
        details: { Format: wh.format.toUpperCase() },
      },
      maxAttempts: 1,
    });
    if (username) logAudit(username, 'TEST_WEBHOOK_DELIVERY', 'notification_deliveries', deliveryId,
      `Requested test for webhook #${webhookId}`);
    return deliveryId;
  }).immediate();
  return (await processDeliveryById(id)) as NotificationDeliveryRow;
}

export function listNotificationDeliveries(opts: {
  status?: string;
  channel?: string;
  eventType?: string;
  limit?: number;
  offset?: number;
}): { items: (DeliverySummary & { revision: string })[]; total: number; counts: Record<DeliveryStatus, number> } {
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (opts.status && ['pending', 'retrying', 'sent', 'failed'].includes(opts.status)) {
    conditions.push('status = ?');
    params.push(opts.status);
  }
  if (opts.channel && ['smtp', 'sendmail', 'webhook'].includes(opts.channel)) {
    conditions.push('channel = ?');
    params.push(opts.channel);
  }
  if (opts.eventType && ['report', 'alert', 'collector', 'test'].includes(opts.eventType)) {
    conditions.push('event_type = ?');
    params.push(opts.eventType);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50));

  const countRows = db.prepare(`SELECT status, COUNT(*) as c FROM notification_deliveries ${whereSql} GROUP BY status`)
    .all(...params) as Array<{ status: DeliveryStatus; c: number }>;
  const total = countRows.reduce((sum, row) => sum + row.c, 0);
  const offset = Math.min(Math.max(0, opts.offset ?? 0), Math.max(0, Math.ceil(total / limit) - 1) * limit);
  const items = db.prepare(`
    SELECT id, channel, webhook_id, event_type, source_id, target, subject, attachment_filename,
           status, attempts, max_attempts, manual_retries, next_attempt_at, last_error, response_code, created_at, updated_at, sent_at, retired_at
    FROM notification_deliveries ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?
  `).all(...params, limit, offset) as DeliverySummary[];

  const counts: Record<DeliveryStatus, number> = { pending: 0, retrying: 0, sent: 0, failed: 0 };
  for (const r of countRows) {
    if (r.status in counts) counts[r.status] = r.c;
  }

  return { items: items.map(item => ({ ...item, revision: deliveryRevision(item) })), total, counts };
}

export function isSmtpEnabled(): boolean {
  const s = getSmtpSettingsInternal();
  return Boolean(s.enabled && s.host && s.fromAddress);
}

let workerTimer: ReturnType<typeof setInterval> | undefined;
let activeBatch: AbortController | undefined;

export function startNotificationWorker(): void {
  if (workerTimer) return;
  const tick = async () => {
    if (activeBatch || isDatabaseRestoreInProgress()) return;
    activeBatch = new AbortController();
    try {
      await processDueNotificationDeliveries(25, activeBatch.signal);
    } catch (err) {
      console.error('[Notifications] Worker error:', err);
    } finally {
      activeBatch = undefined;
    }
  };
  workerTimer = setInterval(() => void tick(), 15_000);
  workerTimer.unref();
}

export function stopNotificationWorker(): void {
  activeBatch?.abort();
  clearInterval(workerTimer);
  workerTimer = undefined;
}

setSecurityEventNotifier((event) => {
  if (!isSmtpEnabled() && listWebhooks(false).every((w) => !w.enabled)) return;
  enqueueEventNotifications({
    eventType: 'alert',
    severity: event.severity,
    title: event.title,
    message: event.message,
    occurredAt: new Date().toISOString(),
    details: event.details,
  });
});

