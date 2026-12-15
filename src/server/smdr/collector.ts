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
  type SpoolReplayResult,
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
  sourceLine?: number;
  importYear?: number | null;
  importStartDate?: string | null;
  importEndDate?: string | null;
  receivedAt?: Date;
  skipSpoolWrite?: boolean;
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
  errorMessage?: string;
} {
  const cleanedLine = sourceMeta?.forceQuarantine
    ? sanitizePreservingNewlines(rawLineInput)
    : cleanTelnetAndLineEndings(rawLineInput);

  const receivedAt = sourceMeta?.receivedAt ?? new Date();
  const receivedIso = receivedAt.toISOString();

  // Persist to durable local spool immediately upon reception (unless replaying from spool)
  const spoolEntryId = sourceMeta?.skipSpoolWrite
    ? null
    : appendToDiskSpool(pbxId, cleanedLine, { sourceType, ts: receivedIso });

  const commitSpool = () => {
    if (!spoolEntryId) return;
    if (sourceMeta?.deferredSpoolCommits) {
      sourceMeta.deferredSpoolCommits.push(spoolEntryId);
    } else {
      markSpoolEntryCommitted(pbxId, spoolEntryId);
    }
  };

  const pbx = db
    .prepare(
      `SELECT id, site_id, parser_profile, home_area_code, trunk_access_code, digit_input_mode
       FROM pbx_systems WHERE id = ?`
    )
    .get(pbxId) as PbxRow | undefined;

  if (!pbx) {
    throw new Error(`PBX controller #${pbxId} not found`);
  }

  // Save immutable original SMDR record BEFORE parsing
  const rawInsert = db
    .prepare(
      `INSERT INTO raw_smdr_records (
        pbx_id, received_at, source_type, source_file, source_checksum, content_fingerprint,
        source_line, import_year, import_start_date, import_end_date,
        raw_text, record_length, parse_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
    )
    .run(
      pbxId,
      receivedIso,
      sourceType,
      sourceMeta?.sourceFile ?? null,
      sourceMeta?.sourceChecksum ?? null,
      sourceMeta?.contentFingerprint ?? null,
      sourceMeta?.sourceLine ?? null,
      sourceMeta?.importYear ?? null,
      sourceMeta?.importStartDate ?? null,
      sourceMeta?.importEndDate ?? null,
      cleanedLine,
      cleanedLine.length
    );

  const rawRecordId = Number(rawInsert.lastInsertRowid);

  const quarantineRecord = (profileCode: string | null, errorCode: string, errorMessage: string) => {
    db.transaction(() => {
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
    })();
    commitSpool();
    return {
      rawRecordId,
      parseStatus: 'quarantined' as const,
      logicalCallId: null,
      errorMessage,
    };
  };

  if (sourceMeta?.forceQuarantine) {
    return quarantineRecord(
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
    return quarantineRecord(
      parsed.profileCode,
      parsed.errorCode ?? 'PARSE_ERROR',
      parsed.errorMessage ?? 'Unable to parse SMDR record.'
    );
  }

  const txResult = db.transaction(() => {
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
      const blockedMsg =
        corr.blockedMessage ?? 'Record quarantined because target billing period is locked.';
      db.prepare("UPDATE raw_smdr_records SET parse_status = 'quarantined', detected_profile = ? WHERE id = ?").run(
        parsed.profileCode,
        rawRecordId
      );
      db.prepare(
        `INSERT INTO smdr_parse_errors (
          raw_record_id, pbx_id, error_code, error_message, raw_text, record_length
        ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(rawRecordId, pbxId, corr.blockedReason, blockedMsg, cleanedLine, cleanedLine.length);
      db.prepare('UPDATE pbx_systems SET error_count = error_count + 1, last_record_at = ? WHERE id = ?').run(
        receivedIso,
        pbxId
      );
      return { parseStatus: 'quarantined' as const, logicalCallId: null, errorMessage: blockedMsg };
    }

    db.prepare("UPDATE raw_smdr_records SET parse_status = 'parsed', detected_profile = ? WHERE id = ?").run(
      parsed.profileCode,
      rawRecordId
    );
    db.prepare('UPDATE pbx_systems SET records_received = records_received + 1, last_record_at = ? WHERE id = ?').run(
      receivedIso,
      pbxId
    );

    return { parseStatus: 'parsed' as const, logicalCallId: corr.logicalCallId, errorMessage: undefined };
  })();

  commitSpool();

  return {
    rawRecordId,
    parseStatus: txResult.parseStatus,
    logicalCallId: txResult.logicalCallId,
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

export function importHistoricalSmdrContent(
  pbxId: number,
  fileName: string,
  content: string,
  options?: HistoricalImportOptions
): { imported: number; quarantined: number; skippedDuplicateFile: boolean } {
  const checksum = crypto.createHash('sha256').update(content).digest('hex');
  const rawSplit = content.split(/\r\n|[\r\n]/);
  const cleanedLines = rawSplit.map(cleanTelnetAndLineEndings);
  const nonEmptyLines = cleanedLines.filter((line) => line.length > 0);
  const contentFingerprint = crypto.createHash('sha256').update(nonEmptyLines.join('\n')).digest('hex');

  const importYear =
    typeof options?.importYear === 'number' && Number.isInteger(options.importYear) ? options.importYear : null;
  const importStartDate = options?.startDate ? String(options.startDate) : null;
  const importEndDate = options?.endDate ? String(options.endDate) : null;
  const receivedAt = options?.receivedAt ?? new Date();

  const txOut = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT id FROM raw_smdr_records
         WHERE pbx_id = ?
           AND (
             (
               content_fingerprint = ?
               AND COALESCE(import_year, 0) = COALESCE(?, 0)
               AND COALESCE(import_start_date, '') = COALESCE(?, '')
               AND COALESCE(import_end_date, '') = COALESCE(?, '')
             )
             OR (
               content_fingerprint IS NULL
               AND source_checksum = ?
               AND COALESCE(import_year, 0) = COALESCE(?, 0)
               AND COALESCE(import_start_date, '') = COALESCE(?, '')
               AND COALESCE(import_end_date, '') = COALESCE(?, '')
             )
           )
         LIMIT 1`
      )
      .get(
        pbxId,
        contentFingerprint,
        importYear,
        importStartDate,
        importEndDate,
        checksum,
        importYear,
        importStartDate,
        importEndDate
      );

    if (existing) {
      return {
        summary: { imported: 0, quarantined: 0, skippedDuplicateFile: true },
        deferredSpoolCommits: [] as string[],
      };
    }

    const pbx = db.prepare('SELECT id, parser_profile FROM pbx_systems WHERE id = ?').get(pbxId) as
      | { id: number; parser_profile: string }
      | undefined;
    if (!pbx) {
      throw new Error(`PBX controller #${pbxId} not found`);
    }

    const units = groupPhysicalSmdrUnits(cleanedLines);
    const deferredSpoolCommits: string[] = [];
    const parseOptions: SmdrParseOptions = {
      mode: 'historical',
      importYear,
      startDate: importStartDate,
      endDate: importEndDate,
    };

    let imported = 0;
    let quarantined = 0;

    for (const unit of units) {
      if (unit.kind === 'single') {
        const res = ingestRawSmdrLine(pbxId, unit.line, 'import', {
          sourceFile: fileName,
          sourceChecksum: checksum,
          contentFingerprint,
          sourceLine: unit.sourceLine,
          importYear,
          importStartDate,
          importEndDate,
          receivedAt,
          deferredSpoolCommits,
        });
        if (res.parseStatus === 'parsed') imported++;
        else quarantined++;
      } else {
        const wrappedRes = validateWrappedSmdrGroup(
          unit.lines,
          unit.hadBlankLineInside,
          pbx.parser_profile,
          receivedAt,
          parseOptions
        );

        if (!wrappedRes.ok) {
          const res = ingestRawSmdrLine(pbxId, wrappedRes.reconstructedLine, 'import', {
            sourceFile: fileName,
            sourceChecksum: checksum,
            contentFingerprint,
            sourceLine: unit.sourceLine,
            importYear,
            importStartDate,
            importEndDate,
            receivedAt,
            deferredSpoolCommits,
            forceQuarantine: {
              errorCode: wrappedRes.errorCode,
              errorMessage: wrappedRes.errorMessage,
              profileCode: wrappedRes.profileCode,
            },
          });
          if (res.parseStatus === 'parsed') imported++;
          else quarantined++;
        } else {
          const res = ingestRawSmdrLine(pbxId, wrappedRes.reconstructedLine, 'import', {
            sourceFile: fileName,
            sourceChecksum: checksum,
            contentFingerprint,
            sourceLine: unit.sourceLine,
            importYear,
            importStartDate,
            importEndDate,
            receivedAt,
            deferredSpoolCommits,
            preParsed: wrappedRes.parsed,
          });
          if (res.parseStatus === 'parsed') imported++;
          else quarantined++;
        }
      }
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

export function replayUncommittedSpoolEntries(filterPbxId?: number): SpoolReplayResult {
  const entries = listUncommittedSpoolEntries(filterPbxId);
  const results: SpoolReplayResult['entries'] = [];
  let recovered = 0;
  let failed = 0;

  for (const entry of entries) {
    try {
      const tsMs = Date.parse(entry.ts);
      ingestRawSmdrLine(entry.pbxId, entry.raw, entry.sourceType, {
        receivedAt: Number.isFinite(tsMs) ? new Date(tsMs) : new Date(),
        skipSpoolWrite: true,
      });
      markSpoolEntryCommitted(entry.pbxId, entry.entryId);
      recovered++;
      results.push({
        pbxId: entry.pbxId,
        entryId: entry.entryId,
        fileName: entry.fileName,
        status: 'recovered',
      });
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
  }

  return { recovered, failed, entries: results };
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
