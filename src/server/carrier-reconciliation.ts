import { isTrunkToTrunk } from '../lib/call-category.ts';
import { parseDelimitedRows } from './delimited.ts';
import crypto from 'crypto';
import { phpToCentavos } from '../lib/money.ts';
import { snapshotRevision } from './revision.ts';
import { db } from './db.ts';

export type MatchStatus = 'matched' | 'variance' | 'carrier_only' | 'smdr_only';
export type ResolutionStatus = 'open' | 'accepted' | 'disputed' | 'resolved';

export interface CarrierCsvMapping {
  startedAtColumn?: string;
  dateColumn?: string;
  timeColumn?: string;
  calledNumberColumn: string;
  durationColumn: string;
  chargeColumn: string;
  callingNumberColumn?: string;
  trunkColumn?: string;
  callTypeColumn?: string;
  externalRefColumn?: string;
  durationUnit?: 'auto' | 'seconds' | 'minutes';
  dateOrder?: 'auto' | 'mdy' | 'dmy';
}

export interface ReconciliationTolerances {
  timeToleranceSec: number;
  durationToleranceSec: number;
  amountToleranceCentavos: number;
}

export interface ParsedCarrierCsv {
  headers: string[];
  rows: string[][];
  lineNumbers?: number[];
  totalRows: number;
}

export interface ParsedCarrierLineInput {
  lineNumber: number;
  startedAt: string;
  startedAtMs: number;
  calledNumberRaw: string;
  calledNumberNorm: string;
  callingNumber: string | null;
  trunkIdentifier: string | null;
  callType: string | null;
  externalRef: string | null;
  durationSec: number;
  chargeCentavos: number;
  rawRowJson: string;
}

export interface CarrierInvoiceRow {
  id: number;
  billing_period_id: number;
  provider_name: string;
  invoice_number: string;
  invoice_date: string | null;
  source_filename: string;
  source_checksum: string;
  column_mapping_json: string;
  time_tolerance_sec: number;
  duration_tolerance_sec: number;
  amount_tolerance_centavos: number;
  total_lines: number;
  skipped_lines: number | null;
  review_version: number;
  matched_count: number;
  variance_count: number;
  carrier_only_count: number;
  smdr_only_count: number;
  carrier_total_centavos: number;
  smdr_total_centavos: number;
  variance_total_centavos: number;
  status: string;
  uploaded_by: string;
  created_at: string;
  reconciled_at: string;
  open_discrepancy_count?: number;
  disputed_count?: number;
  resolved_count?: number;
}

export interface PeriodReconciliationSummary {
  billingPeriodId: number;
  invoiceCount: number;
  skippedCount: number;
  unknownSkippedBatches: number;
  unreviewedCalls: number;
  changedItems: number;
  revision: string;
  matchedCount: number;
  varianceCount: number;
  carrierOnlyCount: number;
  smdrOnlyCount: number;
  openDiscrepancyCount: number;
  disputedCount: number;
  resolvedCount: number;
  carrierTotalCentavos: number;
  smdrTotalCentavos: number;
  varianceTotalCentavos: number;
  unreconciledPeriod: boolean;
}

export function parseCsvRecords(input: string): ParsedCarrierCsv {
  const records = parseDelimitedRows(input);
  const rows = records.map(row => row.values);
  if (rows.length < 2) {
    throw new Error('CSV must include a header row and at least one call record.');
  }

  const rawHeaders = rows[0];
  const seen = new Map<string, number>();
  const usedHeaders = new Set<string>();
  const headers = rawHeaders.map((h, idx) => {
    const base = h.trim() || `Column ${idx + 1}`;
    const key = base.toLowerCase();
    let count = seen.get(key) ?? 1;
    let name = base;
    while (usedHeaders.has(name.toLowerCase())) name = `${base} (${++count})`;
    seen.set(key, count);
    usedHeaders.add(name.toLowerCase());
    return name;
  });

  const dataRows = rows.slice(1);
  return {
    headers,
    rows: dataRows,
    lineNumbers: records.slice(1).map(record => record.line),
    totalRows: dataRows.length,
  };
}

function findHeader(headers: string[], patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = headers.find((h) => pattern.test(h.trim()));
    if (match) return match;
  }
  return undefined;
}

export function suggestColumnMapping(headers: string[]): Partial<CarrierCsvMapping> {
  const startedAtColumn = findHeader(headers, [
    /^(call[_\s-]*)?(start(ed)?|date[_\s-]*time|timestamp|origination[_\s-]*time)$/i,
    /date.*time|timestamp|started[_\s-]*at/i,
  ]);
  const dateColumn = startedAtColumn
    ? undefined
    : findHeader(headers, [/^(call[_\s-]*)?date$/i, /bill[_\s-]*date|call[_\s-]*date/i]);
  const timeColumn = startedAtColumn
    ? undefined
    : findHeader(headers, [/^(call[_\s-]*)?time$/i, /start[_\s-]*time|connect[_\s-]*time/i]);

  return {
    startedAtColumn,
    dateColumn,
    timeColumn,
    calledNumberColumn: findHeader(headers, [
      /^(called|dialed|destination|dest|b[_\s-]*party|b[_\s-]*number|terminating)([_\s-]*(number|no|num|digits))?$/i,
      /called|dialed|destination|terminat|b[_\s-]*num/i,
    ]),
    durationColumn: findHeader(headers, [
      /^(billable[_\s-]*)?(duration|dur|seconds|sec|talk[_\s-]*time)$/i,
      /duration|seconds|minutes|mins|talk[_\s-]*time/i,
    ]),
    chargeColumn: findHeader(headers, [
      /^(total[_\s-]*)?(charge|amount|cost|price|fee|billed)([_\s-]*(php|vat|ex[_\s-]*vat|excl|net|gross))?$/i,
      /charge|amount|cost|price|billed|php/i,
    ]),
    callingNumberColumn: findHeader(headers, [
      /^(calling|originating|caller|source|a[_\s-]*party|a[_\s-]*number|extension|ext)([_\s-]*(number|no|num))?$/i,
      /calling|originat|caller|a[_\s-]*num|ext/i,
    ]),
    trunkColumn: findHeader(headers, [/^(trunk|circuit|line|route|channel)/i]),
    callTypeColumn: findHeader(headers, [/^(call[_\s-]*type|type|service|category|class|zone|destination[_\s-]*type)/i]),
    externalRefColumn: findHeader(headers, [/^(ref|reference|call[_\s-]*id|cdr[_\s-]*id|record[_\s-]*id|invoice[_\s-]*line|seq)/i]),
    durationUnit: 'auto',
    dateOrder: 'auto',
  };
}

export function normalizePhoneForMatch(raw: string | null | undefined): string {
  if (!raw) return '';
  let digits = String(raw).trim().replace(/[^\d+]/g, '');
  if (!digits) return '';
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (digits.startsWith('00')) digits = digits.slice(2);
  // Strip leading PH international prefix 63 when followed by a national number
  if (digits.startsWith('63') && digits.length >= 11) {
    digits = digits.slice(2);
  }
  // Strip leading domestic trunk prefix 0 for consistent PH comparison (e.g. 0917... -> 917..., 028... -> 28...)
  if (digits.startsWith('0') && digits.length >= 9) {
    digits = digits.slice(1);
  }
  return digits.replace(/^\+/, '');
}

function buildUtcTimestamp(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): { iso: string; ms: number } | null {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const iso = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}Z`;
  return { iso, ms };
}

function parseTimeParts(timeText: string): { hour: number; minute: number; second: number } | null {
  const cleaned = timeText.trim();
  if (!cleaned) return { hour: 0, minute: 0, second: 0 };
  const match = cleaned.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(AM|PM)?$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] ? Number(match[3]) : 0;
  const ampm = match[4]?.toUpperCase();
  if (ampm && (hour < 1 || hour > 12)) return null;
  if (ampm === 'AM' && hour === 12) hour = 0;
  else if (ampm === 'PM' && hour < 12) hour += 12;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  return { hour, minute, second };
}

export function parseInvoiceTimestamp(
  raw: string,
  dateOrder: 'auto' | 'mdy' | 'dmy' = 'auto'
): { iso: string; ms: number } | null {
  const text = raw.trim();
  if (!text) return null;

  // ISO with explicit timezone (e.g. 2026-12-01T14:30:05Z or +08:00)
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    // Date.parse silently rolls dates such as February 30 into March.
    const parts = parseTimeParts(text.slice(11).split(/[Z+-]/i)[0]);
    if (!parts || !buildUtcTimestamp(Number(text.slice(0, 4)), Number(text.slice(5, 7)), Number(text.slice(8, 10)),
      parts.hour, parts.minute, parts.second)) return null;
    const normalized = text.replace(' ', 'T');
    const ms = Date.parse(normalized);
    if (!Number.isFinite(ms)) return null;
    const iso = new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
    return { iso, ms };
  }

  // YYYY-MM-DD or YYYY/MM/DD with optional time
  const ymdMatch = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(.+))?$/);
  if (ymdMatch) {
    const timeParts = ymdMatch[4] ? parseTimeParts(ymdMatch[4]) : { hour: 0, minute: 0, second: 0 };
    if (!timeParts) return null;
    return buildUtcTimestamp(
      Number(ymdMatch[1]),
      Number(ymdMatch[2]),
      Number(ymdMatch[3]),
      timeParts.hour,
      timeParts.minute,
      timeParts.second
    );
  }

  // MM/DD/YYYY or DD/MM/YYYY with optional time
  const dmyMatch = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[T\s]+(.+))?$/);
  if (dmyMatch) {
    const a = Number(dmyMatch[1]);
    const b = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    let month = a;
    let day = b;
    if (a > 12 && b <= 12) {
      day = a;
      month = b;
    } else if (b > 12 && a <= 12) {
      month = a;
      day = b;
    } else if (dateOrder === 'dmy') {
      day = a;
      month = b;
    } else {
      month = a;
      day = b;
    }
    const timeParts = dmyMatch[4] ? parseTimeParts(dmyMatch[4]) : { hour: 0, minute: 0, second: 0 };
    if (!timeParts) return null;
    return buildUtcTimestamp(year, month, day, timeParts.hour, timeParts.minute, timeParts.second);
  }

  return null;
}

// A misplaced comma must not multiply an invoice amount or duration by 100.
function parseUnsignedDecimal(text: string): number | null {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:\s\d{3})+)(?:\.\d+)?$/.test(text)) return null;
  const value = Number(text.replace(/[,\s]/g, ''));
  return Number.isFinite(value) ? value : null;
}

function roundedSeconds(value: number): number | null {
  const seconds = Math.round(value);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

export function parseDurationSeconds(
  raw: string,
  unit: 'auto' | 'seconds' | 'minutes' = 'auto',
  headerHint = ''
): number | null {
  const text = raw.trim();
  if (!text) return null;

  // HH:MM:SS or MM:SS
  const colonMatch = text.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (colonMatch) {
    if (Number(colonMatch[2]) >= 60) return null;
    if (colonMatch[3] !== undefined) {
      if (Number(colonMatch[3]) >= 60) return null;
      return roundedSeconds(Number(colonMatch[1]) * 3600 + Number(colonMatch[2]) * 60 + Number(colonMatch[3]));
    }
    return roundedSeconds(Number(colonMatch[1]) * 60 + Number(colonMatch[2]));
  }

  // Suffix hints like "135s", "2.5m"
  const suffixMatch = text.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds|m|min|mins|minutes)$/i);
  if (suffixMatch) {
    const num = Number(suffixMatch[1]);
    if (!Number.isFinite(num) || num < 0) return null;
    return roundedSeconds(/^m/i.test(suffixMatch[2]) ? num * 60 : num);
  }

  const numeric = parseUnsignedDecimal(text);
  if (numeric === null) return null;
  const isMinutes = unit === 'minutes' || (unit === 'auto' && /\b(min|mins|minute|minutes)\b/i.test(headerHint.replace(/_/g, ' ')));
  return roundedSeconds(isMinutes ? numeric * 60 : numeric);
}

export function parseMoneyToCentavos(raw: string): number | null {
  let text = raw.trim();
  if (!text) return null;

  let negative = false;
  let hasSign = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    hasSign = true;
    text = text.slice(1, -1).trim();
  }
  if (text.startsWith('-') || text.startsWith('+')) {
    if (hasSign) return null;
    negative = text.startsWith('-');
    hasSign = true;
    text = text.slice(1).trim();
  }
  text = text.replace(/^(PHP|₱)\s*/i, '').trim();
  if (text.startsWith('-') || text.startsWith('+')) {
    if (hasSign) return null;
    negative = text.startsWith('-');
    text = text.slice(1);
  }
  const amount = parseUnsignedDecimal(text.trim());
  if (amount === null || amount > 100_000_000) return null;
  const centavos = phpToCentavos(amount);
  return centavos === 0 ? 0 : negative ? -centavos : centavos;
}

export function computeCsvChecksum(csvText: string): string {
  return crypto.createHash('sha256').update(csvText.replace(/\r\n/g, '\n').trim(), 'utf8').digest('hex');
}

// Carrier amounts are stored in PHP centavos. Never combine currencies or
// silently drop foreign rows from an otherwise valid invoice.
const foreignCurrency = /[$€£¥₹₩]|(?:^|[^a-z])(?:USD|EUR|GBP|JPY|CNY|HKD|SGD|AUD|CAD|INR|KRW)(?![a-z])/i;
const currencyError = 'Invoice charges must be in Philippine pesos (PHP). Convert foreign amounts before uploading.';

export function parseCarrierInvoiceLines(
  parsed: ParsedCarrierCsv,
  mapping: CarrierCsvMapping
): { lines: ParsedCarrierLineInput[]; skippedErrors: string[] } {
  const headerIndex = new Map(parsed.headers.map((h, i) => [h, i]));
  const getIdx = (name?: string) => (name ? headerIndex.get(name) ?? -1 : -1);

  const startedIdx = getIdx(mapping.startedAtColumn);
  const dateIdx = getIdx(mapping.dateColumn);
  const timeIdx = getIdx(mapping.timeColumn);
  const calledIdx = getIdx(mapping.calledNumberColumn);
  const durationIdx = getIdx(mapping.durationColumn);
  const chargeIdx = getIdx(mapping.chargeColumn);
  const callingIdx = getIdx(mapping.callingNumberColumn);
  const trunkIdx = getIdx(mapping.trunkColumn);
  const typeIdx = getIdx(mapping.callTypeColumn);
  const refIdx = getIdx(mapping.externalRefColumn);

  if (startedIdx < 0 && dateIdx < 0) {
    throw new Error('Map either a combined Date/Time column or a Date column.');
  }
  if (startedIdx < 0 && mapping.timeColumn && timeIdx < 0) throw new Error('Mapped time column was not found.');
  if (calledIdx < 0) throw new Error('Map the Called / Destination Number column.');
  if (durationIdx < 0) throw new Error('Map the Duration column.');
  if (chargeIdx < 0) throw new Error('Map the Charge / Amount column.');

  if (foreignCurrency.test(mapping.chargeColumn)) throw new Error(currencyError);
  const currencyIdx = parsed.headers.findIndex(h => /^(?:currency(?:[ _-]?code)?|ccy)$/i.test(h));
  const required = [calledIdx, durationIdx, chargeIdx, ...(startedIdx >= 0 ? [startedIdx] : [dateIdx, timeIdx])];
  if (new Set(required).size !== required.length) {
    throw new Error('Use different columns for timestamp, called number, duration and charge.');
  }

  const lines: ParsedCarrierLineInput[] = [];
  const skippedErrors: string[] = [];

  for (let i = 0; i < parsed.rows.length; i++) {
    const r = parsed.rows[i];
    const lineNumber = parsed.lineNumbers?.[i] ?? i + 2;
    if (r.length > parsed.headers.length) {
      skippedErrors.push(`Line ${lineNumber}: too many columns. Quote values containing commas.`);
      continue;
    }
    if (startedIdx < 0 && timeIdx >= 0 && !r[timeIdx]?.trim()) {
      skippedErrors.push(`Line ${lineNumber}: missing time`);
      continue;
    }
    const tsRaw =
      startedIdx >= 0
        ? r[startedIdx] ?? ''
        : [r[dateIdx] ?? '', timeIdx >= 0 ? r[timeIdx] ?? '' : ''].filter(Boolean).join(' ');
    const parsedTs = parseInvoiceTimestamp(tsRaw, mapping.dateOrder ?? 'auto');
    if (!parsedTs) {
      skippedErrors.push(`Line ${lineNumber}: invalid timestamp "${tsRaw || '(empty)'}"`);
      continue;
    }

    const calledRaw = (r[calledIdx] ?? '').trim();
    if (!calledRaw) {
      skippedErrors.push(`Line ${lineNumber}: missing called number`);
      continue;
    }
    const calledNorm = normalizePhoneForMatch(calledRaw);
    if (!calledNorm) {
      skippedErrors.push(`Line ${lineNumber}: called number "${calledRaw}" has no digits`);
      continue;
    }

    const durationRaw = r[durationIdx] ?? '';
    const durationSec = parseDurationSeconds(durationRaw, mapping.durationUnit ?? 'auto', mapping.durationColumn);
    if (durationSec === null) {
      skippedErrors.push(`Line ${lineNumber}: invalid duration "${durationRaw}"`);
      continue;
    }

    const chargeRaw = r[chargeIdx] ?? '';
    const currency = r[currencyIdx]?.trim();
    if (foreignCurrency.test(chargeRaw) || (currency && !/^(?:PHP|₱|Philippine pesos?)$/i.test(currency))) {
      throw new Error(`Line ${lineNumber}: ${currencyError}`);
    }
    const chargeCentavos = parseMoneyToCentavos(chargeRaw);
    if (chargeCentavos === null) {
      skippedErrors.push(`Line ${lineNumber}: invalid amount "${chargeRaw}"`);
      continue;
    }

    const rawRow: Record<string, string> = Object.create(null);
    parsed.headers.forEach((h, colIdx) => {
      rawRow[h] = r[colIdx] ?? '';
    });

    lines.push({
      lineNumber,
      startedAt: parsedTs.iso,
      startedAtMs: parsedTs.ms,
      calledNumberRaw: calledRaw,
      calledNumberNorm: calledNorm,
      callingNumber: callingIdx >= 0 && r[callingIdx] ? r[callingIdx].trim() : null,
      trunkIdentifier: trunkIdx >= 0 && r[trunkIdx] ? r[trunkIdx].trim() : null,
      callType: typeIdx >= 0 && r[typeIdx] ? r[typeIdx].trim() : null,
      externalRef: refIdx >= 0 && r[refIdx] ? r[refIdx].trim() : null,
      durationSec,
      chargeCentavos,
      rawRowJson: JSON.stringify(rawRow),
    });
  }

  if (lines.length === 0) {
    const sample = skippedErrors.slice(0, 3).join('; ');
    throw new Error(`No valid call records could be parsed from the CSV.${sample ? ` (${sample})` : ''}`);
  }

  return { lines, skippedErrors };
}

// Keep the billing period on the logical call. The carrier sees the external
// leg, which can start minutes later (even on a different calendar day).
export const carrierLegJoin = `LEFT JOIN call_legs billed ON billed.logical_call_id = lc.id
  AND billed.raw_record_id = (
    SELECT CASE WHEN json_valid(cc.trace_json) THEN json_extract(cc.trace_json, '$.sourceRawRecordId') END
    FROM call_charges cc WHERE cc.logical_call_id = lc.id ORDER BY cc.id DESC LIMIT 1
  )`;
export const carrierTime = 'COALESCE(billed.started_at, lc.started_at)';
export const carrierDuration = 'COALESCE(NULLIF(lc.billable_duration_sec, 0), billed.duration_sec, lc.total_duration_sec)';
export const carrierNumber = `CASE WHEN lc.direction = 'OUTBOUND' THEN
  COALESCE(NULLIF(TRIM(lc.normalized_number), ''), NULLIF(TRIM(billed.dialed_digits), ''),
    NULLIF(TRIM(lc.dialed_digits), ''), billed.called_party, lc.called_party)
  ELSE COALESCE(billed.called_party, lc.called_party) END`;

// Persist a fingerprint, without duplicating phone numbers or charge traces.
// A re-rate with identical evidence must leave the previous review valid.
const carrierEvidence = `snapshot_revision(json_array(
  lc.id, lc.pbx_id, lc.billing_period_id, lc.started_at, lc.direction, lc.outcome,
  lc.billing_status, lc.base_cost_centavos, lc.destination_type, lc.extension_number,
  ${carrierTime}, ${carrierDuration}, ${carrierNumber},
  COALESCE(billed.calling_party, lc.calling_party), COALESCE(billed.called_party, lc.called_party),
  COALESCE(billed.trunk_number, lc.trunk_identifier), COALESCE(billed.dialed_digits, lc.dialed_digits),
  lc.normalized_number
))`;

// A missing call or an older batch without a fingerprint needs a fresh match.
// Carrier-only items have no SMDR evidence to verify.
export const staleCarrierEvidence = `(ri.match_status != 'carrier_only' AND
  (lc.id IS NULL OR ri.evidence_revision IS NOT ${carrierEvidence}))`;

interface CandidateSmdrCall {
  evidence_revision: string;
  id: number;
  billing_period_id: number | null;
  started_at: string;
  started_at_ms: number;
  called_party: string;
  dialed_digits: string | null;
  normalized_number: string | null;
  called_norm_set: string[];
  duration_sec: number;
  calling_party: string;
  extension_number: string | null;
  trunk_identifier: string | null;
  logical_start: string;
  base_cost_centavos: number;
  billing_status: string;
  direction: string;
  destination_type: string;
  outcome: string;
}

function buildNumberNormSet(call: {
  called_party: string;
  dialed_digits: string | null;
  normalized_number: string | null;
}): string[] {
  const norms = new Set<string>();
  for (const val of [call.normalized_number, call.called_party, call.dialed_digits]) {
    const n = normalizePhoneForMatch(val);
    if (n) norms.add(n);
  }
  return Array.from(norms);
}

function phoneMatchPenalty(carrierNorm: string, callNorms: string[]): number | null {
  if (!carrierNorm || callNorms.length === 0) return null;
  for (const cn of callNorms) {
    if (cn === carrierNorm) return 0;
  }
  if (carrierNorm.length >= 7) {
    const suffixLen = Math.min(10, carrierNorm.length);
    const carrierSuffix = carrierNorm.slice(-suffixLen);
    for (const cn of callNorms) {
      if (cn.length >= 7) {
        const len = Math.min(suffixLen, cn.length);
        if (len >= 7 && cn.slice(-len) === carrierSuffix.slice(-len)) {
          return 25;
        }
      }
    }
  }
  return null;
}

function formatCentavosDelta(delta: number): string {
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
  const abs = Math.abs(delta) / 100;
  return `${sign}₱${abs.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function buildVarianceReason(
  durationDeltaSec: number,
  amountDeltaCentavos: number,
  timeDeltaSec: number,
  tolerances: ReconciliationTolerances,
  phonePenalty: number,
  billingStatus: string
): { status: MatchStatus; reason: string } {
  const issues: string[] = [];
  if (billingStatus === 'UNRATED') {
    issues.push('SMDR call is unrated');
  }
  if (Math.abs(amountDeltaCentavos) > tolerances.amountToleranceCentavos) {
    issues.push(`Charge diff ${formatCentavosDelta(amountDeltaCentavos)}`);
  }
  if (Math.abs(durationDeltaSec) > tolerances.durationToleranceSec) {
    const sign = durationDeltaSec > 0 ? '+' : '';
    issues.push(`Duration diff ${sign}${durationDeltaSec}s`);
  }

  const suffix = phonePenalty > 0 ? ' (matched by suffix)' : '';
  if (issues.length === 0) {
    return {
      status: 'matched',
      reason: `Matched within tolerance (time Δ${timeDeltaSec >= 0 ? '+' : ''}${timeDeltaSec}s, dur Δ${durationDeltaSec >= 0 ? '+' : ''}${durationDeltaSec}s)${suffix}`,
    };
  }
  return {
    status: 'variance',
    reason: `${issues.join(', ')}${suffix}`,
  };
}

// The CSV size limit bounds input rows, but dense phone/time buckets can
// produce a quadratic number of pairs to allocate and sort on the HTTP thread.
const MAX_MATCH_CANDIDATES = 250_000;

export function runReconciliationForInvoice(invoiceId: number, tolerances: ReconciliationTolerances): CarrierInvoiceRow {
  const invoice = db
    .prepare('SELECT * FROM carrier_invoices WHERE id = ?')
    .get(invoiceId) as CarrierInvoiceRow | undefined;
  if (!invoice) {
    throw new Error('Carrier invoice not found.');
  }

  const period = db
    .prepare('SELECT id, period_code, start_date, end_date, status FROM billing_periods WHERE id = ?')
    .get(invoice.billing_period_id) as
    | { id: number; period_code: string; start_date: string; end_date: string; status: string }
    | undefined;
  if (!period) {
    throw new Error('Billing period not found.');
  }

  const invoiceLines = db
    .prepare('SELECT * FROM carrier_invoice_lines WHERE invoice_id = ? ORDER BY line_number ASC, id ASC')
    .all(invoiceId) as Array<{
    id: number;
    line_number: number;
    started_at: string;
    started_at_ms: number;
    called_number_raw: string;
    called_number_norm: string;
    calling_number: string | null;
    trunk_identifier: string | null;
    duration_sec: number;
    charge_centavos: number;
  }>;

  // Preserve prior admin resolution notes when re-running reconciliation on the same line+call pair.
  const existingResolutions = db
    .prepare(
      `SELECT invoice_line_id, logical_call_id, evidence_revision, resolution_status, resolution_note, resolved_by, resolved_at,
              match_status, smdr_base_cost_centavos, time_delta_sec, duration_delta_sec, match_reason
       FROM carrier_reconciliation_items
       WHERE invoice_id = ? AND (resolution_status != 'open' OR resolution_note != '')`
    )
    .all(invoiceId) as Array<{
    invoice_line_id: number | null;
    evidence_revision: string | null;
    logical_call_id: number | null;
    match_status: MatchStatus;
    smdr_base_cost_centavos: number;
    time_delta_sec: number | null;
    duration_delta_sec: number | null;
    match_reason: string;
    resolution_status: ResolutionStatus;
    resolution_note: string;
    resolved_by: string | null;
    resolved_at: string | null;
  }>;

  const resolutionMap = new Map<string, (typeof existingResolutions)[number]>();
  for (const r of existingResolutions) {
    resolutionMap.set(`${r.invoice_line_id ?? 'null'}:${r.logical_call_id ?? 'null'}`, r);
  }

  // A prior acceptance is for the reviewed amounts and timing. Keep the
  // reviewer’s note, and never silently close a dispute on a tolerance change.
  function previousDecision(key: string, status: MatchStatus, cost: number, reason: string, evidence: string | null,
    timeDelta: number | null = null, durationDelta: number | null = null) {
    const previous = resolutionMap.get(key);
    if (!previous || previous.resolution_status === 'disputed' || previous.resolution_status === 'open') return previous;
    const changed = previous.evidence_revision !== evidence || previous.match_status !== status || previous.smdr_base_cost_centavos !== cost ||
      previous.time_delta_sec !== timeDelta || previous.duration_delta_sec !== durationDelta ||
      (status !== 'carrier_only' && previous.match_reason !== reason);
    return changed ? { ...previous, resolution_status: 'open' as const, resolved_by: null, resolved_at: null } : previous;
  }

  // Pull candidate SMDR calls in the billing period (include 1-day padding around boundary for clock skew matching).
  const rawCalls = db
    .prepare(
      `SELECT lc.id, ${carrierEvidence} AS evidence_revision, lc.billing_period_id, lc.started_at AS logical_start, ${carrierTime} AS started_at,
              COALESCE(billed.called_party, lc.called_party) AS called_party,
              COALESCE(billed.calling_party, lc.calling_party) AS calling_party, lc.extension_number,
              COALESCE(billed.trunk_number, lc.trunk_identifier) AS trunk_identifier,
              COALESCE(billed.dialed_digits, lc.dialed_digits) AS dialed_digits, lc.normalized_number,
              ${carrierDuration} AS duration_sec, lc.base_cost_centavos,
              lc.billing_status, lc.direction, lc.destination_type, lc.outcome
       FROM logical_calls lc
       ${carrierLegJoin}
       WHERE lc.direction NOT IN ('INTERNAL', 'PRIVATE_TRUNK')
         AND lc.outcome = 'ANSWERED'
         AND (
           lc.billing_period_id = ?
           OR (lc.started_at >= COALESCE(date(?, '-1 day'), '')
               AND lc.started_at < COALESCE(date(?, '+2 days'), '9999-12-31Z'))
         )`
    )
    .all(period.id, period.start_date, period.end_date) as Array<
    Omit<CandidateSmdrCall, 'started_at_ms' | 'called_norm_set'>
  >;

  const calls: CandidateSmdrCall[] = rawCalls
    .map((c) => {
      const parsedTs = parseInvoiceTimestamp(c.started_at, 'mdy');
      const fallbackRaw = c.started_at.trim();
      const naiveIso = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(fallbackRaw)
        ? `${fallbackRaw.replace(' ', 'T')}Z`
        : fallbackRaw;
      return {
        ...c,
        started_at_ms: parsedTs?.ms ?? Date.parse(naiveIso),
        called_norm_set: buildNumberNormSet(c),
      };
    })
    .filter((c) => Number.isFinite(c.started_at_ms));

  // Bucket SMDR calls by last 7 digits (and full normalized digits) for fast matching on large invoices.
  const callIndex = new Map<string, number[]>();
  const addBucket = (key: string, idx: number) => {
    if (!key) return;
    const list = callIndex.get(key);
    if (list) list.push(idx);
    else callIndex.set(key, [idx]);
  };
  calls.forEach((c, idx) => {
    const addedKeys = new Set<string>();
    for (const norm of c.called_norm_set) {
      const key = norm.length >= 7 ? norm.slice(-7) : norm;
      if (!addedKeys.has(key)) {
        addedKeys.add(key);
        addBucket(key, idx);
      }
    }
  });

  // For frequently called destinations search just the requested time window.
  for (const bucket of callIndex.values()) {
    bucket.sort((a, b) => calls[a].started_at_ms - calls[b].started_at_ms || calls[a].id - calls[b].id);
  }
  const timeWindowMs = tolerances.timeToleranceSec * 1000;
  interface MatchCandidate {
    lineIdx: number;
    callIdx: number;
    score: number;
    timeDeltaSec: number;
    durationDeltaSec: number;
    amountDeltaCentavos: number;
    phonePenalty: number;
    tieBreak: number;
  }

  const candidates: MatchCandidate[] = [];
  for (let lineIdx = 0; lineIdx < invoiceLines.length; lineIdx++) {
    const line = invoiceLines[lineIdx];
    const bucketKey = line.called_number_norm.length >= 7 ? line.called_number_norm.slice(-7) : line.called_number_norm;
    const bucket = callIndex.get(bucketKey);
    if (!bucket) continue;

    let lo = 0;
    let hi = bucket.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (calls[bucket[mid]].started_at_ms < line.started_at_ms - timeWindowMs) lo = mid + 1;
      else hi = mid;
    }
    const caller = normalizePhoneForMatch(line.calling_number);
    const trunk = line.trunk_identifier?.trim().toUpperCase();
    for (let i = lo; i < bucket.length; i++) {
      const callIdx = bucket[i];
      const call = calls[callIdx];
      const deltaMs = line.started_at_ms - call.started_at_ms;
      if (deltaMs < -timeWindowMs) break;

      const phonePenalty = phoneMatchPenalty(line.called_number_norm, call.called_norm_set);
      if (phonePenalty === null) continue;

      const timeDeltaSec = Math.round(deltaMs / 1000);
      const durationDeltaSec = line.duration_sec - call.duration_sec;
      const amountDeltaCentavos = line.charge_centavos - call.base_cost_centavos;

      // Score favors exact phone match, closest start time, closest duration, and closest base cost.
      const score =
        phonePenalty +
        Math.abs(timeDeltaSec) * 1.0 +
        Math.abs(durationDeltaSec) * 0.5 +
        Math.min(50, Math.abs(amountDeltaCentavos) / 100);

      if (candidates.length >= MAX_MATCH_CANDIDATES) {
        throw Object.assign(new Error('Too many possible matches. Narrow the time window or check the CSV for duplicate calls.'), { status: 422 });
      }
      candidates.push({
        lineIdx,
        callIdx,
        score,
        timeDeltaSec,
        durationDeltaSec,
        amountDeltaCentavos,
        phonePenalty,
        // Optional carrier labels may differ from PBX conventions. Use only
        // affirmative matches to distinguish otherwise equally good calls.
        tieBreak: Number(!!caller && caller === normalizePhoneForMatch(isTrunkToTrunk(call) ? call.extension_number : call.calling_party))
          + Number(!!trunk && trunk === call.trunk_identifier?.trim().toUpperCase()),
      });
    }
  }

  candidates.sort((a, b) => a.score - b.score || b.tieBreak - a.tieBreak || a.lineIdx - b.lineIdx || a.callIdx - b.callIdx);

  const matchedLines = new Set<number>();
  const matchedCalls = new Set<number>();
  const matchedPairs: MatchCandidate[] = [];

  for (const cand of candidates) {
    if (matchedLines.has(cand.lineIdx) || matchedCalls.has(cand.callIdx)) continue;
    matchedLines.add(cand.lineIdx);
    matchedCalls.add(cand.callIdx);
    matchedPairs.push(cand);
  }

  let matchedCount = 0;
  let varianceCount = 0;
  let carrierOnlyCount = 0;
  let smdrOnlyCount = 0;
  let carrierTotalCentavos = 0;
  let smdrTotalCentavos = 0;

  db.transaction(() => {
    db.prepare('DELETE FROM carrier_reconciliation_items WHERE invoice_id = ?').run(invoiceId);

    const insertItem = db.prepare(
      `INSERT INTO carrier_reconciliation_items (
         invoice_id, invoice_line_id, logical_call_id, evidence_revision, match_status,
         time_delta_sec, duration_delta_sec, carrier_charge_centavos,
         smdr_base_cost_centavos, amount_delta_centavos, match_score,
         match_reason, resolution_status, resolution_note, resolved_by, resolved_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    // 1. Matched & Variance pairs
    for (const pair of matchedPairs) {
      const line = invoiceLines[pair.lineIdx];
      const call = calls[pair.callIdx];
      const { status, reason } = buildVarianceReason(
        pair.durationDeltaSec,
        pair.amountDeltaCentavos,
        pair.timeDeltaSec,
        tolerances,
        pair.phonePenalty,
        call.billing_status
      );
      if (status === 'matched') matchedCount++;
      else varianceCount++;

      carrierTotalCentavos += line.charge_centavos;
      smdrTotalCentavos += call.base_cost_centavos;

      const prev = previousDecision(`${line.id}:${call.id}`, status, call.base_cost_centavos, reason,
        call.evidence_revision, pair.timeDeltaSec, pair.durationDeltaSec);
      insertItem.run(
        invoiceId,
        line.id,
        call.id,
        call.evidence_revision,
        status,
        pair.timeDeltaSec,
        pair.durationDeltaSec,
        line.charge_centavos,
        call.base_cost_centavos,
        pair.amountDeltaCentavos,
        Math.round(pair.score * 100) / 100,
        reason,
        prev?.resolution_status ?? 'open',
        prev?.resolution_note ?? '',
        prev?.resolved_by ?? null,
        prev?.resolved_at ?? null
      );
    }

    // 2. Carrier-only lines (no matching SMDR call)
    for (let lineIdx = 0; lineIdx < invoiceLines.length; lineIdx++) {
      if (matchedLines.has(lineIdx)) continue;
      const line = invoiceLines[lineIdx];
      carrierOnlyCount++;
      carrierTotalCentavos += line.charge_centavos;

      const prev = previousDecision(`${line.id}:null`, 'carrier_only', 0, '', null);
      insertItem.run(
        invoiceId,
        line.id,
        null,
        null,
        'carrier_only',
        null,
        null,
        line.charge_centavos,
        0,
        line.charge_centavos,
        null,
        `No matching SMDR call within ±${tolerances.timeToleranceSec}s for ${line.called_number_raw}`,
        prev?.resolution_status ?? 'open',
        prev?.resolution_note ?? '',
        prev?.resolved_by ?? null,
        prev?.resolved_at ?? null
      );
    }

    // 3. SMDR-only billable or unrated outbound calls inside the target period (exclude ±1d boundary padding calls)
    for (let callIdx = 0; callIdx < calls.length; callIdx++) {
      if (matchedCalls.has(callIdx)) continue;
      const call = calls[callIdx];
      const callDate = call.logical_start.slice(0, 10);
      const belongsToPeriod =
        call.billing_period_id === period.id ||
        (call.billing_period_id === null && callDate >= period.start_date && callDate <= period.end_date);
      if (!belongsToPeriod) continue;
      const shouldFlag =
        (call.billing_status === 'RATED' && call.base_cost_centavos > 0) ||
        (call.direction === 'OUTBOUND' && call.billing_status === 'UNRATED');
      if (!shouldFlag) continue;

      smdrOnlyCount++;
      smdrTotalCentavos += call.base_cost_centavos;

      const reason =
        call.billing_status === 'UNRATED'
          ? 'Unrated outbound SMDR call missing from carrier invoice'
          : 'Rated SMDR call has no matching carrier invoice line';
      const prev = previousDecision(`null:${call.id}`, 'smdr_only', call.base_cost_centavos, reason, call.evidence_revision);
      insertItem.run(
        invoiceId,
        null,
        call.id,
        call.evidence_revision,
        'smdr_only',
        null,
        null,
        0,
        call.base_cost_centavos,
        -call.base_cost_centavos,
        null,
        reason,
        prev?.resolution_status ?? 'open',
        prev?.resolution_note ?? '',
        prev?.resolved_by ?? null,
        prev?.resolved_at ?? null
      );
    }

    const varianceTotalCentavos = carrierTotalCentavos - smdrTotalCentavos;
    db.prepare(
      `UPDATE carrier_invoices
       SET time_tolerance_sec = ?,
           duration_tolerance_sec = ?,
           amount_tolerance_centavos = ?,
           total_lines = ?,
           matched_count = ?,
           variance_count = ?,
           carrier_only_count = ?,
           smdr_only_count = ?,
           carrier_total_centavos = ?,
           smdr_total_centavos = ?,
           variance_total_centavos = ?,
           status = 'reconciled',
           review_version = review_version + 1,
           reconciled_at = datetime('now')
       WHERE id = ?`
    ).run(
      tolerances.timeToleranceSec,
      tolerances.durationToleranceSec,
      tolerances.amountToleranceCentavos,
      invoiceLines.length,
      matchedCount,
      varianceCount,
      carrierOnlyCount,
      smdrOnlyCount,
      carrierTotalCentavos,
      smdrTotalCentavos,
      varianceTotalCentavos,
      invoiceId
    );
  }).immediate();

  return db.prepare('SELECT * FROM carrier_invoices WHERE id = ?').get(invoiceId) as CarrierInvoiceRow;
}

// Each invoice is matched separately. A new call is missing only when it
// appears in no batch, but every stale cost still needs a fresh review.
// Locked periods retain historical snapshots even after call retention.
function reconciliationChanges(periodId: number) {
  const period = db.prepare("SELECT start_date, end_date FROM billing_periods WHERE id=? AND status='open'")
    .get(periodId) as { start_date: string; end_date: string } | undefined;
  if (!period) return { unreviewedCalls: 0, changedItems: 0, evidenceChanges: null };
  const changed = db.prepare(`
    SELECT ri.id, ${carrierEvidence} AS current_revision FROM carrier_invoices ci
    JOIN carrier_reconciliation_items ri ON ri.invoice_id=ci.id
    LEFT JOIN logical_calls lc ON lc.id=ri.logical_call_id
    ${carrierLegJoin}
    WHERE ci.billing_period_id=? AND ${staleCarrierEvidence}
    ORDER BY ri.id`).iterate(periodId) as Iterable<{ id: number; current_revision: string }>;
  // Replacing one changed call with another must invalidate the lock review,
  // even when the total number of changed items stays constant.
  const hash = crypto.createHash('sha256');
  let changedItems = 0;
  for (const row of changed) {
    hash.update(JSON.stringify(row));
    changedItems++;
  }
  // Mirror the inclusion rules for unmatched SMDR calls, excluding boundary padding.
  const unreviewedCalls = db.prepare(`
    SELECT COUNT(*) FROM logical_calls lc
    WHERE (lc.billing_period_id=? OR (lc.billing_period_id IS NULL AND lc.started_at>=?
      AND lc.started_at<COALESCE(date(?, '+1 day'), '9999-12-31Z')))
      AND lc.direction NOT IN ('INTERNAL', 'PRIVATE_TRUNK') AND lc.outcome='ANSWERED'
      AND ((lc.billing_status='RATED' AND lc.base_cost_centavos>0)
        OR (lc.direction='OUTBOUND' AND lc.billing_status='UNRATED'))
      AND NOT EXISTS (
        SELECT 1 FROM carrier_reconciliation_items ri JOIN carrier_invoices ci ON ci.id=ri.invoice_id
        WHERE ri.logical_call_id=lc.id AND ci.billing_period_id=?
      )`).pluck().get(periodId, period.start_date, period.end_date, periodId) as number;
  return { unreviewedCalls, changedItems, evidenceChanges: changedItems ? hash.digest('hex') : null };
}

export function getPeriodReconciliationSummary(
  periodId: number, invoices = listPeriodCarrierInvoices(periodId)
): PeriodReconciliationSummary {
  const totals = {
    billingPeriodId: periodId, invoiceCount: invoices.length, unreconciledPeriod: !invoices.length,
    matchedCount: 0, varianceCount: 0, carrierOnlyCount: 0, smdrOnlyCount: 0,
    openDiscrepancyCount: 0, disputedCount: 0, resolvedCount: 0,
    skippedCount: 0, unknownSkippedBatches: 0, carrierTotalCentavos: 0,
  };
  for (const invoice of invoices) {
    totals.matchedCount += invoice.matched_count;
    totals.varianceCount += invoice.variance_count;
    totals.carrierOnlyCount += invoice.carrier_only_count;
    totals.smdrOnlyCount += invoice.smdr_only_count;
    totals.openDiscrepancyCount += invoice.open_discrepancy_count;
    totals.disputedCount += invoice.disputed_count;
    totals.resolvedCount += invoice.resolved_count;
    totals.carrierTotalCentavos += invoice.carrier_total_centavos;
    if (invoice.skipped_lines === null) totals.unknownSkippedBatches++;
    else totals.skippedCount += invoice.skipped_lines;
  }

  // Each batch independently compares against the period. Sum carrier lines
  // across batches, but use only the latest reconciliation snapshot per call.
  // Deleted calls have no surviving identity and must not be grouped together.
  const smdrTotalCentavos = invoices.length <= 1 ? (invoices[0]?.smdr_total_centavos ?? 0) : db.prepare(`
    SELECT COALESCE(SUM(smdr_base_cost_centavos), 0)
    FROM carrier_reconciliation_items
    WHERE id IN (
      SELECT MAX(ri.id) FROM carrier_reconciliation_items ri
      JOIN carrier_invoices ci ON ci.id = ri.invoice_id
      WHERE ci.billing_period_id = ?
      GROUP BY COALESCE(ri.logical_call_id, -ri.id)
    )`).pluck().get(periodId) as number;

  const { evidenceChanges, ...changes } = invoices.length
    ? reconciliationChanges(periodId) : { unreviewedCalls: 0, changedItems: 0, evidenceChanges: null };
  const summary = { ...totals, ...changes, smdrTotalCentavos, varianceTotalCentavos: totals.carrierTotalCentavos - smdrTotalCentavos };
  // A note, a replacement invoice or a new matching run may leave every total unchanged.
  const revision = snapshotRevision([summary, evidenceChanges, invoices.map(i => [i.id, i.review_version])]);
  return { ...summary, revision };
}

export function listPeriodCarrierInvoices(periodId: number) {
  return db.prepare(`
    SELECT ci.*,
           COUNT(*) FILTER (WHERE ri.match_status != 'matched' AND ri.resolution_status = 'open') AS open_discrepancy_count,
           COUNT(*) FILTER (WHERE ri.resolution_status = 'disputed') AS disputed_count,
           COUNT(*) FILTER (WHERE ri.match_status != 'matched' AND ri.resolution_status IN ('accepted', 'resolved')) AS resolved_count
    FROM carrier_invoices ci
    LEFT JOIN carrier_reconciliation_items ri ON ri.invoice_id = ci.id
    WHERE ci.billing_period_id = ?
    GROUP BY ci.id ORDER BY ci.id DESC
  `).all(periodId) as Required<CarrierInvoiceRow>[];
}
