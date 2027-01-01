import crypto from 'crypto';
import net from 'net';
import { z } from 'zod';
import { logAudit } from '../auth.ts';
import { activeImportMatches } from './import-matches.ts';
import { db, spoolScope } from '../db.ts';
import { SMDR_PROFILES } from './profiles.ts';
import { findBillingPeriodById, findBillingPeriodInfo, processAndCorrelateParsedLeg } from './correlator.ts';
import { resolveEffectiveTariffForCall } from './tariffs.ts';
import { notifyCollectorEvent } from '../notifications.ts';
import { parseServerUtcDate } from '../../lib/date.ts';
import {
  cleanTelnetAndLineEndings,
  isSmdrCallRecordHeader,
  isSmdrSpecialRecordLine,
  parseSmdrRecord,
  validateWrappedSmdrGroup,
  type ParsedSmdrResult,
  type SmdrParseOptions,
} from './parser.ts';
import {
  appendToDiskSpool,
  getSpoolStorageStats,
  listExpiredCommittedSpoolSegments,
  listSpoolSegments,
  listUncommittedSpoolEntries,
  markSpoolEntriesCommitted,
  markSpoolEntryCommitted,
  pruneExpiredCommittedSpoolSegments,
  readCommittedSpoolIds,
  rotateSpoolSegment,
  type SpoolImportMeta,
  type SpoolReplayResult,
  type UncommittedSpoolEntry,
} from './spool.ts';

export {
  appendToDiskSpool,
  getSpoolStorageStats,
  listExpiredCommittedSpoolSegments,
  listSpoolSegments,
  listUncommittedSpoolEntries,
  markSpoolEntriesCommitted,
  markSpoolEntryCommitted,
  pruneExpiredCommittedSpoolSegments,
  readCommittedSpoolIds,
  rotateSpoolSegment,
  type SpoolReplayResult,
};

interface PbxRow {
  id: number;
  site_id: number;
  name: string;
  ip_address: string;
  smdr_port: number;
  parser_profile: string;
  collection_enabled: number;
  home_area_code: string;
  trunk_access_code: string;
  digit_input_mode: 'user' | 'smdr';
  initial_reconnect_sec: number;
  max_reconnect_sec: number;
}

export interface IngestSourceMeta {
  sourceFile?: string;
  sourceChecksum?: string;
  contentFingerprint?: string;
  resolvedDatesSignature?: string;
  sourceLine?: number;
  importYear?: number | null;
  importStartDate?: string | null;
  importEndDate?: string | null;
  receivedAt?: Date;
  skipSpoolWrite?: boolean;
  spoolEntryId?: string | null;
  wasWrapped?: boolean;
  rawGroupLines?: string[] | null;
  batchId?: string | null;
  batchIndex?: number | null;
  batchTotal?: number | null;
  deferredSpoolCommits?: string[];
  preParsed?: ParsedSmdrResult;
  forceQuarantine?: {
    errorCode: string;
    errorMessage: string;
    profileCode?: string | null;
  };
}

export interface HistoricalImportOptions {
  requestedBy?: string;
  importYear?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  receivedAt?: Date;
}

export interface ReprocessOptions {
  importYear?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  referenceDate?: Date;
  acceptOverlapDuplicate?: boolean;
}

function sanitizePreservingNewlines(rawInput: string): string {
  // Keep '\n' boundaries for multi-line quarantined groups while stripping RFC 854 Telnet IAC, NUL, and CR
  return cleanTelnetAndLineEndings(rawInput, true);
}

function isCommittedStatus(status: string) {
  return ['parsed', 'quarantined', 'dismissed', 'superseded'].includes(status);
}

export function ingestRawSmdrLine(
  pbxId: number,
  rawLineInput: string,
  sourceType: 'tcp' | 'import' | 'simulator' = 'tcp',
  sourceMeta?: IngestSourceMeta
): {
  rawRecordId: number;
  parseStatus: 'parsed' | 'quarantined';
  logicalCallId: number | null;
  alreadyCommitted?: boolean;
  errorMessage?: string;
} {
  const cleanedLine = sourceMeta?.forceQuarantine
    ? sanitizePreservingNewlines(rawLineInput)
    : cleanTelnetAndLineEndings(rawLineInput);

  const receivedAt = sourceMeta?.receivedAt ?? new Date();
  const receivedIso = receivedAt.toISOString();

  // Persist to durable local spool immediately upon reception (unless replaying or batch-spooled)
  const spoolEntryId = sourceMeta?.skipSpoolWrite
    ? (sourceMeta.spoolEntryId ?? null)
    : appendToDiskSpool(pbxId, cleanedLine, {
        sourceType,
        ts: receivedIso,
        ...(sourceType === 'import'
          ? {
              meta: {
                hasImportContext: true,
                sourceFile: sourceMeta?.sourceFile ?? null,
                sourceChecksum: sourceMeta?.sourceChecksum ?? null,
                contentFingerprint: sourceMeta?.contentFingerprint ?? null,
                resolvedDatesSignature: sourceMeta?.resolvedDatesSignature ?? null,
                sourceLine: sourceMeta?.sourceLine ?? null,
                importYear: sourceMeta?.importYear ?? null,
                importStartDate: sourceMeta?.importStartDate ?? null,
                importEndDate: sourceMeta?.importEndDate ?? null,
                wasWrapped: sourceMeta?.wasWrapped ?? false,
                rawGroupLines: sourceMeta?.rawGroupLines ?? null,
                forceQuarantine: sourceMeta?.forceQuarantine ?? null,
                batchId: sourceMeta?.batchId ?? null,
                batchIndex: sourceMeta?.batchIndex ?? null,
                batchTotal: sourceMeta?.batchTotal ?? null,
              },
            }
          : sourceMeta?.forceQuarantine
            ? { meta: { forceQuarantine: sourceMeta.forceQuarantine } }
            : {}),
      });

  const commitSpool = () => {
    if (!spoolEntryId) return;
    if (sourceMeta?.deferredSpoolCommits) {
      sourceMeta.deferredSpoolCommits.push(spoolEntryId);
    } else {
      markSpoolEntryCommitted(pbxId, spoolEntryId);
    }
  };

  const txResult = db.transaction(() => {
    const pbx = db
      .prepare(
        `SELECT id, site_id, parser_profile, home_area_code, trunk_access_code, digit_input_mode
         FROM pbx_systems WHERE id = ?`
      )
      .get(pbxId) as PbxRow | undefined;

    if (!pbx) {
      throw new Error(`PBX controller #${pbxId} not found`);
    }

    let existingRaw: { id: number; parse_status: string } | undefined;
    if (spoolEntryId) {
      existingRaw = db
        .prepare('SELECT id, parse_status FROM raw_smdr_records WHERE pbx_id = ? AND spool_entry_id = ? LIMIT 1')
        .get(pbxId, spoolEntryId) as { id: number; parse_status: string } | undefined;

      if (existingRaw && isCommittedStatus(existingRaw.parse_status)) {
        const leg =
          existingRaw.parse_status === 'parsed'
            ? (db
                .prepare('SELECT logical_call_id FROM call_legs WHERE raw_record_id = ? LIMIT 1')
                .get(existingRaw.id) as { logical_call_id: number | null } | undefined)
            : undefined;
        return {
          rawRecordId: existingRaw.id,
          parseStatus: existingRaw.parse_status === 'parsed' ? 'parsed' as const : 'quarantined' as const,
          logicalCallId: leg?.logical_call_id ?? null,
          alreadyCommitted: true,
          errorMessage: undefined,
        };
      }
    }

    // Save immutable original SMDR record BEFORE parsing inside the same atomic transaction
    let rawRecordId: number;
    if (existingRaw) {
      rawRecordId = existingRaw.id;
    } else {
      const rawInsert = db
        .prepare(
          `INSERT INTO raw_smdr_records (
            pbx_id, received_at, source_type, source_file, source_checksum, content_fingerprint,
            resolved_dates_signature, spool_entry_id, source_line, import_year, import_start_date, import_end_date,
            import_batch_id, raw_text, record_length, parse_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
        )
        .run(
          pbxId,
          receivedIso,
          sourceType,
          sourceMeta?.sourceFile ?? null,
          sourceMeta?.sourceChecksum ?? null,
          sourceMeta?.contentFingerprint ?? null,
          sourceMeta?.resolvedDatesSignature ?? null,
          spoolEntryId,
          sourceMeta?.sourceLine ?? null,
          sourceMeta?.importYear ?? null,
          sourceMeta?.importStartDate ?? null,
          sourceMeta?.importEndDate ?? null,
          sourceMeta?.batchId ?? null,
          cleanedLine,
          cleanedLine.length
        );
      rawRecordId = Number(rawInsert.lastInsertRowid);
    }

    const quarantineInsideTx = (profileCode: string | null, errorCode: string, errorMessage: string) => {
      db.prepare("UPDATE raw_smdr_records SET parse_status = 'quarantined', detected_profile = ? WHERE id = ?").run(
        profileCode,
        rawRecordId
      );
      db.prepare(
        `INSERT INTO smdr_parse_errors (
          raw_record_id, pbx_id, error_code, error_message, raw_text, record_length
        ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(rawRecordId, pbxId, errorCode, errorMessage, cleanedLine, cleanedLine.length);
      db.prepare("UPDATE pbx_systems SET error_count = error_count + 1, last_record_at = MAX(COALESCE(last_record_at, ''), ?) WHERE id = ?").run(
        receivedIso,
        pbxId
      );
      return {
        rawRecordId,
        parseStatus: 'quarantined' as const,
        logicalCallId: null,
        alreadyCommitted: false,
        errorMessage,
      };
    };

    if (sourceMeta?.forceQuarantine) {
      return quarantineInsideTx(
        sourceMeta.forceQuarantine.profileCode ?? null,
        sourceMeta.forceQuarantine.errorCode,
        sourceMeta.forceQuarantine.errorMessage
      );
    }

    const parseOptions: SmdrParseOptions = {
      mode: sourceType === 'import' ? 'historical' : 'live',
      importYear: sourceMeta?.importYear ?? null,
      startDate: sourceMeta?.importStartDate ?? null,
      endDate: sourceMeta?.importEndDate ?? null,
    };

    const parsed =
      sourceMeta?.preParsed ?? parseSmdrRecord(cleanedLine, pbx.parser_profile, receivedAt, parseOptions);

    if (!parsed.ok) {
      return quarantineInsideTx(
        parsed.profileCode,
        parsed.errorCode ?? 'PARSE_ERROR',
        parsed.errorMessage ?? 'Unable to parse SMDR record.'
      );
    }

    const corr = processAndCorrelateParsedLeg({
      rawRecordId,
      pbxId: pbx.id,
      siteId: pbx.site_id,
      homeAreaCode: pbx.home_area_code,
      trunkAccessCode: pbx.trunk_access_code,
      digitInputMode: pbx.digit_input_mode,
      parsed,
    });

    if (corr.blockedReason) {
      return quarantineInsideTx(
        parsed.profileCode,
        corr.blockedReason,
        corr.blockedMessage ?? 'Record quarantined because target billing period is locked.'
      );
    }

    db.prepare("UPDATE raw_smdr_records SET parse_status = 'parsed', detected_profile = ? WHERE id = ?").run(
      parsed.profileCode,
      rawRecordId
    );
    db.prepare("UPDATE pbx_systems SET records_received = records_received + 1, last_record_at = MAX(COALESCE(last_record_at, ''), ?) WHERE id = ?").run(
      receivedIso,
      pbxId
    );

    return {
      rawRecordId,
      parseStatus: 'parsed' as const,
      logicalCallId: corr.logicalCallId,
      alreadyCommitted: false,
      errorMessage: undefined,
    };
  }).immediate();

  commitSpool();

  return {
    rawRecordId: txResult.rawRecordId,
    parseStatus: txResult.parseStatus,
    logicalCallId: txResult.logicalCallId,
    ...(txResult.alreadyCommitted ? { alreadyCommitted: true } : {}),
    ...(txResult.errorMessage ? { errorMessage: txResult.errorMessage } : {}),
  };
}

type PhysicalSmdrUnit =
  | { kind: 'single'; line: string; sourceLine: number }
  | { kind: 'wrapped'; lines: string[]; sourceLine: number; hadBlankLineInside: boolean };

const MAX_RECORD_LENGTH = Math.max(...Object.values(SMDR_PROFILES).map((profile) => profile.recordLength));

function groupPhysicalSmdrUnits(cleanedLines: string[]): PhysicalSmdrUnit[] {
  const units: PhysicalSmdrUnit[] = [];
  let pending: { lines: string[]; sourceLine: number; blankCount: number; hadBlankInside: boolean } | null = null;

  const flushPending = () => {
    if (!pending) return;
    if (pending.lines.length === 1) {
      units.push({ kind: 'single', line: pending.lines[0], sourceLine: pending.sourceLine });
    } else {
      units.push({
        kind: 'wrapped',
        lines: pending.lines,
        sourceLine: pending.sourceLine,
        hadBlankLineInside: pending.hadBlankInside,
      });
    }
    pending = null;
  };

  for (let idx = 0; idx < cleanedLines.length; idx++) {
    const line = cleanedLines[idx];
    if (line.length === 0) {
      if (pending) pending.blankCount++;
      continue;
    }

    const lineNo = idx + 1;
    if (isSmdrSpecialRecordLine(line)) {
      flushPending();
      units.push({ kind: 'single', line, sourceLine: lineNo });
      continue;
    }

    if (isSmdrCallRecordHeader(line)) {
      flushPending();
      pending = { lines: [line], sourceLine: lineNo, blankCount: 0, hadBlankInside: false };
      // At the longest supported width a subsequent fragment cannot be
      // a continuation. Preserve the complete call and review it separately.
      if (line.length === MAX_RECORD_LENGTH) flushPending();
      continue;
    }

    if (pending) {
      if (pending.blankCount) {
        for (let n = 0; n < pending.blankCount; n++) pending.lines.push('');
        pending.hadBlankInside = true;
      }
      pending.blankCount = 0;
      pending.lines.push(line);
    } else {
      units.push({ kind: 'single', line, sourceLine: lineNo });
    }
  }

  flushPending();
  return units;
}

interface PreparedImportUnit {
  sourceLine: number;
  canonicalRawLine: string;
  dateToken: string;
  wasWrapped?: boolean;
  rawGroupLines?: string[];
  preParsed?: ParsedSmdrResult;
  forceQuarantine?: IngestSourceMeta['forceQuarantine'];
}

function getDateTokenForParsed(parsed: ParsedSmdrResult, fallbackReceivedAt: Date): string {
  if (!parsed.ok) {
    return `err:${parsed.errorCode ?? 'PARSE_ERROR'}`;
  }
  if (parsed.recordType === 'call' && parsed.startedAtIso) {
    return parsed.startedAtIso.slice(0, 10);
  }
  const isoDay = (parsed.startedAtIso ?? fallbackReceivedAt.toISOString()).slice(0, 10);
  return `special:${parsed.recordType}:${isoDay}`;
}

function prepareImportUnits(
  cleanedLines: string[],
  configuredProfile: string,
  receivedAt: Date,
  parseOptions: SmdrParseOptions
): PreparedImportUnit[] {
  const units = groupPhysicalSmdrUnits(cleanedLines);
  const prepared: PreparedImportUnit[] = [];

  for (const unit of units) {
    if (unit.kind === 'single') {
      const parsed = parseSmdrRecord(unit.line, configuredProfile, receivedAt, parseOptions);
      prepared.push({
        sourceLine: unit.sourceLine,
        canonicalRawLine: unit.line,
        dateToken: getDateTokenForParsed(parsed, receivedAt),
        wasWrapped: false,
        preParsed: parsed,
      });
    } else {
      const wrappedRes = validateWrappedSmdrGroup(
        unit.lines,
        unit.hadBlankLineInside,
        configuredProfile,
        receivedAt,
        parseOptions
      );

      if (!wrappedRes.ok) {
        prepared.push({
          sourceLine: unit.sourceLine,
          canonicalRawLine: wrappedRes.reconstructedLine,
          dateToken: `err:${wrappedRes.errorCode}`,
          wasWrapped: true,
          rawGroupLines: unit.lines,
          forceQuarantine: {
            errorCode: wrappedRes.errorCode,
            errorMessage: wrappedRes.errorMessage,
            profileCode: wrappedRes.profileCode,
          },
        });
      } else {
        prepared.push({
          sourceLine: unit.sourceLine,
          canonicalRawLine: wrappedRes.reconstructedLine,
          dateToken: getDateTokenForParsed(wrappedRes.parsed, receivedAt),
          wasWrapped: true,
          rawGroupLines: unit.lines,
          preParsed: wrappedRes.parsed,
        });
      }
    }
  }

  return prepared;
}

function hashCanonicalLines(canonicalLines: string[]): string {
  return crypto.createHash('sha256').update(canonicalLines.join('\n'), 'utf8').digest('hex');
}

function hashResolvedDateTokens(dateTokens: string[]): string {
  return crypto.createHash('sha256').update(JSON.stringify(dateTokens), 'utf8').digest('hex');
}

// A posted row in a mixed file cannot make the other rows retryable.
// Match by position within a complete batch, including repeated lines.
function canRetryImportRow(pbxId: number, unit: Pick<PreparedImportUnit, 'preParsed' | 'forceQuarantine'>) {
  return !unit.forceQuarantine && unit.preParsed?.ok && !findLockedPeriodBlockForParsed(pbxId, unit.preParsed);
}

function normOccurrenceVal(val: string | null | undefined): string {
  return (val ?? '').trim();
}

function buildOccurrenceKeyFromFields(fields: {
  pbxId: number;
  recordType: string;
  startedAt: string;
  durationSec: number;
  callingParty: string | null | undefined;
  calledParty: string | null | undefined;
  dialedDigits: string | null | undefined;
  trunkNumber: string | null | undefined;
  completionStatus: string | null | undefined;
  transferFlag: string | null | undefined;
  thirdParty: string | null | undefined;
  accountCode: string | null | undefined;
  callIdentifier: string | null | undefined;
  callSequenceId: string | null | undefined;
  associatedCallId: string | null | undefined;
  ani: string | null | undefined;
  dnis: string | null | undefined;
}): string {
  if (fields.recordType === 'time_change' || fields.recordType === 'clock_malfunction') {
    return JSON.stringify([
      fields.pbxId,
      fields.recordType,
      normOccurrenceVal(fields.startedAt),
      normOccurrenceVal(fields.callingParty) || 'SYSTEM',
      normOccurrenceVal(fields.calledParty) || 'EVENT',
      normOccurrenceVal(fields.completionStatus) || 'S',
    ]);
  }
  return JSON.stringify([
    fields.pbxId,
    fields.recordType || 'call',
    normOccurrenceVal(fields.startedAt),
    Number(fields.durationSec) || 0,
    normOccurrenceVal(fields.callingParty) || 'UNKNOWN',
    normOccurrenceVal(fields.calledParty) || 'UNKNOWN',
    normOccurrenceVal(fields.dialedDigits),
    normOccurrenceVal(fields.trunkNumber),
    normOccurrenceVal(fields.completionStatus) || 'A',
    normOccurrenceVal(fields.transferFlag),
    normOccurrenceVal(fields.thirdParty),
    normOccurrenceVal(fields.accountCode),
    normOccurrenceVal(fields.callIdentifier),
    normOccurrenceVal(fields.callSequenceId),
    normOccurrenceVal(fields.associatedCallId),
    normOccurrenceVal(fields.ani),
    normOccurrenceVal(fields.dnis),
  ]);
}

function buildOccurrenceKeyFromParsed(
  pbxId: number,
  parsed: ParsedSmdrResult,
  fallbackReceivedAt?: Date
): string | null {
  if (!parsed.ok) return null;
  const startedAt =
    parsed.recordType === 'time_change' || parsed.recordType === 'clock_malfunction'
      ? parsed.startedAtIso ?? (fallbackReceivedAt ?? new Date()).toISOString()
      : parsed.startedAtIso ?? '';
  if (!startedAt) return null;
  return buildOccurrenceKeyFromFields({
    pbxId,
    recordType: parsed.recordType,
    startedAt,
    durationSec: parsed.durationSec ?? 0,
    callingParty: parsed.callingParty,
    calledParty: parsed.calledParty,
    dialedDigits: parsed.dialedDigits,
    trunkNumber: parsed.trunkNumber,
    completionStatus: parsed.completionStatus,
    transferFlag: parsed.transferFlag,
    thirdParty: parsed.thirdParty,
    accountCode: parsed.accountCode,
    callIdentifier: parsed.callIdentifier,
    callSequenceId: parsed.callSequenceId,
    associatedCallId: parsed.associatedCallId,
    ani: parsed.ani,
    dnis: parsed.dnis,
  });
}

function findLockedPeriodBlockForParsed(
  pbxId: number,
  parsed: ParsedSmdrResult
): { message: string } | null {
  if (!parsed.ok || (parsed.recordType !== 'call') || !parsed.startedAtIso) return null;
  const startedAtIso = parsed.startedAtIso;
  const day = startedAtIso.slice(0, 10);
  const directPeriod = findBillingPeriodInfo(startedAtIso);
  if (directPeriod?.status === 'locked') {
    return {
      message: `Billing period ${directPeriod.periodCode ?? directPeriod.id} (${day}) is locked; SMDR record held in quarantine for review.`,
    };
  }

  const callId = parsed.callIdentifier ?? null;
  const associatedId = parsed.associatedCallId ?? null;
  if (callId || associatedId) {
    const durationSec = parsed.durationSec ?? 0;
    const endedAtIso = new Date(Date.parse(startedAtIso) + durationSec * 1000).toISOString();
    const precisionMarginMs = 60_000;
    const matchedCall = db
      .prepare(
        `WITH matching_calls AS (
           SELECT id FROM logical_calls WHERE pbx_id = @pbx AND call_identifier IN (@callId, @associatedId)
           UNION
           SELECT id FROM logical_calls WHERE pbx_id = @pbx AND associated_call_id IN (@callId, @associatedId)
           UNION
           SELECT logical_call_id FROM call_legs WHERE pbx_id = @pbx AND call_identifier IN (@callId, @associatedId)
           UNION
           SELECT logical_call_id FROM call_legs WHERE pbx_id = @pbx AND associated_call_id IN (@callId, @associatedId)
         )
         SELECT lc.id, lc.started_at, lc.billing_period_id
         FROM matching_calls m JOIN logical_calls lc ON lc.id = m.id
         WHERE julianday(lc.started_at) <= julianday(@latestStart)
           AND julianday(lc.ended_at) >= julianday(@earliestEnd)
         ORDER BY abs(julianday(lc.ended_at) - julianday(@start)), lc.id DESC LIMIT 1`
      )
      .get({
        pbx: pbxId,
        callId,
        associatedId,
        start: startedAtIso,
        latestStart: new Date(Date.parse(endedAtIso) + precisionMarginMs).toISOString(),
        earliestEnd: new Date(Date.parse(startedAtIso) - precisionMarginMs).toISOString(),
      }) as { id: number; started_at: string; billing_period_id: number | null } | undefined;

    if (matchedCall) {
      const matchedById = matchedCall.billing_period_id !== null ? findBillingPeriodById(matchedCall.billing_period_id) : null;
      // The earlier start is either the already-checked incoming date or the matched call's date.
      const lockedMatched = matchedById?.status === 'locked' ? matchedById : findBillingPeriodInfo(matchedCall.started_at);
      if (lockedMatched.status === 'locked') {
        return {
          message: `Matched call #${matchedCall.id} belongs to locked billing period ${lockedMatched.periodCode ?? lockedMatched.id} (${(lockedMatched.startDate ?? matchedCall.started_at).slice(0, 10)}); leg held in quarantine for review.`,
        };
      }
    }
  }

  return null;
}

function hasHandledImportBatch(params: {
  pbxId: number;
  contentFingerprint: string;
  resolvedDatesSignature: string;
  preparedUnits: Pick<PreparedImportUnit, 'preParsed' | 'forceQuarantine'>[];
}): boolean {
  const matches = db.prepare(`
    SELECT r.import_batch_id, r.received_at, r.source_checksum, r.parse_status,
           EXISTS (SELECT 1 FROM smdr_parse_errors e WHERE e.raw_record_id = r.id
                   AND e.resolved = 0 AND e.error_code = 'OVERLAP_DUPLICATE_REVIEW') AS overlap
    FROM raw_smdr_records r
    WHERE r.pbx_id = ? AND r.source_type = 'import' AND r.content_fingerprint = ?
      AND r.resolved_dates_signature = ?
    ORDER BY r.source_line, r.id
  `).all(params.pbxId, params.contentFingerprint, params.resolvedDatesSignature) as Array<{
    import_batch_id: string | null;
    received_at: string;
    source_checksum: string | null;
    parse_status: string;
    overlap: number;
  }>;
  const batches = new Map<string, typeof matches>();
  for (const row of matches) {
    const key = row.import_batch_id ?? `legacy:${row.received_at}:${row.source_checksum}`;
    const rows = batches.get(key) ?? [];
    rows.push(row);
    batches.set(key, rows);
  }
  for (const rows of batches.values()) {
    if (rows.length !== params.preparedUnits.length) continue;
    if (rows.every((row, index) => isCommittedStatus(row.parse_status) &&
        (row.parse_status !== 'quarantined' || row.overlap ||
         !canRetryImportRow(params.pbxId, params.preparedUnits[index])))) return true;
  }

  return false;
}

function hasEquivalentHistoricalDuplicate(params: {
  pbxId: number;
  checksum: string;
  contentFingerprint: string;
  resolvedDatesSignature: string;
  dateTokens: string[];
  configuredProfile: string;
  preparedUnits: PreparedImportUnit[];
}): boolean {
  if (hasHandledImportBatch(params)) return true;

  // Backward-compatible duplicate verification against pre-upgrade rows whose resolved_dates_signature is NULL
  const legacyCandidates = db
    .prepare(
      `SELECT r.id, r.source_checksum, r.received_at, r.import_year, r.import_start_date, r.import_end_date,
              r.raw_text, r.parse_status, cl.started_at as leg_started_at, cl.record_type as leg_record_type
       FROM raw_smdr_records r
       LEFT JOIN call_legs cl ON cl.raw_record_id = r.id
       WHERE r.pbx_id = ?
         AND r.source_type = 'import'
         AND r.parse_status IN ('parsed', 'quarantined')
         AND r.resolved_dates_signature IS NULL
         AND (
           r.content_fingerprint = ?
           OR (r.content_fingerprint IS NULL AND r.source_checksum = ?)
         )
       ORDER BY COALESCE(r.source_line, r.id) ASC, r.id ASC`
    )
    .all(params.pbxId, params.contentFingerprint, params.checksum) as Array<{
    id: number;
    source_checksum: string | null;
    received_at: string;
    import_year: number | null;
    import_start_date: string | null;
    import_end_date: string | null;
    raw_text: string;
    parse_status: string;
    leg_started_at: string | null;
    leg_record_type: string | null;
  }>;

  if (legacyCandidates.length === 0) return false;

  const grouped = new Map<string, typeof legacyCandidates>();
  for (const row of legacyCandidates) {
    const batchKey = [
      row.source_checksum ?? '',
      row.received_at,
      row.import_year ?? '',
      row.import_start_date ?? '',
      row.import_end_date ?? '',
    ].join('|');
    const list = grouped.get(batchKey) ?? [];
    list.push(row);
    grouped.set(batchKey, list);
  }

  for (const batchRows of grouped.values()) {
    if (batchRows.length !== params.dateTokens.length) continue;
    if (batchRows.some((row, index) => row.parse_status === 'quarantined' &&
        canRetryImportRow(params.pbxId, params.preparedUnits[index]))) {
      continue;
    }

    let allMatch = true;
    for (let i = 0; i < batchRows.length; i++) {
      const r = batchRows[i];
      let token: string;
      if (r.leg_started_at) {
        if (r.leg_record_type === 'time_change' || r.leg_record_type === 'clock_malfunction') {
          token = `special:${r.leg_record_type}:${r.leg_started_at.slice(0, 10)}`;
        } else {
          token = r.leg_started_at.slice(0, 10);
        }
      } else {
        const refMs = parseServerUtcDate(r.received_at)?.getTime() ?? NaN;
        const refDate = Number.isFinite(refMs) ? new Date(refMs) : new Date();
        const parsed = parseSmdrRecord(r.raw_text, params.configuredProfile, refDate, {
          mode: 'historical',
          importYear: r.import_year,
          startDate: r.import_start_date,
          endDate: r.import_end_date,
        });
        token = getDateTokenForParsed(parsed, refDate);
      }
      if (token !== params.dateTokens[i]) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) return true;
  }

  return false;
}

// Match one prior occurrence per new row before posting any rows in this batch.
// Structured legs can outlive raw captures. If provenance expired, hold a match
// for operator review instead of silently billing it again.
function checkImportOverlaps(
  pbxId: number,
  preparedUnits: Pick<PreparedImportUnit, 'preParsed' | 'forceQuarantine'>[],
  receivedAt: Date
) {
  // Occurrence keys require the same timestamp. Avoid loading every leg
  // that happened on a day represented in the export.
  const timestamps = new Set<string>();
  for (const unit of preparedUnits) {
    if (!unit.forceQuarantine && unit.preParsed?.ok) {
      timestamps.add(unit.preParsed.startedAtIso ?? receivedAt.toISOString());
    }
  }

  interface PriorImportLegMatch {
    legId: number;
    rawRecordId: number;
    logicalCallId: number | null;
    pbxId: number;
    recordType: string;
    startedAt: string;
    durationSec: number;
    callingParty: string;
    calledParty: string;
    dialedDigits: string | null;
    trunkNumber: string | null;
    completionStatus: string;
    transferFlag: string | null;
    thirdParty: string | null;
    accountCode: string | null;
    callIdentifier: string | null;
    callSequenceId: string | null;
    associatedCallId: string | null;
    ani: string | null;
    dnis: string | null;
    sourceFile: string | null;
    receivedAt: string | null;
    billingPeriodId: number | null;
    periodCode: string | null;
    periodStatus: string | null;
  }

  const priorByKey = new Map<string, PriorImportLegMatch[]>();
  if (timestamps.size > 0) {
    const priorLegs = db
      .prepare(
        `SELECT cl.id as legId,
                cl.raw_record_id as rawRecordId,
                cl.logical_call_id as logicalCallId,
                cl.pbx_id as pbxId,
                cl.record_type as recordType,
                cl.started_at as startedAt,
                cl.duration_sec as durationSec,
                cl.calling_party as callingParty,
                cl.called_party as calledParty,
                cl.dialed_digits as dialedDigits,
                cl.trunk_number as trunkNumber,
                cl.completion_status as completionStatus,
                cl.transfer_flag as transferFlag,
                cl.third_party as thirdParty,
                cl.account_code as accountCode,
                cl.call_identifier as callIdentifier,
                cl.call_sequence_id as callSequenceId,
                cl.associated_call_id as associatedCallId,
                cl.ani,
                cl.dnis,
                r.source_file as sourceFile,
                r.received_at as receivedAt,
                COALESCE(lc.billing_period_id, bp.id) as billingPeriodId,
                bp.period_code as periodCode,
                bp.status as periodStatus
         FROM call_legs cl
         LEFT JOIN raw_smdr_records r ON r.id = cl.raw_record_id
         LEFT JOIN logical_calls lc ON lc.id = cl.logical_call_id
         LEFT JOIN billing_periods bp ON bp.id = COALESCE(
           lc.billing_period_id,
           (SELECT bp2.id FROM billing_periods bp2
            WHERE bp2.start_date <= substr(cl.started_at, 1, 10)
              AND bp2.end_date >= substr(cl.started_at, 1, 10)
            ORDER BY (bp2.status = 'locked') DESC, bp2.start_date DESC, bp2.id DESC LIMIT 1)
         )
         WHERE cl.pbx_id = ?
           AND (r.id IS NULL OR (r.source_type IN ('import', 'tcp') AND r.parse_status = 'parsed'))
           AND trim(cl.started_at) IN (SELECT value FROM json_each(?))
         ORDER BY cl.id ASC`
      )
      .all(pbxId, JSON.stringify([...timestamps])) as PriorImportLegMatch[];

    for (const leg of priorLegs) {
      const key = buildOccurrenceKeyFromFields(leg);
      const list = priorByKey.get(key) ?? [];
      list.push(leg);
      priorByKey.set(key, list);
    }
  }

  const seenInBatchCount = new Map<string, number>();
  return preparedUnits.map((unit) => {
    let unitForceQuarantine = unit.forceQuarantine;

    if (!unitForceQuarantine && unit.preParsed?.ok) {
      const occKey = buildOccurrenceKeyFromParsed(pbxId, unit.preParsed, receivedAt);
      if (occKey) {
        const priorMatches = priorByKey.get(occKey) ?? [];
        const priorIdx = seenInBatchCount.get(occKey) ?? 0;
        seenInBatchCount.set(occKey, priorIdx + 1);
        if (priorIdx < priorMatches.length) {
          const matched = priorMatches[priorIdx];
          const idPart = unit.preParsed.callIdentifier
            ? `call ID ${unit.preParsed.callIdentifier}`
            : 'blank call identifier';
          const periodLabel = matched.periodCode
            ? `${matched.periodCode} (${matched.periodStatus ?? 'open'}, period #${matched.billingPeriodId})`
            : 'open/unassigned';
          unitForceQuarantine = {
            errorCode: 'OVERLAP_DUPLICATE_REVIEW',
            profileCode: unit.preParsed.profileCode,
            errorMessage: `Overlapping historical export detected for PBX #${pbxId} (${idPart} at ${matched.startedAt}): equivalent occurrence already posted from ${matched.sourceFile || 'earlier capture'} (raw #${matched.rawRecordId}, leg #${matched.legId}${matched.logicalCallId ? `, call #${matched.logicalCallId}` : ''}, period ${periodLabel}). Held in quarantine before billing; accept as legitimate repeat or dismiss duplicate.`,
          };
        }
      }
    }

    return unitForceQuarantine;
  });
}

export function importHistoricalSmdrContent(
  pbxId: number,
  fileName: string,
  content: string,
  options?: HistoricalImportOptions
): { imported: number; quarantined: number; skippedDuplicateFile: boolean; acknowledgementPending?: boolean } {
  function auditImport(imported: number, quarantined: number, duplicate = false) {
    if (!options?.requestedBy) return;
    logAudit(options.requestedBy, 'IMPORT_SMDR', 'pbx_system', pbxId, duplicate
      ? `Skipped duplicate import ${fileName}`
      : `Imported ${fileName}: ${imported} parsed, ${quarantined} quarantined`);
  }

  const checksum = crypto.createHash('sha256').update(content).digest('hex');
  const rawSplit = content.replace(/^\uFEFF/, '').split(/\r\n|[\r\n]/);
  const cleanedLines = rawSplit.map((line) => cleanTelnetAndLineEndings(line));

  const importYear =
    typeof options?.importYear === 'number' && Number.isInteger(options.importYear) ? options.importYear : null;
  const importStartDate = options?.startDate ? String(options.startDate) : null;
  const importEndDate = options?.endDate ? String(options.endDate) : null;
  const receivedAt = options?.receivedAt ?? new Date();
  const receivedIso = receivedAt.toISOString();

  const parseOptions: SmdrParseOptions = {
    mode: 'historical',
    importYear,
    startDate: importStartDate,
    endDate: importEndDate,
  };

  const pbxPrecheck = db.prepare('SELECT id, parser_profile FROM pbx_systems WHERE id = ?').get(pbxId) as
    | { id: number; parser_profile: string }
    | undefined;
  if (!pbxPrecheck) {
    throw new Error(`PBX controller #${pbxId} not found`);
  }

  const preparedUnits = cleanedLines.some(line => line.trim())
    ? prepareImportUnits(cleanedLines, pbxPrecheck.parser_profile, receivedAt, parseOptions) : [];
  if (preparedUnits.length === 0) {
    return { imported: 0, quarantined: 0, skippedDuplicateFile: false };
  }

  const contentFingerprint = hashCanonicalLines(preparedUnits.map((u) => u.canonicalRawLine));
  const dateTokens = preparedUnits.map((u) => u.dateToken);
  const resolvedDatesSignature = hashResolvedDateTokens(dateTokens);

  if (
    hasEquivalentHistoricalDuplicate({
      pbxId,
      checksum,
      contentFingerprint,
      resolvedDatesSignature,
      dateTokens,
      configuredProfile: pbxPrecheck.parser_profile,
      preparedUnits,
    })
  ) {
    auditImport(0, 0, true);
    return { imported: 0, quarantined: 0, skippedDuplicateFile: true };
  }

  // Persist every batch unit to disk spool with full historical context & batch state BEFORE SQLite inserts
  const batchId = crypto.randomUUID();
  const batchTotal = preparedUnits.length;
  const spooledEntryIds: string[] = [];

  for (let idx = 0; idx < preparedUnits.length; idx++) {
    const unit = preparedUnits[idx];
    const entryId = appendToDiskSpool(pbxId, unit.canonicalRawLine, {
      sourceType: 'import',
      ts: receivedIso,
      meta: {
        hasImportContext: true,
        requestedBy: options?.requestedBy,
        sourceFile: fileName,
        sourceChecksum: checksum,
        contentFingerprint,
        resolvedDatesSignature,
        sourceLine: unit.sourceLine,
        importYear,
        importStartDate,
        importEndDate,
        wasWrapped: Boolean(unit.wasWrapped),
        rawGroupLines: unit.rawGroupLines ?? null,
        forceQuarantine: unit.forceQuarantine ?? null,
        batchId,
        batchIndex: idx,
        batchTotal,
      },
    });
    spooledEntryIds.push(entryId);
  }

  const txOut = db.transaction(() => {
    const pbx = db.prepare('SELECT id, parser_profile FROM pbx_systems WHERE id = ?').get(pbxId) as
      | { id: number; parser_profile: string }
      | undefined;
    if (!pbx) {
      throw new Error(`PBX controller #${pbxId} not found`);
    }

    if (
      hasEquivalentHistoricalDuplicate({
        pbxId,
        checksum,
        contentFingerprint,
        resolvedDatesSignature,
        dateTokens,
        configuredProfile: pbx.parser_profile,
        preparedUnits,
      })
    ) {
      auditImport(0, 0, true);
      return {
        summary: { imported: 0, quarantined: 0, skippedDuplicateFile: true },
        deferredSpoolCommits: spooledEntryIds,
      };
    }

    const holds = checkImportOverlaps(pbxId, preparedUnits, receivedAt);
    const deferredSpoolCommits: string[] = [];
    let imported = 0;
    let quarantined = 0;

    for (let idx = 0; idx < preparedUnits.length; idx++) {
      const unit = preparedUnits[idx];
      const unitForceQuarantine = holds[idx];
      const res = ingestRawSmdrLine(pbxId, unit.canonicalRawLine, 'import', {
        sourceFile: fileName,
        sourceChecksum: checksum,
        contentFingerprint,
        resolvedDatesSignature,
        sourceLine: unit.sourceLine,
        importYear,
        importStartDate,
        importEndDate,
        receivedAt,
        skipSpoolWrite: true,
        spoolEntryId: spooledEntryIds[idx],
        wasWrapped: unit.wasWrapped,
        rawGroupLines: unit.rawGroupLines ?? null,
        batchId,
        batchIndex: idx,
        batchTotal,
        deferredSpoolCommits,
        ...(unitForceQuarantine ? { forceQuarantine: unitForceQuarantine } : { preParsed: unit.preParsed }),
      });
      if (res.parseStatus === 'parsed') imported++;
      else quarantined++;
    }

    auditImport(imported, quarantined);
    return {
      summary: { imported, quarantined, skippedDuplicateFile: false },
      deferredSpoolCommits,
    };
  }).immediate();

  if (txOut.deferredSpoolCommits.length > 0) {
    try {
      markSpoolEntriesCommitted(pbxId, txOut.deferredSpoolCommits);
    } catch {
      // The database and audit have committed. Replay can finish the acknowledgment
      // using the stable spool IDs without generating another billed leg.
      console.error(`[SMDR] PBX #${pbxId} import committed with pending spool acknowledgments.`);
      return { ...txOut.summary, acknowledgementPending: true };
    }
  }

  return txOut.summary;
}

const calendarDate = z.iso.date();

function hasHistoricalContext(meta?: SpoolImportMeta): boolean {
  if (!meta) return false;
  const { importYear, importStartDate, importEndDate } = meta;
  if (importStartDate != null || importEndDate != null) {
    return importYear == null && typeof importStartDate === 'string' && typeof importEndDate === 'string' &&
      calendarDate.safeParse(importStartDate).success && calendarDate.safeParse(importEndDate).success &&
      importStartDate <= importEndDate;
  }
  if (importYear != null) return Number.isInteger(importYear) && importYear >= 2000 && importYear <= 2100;
  // Explicit automatic year selection has no dates. A filename alone does
  // not establish that an operator chose this mode.
  return meta.hasImportContext === true;
}

function completeImportBatch(entries: UncommittedSpoolEntry[]): boolean {
  const first = entries[0]?.meta;
  if (entries.length === 1 && !first?.batchId && first?.batchIndex == null && first?.batchTotal == null) return true;
  if (!first?.batchId || first.batchTotal !== entries.length) return false;
  const indices = new Set<number>();
  for (const { meta } of entries) {
    const index = meta?.batchIndex;
    if (!meta || typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= entries.length ||
        meta.requestedBy !== first.requestedBy || meta.batchTotal !== entries.length || meta.contentFingerprint !== first.contentFingerprint ||
        meta.resolvedDatesSignature !== first.resolvedDatesSignature || meta.sourceChecksum !== first.sourceChecksum ||
        meta.importYear !== first.importYear || meta.importStartDate !== first.importStartDate ||
        meta.importEndDate !== first.importEndDate || meta.hasImportContext !== first.hasImportContext) return false;
    indices.add(index);
  }
  return indices.size === entries.length;
}

function replayMetaFromEntry(entry: UncommittedSpoolEntry): {
  receivedAt: Date;
  meta: IngestSourceMeta;
} {
  const tsMs = Date.parse(entry.ts);
  const receivedAt = Number.isFinite(tsMs) ? new Date(tsMs) : new Date();
  const m: SpoolImportMeta | undefined = entry.meta;

  if (entry.sourceType === 'import' && !hasHistoricalContext(m)) {
    return {
      receivedAt,
      meta: {
        receivedAt,
        skipSpoolWrite: true,
        spoolEntryId: entry.entryId,
        forceQuarantine: {
          errorCode: 'MISSING_IMPORT_METADATA',
          errorMessage:
            'Historical import metadata is missing. Select Override Year or Override Date Range before reprocessing.',
        },
      },
    };
  }

  return {
    receivedAt,
    meta: {
      receivedAt,
      skipSpoolWrite: true,
      spoolEntryId: entry.entryId,
      ...(m?.sourceFile ? { sourceFile: m.sourceFile } : {}),
      ...(m?.sourceChecksum ? { sourceChecksum: m.sourceChecksum } : {}),
      ...(m?.contentFingerprint ? { contentFingerprint: m.contentFingerprint } : {}),
      ...(m?.resolvedDatesSignature ? { resolvedDatesSignature: m.resolvedDatesSignature } : {}),
      ...(typeof m?.sourceLine === 'number' ? { sourceLine: m.sourceLine } : {}),
      importYear: m?.importYear ?? null,
      importStartDate: m?.importStartDate ?? null,
      importEndDate: m?.importEndDate ?? null,
      wasWrapped: Boolean(m?.wasWrapped),
      rawGroupLines: m?.rawGroupLines ?? null,
      batchId: m?.batchId ?? null,
      batchIndex: m?.batchIndex ?? null,
      batchTotal: m?.batchTotal ?? null,
      ...(m?.forceQuarantine ? { forceQuarantine: m.forceQuarantine } : {}),
    },
  };
}

export function replayUncommittedSpoolEntries(filterPbxId?: number): SpoolReplayResult {
  return replayEntries(listUncommittedSpoolEntries(filterPbxId));
}

export function recoverStartupCaptures(): SpoolReplayResult {
  const pending = listUncommittedSpoolEntries();
  const eligible = pending.filter((entry) => spoolScope && entry.scope === spoolScope && !entry.invalidCaptureMetadata);
  if (eligible.length < pending.length) {
    console.warn(`[SMDR] Left ${pending.length - eligible.length} pending captures with unverified origin or invalid metadata on disk for review.`);
  }
  return replayEntries(eligible);
}

function replayEntries(entries: UncommittedSpoolEntry[]): SpoolReplayResult {
  const results: SpoolReplayResult['entries'] = [];
  let recovered = 0;
  let acknowledged = 0;
  let quarantined = 0;
  let failed = 0;

  type WorkUnit =
    | { kind: 'single'; entry: UncommittedSpoolEntry }
    | { kind: 'batch'; key: string; pbxId: number; batchId: string; entries: UncommittedSpoolEntry[] };

  const workUnits: WorkUnit[] = [];
  const batchUnitMap = new Map<string, Extract<WorkUnit, { kind: 'batch' }>>();

  const retired = db.prepare('SELECT 1 FROM retired_spool_entries WHERE pbx_id = ? AND spool_entry_id = ?');
  for (const entry of entries) {
    if (retired.get(entry.pbxId, entry.entryId)) {
      const { pbxId, entryId, fileName } = entry;
      try {
        markSpoolEntryCommitted(pbxId, entryId);
        acknowledged++;
        results.push({ pbxId, entryId, fileName, status: 'acknowledged' });
      } catch (err) {
        failed++;
        results.push({ pbxId, entryId, fileName, status: 'failed', error: String(err) });
      }
      continue;
    }
    // Standalone historical entries use the same overlap checks as whole files.
    if (entry.sourceType === 'import') {
      const effectiveBatchId = entry.meta?.batchId ?? `single:${entry.entryId}`;
      const key = `${entry.pbxId}:${effectiveBatchId}`;
      let unit = batchUnitMap.get(key);
      if (!unit) {
        unit = { kind: 'batch', key, pbxId: entry.pbxId, batchId: effectiveBatchId, entries: [] };
        batchUnitMap.set(key, unit);
        workUnits.push(unit);
      }
      unit.entries.push(entry);
    } else {
      workUnits.push({ kind: 'single', entry });
    }
  }

  for (const unit of workUnits) {
    if (unit.kind === 'single') {
      const entry = unit.entry;
      try {
        const prepared = replayMetaFromEntry(entry);

        const res = ingestRawSmdrLine(entry.pbxId, entry.raw, entry.sourceType, prepared.meta);

        if (res.alreadyCommitted) {
          acknowledged++;
          results.push({
            pbxId: entry.pbxId,
            entryId: entry.entryId,
            fileName: entry.fileName,
            status: 'acknowledged',
            parseStatus: res.parseStatus,
          });
        } else {
          recovered++;
          if (res.parseStatus === 'quarantined') quarantined++;
          results.push({
            pbxId: entry.pbxId,
            entryId: entry.entryId,
            fileName: entry.fileName,
            status: 'recovered',
            parseStatus: res.parseStatus,
          });
        }
      } catch (err) {
        failed++;
        results.push({
          pbxId: entry.pbxId,
          entryId: entry.entryId,
          fileName: entry.fileName,
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        });
      }
      continue;
    }

    // Batch historical import recovery: restore atomically only if complete, otherwise quarantine entire incomplete batch
    const batchEntries = [...unit.entries].sort(
      (a, b) => (a.meta?.batchIndex ?? 0) - (b.meta?.batchIndex ?? 0)
    );
    const expectedTotal = batchEntries[0]?.meta?.batchTotal ?? null;

    const existingCheckStmt = db.prepare(
      'SELECT id, parse_status FROM raw_smdr_records WHERE pbx_id = ? AND spool_entry_id = ? LIMIT 1'
    );

    const uncommittedInDb: UncommittedSpoolEntry[] = [];
    const alreadyCommittedEntries: Array<{ entry: UncommittedSpoolEntry; parseStatus: 'parsed' | 'quarantined' }> = [];

    for (const entry of batchEntries) {
      const row = existingCheckStmt.get(unit.pbxId, entry.entryId) as { id: number; parse_status: string } | undefined;
      if (row && isCommittedStatus(row.parse_status)) {
        alreadyCommittedEntries.push({ entry, parseStatus: row.parse_status === 'parsed' ? 'parsed' : 'quarantined' });
      } else {
        uncommittedInDb.push(entry);
      }
    }

    if (alreadyCommittedEntries.length > 0) {
      let ackError: string | undefined;
      try {
        markSpoolEntriesCommitted(unit.pbxId, alreadyCommittedEntries.map(item => item.entry.entryId));
      } catch {
        ackError = 'Record already stored. Unable to write its spool acknowledgment.';
      }
      for (const { entry, parseStatus } of alreadyCommittedEntries) {
        const { pbxId, entryId, fileName } = entry;
        if (ackError) {
          failed++;
          results.push({ pbxId, entryId, fileName, status: 'failed', error: ackError });
        } else {
          acknowledged++;
          results.push({ pbxId, entryId, fileName, status: 'acknowledged', parseStatus });
        }
      }
    }

    if (uncommittedInDb.length === 0) continue;

    const isBatchComplete = completeImportBatch(batchEntries);
    const firstMeta = batchEntries[0].meta;

    try {
      // Nested ingest transactions are savepoints. Acknowledge only after the
      // outer SQLite transaction succeeds, even when quarantining a partial file.
      const deferredSpoolCommits: string[] = [];
      const batchOutcomes = db.transaction(() => {
        const outcomes: Array<{
          entry: UncommittedSpoolEntry;
          parseStatus?: 'parsed' | 'quarantined';
          alreadyCommitted?: boolean;
        }> = [];

        const auditRecovery = () => {
          const stored = outcomes.filter(item => !item.alreadyCommitted);
          if (!stored.length) return;
          const held = stored.filter(item => item.parseStatus === 'quarantined').length;
          const operator = typeof firstMeta?.requestedBy === 'string' ? firstMeta.requestedBy.slice(0, 60) : '';
          logAudit('SMDR recovery', 'RECOVER_SMDR_IMPORT', 'pbx_system', unit.pbxId,
            `Recovered batch ${unit.batchId}: ${stored.length - held} parsed, ${held} quarantined` +
            (operator ? ` (requested by ${operator})` : ''));
        };

        if (!isBatchComplete) {
          const incompleteMsg = `Historical import batch '${unit.batchId}' is incomplete or inconsistent (${batchEntries.length}/${expectedTotal ?? '?'} records available in spool); held in quarantine for review.`;
          for (const entry of uncommittedInDb) {
            const prepared = replayMetaFromEntry(entry);
            const res = ingestRawSmdrLine(entry.pbxId, entry.raw, entry.sourceType, {
              ...prepared.meta,
              deferredSpoolCommits,
              forceQuarantine: {
                errorCode: 'INCOMPLETE_IMPORT_BATCH',
                errorMessage: incompleteMsg,
              },
            });
            outcomes.push({ entry, parseStatus: res.parseStatus, alreadyCommitted: res.alreadyCommitted });
          }
          auditRecovery();
          return outcomes;
        }

        const profile = db.prepare('SELECT parser_profile FROM pbx_systems WHERE id = ?')
          .pluck().get(unit.pbxId) as string | undefined;
        if (!profile) throw new Error(`PBX controller #${unit.pbxId} not found`);
        const prepared = uncommittedInDb.map((entry) => {
          const { receivedAt, meta } = replayMetaFromEntry(entry);
          const preParsed = meta.forceQuarantine ? undefined : parseSmdrRecord(entry.raw, profile, receivedAt, {
            mode: 'historical', importYear: meta.importYear,
            startDate: meta.importStartDate, endDate: meta.importEndDate,
          });
          return { ...meta, receivedAt, preParsed };
        });
        // A successful retry can include review holds. Only acknowledge the
        // entire original file if a complete matching batch has handled it.
        if (!alreadyCommittedEntries.length && firstMeta?.contentFingerprint && firstMeta.resolvedDatesSignature &&
            hasHistoricalContext(firstMeta) && hasHandledImportBatch({
              pbxId: unit.pbxId,
              contentFingerprint: firstMeta.contentFingerprint,
              resolvedDatesSignature: firstMeta.resolvedDatesSignature,
              preparedUnits: prepared,
            })) {
          for (const entry of uncommittedInDb) {
            deferredSpoolCommits.push(entry.entryId);
            outcomes.push({ entry, alreadyCommitted: true });
          }
          return outcomes;
        }
        const holds = checkImportOverlaps(unit.pbxId, prepared, prepared[0].receivedAt);
        for (const [index, entry] of uncommittedInDb.entries()) {
          const res = ingestRawSmdrLine(entry.pbxId, entry.raw, entry.sourceType, {
            ...prepared[index], forceQuarantine: holds[index], deferredSpoolCommits,
          });
          outcomes.push({ entry, parseStatus: res.parseStatus, alreadyCommitted: res.alreadyCommitted });
        }
        auditRecovery();
        return outcomes;
      }).immediate();

      try {
        markSpoolEntriesCommitted(unit.pbxId, deferredSpoolCommits);
      } catch {
        throw new Error('Batch stored. Unable to write spool acknowledgments. Check storage before replaying.');
      }

      for (const o of batchOutcomes) {
        if (o.alreadyCommitted) {
          acknowledged++;
          results.push({
            pbxId: o.entry.pbxId,
            entryId: o.entry.entryId,
            fileName: o.entry.fileName,
            status: 'acknowledged',
            parseStatus: o.parseStatus,
          });
        } else {
          recovered++;
          if (o.parseStatus === 'quarantined') quarantined++;
          results.push({
            pbxId: o.entry.pbxId,
            entryId: o.entry.entryId,
            fileName: o.entry.fileName,
            status: 'recovered',
            parseStatus: o.parseStatus,
          });
        }
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      for (const entry of uncommittedInDb) {
        failed++;
        results.push({
          pbxId: entry.pbxId,
          entryId: entry.entryId,
          fileName: entry.fileName,
          status: 'failed',
          error: errMsg,
        });
      }
    }
  }

  return { recovered, acknowledged, quarantined, failed, entries: results };
}

export function reprocessQuarantinedRecords(
  errorIds: number[],
  overrideProfileCode?: string,
  options?: ReprocessOptions
): { resolved: number; stillFailing: number } {
  let resolved = 0;
  let stillFailing = 0;

  const hasExplicitRange = Boolean(options?.startDate && options?.endDate);
  const hasExplicitYear =
    !hasExplicitRange && typeof options?.importYear === 'number' && Number.isInteger(options.importYear);
  const acceptOverlapDuplicate = Boolean(options?.acceptOverlapDuplicate);

  for (const errId of errorIds) {
    const errRow = db
      .prepare(
        `SELECT e.id, e.raw_record_id, e.pbx_id, e.error_code, e.error_message, e.raw_text,
                r.received_at, r.source_type, r.source_checksum, r.content_fingerprint, r.detected_profile,
                r.import_batch_id, r.source_line,
                r.import_year, r.import_start_date, r.import_end_date,
                p.site_id, p.parser_profile, p.home_area_code, p.trunk_access_code, p.digit_input_mode
         FROM smdr_parse_errors e
         JOIN raw_smdr_records r ON r.id = e.raw_record_id
         JOIN pbx_systems p ON p.id = e.pbx_id
         WHERE e.id = ? AND e.resolved = 0`
      )
      .get(errId) as
      | {
          id: number;
          raw_record_id: number;
          pbx_id: number;
          error_code: string;
          error_message: string;
          raw_text: string;
          received_at: string;
          detected_profile: string | null;
          source_type: 'tcp' | 'import' | 'simulator';
          source_checksum: string | null;
          content_fingerprint: string | null;
          import_batch_id: string | null;
          source_line: number | null;
          import_year: number | null;
          import_start_date: string | null;
          import_end_date: string | null;
          site_id: number;
          parser_profile: string;
          home_area_code: string;
          trunk_access_code: string;
          digit_input_mode: 'user' | 'smdr';
        }
      | undefined;

    if (!errRow) continue;
    const overlap = errRow.error_code === 'OVERLAP_DUPLICATE_REVIEW';

    // Earlier versions stripped embedded blank lines from stored groups.
    // Retrying those bytes cannot establish that the original wrap was valid.
    if ((errRow.error_code === 'AMBIGUOUS_LINE_BREAK' &&
         errRow.error_message.includes('embedded or blank line breaks')) ||
        (errRow.error_code === 'MISSING_IMPORT_METADATA' && !hasExplicitYear && !hasExplicitRange) ||
        overlap !== acceptOverlapDuplicate) {
      stillFailing++;
      continue;
    }

    // Historical overrides apply only to imports, even on mixed-source pages.
    // Repeat acceptance authorizes the previously reviewed occurrence only.
    const historical = errRow.source_type === 'import' && !overlap;
    const overrideYear = historical && hasExplicitYear;
    const overrideRange = historical && hasExplicitRange;
    const effectiveImportYear = overrideRange ? null : overrideYear ? options!.importYear! : errRow.import_year;
    const effectiveStartDate = overrideYear ? null : overrideRange ? options!.startDate! : errRow.import_start_date;
    const effectiveEndDate = overrideYear ? null : overrideRange ? options!.endDate! : errRow.import_end_date;
    const metadataChanged =
      effectiveImportYear !== errRow.import_year ||
      effectiveStartDate !== errRow.import_start_date ||
      effectiveEndDate !== errRow.import_end_date;

    const persistEffectiveImportMeta = () => {
      if (!metadataChanged) return;
      db.prepare(
        'UPDATE raw_smdr_records SET import_year = ?, import_start_date = ?, import_end_date = ? WHERE id = ?'
      ).run(effectiveImportYear, effectiveStartDate, effectiveEndDate, errRow.raw_record_id);
    };

    const recomputeImportBatchDateSignature = (
      contentFingerprint: string | null,
      sourceChecksum: string | null,
      currentResolvedToken: string
    ) => {
      if (errRow.source_type !== 'import') return;
      if (contentFingerprint) {
        const siblings = db
          .prepare(
            `SELECT r.id,
                    r.parse_status,
                    COALESCE(
                      cl.started_at,
                      (SELECT cl2.started_at
                       FROM smdr_parse_errors e2
                       JOIN call_legs cl2 ON cl2.raw_record_id = e2.superseded_by_raw_record_id
                       WHERE e2.raw_record_id = r.id
                         AND e2.superseded_by_raw_record_id IS NOT NULL
                       ORDER BY e2.id DESC
                       LIMIT 1)
                    ) as leg_started_at,
                    COALESCE(
                      cl.record_type,
                      (SELECT cl2.record_type
                       FROM smdr_parse_errors e2
                       JOIN call_legs cl2 ON cl2.raw_record_id = e2.superseded_by_raw_record_id
                       WHERE e2.raw_record_id = r.id
                         AND e2.superseded_by_raw_record_id IS NOT NULL
                       ORDER BY e2.id DESC
                       LIMIT 1)
                    ) as leg_record_type
             FROM raw_smdr_records r
             LEFT JOIN call_legs cl ON cl.raw_record_id = r.id
             WHERE r.pbx_id = ?
               AND r.source_type = 'import'
               AND r.content_fingerprint = ?
               AND COALESCE(r.source_checksum, '') = COALESCE(?, '')
               AND r.received_at = ?
               AND r.import_batch_id IS ?
             ORDER BY COALESCE(r.source_line, r.id) ASC, r.id ASC`
          )
          .all(errRow.pbx_id, contentFingerprint, sourceChecksum, errRow.received_at, errRow.import_batch_id) as Array<{
          id: number;
          parse_status: string;
          leg_started_at: string | null;
          leg_record_type: string | null;
        }>;

        if (siblings.length > 0 && siblings.every((s) => s.parse_status === 'parsed' || s.parse_status === 'superseded')) {
          const tokens: string[] = [];
          for (const s of siblings) {
            if (s.id === errRow.raw_record_id) {
              tokens.push(currentResolvedToken);
            } else if (s.leg_started_at) {
              tokens.push(
                s.leg_record_type === 'time_change' || s.leg_record_type === 'clock_malfunction'
                  ? `special:${s.leg_record_type}:${s.leg_started_at.slice(0, 10)}`
                  : s.leg_started_at.slice(0, 10)
              );
            } else {
              // Avoid stamping another sibling's date onto a row whose original leg is unavailable.
              return;
            }
          }
          const updatedSig = hashResolvedDateTokens(tokens);
          const updateSigStmt = db.prepare('UPDATE raw_smdr_records SET resolved_dates_signature = ? WHERE id = ?');
          for (const s of siblings) {
            updateSigStmt.run(updatedSig, s.id);
          }
        }
      } else {
        db.prepare('UPDATE raw_smdr_records SET resolved_dates_signature = ? WHERE id = ?').run(
          hashResolvedDateTokens([currentResolvedToken]),
          errRow.raw_record_id
        );
      }
    };

    const profileToUse = overlap ? errRow.detected_profile || 'auto' : overrideProfileCode || errRow.parser_profile;

    // Keep the original duplicate evidence and the option to dismiss it if posting fails.
    const holdRepeat = (reason: string) => {
      db.prepare('UPDATE smdr_parse_errors SET resolution_note = ? WHERE id = ?')
        .run(`Repeat not posted. ${reason}`, errRow.id);
    };
    const refMs = options?.referenceDate
      ? options.referenceDate.getTime()
      : (parseServerUtcDate(errRow.received_at)?.getTime() ?? NaN);
    const referenceDate = Number.isFinite(refMs) ? new Date(refMs) : new Date();
    const parseOptions: SmdrParseOptions = {
      mode: errRow.source_type === 'import' ? 'historical' : 'live',
      importYear: effectiveImportYear,
      startDate: effectiveStartDate,
      endDate: effectiveEndDate,
    };

    let parsed: ParsedSmdrResult;
    if (errRow.raw_text.includes('\n')) {
      const splitLines = errRow.raw_text.split(/\r?\n/);
      const groupCheck = validateWrappedSmdrGroup(splitLines, splitLines.includes(''), profileToUse, referenceDate, parseOptions);
      if (!groupCheck.ok) {
        if (overlap) {
          holdRepeat(groupCheck.errorMessage);
          stillFailing++;
          continue;
        }
        const updated = db.transaction(() => {
          const current = db.prepare('SELECT resolved FROM smdr_parse_errors WHERE id = ?').get(errRow.id) as
            | { resolved: number }
            | undefined;
          if (!current || current.resolved !== 0) return false;
          db.prepare('UPDATE raw_smdr_records SET detected_profile = ? WHERE id = ?').run(
            groupCheck.profileCode ?? profileToUse,
            errRow.raw_record_id
          );
          db.prepare('UPDATE smdr_parse_errors SET error_code = ?, error_message = ? WHERE id = ?').run(
            groupCheck.errorCode,
            groupCheck.errorMessage,
            errRow.id
          );
          return true;
        }).immediate();
        if (updated) stillFailing++;
        continue;
      }
      parsed = groupCheck.parsed;
    } else {
      parsed = parseSmdrRecord(errRow.raw_text, profileToUse, referenceDate, parseOptions);
    }

    if (parsed.ok) {
      const outcome = db.transaction(() => {
        const current = db.prepare('SELECT resolved FROM smdr_parse_errors WHERE id = ?').get(errRow.id) as
          | { resolved: number }
          | undefined;
        if (!current || current.resolved !== 0) return 'skipped' as const;

        // Always guard locked periods BEFORE occurrence reconciliation so relocked totals never change
        const lockBlock = findLockedPeriodBlockForParsed(errRow.pbx_id, parsed);
        if (lockBlock) {
          if (overlap) {
            holdRepeat(lockBlock.message);
            return false;
          }
          db.prepare("UPDATE raw_smdr_records SET parse_status = 'quarantined', detected_profile = ? WHERE id = ?").run(
            parsed.profileCode,
            errRow.raw_record_id
          );
          db.prepare('UPDATE smdr_parse_errors SET error_code = ?, error_message = ? WHERE id = ?').run(
            'LOCKED_BILLING_PERIOD',
            lockBlock.message,
            errRow.id
          );
          return false;
        }

        // Reconcile exact occurrence inside the posting transaction (unless operator explicitly accepted an overlap duplicate)
        if (!overlap) {
          const targetOccKey = buildOccurrenceKeyFromParsed(errRow.pbx_id, parsed, referenceDate);
          if (targetOccKey) {
            const startedAt = parsed.startedAtIso ?? referenceDate.toISOString();
            const candidateLegs = db
              .prepare(
                `SELECT cl.id as legId,
                        cl.raw_record_id as rawRecordId,
                        cl.logical_call_id as logicalCallId,
                        cl.pbx_id as pbxId,
                        cl.record_type as recordType,
                        cl.started_at as startedAt,
                        cl.duration_sec as durationSec,
                        cl.calling_party as callingParty,
                        cl.called_party as calledParty,
                        cl.dialed_digits as dialedDigits,
                        cl.trunk_number as trunkNumber,
                        cl.completion_status as completionStatus,
                        cl.transfer_flag as transferFlag,
                        cl.third_party as thirdParty,
                        cl.account_code as accountCode,
                        cl.call_identifier as callIdentifier,
                        cl.call_sequence_id as callSequenceId,
                        cl.associated_call_id as associatedCallId,
                        cl.ani,
                        cl.dnis,
                        r.id as retainedRawId,
                        r.source_type as sourceType,
                        r.source_file as sourceFile,
                        r.received_at as receivedAt,
                        r.source_checksum as sourceChecksum,
                        r.content_fingerprint as contentFingerprint,
                        r.import_batch_id as importBatchId,
                        r.source_line as sourceLine,
                        r.import_year as importYear,
                        r.import_start_date as importStartDate,
                        r.import_end_date as importEndDate
                 FROM call_legs cl
                 LEFT JOIN raw_smdr_records r ON r.id = cl.raw_record_id
                 WHERE cl.pbx_id = ?
                   AND cl.raw_record_id != ?
                   AND (r.id IS NULL OR r.parse_status = 'parsed')
                   AND trim(cl.started_at) = ?
                 ORDER BY cl.id ASC`
              )
              .all(errRow.pbx_id, errRow.raw_record_id, startedAt) as Array<{
              legId: number;
              rawRecordId: number;
              logicalCallId: number | null;
              pbxId: number;
              recordType: string;
              startedAt: string;
              durationSec: number;
              callingParty: string;
              calledParty: string;
              dialedDigits: string | null;
              trunkNumber: string | null;
              completionStatus: string;
              transferFlag: string | null;
              thirdParty: string | null;
              accountCode: string | null;
              callIdentifier: string | null;
              callSequenceId: string | null;
              associatedCallId: string | null;
              ani: string | null;
              dnis: string | null;
              retainedRawId: number | null;
              sourceType: string;
              sourceFile: string | null;
              receivedAt: string;
              sourceChecksum: string | null;
              contentFingerprint: string | null;
              importBatchId: string | null;
              sourceLine: number | null;
              importYear: number | null;
              importStartDate: string | null;
              importEndDate: string | null;
            }>;

            const isSameBatchAsError = (row: {
              sourceType: string;
              importBatchId: string | null;
              sourceLine: number | null;
              receivedAt: string;
              sourceChecksum: string | null;
              contentFingerprint: string | null;
              importYear: number | null;
              importStartDate: string | null;
              importEndDate: string | null;
            }) => {
              if (errRow.source_type !== 'import' || row.sourceType !== 'import') return false;
              if (errRow.import_batch_id && row.importBatchId) {
                return errRow.import_batch_id === row.importBatchId;
              }
              if (errRow.source_line !== null && row.sourceLine !== null && errRow.source_line === row.sourceLine) {
                return false;
              }
              return (
                Boolean(errRow.content_fingerprint) &&
                row.contentFingerprint === errRow.content_fingerprint &&
                (row.sourceChecksum ?? '') === (errRow.source_checksum ?? '') &&
                row.receivedAt === errRow.received_at &&
                (row.importYear ?? null) === (errRow.import_year ?? null) &&
                (row.importStartDate ?? null) === (errRow.import_start_date ?? null) &&
                (row.importEndDate ?? null) === (errRow.import_end_date ?? null)
              );
            };

            // Track raw_record_ids already claimed by sibling errors in the same batch (so [A, A] reconciles 1-to-1)
            const claimedBySiblingStmt = errRow.import_batch_id
              ? db.prepare(
                  `SELECT 1
                   FROM smdr_parse_errors e2
                   JOIN raw_smdr_records r2 ON r2.id = e2.raw_record_id
                   WHERE e2.id != ?
                     AND e2.superseded_by_raw_record_id = ?
                     AND r2.pbx_id = ?
                     AND r2.source_type = 'import'
                     AND r2.import_batch_id = ?
                   LIMIT 1`
                )
              : db.prepare(
                  `SELECT 1
                   FROM smdr_parse_errors e2
                   JOIN raw_smdr_records r2 ON r2.id = e2.raw_record_id
                   WHERE e2.id != ?
                     AND e2.superseded_by_raw_record_id = ?
                     AND r2.pbx_id = ?
                     AND r2.source_type = 'import'
                     AND r2.import_batch_id IS NULL
                     AND COALESCE(r2.content_fingerprint, '') = COALESCE(?, '')
                     AND COALESCE(r2.source_checksum, '') = COALESCE(?, '')
                     AND r2.received_at = ?
                     AND COALESCE(r2.import_year, -1) = COALESCE(?, -1)
                     AND COALESCE(r2.import_start_date, '') = COALESCE(?, '')
                     AND COALESCE(r2.import_end_date, '') = COALESCE(?, '')
                   LIMIT 1`
                );

            const supersededBy = candidateLegs.find((leg) => {
              if (buildOccurrenceKeyFromFields(leg) !== targetOccKey) return false;
              if (isSameBatchAsError(leg)) return false;
              if (errRow.source_type === 'import') {
                const claimedBySibling = errRow.import_batch_id
                  ? claimedBySiblingStmt.get(errRow.id, leg.rawRecordId, errRow.pbx_id, errRow.import_batch_id)
                  : errRow.content_fingerprint
                    ? claimedBySiblingStmt.get(
                        errRow.id,
                        leg.rawRecordId,
                        errRow.pbx_id,
                        errRow.content_fingerprint,
                        errRow.source_checksum,
                        errRow.received_at,
                        errRow.import_year,
                        errRow.import_start_date,
                        errRow.import_end_date
                      )
                    : undefined;
                if (claimedBySibling) return false;
              }
              return true;
            });

            if (supersededBy?.retainedRawId === null) {
              persistEffectiveImportMeta();
              db.prepare('UPDATE raw_smdr_records SET detected_profile = ? WHERE id = ?')
                .run(parsed.profileCode, errRow.raw_record_id);
              db.prepare('UPDATE smdr_parse_errors SET error_code = ?, error_message = ? WHERE id = ?').run(
                'OVERLAP_DUPLICATE_REVIEW',
                `Matches retained leg #${supersededBy.legId} after its raw capture expired. Review before posting.`,
                errRow.id
              );
              return false;
            }
            if (supersededBy) {
              const note = `Superseded by already-posted record raw #${supersededBy.rawRecordId} (leg #${supersededBy.legId}${supersededBy.logicalCallId ? `, call #${supersededBy.logicalCallId}` : ''}${supersededBy.sourceFile ? ` from ${supersededBy.sourceFile}` : ''}); avoided duplicate posting on quarantine retry.`;
              persistEffectiveImportMeta();
              db.prepare("UPDATE raw_smdr_records SET parse_status = 'superseded', detected_profile = ? WHERE id = ?").run(
                parsed.profileCode,
                errRow.raw_record_id
              );
              db.prepare(
                `UPDATE smdr_parse_errors
                 SET resolved = 1,
                     resolved_at = datetime('now'),
                     resolution_status = 'superseded',
                     superseded_by_raw_record_id = ?,
                     superseded_by_logical_call_id = ?,
                     resolution_note = ?
                 WHERE id = ?`
              ).run(supersededBy.rawRecordId, supersededBy.logicalCallId, note, errRow.id);
              db.prepare('UPDATE pbx_systems SET error_count = MAX(0, error_count - 1) WHERE id = ?').run(
                errRow.pbx_id
              );
              recomputeImportBatchDateSignature(
                errRow.content_fingerprint,
                errRow.source_checksum,
                getDateTokenForParsed(parsed, referenceDate)
              );
              return true;
            }
          }
        }

        const corr = processAndCorrelateParsedLeg({
          rawRecordId: errRow.raw_record_id,
          pbxId: errRow.pbx_id,
          siteId: errRow.site_id,
          homeAreaCode: errRow.home_area_code,
          trunkAccessCode: errRow.trunk_access_code,
          digitInputMode: errRow.digit_input_mode,
          parsed,
        });

        if (corr.blockedReason) {
          if (overlap) {
            holdRepeat(corr.blockedMessage ?? 'The billing period is locked.');
            return false;
          }
          db.prepare("UPDATE raw_smdr_records SET parse_status = 'quarantined', detected_profile = ? WHERE id = ?").run(
            parsed.profileCode,
            errRow.raw_record_id
          );
          db.prepare('UPDATE smdr_parse_errors SET error_code = ?, error_message = ? WHERE id = ?').run(
            corr.blockedReason,
            corr.blockedMessage ?? 'Record blocked because the target billing period is locked.',
            errRow.id
          );
          return false;
        }

        const resolvedToken = getDateTokenForParsed(parsed, referenceDate);
        const existingRawMeta = db
          .prepare('SELECT content_fingerprint, resolved_dates_signature, source_checksum FROM raw_smdr_records WHERE id = ?')
          .get(errRow.raw_record_id) as
          | { content_fingerprint: string | null; resolved_dates_signature: string | null; source_checksum: string | null }
          | undefined;

        persistEffectiveImportMeta();
        db.prepare("UPDATE raw_smdr_records SET parse_status = 'parsed', detected_profile = ? WHERE id = ?").run(
          parsed.profileCode,
          errRow.raw_record_id
        );
        db.prepare(
          `UPDATE smdr_parse_errors
           SET resolved = 1,
               resolved_at = datetime('now'),
               resolution_status = ?,
               resolution_note = ?
           WHERE id = ?`
        ).run(
          overlap ? 'accepted_repeat' : 'resolved',
          overlap
            ? `Operator explicitly accepted overlapping record as a legitimate repeat call${corr.logicalCallId ? ` (call #${corr.logicalCallId})` : ''}.`
            : `Reprocessed into posted call${corr.logicalCallId ? ` #${corr.logicalCallId}` : ''}.`,
          errRow.id
        );
        db.prepare(
          'UPDATE pbx_systems SET records_received = records_received + 1, error_count = MAX(0, error_count - 1) WHERE id = ?'
        ).run(errRow.pbx_id);

        recomputeImportBatchDateSignature(
          existingRawMeta?.content_fingerprint ?? null,
          existingRawMeta?.source_checksum ?? null,
          resolvedToken
        );
        return true;
      }).immediate();

      if (outcome === true) resolved++;
      else if (outcome === false) stillFailing++;
    } else if (overlap) {
      holdRepeat(parsed.errorMessage ?? 'Unable to parse the original capture.');
      stillFailing++;
    } else {
      const updated = db.transaction(() => {
        const current = db.prepare('SELECT resolved FROM smdr_parse_errors WHERE id = ?').get(errRow.id) as
          | { resolved: number }
          | undefined;
        if (!current || current.resolved !== 0) return false;
        db.prepare('UPDATE raw_smdr_records SET detected_profile = ? WHERE id = ?').run(
          parsed.profileCode ?? profileToUse,
          errRow.raw_record_id
        );
        db.prepare('UPDATE smdr_parse_errors SET error_code = ?, error_message = ? WHERE id = ?').run(
          parsed.errorCode ?? 'PARSE_ERROR',
          parsed.errorMessage ?? 'SMDR record could not be parsed.',
          errRow.id
        );
        return true;
      }).immediate();
      if (updated) stillFailing++;
    }
  }

  return { resolved, stillFailing };
}

export function dismissQuarantinedOverlapRecords(
  errorIds: number[],
  reason = 'Operator dismissed overlapping export duplicate without posting.'
): { dismissed: number; skipped: number } {
  let dismissed = 0;
  let skipped = 0;
  const cleanNote = reason.trim() || 'Operator dismissed overlapping export duplicate without posting.';

  db.transaction(() => {
    for (const errId of errorIds) {
      const row = db
        .prepare(
          `SELECT id, raw_record_id, pbx_id
           FROM smdr_parse_errors
           WHERE id = ? AND resolved = 0 AND error_code = 'OVERLAP_DUPLICATE_REVIEW'`
        )
        .get(errId) as { id: number; raw_record_id: number; pbx_id: number } | undefined;

      if (!row) {
        skipped++;
        continue;
      }

      db.prepare("UPDATE raw_smdr_records SET parse_status = 'dismissed' WHERE id = ?").run(row.raw_record_id);
      db.prepare(
        `UPDATE smdr_parse_errors
         SET resolved = 1,
             resolved_at = datetime('now'),
             resolution_status = 'dismissed',
             resolution_note = ?
         WHERE id = ?`
      ).run(cleanNote, row.id);
      db.prepare('UPDATE pbx_systems SET error_count = MAX(0, error_count - 1) WHERE id = ?').run(row.pbx_id);
      dismissed++;
    }
  }).immediate();

  return { dismissed, skipped };
}

export class ImportMatchInUse extends Error {}

export function deleteQuarantinedRecords(errorIds: number[]): {
  deleted: number;
  unresolvedDeleted: number;
  deletedRaw: number;
  preservedRaw: number;
} {
  let deleted = 0;
  let unresolvedDeleted = 0;
  let deletedRaw = 0;
  let preservedRaw = 0;

  db.transaction(() => {
    if (activeImportMatches(errorIds).length) {
      throw new ImportMatchInUse('A resolved match is still needed to reconcile this import. Resolve or remove the remaining open records from the same import first.');
    }
    const rawIds = new Set<number>();
    const openByPbx = new Map<number, number>();
    const selectError = db.prepare(
      'SELECT id, raw_record_id, pbx_id, resolved FROM smdr_parse_errors WHERE id = ?'
    );
    const deleteError = db.prepare('DELETE FROM smdr_parse_errors WHERE id = ?');

    for (const errId of new Set(errorIds)) {
      const row = selectError.get(errId) as
        | { id: number; raw_record_id: number; pbx_id: number; resolved: number }
        | undefined;
      if (!row) continue;

      deleteError.run(row.id);
      deleted++;
      rawIds.add(row.raw_record_id);
      if (!row.resolved) {
        unresolvedDeleted++;
        openByPbx.set(row.pbx_id, (openByPbx.get(row.pbx_id) ?? 0) + 1);
      }
    }

    const decrementErrorCount = db.prepare(
      'UPDATE pbx_systems SET error_count = MAX(0, error_count - ?) WHERE id = ?'
    );
    for (const [pbxId, count] of openByPbx) {
      decrementErrorCount.run(count, pbxId);
    }

    const selectRawCandidate = db.prepare(
      `SELECT r.id, r.pbx_id, r.spool_entry_id, r.parse_status,
              EXISTS (SELECT 1 FROM call_legs cl WHERE cl.raw_record_id = r.id) AS has_leg,
              EXISTS (SELECT 1 FROM smdr_parse_errors e WHERE e.raw_record_id = r.id) AS has_error
       FROM raw_smdr_records r
       WHERE r.id = ?`
    );
    const retireSpool = db.prepare(
      'INSERT OR IGNORE INTO retired_spool_entries (pbx_id, spool_entry_id) VALUES (?, ?)'
    );
    const deleteRaw = db.prepare('DELETE FROM raw_smdr_records WHERE id = ?');

    for (const rawId of rawIds) {
      const raw = selectRawCandidate.get(rawId) as
        | {
            id: number;
            pbx_id: number;
            spool_entry_id: string | null;
            parse_status: string;
            has_leg: number;
            has_error: number;
          }
        | undefined;
      if (!raw) continue;

      const removableStatus =
        raw.parse_status === 'pending' ||
        raw.parse_status === 'quarantined' ||
        raw.parse_status === 'dismissed' ||
        raw.parse_status === 'superseded';

      if (!removableStatus || raw.has_leg || raw.has_error) {
        preservedRaw++;
        continue;
      }

      if (raw.spool_entry_id) {
        retireSpool.run(raw.pbx_id, raw.spool_entry_id);
      }
      deleteRaw.run(raw.id);
      deletedRaw++;
    }
  }).immediate();

  return { deleted, unresolvedDeleted, deletedRaw, preservedRaw };
}

export async function testTcpConnectivity(
  host: string,
  port: number,
  timeoutMs = 2500
): Promise<{ reachable: boolean; latencyMs: number; message: string }> {
  const start = Date.now();
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (reachable: boolean, message: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ reachable, latencyMs: Date.now() - start, message });
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true, `TCP connection to ${host}:${port} succeeded.`));
    socket.once('timeout', () => finish(false, `Timed out after ${timeoutMs}ms connecting to ${host}:${port}.`));
    socket.once('error', (err) => finish(false, err.message));
    try {
      socket.connect(port, host);
    } catch (err) {
      finish(false, err instanceof Error ? err.message : String(err));
    }
  });
}

interface ActiveConnection {
  socket: net.Socket | null;
  buffer: string;
  attempt: number;
  timer: NodeJS.Timeout | null;
  stopped: boolean;
}

// An abrupt disconnect is not a valid end-of-record marker. Even a prefix
// matching a shorter profile must be reviewed before it can affect billing.
function holdInterruptedRecord(pbxId: number, state: ActiveConnection): void {
  if (!state.buffer || !db.open) return;
  const partial = state.buffer;
  state.buffer = '';
  try {
    ingestRawSmdrLine(pbxId, partial, 'tcp', {
      forceQuarantine: {
        errorCode: 'INTERRUPTED_TCP_RECORD',
        errorMessage: 'The connection stopped before the SMDR record terminator. Check the capture before retrying.',
      },
    });
  } catch (err) {
    console.error(`[SMDR Collector PBX #${pbxId}] Unable to quarantine interrupted capture:`, err);
  }
}

// Status and history are independent of capture. A failed telemetry write
// must not escape a socket callback or prevent the next reconnect.
function updateCollectorStatus(pbxId: number, connected: boolean) {
  try {
    if (connected) {
      db.prepare("UPDATE pbx_systems SET status = 'connected', last_connected_at = ? WHERE id = ?")
        .run(new Date().toISOString(), pbxId);
    } else {
      db.prepare(`UPDATE pbx_systems SET status = CASE WHEN collection_enabled = 1 THEN 'disconnected'
        ELSE 'disabled' END WHERE id = ?`).run(pbxId);
    }
  } catch (err) {
    console.error(`[SMDR Collector PBX #${pbxId}] Unable to save status:`, err);
  }
}

function recordConnection(pbxId: number, type: 'connected' | 'disconnected', message: string) {
  updateCollectorStatus(pbxId, type === 'connected');
  try {
    db.prepare('INSERT INTO pbx_connection_events (pbx_id, event_type, message) VALUES (?, ?, ?)')
      .run(pbxId, type, message);
  } catch (err) {
    console.error(`[SMDR Collector PBX #${pbxId}] Unable to save connection event:`, err);
  }
  notifyCollectorEvent(pbxId, type, message);
}

class SmdrCollectorManager {
  private connections = new Map<number, ActiveConnection>();

  startAll(): void {
    const controllers = db
      .prepare('SELECT id, name, ip_address, smdr_port, collection_enabled, initial_reconnect_sec, max_reconnect_sec FROM pbx_systems')
      .all() as PbxRow[];

    for (const pbx of controllers) {
      if (pbx.collection_enabled) {
        this.connectController(pbx.id);
      } else {
        db.prepare("UPDATE pbx_systems SET status = 'disabled' WHERE id = ?").run(pbx.id);
      }
    }
  }

  stopAll(): void {
    for (const [pbxId] of this.connections) {
      this.disconnectController(pbxId);
    }
  }

  disconnectController(pbxId: number, options?: { deleted: boolean }): void {
    const conn = this.connections.get(pbxId);
    if (!conn) return;
    conn.stopped = true;
    if (!options?.deleted) holdInterruptedRecord(pbxId, conn);
    if (conn.timer) clearTimeout(conn.timer);
    if (conn.socket) conn.socket.destroy();
    this.connections.delete(pbxId);
    if (db.open && !options?.deleted) updateCollectorStatus(pbxId, false);
  }

  connectController(pbxId: number): void {
    this.disconnectController(pbxId);
    if (!db.open) return;
    const state: ActiveConnection = {
      socket: null,
      buffer: '',
      attempt: 0,
      timer: null,
      stopped: false,
    };
    this.connections.set(pbxId, state);

    const openSocket = () => {
      if (state.stopped || !db.open) return;
      let latest: PbxRow | undefined;
      try {
        latest = db.prepare(`SELECT ip_address, smdr_port, collection_enabled, initial_reconnect_sec, max_reconnect_sec
          FROM pbx_systems WHERE id = ?`).get(pbxId) as PbxRow | undefined;
      } catch (err) {
        console.error(`[SMDR Collector PBX #${pbxId}] Unable to load controller settings:`, err);
        state.timer = setTimeout(openSocket, 5000);
        state.timer.unref();
        return;
      }
      if (!latest || !latest.collection_enabled) {
        this.disconnectController(pbxId);
        return;
      }

      const socket = new net.Socket();
      socket.setKeepAlive(true, 30000);
      state.socket = socket;
      state.buffer = '';

      socket.on('connect', () => {
        if (state.stopped || !db.open) {
          socket.destroy();
          return;
        }
        state.attempt = 0;
        recordConnection(pbxId, 'connected', `TCP stream established to ${latest.ip_address}:${latest.smdr_port}`);
      });

      const persistLine = (line: string) => {
        if (!line || state.stopped || !db.open) return;
        try {
          ingestRawSmdrLine(pbxId, line, 'tcp');
        } catch (err) {
          console.error(`[SMDR Collector PBX #${pbxId}] Ingest error:`, err);
        }
      };

      const MAX_LINE_BUFFER_CHARS = 65536;
      socket.on('data', (chunk: Buffer) => {
        if (state.stopped || !db.open) return;
        state.buffer += chunk.toString('latin1');
        // MiVB records can arrive with CR, LF, or CRLF split across TCP chunks.
        const lines = state.buffer.split(/[\r\n]/);
        state.buffer = lines.pop() ?? '';
        for (const line of lines) persistLine(line);
        if (state.buffer.length > MAX_LINE_BUFFER_CHARS) {
          persistLine(state.buffer);
          state.buffer = '';
        }
      });

      socket.on('end', () => {
        // A clean TCP EOF is also a record boundary for the final capture.
        persistLine(state.buffer);
        state.buffer = '';
      });

      const scheduleReconnect = (reason: string) => {
        if (state.stopped || !db.open) return;
        recordConnection(pbxId, 'disconnected', reason);

        const baseDelay = Math.min(
          latest.max_reconnect_sec,
          latest.initial_reconnect_sec * Math.pow(2, state.attempt)
        );
        const jitter = Math.random() * 1.5;
        state.attempt = Math.min(state.attempt + 1, 6);
        state.timer = setTimeout(openSocket, (baseDelay + jitter) * 1000);
        state.timer.unref();
      };

      let closeReason = 'Remote MiVB SMDR TCP socket closed.';
      socket.on('error', (err) => {
        closeReason = `Socket error: ${err.message}`;
        socket.destroy();
      });

      socket.on('close', () => {
        if (state.stopped || state.socket !== socket) return;
        holdInterruptedRecord(pbxId, state);
        scheduleReconnect(closeReason);
      });

      try {
        socket.connect(latest.smdr_port, latest.ip_address);
      } catch (err) {
        // A malformed legacy endpoint can throw before Node emits 'error'.
        socket.destroy(err instanceof Error ? err : new Error('Invalid controller endpoint'));
      }
    };

    openSocket();
  }
}

export const smdrCollector = new SmdrCollectorManager();

export interface BillingAndRecoveryDiscrepancyReport {
  crossMonthPeriodMismatches: Array<{
    logicalCallId: number;
    callIdentifier: string | null;
    startedAt: string;
    storedBillingPeriodId: number | null;
    storedPeriodCode: string | null;
    storedPeriodStatus: string | null;
    expectedBillingPeriodId: number | null;
    expectedPeriodCode: string | null;
    expectedPeriodStatus: string | null;
    touchesLockedPeriod: boolean;
  }>;
  duplicateHistoricalBatches: Array<{
    pbxId: number;
    resolvedDate: string;
    canonicalBatchHash: string;
    occurrences: Array<{
      sourceFile: string | null;
      receivedAt: string;
      importYear: number | null;
      importStartDate: string | null;
      importEndDate: string | null;
      rawRecordIds: number[];
      logicalCallIds: number[];
      touchesLockedPeriod: boolean;
    }>;
  }>;
  uncommittedSpoolFindings: Array<{
    pbxId: number;
    entryId: string;
    sourceType: 'tcp' | 'import' | 'simulator';
    fileName: string;
    issue: 'UNVERIFIED_DATABASE' | 'INVALID_CAPTURE_METADATA' | 'ALREADY_COMMITTED_UNACKED' | 'MISSING_IMPORT_METADATA' | 'INCOMPLETE_BATCH' | 'PENDING_RECOVERY';
  }>;
  outOfRangeTariffCharges: Array<{
    pbxId: number;
    sources: Array<{ sourceType: string | null; sourceFile: string | null }>;
    rawRecordIds: number[];
    legIds: number[];
    logicalCallId: number;
    callIdentifier: string | null;
    billingPeriodId: number | null;
    periodCode: string | null;
    periodStatus: string | null;
    touchesLockedPeriod: boolean;
    tariffPlanId: number | null;
    tariffPlanName: string | null;
    rateVersionId: number | null;
    rateVersionName: string | null;
    effectiveFrom: string | null;
    effectiveTo: string | null;
    startedAt: string;
    billingStatus: string;
    subscriberChargeCentavos: number;
    reason: string;
  }>;
  reprocessedQuarantineImports: Array<{
    errorId: number;
    errorCode: string;
    resolutionStatus: string;
    pbxId: number;
    sourceType: string;
    sourceFile: string | null;
    rawRecordId: number;
    supersededByRawRecordId: number | null;
    legId: number | null;
    logicalCallId: number | null;
    billingPeriodId: number | null;
    periodCode: string | null;
    periodStatus: string | null;
    touchesLockedPeriod: boolean;
    resolutionNote: string | null;
    resolvedAt: string | null;
  }>;
  possibleCrossFileDuplicates: Array<{
    pbxId: number;
    occurrenceKey: string;
    startedAt: string;
    callIdentifier: string | null;
    touchesLockedPeriod: boolean;
    hasPendingReview: boolean;
    occurrences: Array<{
      kind: 'posted' | 'quarantined_review';
      sourceType: string;
      sourceFile: string | null;
      rawRecordId: number;
      errorId: number | null;
      resolutionStatus: string | null;
      legId: number | null;
      logicalCallId: number | null;
      billingPeriodId: number | null;
      periodCode: string | null;
      periodStatus: string | null;
      touchesLockedPeriod: boolean;
      receivedAt: string;
    }>;
  }>;
}

/**
 * Pure read-only audit helper inspecting existing SQLite records and local spool files
 * for historical billing/recovery discrepancies without modifying finalized or open data.
 */
export function inspectBillingAndRecoveryDiscrepancies(): BillingAndRecoveryDiscrepancyReport {
  const crossMonthRows = db
    .prepare(
      `SELECT
         lc.id as logicalCallId,
         lc.call_identifier as callIdentifier,
         lc.started_at as startedAt,
         lc.billing_period_id as storedBillingPeriodId,
         sp.period_code as storedPeriodCode,
         sp.status as storedPeriodStatus,
         ep.id as expectedBillingPeriodId,
         ep.period_code as expectedPeriodCode,
         ep.status as expectedPeriodStatus
       FROM logical_calls lc
       LEFT JOIN billing_periods sp ON sp.id = lc.billing_period_id
       LEFT JOIN billing_periods ep ON ep.id = (
         SELECT bp.id FROM billing_periods bp
         WHERE bp.start_date <= substr(lc.started_at, 1, 10)
           AND bp.end_date >= substr(lc.started_at, 1, 10)
         ORDER BY (bp.status = 'locked') DESC, bp.start_date DESC, bp.id DESC
         LIMIT 1
       )
       WHERE COALESCE(lc.billing_period_id, -1) != COALESCE(ep.id, -1)
       ORDER BY lc.id ASC`
    )
    .all() as Array<{
    logicalCallId: number;
    callIdentifier: string | null;
    startedAt: string;
    storedBillingPeriodId: number | null;
    storedPeriodCode: string | null;
    storedPeriodStatus: string | null;
    expectedBillingPeriodId: number | null;
    expectedPeriodCode: string | null;
    expectedPeriodStatus: string | null;
  }>;

  const crossMonthPeriodMismatches = crossMonthRows.map((r) => ({
    ...r,
    touchesLockedPeriod: r.storedPeriodStatus === 'locked' || r.expectedPeriodStatus === 'locked',
  }));

  const parsedImportRows = db
    .prepare(
      `SELECT
         r.id as rawId,
         r.pbx_id as pbxId,
         r.source_type as sourceType,
         r.source_file as sourceFile,
         r.source_checksum as sourceChecksum,
         r.received_at as receivedAt,
         r.import_year as importYear,
         r.import_start_date as importStartDate,
         r.import_end_date as importEndDate,
         r.import_batch_id as importBatchId,
         r.raw_text as rawText,
         cl.id as legId,
         cl.logical_call_id as logicalCallId,
         cl.record_type as legRecordType,
         cl.started_at as legStartedAt,
         cl.duration_sec as durationSec,
         cl.calling_party as callingParty,
         cl.called_party as calledParty,
         cl.dialed_digits as dialedDigits,
         cl.trunk_number as trunkNumber,
         cl.completion_status as completionStatus,
         cl.transfer_flag as transferFlag,
         cl.third_party as thirdParty,
         cl.account_code as accountCode,
         cl.call_identifier as callIdentifier,
         cl.call_sequence_id as callSequenceId,
         cl.associated_call_id as associatedCallId,
         cl.ani as ani,
         cl.dnis as dnis,
         bp.id as billingPeriodId,
         bp.period_code as periodCode,
         bp.status as periodStatus
       FROM raw_smdr_records r
       LEFT JOIN call_legs cl ON cl.raw_record_id = r.id
       LEFT JOIN logical_calls lc ON lc.id = cl.logical_call_id
       LEFT JOIN billing_periods bp ON bp.id = COALESCE(
         lc.billing_period_id,
         (SELECT bp2.id FROM billing_periods bp2
          WHERE cl.started_at IS NOT NULL
            AND bp2.start_date <= substr(cl.started_at, 1, 10)
            AND bp2.end_date >= substr(cl.started_at, 1, 10)
          ORDER BY (bp2.status = 'locked') DESC, bp2.start_date DESC, bp2.id DESC LIMIT 1)
       )
       WHERE r.source_type = 'import' AND r.parse_status = 'parsed'
       ORDER BY r.pbx_id ASC, COALESCE(r.source_checksum, '') ASC, r.received_at ASC, COALESCE(r.source_line, r.id) ASC, r.id ASC`
    )
    .all() as Array<{
    rawId: number;
    pbxId: number;
    sourceType: string;
    sourceFile: string | null;
    sourceChecksum: string | null;
    receivedAt: string;
    importYear: number | null;
    importStartDate: string | null;
    importEndDate: string | null;
    importBatchId: string | null;
    rawText: string;
    legId: number | null;
    logicalCallId: number | null;
    legRecordType: string | null;
    legStartedAt: string | null;
    durationSec: number | null;
    callingParty: string | null;
    calledParty: string | null;
    dialedDigits: string | null;
    trunkNumber: string | null;
    completionStatus: string | null;
    transferFlag: string | null;
    thirdParty: string | null;
    accountCode: string | null;
    callIdentifier: string | null;
    callSequenceId: string | null;
    associatedCallId: string | null;
    ani: string | null;
    dnis: string | null;
    billingPeriodId: number | null;
    periodCode: string | null;
    periodStatus: string | null;
  }>;

  const batchMap = new Map<string, typeof parsedImportRows>();
  for (const row of parsedImportRows) {
    const batchKey =
      row.importBatchId ??
      [
        row.pbxId,
        row.sourceChecksum ?? `row:${row.rawId}`,
        row.receivedAt,
        row.importYear ?? '',
        row.importStartDate ?? '',
        row.importEndDate ?? '',
      ].join('|');
    const list = batchMap.get(batchKey) ?? [];
    list.push(row);
    batchMap.set(batchKey, list);
  }

  const equivMap = new Map<
    string,
    {
      pbxId: number;
      resolvedDate: string;
      canonicalBatchHash: string;
      occurrences: BillingAndRecoveryDiscrepancyReport['duplicateHistoricalBatches'][number]['occurrences'];
    }
  >();

  for (const rows of batchMap.values()) {
    const canonicalFp = hashCanonicalLines(rows.map((r) => r.rawText));
    const dateTokens = rows.map((r) => {
      if (!r.legStartedAt) return 'unknown';
      return r.legRecordType === 'time_change' || r.legRecordType === 'clock_malfunction'
        ? `special:${r.legRecordType}:${r.legStartedAt.slice(0, 10)}`
        : r.legStartedAt.slice(0, 10);
    });
    const datesSig = hashResolvedDateTokens(dateTokens);
    const equivKey = `${rows[0].pbxId}:${canonicalFp}:${datesSig}`;
    const existing = equivMap.get(equivKey) ?? {
      pbxId: rows[0].pbxId,
      resolvedDate: dateTokens[0] ?? 'unknown',
      canonicalBatchHash: canonicalFp,
      occurrences: [],
    };
    existing.occurrences.push({
      sourceFile: rows[0].sourceFile,
      receivedAt: rows[0].receivedAt,
      importYear: rows[0].importYear,
      importStartDate: rows[0].importStartDate,
      importEndDate: rows[0].importEndDate,
      rawRecordIds: rows.map((r) => r.rawId),
      logicalCallIds: rows.map((r) => r.logicalCallId).filter((id): id is number => id !== null),
      touchesLockedPeriod: rows.some((r) => r.periodStatus === 'locked'),
    });
    equivMap.set(equivKey, existing);
  }

  const duplicateHistoricalBatches = Array.from(equivMap.values()).filter((g) => g.occurrences.length > 1);

  const uncommitted = listUncommittedSpoolEntries();
  const batchGroups = new Map<string, UncommittedSpoolEntry[]>();
  for (const entry of uncommitted) {
    if (entry.sourceType === 'import' && entry.meta?.batchId) {
      const k = `${entry.pbxId}:${entry.meta.batchId}`;
      const list = batchGroups.get(k) ?? [];
      list.push(entry);
      batchGroups.set(k, list);
    }
  }

  const incompleteBatches = new Set<string>();
  for (const [key, siblings] of batchGroups) {
    if (!completeImportBatch(siblings)) incompleteBatches.add(key);
  }

  const committedCheck = db.prepare(
    `SELECT 1 FROM raw_smdr_records WHERE pbx_id = @pbxId AND spool_entry_id = @entryId AND parse_status != 'pending'
     UNION ALL SELECT 1 FROM retired_spool_entries WHERE pbx_id = @pbxId AND spool_entry_id = @entryId LIMIT 1`
  );
  const uncommittedSpoolFindings: BillingAndRecoveryDiscrepancyReport['uncommittedSpoolFindings'] = [];

  for (const entry of uncommitted) {
    let issue: BillingAndRecoveryDiscrepancyReport['uncommittedSpoolFindings'][number]['issue'] = 'PENDING_RECOVERY';
    if (!spoolScope || entry.scope !== spoolScope) {
      issue = 'UNVERIFIED_DATABASE';
    } else if (entry.invalidCaptureMetadata) {
      issue = 'INVALID_CAPTURE_METADATA';
    } else if (committedCheck.get({ pbxId: entry.pbxId, entryId: entry.entryId })) {
      issue = 'ALREADY_COMMITTED_UNACKED';
    } else if (entry.sourceType === 'import' && !hasHistoricalContext(entry.meta)) {
      issue = 'MISSING_IMPORT_METADATA';
    } else if (entry.sourceType === 'import' && (entry.meta?.batchId
      ? incompleteBatches.has(`${entry.pbxId}:${entry.meta.batchId}`)
      : !completeImportBatch([entry]))) {
      issue = 'INCOMPLETE_BATCH';
    }

    uncommittedSpoolFindings.push({
      pbxId: entry.pbxId,
      entryId: entry.entryId,
      sourceType: entry.sourceType,
      fileName: entry.fileName,
      issue,
    });
  }

  // 1) Read-only check for historical charges rated outside tariff validity
  const ratedCallRows = db
    .prepare(
      `SELECT
         lc.id as logicalCallId,
         lc.pbx_id as pbxId,
         lc.call_identifier as callIdentifier,
         lc.started_at as startedAt,
         lc.billing_status as billingStatus,
         lc.trunk_identifier as trunkIdentifier,
         lc.trunk_group_id as trunkGroupId,
         lc.subscriber_charge_centavos as subscriberChargeCentavos,
         lc.base_cost_centavos as baseCostCentavos,
         bp.id as billingPeriodId,
         bp.period_code as periodCode,
         bp.status as periodStatus,
         cc.tariff_plan_id as tariffPlanId,
         tp.name as tariffPlanName,
         cc.rate_version_id as rateVersionId,
         rv.version_name as rateVersionName,
         rv.effective_from as effectiveFrom,
         rv.effective_to as effectiveTo,
         COALESCE(rv.status, 'published') as rateVersionStatus,
         cc.trace_json as traceJson
       FROM logical_calls lc
       LEFT JOIN billing_periods bp ON bp.id = COALESCE(
         lc.billing_period_id,
         (SELECT bp2.id FROM billing_periods bp2
          WHERE bp2.start_date <= substr(lc.started_at, 1, 10)
            AND bp2.end_date >= substr(lc.started_at, 1, 10)
          ORDER BY (bp2.status = 'locked') DESC, bp2.start_date DESC, bp2.id DESC LIMIT 1)
       )
       LEFT JOIN call_charges cc ON cc.id = (
         SELECT MAX(cc2.id) FROM call_charges cc2 WHERE cc2.logical_call_id = lc.id
       )
       LEFT JOIN rate_versions rv ON rv.id = cc.rate_version_id
       LEFT JOIN tariff_plans tp ON tp.id = COALESCE(cc.tariff_plan_id, rv.tariff_plan_id)
       WHERE lc.billing_status = 'RATED'
          OR lc.subscriber_charge_centavos > 0
          OR lc.base_cost_centavos > 0
          OR cc.rate_version_id IS NOT NULL
       ORDER BY lc.id ASC`
    )
    .all() as Array<{
    logicalCallId: number;
    pbxId: number;
    callIdentifier: string | null;
    startedAt: string;
    billingStatus: string;
    trunkIdentifier: string | null;
    trunkGroupId: number | null;
    subscriberChargeCentavos: number;
    baseCostCentavos: number;
    billingPeriodId: number | null;
    periodCode: string | null;
    periodStatus: string | null;
    tariffPlanId: number | null;
    tariffPlanName: string | null;
    rateVersionId: number | null;
    rateVersionName: string | null;
    effectiveFrom: string | null;
    effectiveTo: string | null;
    rateVersionStatus: string | null;
    traceJson: string | null;
  }>;

  const legSourceStmt = db.prepare(
    `SELECT cl.id as legId, r.id as rawRecordId, r.source_type as sourceType, r.source_file as sourceFile
     FROM call_legs cl
     JOIN raw_smdr_records r ON r.id = cl.raw_record_id
     WHERE cl.logical_call_id = ?
     ORDER BY cl.id ASC`
  );

  const outOfRangeTariffCharges: BillingAndRecoveryDiscrepancyReport['outOfRangeTariffCharges'] = [];
  for (const row of ratedCallRows) {
    let overrideUsed = false;
    if (row.traceJson) {
      try {
        const parsedTrace = JSON.parse(row.traceJson) as { overrideUsed?: boolean };
        overrideUsed = Boolean(parsedTrace?.overrideUsed);
      } catch {
        overrideUsed = false;
      }
    }
    if (overrideUsed) continue;

    const callDate = row.startedAt.slice(0, 10);
    let reason: string | null = null;
    if (row.rateVersionId !== null) {
      if (row.rateVersionStatus && row.rateVersionStatus !== 'published') {
        reason = `Charged against non-published rate version #${row.rateVersionId} (status=${row.rateVersionStatus}).`;
      } else if (row.effectiveFrom && callDate < row.effectiveFrom) {
        reason = `Call date ${callDate} precedes applied tariff version effective_from ${row.effectiveFrom}.`;
      } else if (row.effectiveTo && callDate > row.effectiveTo) {
        reason = `Call date ${callDate} exceeds applied tariff version effective_to ${row.effectiveTo}.`;
      }
    }

    if (!reason && (row.billingStatus === 'RATED' || row.subscriberChargeCentavos > 0 || row.baseCostCentavos > 0)) {
      const effective = resolveEffectiveTariffForCall(
        {
          callId: row.logicalCallId,
          pbxId: row.pbxId,
          trunkIdentifier: row.trunkIdentifier,
          trunkGroupId: row.trunkGroupId,
          callStartedAt: row.startedAt,
        },
        { syncTrunkGroup: false }
      );
      if (!effective.isPrivateTieTrunk && effective.noEffectiveTariffReason) {
        reason = effective.noEffectiveTariffReason;
      }
    }

    if (!reason) continue;

    const provenance = legSourceStmt.all(row.logicalCallId) as Array<{
      legId: number;
      rawRecordId: number;
      sourceType: string | null;
      sourceFile: string | null;
    }>;
    const seenSources = new Set<string>();
    const sources: Array<{ sourceType: string | null; sourceFile: string | null }> = [];
    for (const p of provenance) {
      const sk = `${p.sourceType ?? ''}|${p.sourceFile ?? ''}`;
      if (!seenSources.has(sk)) {
        seenSources.add(sk);
        sources.push({ sourceType: p.sourceType, sourceFile: p.sourceFile });
      }
    }

    outOfRangeTariffCharges.push({
      pbxId: row.pbxId,
      sources,
      rawRecordIds: provenance.map((p) => p.rawRecordId),
      legIds: provenance.map((p) => p.legId),
      logicalCallId: row.logicalCallId,
      callIdentifier: row.callIdentifier,
      billingPeriodId: row.billingPeriodId,
      periodCode: row.periodCode,
      periodStatus: row.periodStatus,
      touchesLockedPeriod: row.periodStatus === 'locked',
      tariffPlanId: row.tariffPlanId,
      tariffPlanName: row.tariffPlanName,
      rateVersionId: row.rateVersionId,
      rateVersionName: row.rateVersionName,
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo,
      startedAt: row.startedAt,
      billingStatus: row.billingStatus,
      subscriberChargeCentavos: row.subscriberChargeCentavos,
      reason,
    });
  }

  // 2) Read-only list of reprocessed/superseded/accepted/dismissed quarantine imports
  const reprocessedRows = db
    .prepare(
      `SELECT
         e.id as errorId,
         e.error_code as errorCode,
         COALESCE(e.resolution_status, CASE WHEN r.parse_status = 'superseded' THEN 'superseded' ELSE 'resolved' END) as resolutionStatus,
         e.pbx_id as pbxId,
         r.source_type as sourceType,
         r.source_file as sourceFile,
         e.raw_record_id as rawRecordId,
         e.superseded_by_raw_record_id as supersededByRawRecordId,
         cl.id as legId,
         COALESCE(e.superseded_by_logical_call_id, cl.logical_call_id) as logicalCallId,
         bp.id as billingPeriodId,
         bp.period_code as periodCode,
         bp.status as periodStatus,
         e.resolution_note as resolutionNote,
         e.resolved_at as resolvedAt
       FROM smdr_parse_errors e
       JOIN raw_smdr_records r ON r.id = e.raw_record_id
       LEFT JOIN call_legs cl ON cl.raw_record_id = COALESCE(e.superseded_by_raw_record_id, r.id)
       LEFT JOIN logical_calls lc ON lc.id = COALESCE(e.superseded_by_logical_call_id, cl.logical_call_id)
       LEFT JOIN billing_periods bp ON bp.id = COALESCE(
         lc.billing_period_id,
         (SELECT bp2.id FROM billing_periods bp2
          WHERE lc.started_at IS NOT NULL
            AND bp2.start_date <= substr(lc.started_at, 1, 10)
            AND bp2.end_date >= substr(lc.started_at, 1, 10)
          ORDER BY (bp2.status = 'locked') DESC, bp2.start_date DESC, bp2.id DESC LIMIT 1)
       )
       WHERE r.source_type = 'import'
         AND (e.resolved = 1 OR r.parse_status = 'superseded' OR e.resolution_status IS NOT NULL)
       ORDER BY e.id ASC`
    )
    .all() as Array<{
    errorId: number;
    errorCode: string;
    resolutionStatus: string;
    pbxId: number;
    sourceType: string;
    sourceFile: string | null;
    rawRecordId: number;
    supersededByRawRecordId: number | null;
    legId: number | null;
    logicalCallId: number | null;
    billingPeriodId: number | null;
    periodCode: string | null;
    periodStatus: string | null;
    resolutionNote: string | null;
    resolvedAt: string | null;
  }>;

  const reprocessedQuarantineImports: BillingAndRecoveryDiscrepancyReport['reprocessedQuarantineImports'] =
    reprocessedRows.map((r) => ({
      ...r,
      touchesLockedPeriod: r.periodStatus === 'locked',
    }));

  // 3) Read-only detection of possible cross-file duplicates (both already posted across distinct batches and held overlap reviews)
  const occGroups = new Map<
    string,
    {
      pbxId: number;
      occurrenceKey: string;
      startedAt: string;
      callIdentifier: string | null;
      batchKeys: Set<string>;
      hasPendingReview: boolean;
      hasOverlapReviewRow: boolean;
      occurrences: BillingAndRecoveryDiscrepancyReport['possibleCrossFileDuplicates'][number]['occurrences'];
    }
  >();

  for (const row of parsedImportRows) {
    if (!row.legStartedAt) continue;
    const occKey = buildOccurrenceKeyFromFields({
      pbxId: row.pbxId,
      recordType: row.legRecordType ?? 'call',
      startedAt: row.legStartedAt,
      durationSec: row.durationSec ?? 0,
      callingParty: row.callingParty,
      calledParty: row.calledParty,
      dialedDigits: row.dialedDigits,
      trunkNumber: row.trunkNumber,
      completionStatus: row.completionStatus,
      transferFlag: row.transferFlag,
      thirdParty: row.thirdParty,
      accountCode: row.accountCode,
      callIdentifier: row.callIdentifier,
      callSequenceId: row.callSequenceId,
      associatedCallId: row.associatedCallId,
      ani: row.ani,
      dnis: row.dnis,
    });
    const batchKey =
      row.importBatchId ??
      [
        row.pbxId,
        row.sourceChecksum ?? `row:${row.rawId}`,
        row.receivedAt,
        row.importYear ?? '',
        row.importStartDate ?? '',
        row.importEndDate ?? '',
      ].join('|');
    const existing = occGroups.get(occKey) ?? {
      pbxId: row.pbxId,
      occurrenceKey: occKey,
      startedAt: row.legStartedAt,
      callIdentifier: row.callIdentifier,
      batchKeys: new Set<string>(),
      hasPendingReview: false,
      hasOverlapReviewRow: false,
      occurrences: [],
    };
    existing.batchKeys.add(batchKey);
    existing.occurrences.push({
      kind: 'posted',
      sourceType: row.sourceType,
      sourceFile: row.sourceFile,
      rawRecordId: row.rawId,
      errorId: null,
      resolutionStatus: null,
      legId: row.legId,
      logicalCallId: row.logicalCallId,
      billingPeriodId: row.billingPeriodId,
      periodCode: row.periodCode,
      periodStatus: row.periodStatus,
      touchesLockedPeriod: row.periodStatus === 'locked',
      receivedAt: row.receivedAt,
    });
    occGroups.set(occKey, existing);
  }

  const overlapReviewRows = db
    .prepare(
      `SELECT
         e.id as errorId,
         e.resolved as resolved,
         e.resolution_status as resolutionStatus,
         r.id as rawId,
         r.pbx_id as pbxId,
         r.source_type as sourceType,
         r.source_file as sourceFile,
         r.received_at as receivedAt,
         r.import_year as importYear,
         r.import_start_date as importStartDate,
         r.import_end_date as importEndDate,
         r.raw_text as rawText,
         p.parser_profile as parserProfile
       FROM smdr_parse_errors e
       JOIN raw_smdr_records r ON r.id = e.raw_record_id
       JOIN pbx_systems p ON p.id = r.pbx_id
       WHERE r.source_type = 'import' AND e.error_code = 'OVERLAP_DUPLICATE_REVIEW'
       ORDER BY e.id ASC`
    )
    .all() as Array<{
    errorId: number;
    resolved: number;
    resolutionStatus: string | null;
    rawId: number;
    pbxId: number;
    sourceType: string;
    sourceFile: string | null;
    receivedAt: string;
    importYear: number | null;
    importStartDate: string | null;
    importEndDate: string | null;
    rawText: string;
    parserProfile: string;
  }>;

  const periodByDayStmt = db.prepare(
    `SELECT id, period_code as periodCode, status
     FROM billing_periods
     WHERE start_date <= ? AND end_date >= ?
     ORDER BY (status = 'locked') DESC, start_date DESC, id DESC LIMIT 1`
  );

  for (const ov of overlapReviewRows) {
    const refMs = parseServerUtcDate(ov.receivedAt)?.getTime() ?? NaN;
    const refDate = Number.isFinite(refMs) ? new Date(refMs) : new Date();
    const ovParseOptions: SmdrParseOptions = {
      mode: 'historical',
      importYear: ov.importYear,
      startDate: ov.importStartDate,
      endDate: ov.importEndDate,
    };
    let parsedOv: ParsedSmdrResult;
    if (ov.rawText.includes('\n')) {
      const splitLines = ov.rawText.split(/\r?\n/);
      const groupCheck = validateWrappedSmdrGroup(splitLines, splitLines.includes(''), ov.parserProfile, refDate, ovParseOptions);
      if (!groupCheck.ok) continue;
      parsedOv = groupCheck.parsed;
    } else {
      parsedOv = parseSmdrRecord(ov.rawText, ov.parserProfile, refDate, ovParseOptions);
    }
    const occKey = buildOccurrenceKeyFromParsed(ov.pbxId, parsedOv, refDate);
    if (!occKey || !parsedOv.ok) continue;

    const day = (parsedOv.startedAtIso ?? ov.receivedAt).slice(0, 10);
    const bp = periodByDayStmt.get(day, day) as { id: number; periodCode: string; status: string } | undefined;

    const existing = occGroups.get(occKey) ?? {
      pbxId: ov.pbxId,
      occurrenceKey: occKey,
      startedAt: parsedOv.startedAtIso ?? ov.receivedAt,
      callIdentifier: parsedOv.callIdentifier ?? null,
      batchKeys: new Set<string>(),
      hasPendingReview: false,
      hasOverlapReviewRow: false,
      occurrences: [],
    };
    existing.hasOverlapReviewRow = true;
    if (!ov.resolved) existing.hasPendingReview = true;
    existing.occurrences.push({
      kind: 'quarantined_review',
      sourceType: ov.sourceType,
      sourceFile: ov.sourceFile,
      rawRecordId: ov.rawId,
      errorId: ov.errorId,
      resolutionStatus: ov.resolutionStatus ?? (ov.resolved ? 'resolved' : 'pending_review'),
      legId: null,
      logicalCallId: null,
      billingPeriodId: bp?.id ?? null,
      periodCode: bp?.periodCode ?? null,
      periodStatus: bp?.status ?? null,
      touchesLockedPeriod: bp?.status === 'locked',
      receivedAt: ov.receivedAt,
    });
    occGroups.set(occKey, existing);
  }

  const possibleCrossFileDuplicates: BillingAndRecoveryDiscrepancyReport['possibleCrossFileDuplicates'] = Array.from(
    occGroups.values()
  )
    .filter((g) => g.batchKeys.size > 1 || g.hasOverlapReviewRow)
    .map((g) => ({
      pbxId: g.pbxId,
      occurrenceKey: g.occurrenceKey,
      startedAt: g.startedAt,
      callIdentifier: g.callIdentifier,
      touchesLockedPeriod: g.occurrences.some((o) => o.touchesLockedPeriod),
      hasPendingReview: g.hasPendingReview,
      occurrences: g.occurrences,
    }));

  return {
    crossMonthPeriodMismatches,
    duplicateHistoricalBatches,
    uncommittedSpoolFindings,
    outOfRangeTariffCharges,
    reprocessedQuarantineImports,
    possibleCrossFileDuplicates,
  };
}
