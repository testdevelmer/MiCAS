import crypto from 'crypto';
import net from 'net';
import { db } from '../db.ts';
import { processAndCorrelateParsedLeg } from './correlator.ts';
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
}

function sanitizePreservingNewlines(rawInput: string): string {
  // Keep '\n' boundaries for multi-line quarantined groups while stripping Telnet IAC, NUL, and CR
  let cleaned = '';
  for (let i = 0; i < rawInput.length; i++) {
    const code = rawInput.charCodeAt(i);
    if (code === 0xff) {
      i += 2;
      continue;
    }
    if (code === 0x00 || code === 0x0d) continue;
    cleaned += rawInput[i];
  }
  return cleaned;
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

      if (existingRaw && (existingRaw.parse_status === 'parsed' || existingRaw.parse_status === 'quarantined')) {
        const leg =
          existingRaw.parse_status === 'parsed'
            ? (db
                .prepare('SELECT logical_call_id FROM call_legs WHERE raw_record_id = ? LIMIT 1')
                .get(existingRaw.id) as { logical_call_id: number | null } | undefined)
            : undefined;
        return {
          rawRecordId: existingRaw.id,
          parseStatus: existingRaw.parse_status as 'parsed' | 'quarantined',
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
            raw_text, record_length, parse_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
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
      db.prepare('UPDATE pbx_systems SET error_count = error_count + 1, last_record_at = ? WHERE id = ?').run(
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
    db.prepare('UPDATE pbx_systems SET records_received = records_received + 1, last_record_at = ? WHERE id = ?').run(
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

function groupPhysicalSmdrUnits(cleanedLines: string[]): PhysicalSmdrUnit[] {
  const units: PhysicalSmdrUnit[] = [];
  let pending: { lines: string[]; sourceLine: number; sawBlank: boolean; hadBlankInside: boolean } | null = null;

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
      if (pending) pending.sawBlank = true;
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
      pending = { lines: [line], sourceLine: lineNo, sawBlank: false, hadBlankInside: false };
      continue;
    }

    if (pending) {
      if (pending.sawBlank) {
        pending.hadBlankInside = true;
      }
      pending.sawBlank = false;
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

function canAnyPreparedUnitProgress(preparedUnits: PreparedImportUnit[]): boolean {
  const lockedStmt = db.prepare(
    `SELECT 1 FROM billing_periods
     WHERE start_date <= ? AND end_date >= ? AND status = 'locked'
     LIMIT 1`
  );
  for (const unit of preparedUnits) {
    if (unit.forceQuarantine) continue;
    if (!unit.preParsed?.ok) continue;
    if (unit.preParsed.recordType === 'call' && unit.preParsed.startedAtIso) {
      const isoDay = unit.preParsed.startedAtIso.slice(0, 10);
      if (lockedStmt.get(isoDay, isoDay)) continue;
    }
    return true;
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
  const modernParsedMatch = db
    .prepare(
      `SELECT 1 FROM raw_smdr_records
       WHERE pbx_id = ?
         AND source_type = 'import'
         AND content_fingerprint = ?
         AND resolved_dates_signature = ?
         AND parse_status = 'parsed'
       LIMIT 1`
    )
    .get(params.pbxId, params.contentFingerprint, params.resolvedDatesSignature);

  if (modernParsedMatch) return true;

  // Check if an identical/equivalent batch landed entirely in quarantine.
  // Skip repeated unparseable/still-locked uploads, but keep a correction path open whenever
  // at least one unit now parses into an unlocked period.
  const modernQuarantinedMatch = db
    .prepare(
      `SELECT 1 FROM raw_smdr_records
       WHERE pbx_id = ?
         AND source_type = 'import'
         AND content_fingerprint = ?
         AND resolved_dates_signature = ?
         AND parse_status = 'quarantined'
       LIMIT 1`
    )
    .get(params.pbxId, params.contentFingerprint, params.resolvedDatesSignature);

  if (modernQuarantinedMatch && !canAnyPreparedUnitProgress(params.preparedUnits)) {
    return true;
  }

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
    const anyParsed = batchRows.some((r) => r.parse_status === 'parsed');
    if (!anyParsed && canAnyPreparedUnitProgress(params.preparedUnits)) {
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
        const refMs = Date.parse(r.received_at);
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

export function importHistoricalSmdrContent(
  pbxId: number,
  fileName: string,
  content: string,
  options?: HistoricalImportOptions
): { imported: number; quarantined: number; skippedDuplicateFile: boolean } {
  const checksum = crypto.createHash('sha256').update(content).digest('hex');
  const rawSplit = content.split(/\r\n|[\r\n]/);
  const cleanedLines = rawSplit.map(cleanTelnetAndLineEndings);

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

  const preparedUnits = prepareImportUnits(cleanedLines, pbxPrecheck.parser_profile, receivedAt, parseOptions);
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
    return { imported: 0, quarantined: 0, skippedDuplicateFile: true };
  }

  // Persist every batch unit to disk spool with full historical context & batch state BEFORE SQLite inserts
  const batchId = preparedUnits.length > 1 ? crypto.randomUUID() : null;
  const batchTotal = preparedUnits.length;
  const spooledEntryIds: string[] = [];

  for (let idx = 0; idx < preparedUnits.length; idx++) {
    const unit = preparedUnits[idx];
    const entryId = appendToDiskSpool(pbxId, unit.canonicalRawLine, {
      sourceType: 'import',
      ts: receivedIso,
      meta: {
        hasImportContext: true,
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
      return {
        summary: { imported: 0, quarantined: 0, skippedDuplicateFile: true },
        deferredSpoolCommits: spooledEntryIds,
      };
    }

    const deferredSpoolCommits: string[] = [];
    let imported = 0;
    let quarantined = 0;

    for (let idx = 0; idx < preparedUnits.length; idx++) {
      const unit = preparedUnits[idx];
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
        ...(unit.forceQuarantine ? { forceQuarantine: unit.forceQuarantine } : { preParsed: unit.preParsed }),
      });
      if (res.parseStatus === 'parsed') imported++;
      else quarantined++;
    }

    return {
      summary: { imported, quarantined, skippedDuplicateFile: false },
      deferredSpoolCommits,
    };
  }).immediate();

  if (txOut.deferredSpoolCommits.length > 0) {
    markSpoolEntriesCommitted(pbxId, txOut.deferredSpoolCommits);
  }

  return txOut.summary;
}

function replayMetaFromEntry(entry: UncommittedSpoolEntry): {
  receivedAt: Date;
  meta: IngestSourceMeta;
  isMissingHistoricalContext: boolean;
} {
  const tsMs = Date.parse(entry.ts);
  const receivedAt = Number.isFinite(tsMs) ? new Date(tsMs) : new Date();
  const m: SpoolImportMeta | undefined = entry.meta;

  const isImport = entry.sourceType === 'import';
  const hasExplicitContext = Boolean(
    m?.hasImportContext ||
      typeof m?.importYear === 'number' ||
      m?.importStartDate ||
      m?.importEndDate ||
      m?.contentFingerprint ||
      m?.sourceFile
  );

  if (isImport && !hasExplicitContext) {
    return {
      receivedAt,
      isMissingHistoricalContext: true,
      meta: {
        receivedAt,
        skipSpoolWrite: true,
        spoolEntryId: entry.entryId,
        forceQuarantine: {
          errorCode: 'MISSING_IMPORT_METADATA',
          errorMessage:
            'Historical import spool entry is missing preserved year/range/file context; held in quarantine for review instead of guessing receipt year.',
        },
      },
    };
  }

  return {
    receivedAt,
    isMissingHistoricalContext: false,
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

function hasParsedHistoricalBatch(
  pbxId: number,
  contentFingerprint: string | null | undefined,
  resolvedDatesSignature: string | null | undefined,
  excludeEntryIds: string[]
): boolean {
  if (!contentFingerprint || !resolvedDatesSignature) return false;
  const rows = db
    .prepare(
      `SELECT id, spool_entry_id FROM raw_smdr_records
       WHERE pbx_id = ?
         AND source_type = 'import'
         AND content_fingerprint = ?
         AND resolved_dates_signature = ?
         AND parse_status = 'parsed'`
    )
    .all(pbxId, contentFingerprint, resolvedDatesSignature) as Array<{ id: number; spool_entry_id: string | null }>;
  const excluded = new Set(excludeEntryIds);
  return rows.some((r) => !r.spool_entry_id || !excluded.has(r.spool_entry_id));
}

export function replayUncommittedSpoolEntries(filterPbxId?: number): SpoolReplayResult {
  const entries = listUncommittedSpoolEntries(filterPbxId);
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

  for (const entry of entries) {
    const batchId = entry.sourceType === 'import' ? entry.meta?.batchId : null;
    const batchTotal = entry.sourceType === 'import' ? entry.meta?.batchTotal : null;
    if (batchId || (typeof batchTotal === 'number' && batchTotal > 1)) {
      const effectiveBatchId = batchId ?? `single:${entry.entryId}`;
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

        if (
          entry.sourceType === 'import' &&
          !prepared.isMissingHistoricalContext &&
          hasParsedHistoricalBatch(
            entry.pbxId,
            prepared.meta.contentFingerprint,
            prepared.meta.resolvedDatesSignature,
            [entry.entryId]
          )
        ) {
          const existingBySpool = db
            .prepare('SELECT id FROM raw_smdr_records WHERE pbx_id = ? AND spool_entry_id = ? LIMIT 1')
            .get(entry.pbxId, entry.entryId);
          if (!existingBySpool) {
            markSpoolEntryCommitted(entry.pbxId, entry.entryId);
            acknowledged++;
            results.push({
              pbxId: entry.pbxId,
              entryId: entry.entryId,
              fileName: entry.fileName,
              status: 'acknowledged',
            });
            continue;
          }
        }

        const res = ingestRawSmdrLine(entry.pbxId, entry.raw, entry.sourceType, prepared.meta);
        markSpoolEntryCommitted(entry.pbxId, entry.entryId);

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
      if (row && (row.parse_status === 'parsed' || row.parse_status === 'quarantined')) {
        alreadyCommittedEntries.push({ entry, parseStatus: row.parse_status });
      } else {
        uncommittedInDb.push(entry);
      }
    }

    if (alreadyCommittedEntries.length > 0) {
      markSpoolEntriesCommitted(
        unit.pbxId,
        alreadyCommittedEntries.map((x) => x.entry.entryId)
      );
      for (const item of alreadyCommittedEntries) {
        acknowledged++;
        results.push({
          pbxId: item.entry.pbxId,
          entryId: item.entry.entryId,
          fileName: item.entry.fileName,
          status: 'acknowledged',
          parseStatus: item.parseStatus,
        });
      }
    }

    if (uncommittedInDb.length === 0) continue;

    // Check if the batch is complete across uncommitted entries (plus any sibling DB-committed rows from same batch)
    const seenIndices = new Set<number>();
    let batchMetaConsistent = typeof expectedTotal === 'number' && Number.isInteger(expectedTotal) && expectedTotal > 0;
    for (const entry of batchEntries) {
      const idx = entry.meta?.batchIndex;
      const tot = entry.meta?.batchTotal;
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || tot !== expectedTotal) {
        batchMetaConsistent = false;
        break;
      }
      seenIndices.add(idx);
    }

    let isBatchComplete = batchMetaConsistent && expectedTotal !== null && seenIndices.size === expectedTotal;
    if (isBatchComplete && expectedTotal !== null) {
      for (let i = 0; i < expectedTotal; i++) {
        if (!seenIndices.has(i)) {
          isBatchComplete = false;
          break;
        }
      }
    }

    const firstMeta = uncommittedInDb[0].meta;
    const batchAlreadyParsedViaRetry =
      isBatchComplete &&
      hasParsedHistoricalBatch(
        unit.pbxId,
        firstMeta?.contentFingerprint,
        firstMeta?.resolvedDatesSignature,
        batchEntries.map((e) => e.entryId)
      );

    if (batchAlreadyParsedViaRetry) {
      markSpoolEntriesCommitted(
        unit.pbxId,
        uncommittedInDb.map((e) => e.entryId)
      );
      for (const entry of uncommittedInDb) {
        acknowledged++;
        results.push({
          pbxId: entry.pbxId,
          entryId: entry.entryId,
          fileName: entry.fileName,
          status: 'acknowledged',
        });
      }
      continue;
    }

    try {
      const batchOutcomes = db.transaction(() => {
        const outcomes: Array<{
          entry: UncommittedSpoolEntry;
          parseStatus: 'parsed' | 'quarantined';
          alreadyCommitted?: boolean;
        }> = [];

        if (!isBatchComplete) {
          const incompleteMsg = `Historical import batch '${unit.batchId}' is incomplete (${seenIndices.size}/${expectedTotal ?? '?'} records available in spool); held in quarantine for review.`;
          for (const entry of uncommittedInDb) {
            const prepared = replayMetaFromEntry(entry);
            const res = ingestRawSmdrLine(entry.pbxId, entry.raw, entry.sourceType, {
              ...prepared.meta,
              forceQuarantine: {
                errorCode: 'INCOMPLETE_IMPORT_BATCH',
                errorMessage: incompleteMsg,
              },
            });
            outcomes.push({ entry, parseStatus: res.parseStatus, alreadyCommitted: res.alreadyCommitted });
          }
          return outcomes;
        }

        for (const entry of uncommittedInDb) {
          const prepared = replayMetaFromEntry(entry);
          const res = ingestRawSmdrLine(entry.pbxId, entry.raw, entry.sourceType, prepared.meta);
          outcomes.push({ entry, parseStatus: res.parseStatus, alreadyCommitted: res.alreadyCommitted });
        }
        return outcomes;
      }).immediate();

      markSpoolEntriesCommitted(
        unit.pbxId,
        batchOutcomes.map((o) => o.entry.entryId)
      );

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

  for (const errId of errorIds) {
    const errRow = db
      .prepare(
        `SELECT e.id, e.raw_record_id, e.pbx_id, e.raw_text, r.received_at, r.source_type,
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
          raw_text: string;
          received_at: string;
          source_type: 'tcp' | 'import' | 'simulator';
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

    const effectiveImportYear = hasExplicitRange
      ? null
      : hasExplicitYear
        ? options!.importYear!
        : errRow.import_year;
    const effectiveStartDate = hasExplicitRange
      ? options!.startDate!
      : hasExplicitYear
        ? null
        : errRow.import_start_date;
    const effectiveEndDate = hasExplicitRange
      ? options!.endDate!
      : hasExplicitYear
        ? null
        : errRow.import_end_date;

    if (
      effectiveImportYear !== errRow.import_year ||
      effectiveStartDate !== errRow.import_start_date ||
      effectiveEndDate !== errRow.import_end_date
    ) {
      db.prepare(
        'UPDATE raw_smdr_records SET import_year = ?, import_start_date = ?, import_end_date = ? WHERE id = ?'
      ).run(effectiveImportYear, effectiveStartDate, effectiveEndDate, errRow.raw_record_id);
    }

    const profileToUse = overrideProfileCode || errRow.parser_profile;
    const refMs = options?.referenceDate ? options.referenceDate.getTime() : Date.parse(errRow.received_at);
    const referenceDate = Number.isFinite(refMs) ? new Date(refMs) : new Date();
    const parseOptions: SmdrParseOptions = {
      mode: errRow.source_type === 'import' ? 'historical' : 'live',
      importYear: effectiveImportYear,
      startDate: effectiveStartDate,
      endDate: effectiveEndDate,
    };

    let parsed: ParsedSmdrResult;
    if (errRow.raw_text.includes('\n')) {
      const splitLines = errRow.raw_text.split(/\r?\n/).filter((l) => l.length > 0);
      const groupCheck = validateWrappedSmdrGroup(splitLines, false, profileToUse, referenceDate, parseOptions);
      if (!groupCheck.ok) {
        db.transaction(() => {
          db.prepare('UPDATE raw_smdr_records SET detected_profile = ? WHERE id = ?').run(
            groupCheck.profileCode ?? profileToUse,
            errRow.raw_record_id
          );
          db.prepare('UPDATE smdr_parse_errors SET error_code = ?, error_message = ? WHERE id = ?').run(
            groupCheck.errorCode,
            groupCheck.errorMessage,
            errRow.id
          );
        })();
        stillFailing++;
        continue;
      }
      parsed = groupCheck.parsed;
    } else {
      parsed = parseSmdrRecord(errRow.raw_text, profileToUse, referenceDate, parseOptions);
    }

    if (parsed.ok) {
      const outcome = db.transaction(() => {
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

        db.prepare("UPDATE raw_smdr_records SET parse_status = 'parsed', detected_profile = ? WHERE id = ?").run(
          parsed.profileCode,
          errRow.raw_record_id
        );
        db.prepare("UPDATE smdr_parse_errors SET resolved = 1, resolved_at = datetime('now') WHERE id = ?").run(
          errRow.id
        );
        db.prepare(
          'UPDATE pbx_systems SET records_received = records_received + 1, error_count = MAX(0, error_count - 1) WHERE id = ?'
        ).run(errRow.pbx_id);

        if (errRow.source_type === 'import') {
          if (existingRawMeta?.content_fingerprint) {
            const siblings = db
              .prepare(
                `SELECT r.id, r.parse_status, cl.started_at as leg_started_at, cl.record_type as leg_record_type
                 FROM raw_smdr_records r
                 LEFT JOIN call_legs cl ON cl.raw_record_id = r.id
                 WHERE r.pbx_id = ?
                   AND r.source_type = 'import'
                   AND r.content_fingerprint = ?
                   AND COALESCE(r.source_checksum, '') = COALESCE(?, '')
                   AND r.received_at = ?
                 ORDER BY COALESCE(r.source_line, r.id) ASC, r.id ASC`
              )
              .all(errRow.pbx_id, existingRawMeta.content_fingerprint, existingRawMeta.source_checksum, errRow.received_at) as Array<{
              id: number;
              parse_status: string;
              leg_started_at: string | null;
              leg_record_type: string | null;
            }>;

            if (siblings.length > 0 && siblings.every((s) => s.parse_status === 'parsed')) {
              const tokens = siblings.map((s) => {
                if (s.id === errRow.raw_record_id) return resolvedToken;
                if (s.leg_started_at) {
                  return s.leg_record_type === 'time_change' || s.leg_record_type === 'clock_malfunction'
                    ? `special:${s.leg_record_type}:${s.leg_started_at.slice(0, 10)}`
                    : s.leg_started_at.slice(0, 10);
                }
                return resolvedToken;
              });
              const updatedSig = hashResolvedDateTokens(tokens);
              const updateSigStmt = db.prepare('UPDATE raw_smdr_records SET resolved_dates_signature = ? WHERE id = ?');
              for (const s of siblings) {
                updateSigStmt.run(updatedSig, s.id);
              }
            }
          } else {
            db.prepare('UPDATE raw_smdr_records SET resolved_dates_signature = ? WHERE id = ?').run(
              hashResolvedDateTokens([resolvedToken]),
              errRow.raw_record_id
            );
          }
        }
        return true;
      })();

      if (outcome) resolved++;
      else stillFailing++;
    } else {
      db.transaction(() => {
        db.prepare('UPDATE raw_smdr_records SET detected_profile = ? WHERE id = ?').run(
          parsed.profileCode ?? profileToUse,
          errRow.raw_record_id
        );
        db.prepare('UPDATE smdr_parse_errors SET error_code = ?, error_message = ? WHERE id = ?').run(
          parsed.errorCode ?? 'PARSE_ERROR',
          parsed.errorMessage ?? 'SMDR record could not be parsed.',
          errRow.id
        );
      })();
      stillFailing++;
    }
  }

  return { resolved, stillFailing };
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
    socket.connect(port, host);
  });
}

interface ActiveConnection {
  socket: net.Socket | null;
  buffer: string;
  attempt: number;
  timer: NodeJS.Timeout | null;
  stopped: boolean;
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

  disconnectController(pbxId: number): void {
    const conn = this.connections.get(pbxId);
    if (!conn) return;
    conn.stopped = true;
    if (conn.timer) clearTimeout(conn.timer);
    if (conn.socket) conn.socket.destroy();
    this.connections.delete(pbxId);
    if (db.open) {
      db.prepare("UPDATE pbx_systems SET status = 'disconnected' WHERE id = ?").run(pbxId);
    }
  }

  connectController(pbxId: number): void {
    this.disconnectController(pbxId);
    if (!db.open) return;
    const pbx = db
      .prepare(
        'SELECT id, name, ip_address, smdr_port, collection_enabled, initial_reconnect_sec, max_reconnect_sec FROM pbx_systems WHERE id = ?'
      )
      .get(pbxId) as PbxRow | undefined;
    if (!pbx || !pbx.collection_enabled) return;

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
      const latest = db
        .prepare('SELECT ip_address, smdr_port, collection_enabled, initial_reconnect_sec, max_reconnect_sec FROM pbx_systems WHERE id = ?')
        .get(pbxId) as PbxRow | undefined;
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
        const now = new Date().toISOString();
        db.prepare("UPDATE pbx_systems SET status = 'connected', last_connected_at = ? WHERE id = ?").run(
          now,
          pbxId
        );
        db.prepare(
          'INSERT INTO pbx_connection_events (pbx_id, event_type, message) VALUES (?, ?, ?)'
        ).run(pbxId, 'connected', `TCP stream established to ${latest.ip_address}:${latest.smdr_port}`);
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
        db.prepare("UPDATE pbx_systems SET status = 'disconnected' WHERE id = ?").run(pbxId);
        db.prepare(
          'INSERT INTO pbx_connection_events (pbx_id, event_type, message) VALUES (?, ?, ?)'
        ).run(pbxId, 'disconnected', reason);

        const baseDelay = Math.min(
          latest.max_reconnect_sec,
          latest.initial_reconnect_sec * Math.pow(2, state.attempt)
        );
        const jitter = Math.random() * 1.5;
        state.attempt = Math.min(state.attempt + 1, 6);
        state.timer = setTimeout(openSocket, (baseDelay + jitter) * 1000);
      };

      socket.on('error', (err) => {
        socket.destroy();
        scheduleReconnect(`Socket error: ${err.message}`);
      });

      socket.on('close', (hadError) => {
        if (!hadError && !state.stopped) {
          scheduleReconnect('Remote MiVB SMDR TCP socket closed.');
        }
      });

      socket.connect(latest.smdr_port, latest.ip_address);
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
    issue: 'ALREADY_COMMITTED_UNACKED' | 'MISSING_IMPORT_METADATA' | 'INCOMPLETE_BATCH' | 'PENDING_RECOVERY';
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
         ORDER BY bp.start_date DESC, bp.id DESC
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
         r.source_file as sourceFile,
         r.source_checksum as sourceChecksum,
         r.received_at as receivedAt,
         r.import_year as importYear,
         r.import_start_date as importStartDate,
         r.import_end_date as importEndDate,
         r.raw_text as rawText,
         cl.logical_call_id as logicalCallId,
         cl.started_at as legStartedAt,
         cl.record_type as legRecordType,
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
          ORDER BY bp2.start_date DESC, bp2.id DESC LIMIT 1)
       )
       WHERE r.source_type = 'import' AND r.parse_status = 'parsed'
       ORDER BY r.pbx_id ASC, COALESCE(r.source_checksum, '') ASC, r.received_at ASC, COALESCE(r.source_line, r.id) ASC, r.id ASC`
    )
    .all() as Array<{
    rawId: number;
    pbxId: number;
    sourceFile: string | null;
    sourceChecksum: string | null;
    receivedAt: string;
    importYear: number | null;
    importStartDate: string | null;
    importEndDate: string | null;
    rawText: string;
    logicalCallId: number | null;
    legStartedAt: string | null;
    legRecordType: string | null;
    periodStatus: string | null;
  }>;

  const batchMap = new Map<string, typeof parsedImportRows>();
  for (const row of parsedImportRows) {
    const batchKey = [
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

  const committedCheck = db.prepare(
    'SELECT id FROM raw_smdr_records WHERE pbx_id = ? AND spool_entry_id = ? LIMIT 1'
  );
  const uncommittedSpoolFindings: BillingAndRecoveryDiscrepancyReport['uncommittedSpoolFindings'] = [];

  for (const entry of uncommitted) {
    let issue: BillingAndRecoveryDiscrepancyReport['uncommittedSpoolFindings'][number]['issue'] = 'PENDING_RECOVERY';
    if (committedCheck.get(entry.pbxId, entry.entryId)) {
      issue = 'ALREADY_COMMITTED_UNACKED';
    } else if (
      entry.sourceType === 'import' &&
      !(
        entry.meta?.hasImportContext ||
        typeof entry.meta?.importYear === 'number' ||
        entry.meta?.importStartDate ||
        entry.meta?.importEndDate ||
        entry.meta?.sourceFile
      )
    ) {
      issue = 'MISSING_IMPORT_METADATA';
    } else if (entry.sourceType === 'import' && entry.meta?.batchId && typeof entry.meta?.batchTotal === 'number') {
      const siblings = batchGroups.get(`${entry.pbxId}:${entry.meta.batchId}`) ?? [];
      if (siblings.length < entry.meta.batchTotal) {
        issue = 'INCOMPLETE_BATCH';
      }
    }

    uncommittedSpoolFindings.push({
      pbxId: entry.pbxId,
      entryId: entry.entryId,
      sourceType: entry.sourceType,
      fileName: entry.fileName,
      issue,
    });
  }

  return {
    crossMonthPeriodMismatches,
    duplicateHistoricalBatches,
    uncommittedSpoolFindings,
  };
}
