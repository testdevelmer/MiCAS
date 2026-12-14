import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { db, SPOOL_DIR } from '../db.ts';
import { processAndCorrelateParsedLeg } from './correlator.ts';
import { cleanTelnetAndLineEndings, parseSmdrRecord } from './parser.ts';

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

export function appendToDiskSpool(pbxId: number, rawLine: string): void {
  const safeFile = path.join(SPOOL_DIR, `pbx_${pbxId}.spool`);
  const entry = JSON.stringify({ ts: new Date().toISOString(), raw: rawLine }) + '\n';
  fs.appendFileSync(safeFile, entry, 'utf8');
}

export function ingestRawSmdrLine(
  pbxId: number,
  rawLineInput: string,
  sourceType: 'tcp' | 'import' | 'simulator' = 'tcp',
  sourceMeta?: { sourceFile?: string; sourceChecksum?: string; sourceLine?: number }
): {
  rawRecordId: number;
  parseStatus: 'parsed' | 'quarantined';
  logicalCallId: number | null;
  errorMessage?: string;
} {
  const cleanedLine = cleanTelnetAndLineEndings(rawLineInput);
  // Persist to durable local spool immediately upon reception
  appendToDiskSpool(pbxId, cleanedLine);

  const pbx = db
    .prepare(
      `SELECT id, site_id, parser_profile, home_area_code, trunk_access_code, digit_input_mode
       FROM pbx_systems WHERE id = ?`
    )
    .get(pbxId) as PbxRow | undefined;

  if (!pbx) {
    throw new Error(`PBX controller #${pbxId} not found`);
  }

  const receivedAt = new Date();
  const receivedIso = receivedAt.toISOString();

  // Save immutable original SMDR record BEFORE parsing
  const rawInsert = db
    .prepare(
      `INSERT INTO raw_smdr_records (
        pbx_id, received_at, source_type, source_file, source_checksum, source_line,
        raw_text, record_length, parse_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
    )
    .run(
      pbxId,
      receivedIso,
      sourceType,
      sourceMeta?.sourceFile ?? null,
      sourceMeta?.sourceChecksum ?? null,
      sourceMeta?.sourceLine ?? null,
      cleanedLine,
      cleanedLine.length
    );

  const rawRecordId = Number(rawInsert.lastInsertRowid);
  const parsed = parseSmdrRecord(cleanedLine, pbx.parser_profile, receivedAt);

  if (!parsed.ok) {
    db.transaction(() => {
      db.prepare("UPDATE raw_smdr_records SET parse_status = 'quarantined', detected_profile = ? WHERE id = ?").run(
        parsed.profileCode,
        rawRecordId
      );
      db.prepare(
        `INSERT INTO smdr_parse_errors (
          raw_record_id, pbx_id, error_code, error_message, raw_text, record_length
        ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        rawRecordId,
        pbxId,
        parsed.errorCode ?? 'PARSE_ERROR',
        parsed.errorMessage ?? 'Unable to parse SMDR record.',
        cleanedLine,
        cleanedLine.length
      );
      db.prepare(
        'UPDATE pbx_systems SET error_count = error_count + 1, last_record_at = ? WHERE id = ?'
      ).run(receivedIso, pbxId);
    })();

    return {
      rawRecordId,
      parseStatus: 'quarantined',
      logicalCallId: null,
      errorMessage: parsed.errorMessage,
    };
  }

  let logicalCallId: number | null = null;
  db.transaction(() => {
    const corr = processAndCorrelateParsedLeg({
      rawRecordId,
      pbxId: pbx.id,
      siteId: pbx.site_id,
      homeAreaCode: pbx.home_area_code,
      trunkAccessCode: pbx.trunk_access_code,
      digitInputMode: pbx.digit_input_mode,
      parsed,
    });
    logicalCallId = corr.logicalCallId;

    db.prepare("UPDATE raw_smdr_records SET parse_status = 'parsed', detected_profile = ? WHERE id = ?").run(
      parsed.profileCode,
      rawRecordId
    );
    db.prepare(
      'UPDATE pbx_systems SET records_received = records_received + 1, last_record_at = ? WHERE id = ?'
    ).run(receivedIso, pbxId);
  })();

  return {
    rawRecordId,
    parseStatus: 'parsed',
    logicalCallId,
  };
}

export function importHistoricalSmdrContent(
  pbxId: number,
  fileName: string,
  content: string
): { imported: number; quarantined: number; skippedDuplicateFile: boolean } {
  const checksum = crypto.createHash('sha256').update(content).digest('hex');
  return db.transaction(() => {
    const existing = db
      .prepare('SELECT id FROM raw_smdr_records WHERE pbx_id = ? AND source_checksum = ? LIMIT 1')
      .get(pbxId, checksum);

    if (existing) {
      return { imported: 0, quarantined: 0, skippedDuplicateFile: true };
    }

    const lines = content.split(/\r\n|[\r\n]/);
    let imported = 0;
    let quarantined = 0;
    lines.forEach((line, idx) => {
      if (line.length === 0) return;
      const res = ingestRawSmdrLine(pbxId, line, 'import', {
        sourceFile: fileName,
        sourceChecksum: checksum,
        sourceLine: idx + 1,
      });
      if (res.parseStatus === 'parsed') imported++;
      else quarantined++;
    });

    return { imported, quarantined, skippedDuplicateFile: false };
  }).immediate();
}

export function reprocessQuarantinedRecords(
  errorIds: number[],
  overrideProfileCode?: string
): { resolved: number; stillFailing: number } {
  let resolved = 0;
  let stillFailing = 0;

  for (const errId of errorIds) {
    const errRow = db
      .prepare(
        `SELECT e.id, e.raw_record_id, e.pbx_id, e.raw_text, r.received_at,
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
          site_id: number;
          parser_profile: string;
          home_area_code: string;
          trunk_access_code: string;
          digit_input_mode: 'user' | 'smdr';
        }
      | undefined;

    if (!errRow) continue;
    const profileToUse = overrideProfileCode || errRow.parser_profile;
    const parsed = parseSmdrRecord(errRow.raw_text, profileToUse, new Date(errRow.received_at));
    if (parsed.ok) {
      db.transaction(() => {
        processAndCorrelateParsedLeg({
          rawRecordId: errRow.raw_record_id,
          pbxId: errRow.pbx_id,
          siteId: errRow.site_id,
          homeAreaCode: errRow.home_area_code,
          trunkAccessCode: errRow.trunk_access_code,
          digitInputMode: errRow.digit_input_mode,
          parsed,
        });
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
      })();
      resolved++;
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
