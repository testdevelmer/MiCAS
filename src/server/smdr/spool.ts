import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { SPOOL_DIR, spoolScope } from '../db.ts';

export const DEFAULT_MAX_SPOOL_SEGMENT_BYTES = 5 * 1024 * 1024; // 5 MiB

export interface SpoolImportMeta {
  requestedBy?: string;
  hasImportContext?: boolean;
  sourceFile?: string | null;
  sourceChecksum?: string | null;
  contentFingerprint?: string | null;
  resolvedDatesSignature?: string | null;
  sourceLine?: number | null;
  importYear?: number | null;
  importStartDate?: string | null;
  importEndDate?: string | null;
  wasWrapped?: boolean;
  rawGroupLines?: string[] | null;
  forceQuarantine?: {
    errorCode: string;
    errorMessage: string;
    profileCode?: string | null;
  } | null;
  batchId?: string | null;
  batchIndex?: number | null;
  batchTotal?: number | null;
}

export interface SpoolEntryRecord {
  id: string;
  ts: string;
  sourceType: 'tcp' | 'import' | 'simulator';
  raw: string;
  meta?: SpoolImportMeta;
  scope?: string;
  invalidCaptureMetadata?: boolean;
}

export interface UncommittedSpoolEntry {
  pbxId: number;
  fileName: string;
  isActive: boolean;
  entryId: string;
  ts: string;
  sourceType: 'tcp' | 'import' | 'simulator';
  raw: string;
  meta?: SpoolImportMeta;
  scope?: string;
  invalidCaptureMetadata?: boolean;
}

export interface SpoolSegmentInfo {
  pbxId: number;
  fileName: string;
  fullPath: string;
  isActive: boolean;
  sizeBytes: number;
  mtimeMs: number;
}

export type ExpiredSpoolSegment = SpoolSegmentInfo;

export interface SpoolReplayResult {
  recovered: number;
  acknowledged?: number;
  quarantined?: number;
  failed: number;
  entries: Array<{
    pbxId: number;
    entryId: string;
    fileName: string;
    status: 'recovered' | 'acknowledged' | 'failed';
    parseStatus?: 'parsed' | 'quarantined';
    error?: string;
  }>;
}

const ACTIVE_SPOOL_RE = /^pbx_(\d+)\.spool$/;
const ROTATED_SPOOL_RE = /^pbx_(\d+)\.(\d{8}T\d{6})\.(\d+)\.spool$/;

function assertValidPbxId(pbxId: number): void {
  if (!Number.isInteger(pbxId) || pbxId <= 0) {
    throw new Error(`Invalid PBX controller ID for spool operation: ${String(pbxId)}`);
  }
}

const SPOOL_DATA_FILE_RE = /^pbx_\d+(?:\.\d{8}T\d{6}\.\d+)?\.(?:spool|acks)$/;

function resolveSpoolFile(fileName: string): string {
  fs.mkdirSync(SPOOL_DIR, { recursive: true, mode: 0o700 });
  const cleanName = path.basename(fileName);
  const fullPath = path.resolve(SPOOL_DIR, cleanName);
  if (!fullPath.startsWith(SPOOL_DIR + path.sep)) {
    throw new Error(`Invalid spool file path: ${fileName}`);
  }
  return fullPath;
}

/**
 * Tightens permissions on the SMDR spool directory (0o700) and any
 * pre-existing regular `pbx_*.spool` / `pbx_*.acks` files (0o600).
 * Skips symlinks and unrelated entries; non-fatal on read-only or restricted mounts.
 */
export function hardenSpoolPermissions(): { dirHardened: boolean; filesHardened: number; errors: number } {
  let dirHardened = false;
  let filesHardened = 0;
  let errors = 0;

  try {
    fs.mkdirSync(SPOOL_DIR, { recursive: true, mode: 0o700 });
    const dirStat = fs.lstatSync(SPOOL_DIR);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      return { dirHardened: false, filesHardened: 0, errors: 1 };
    }
    if ((dirStat.mode & 0o777) !== 0o700) {
      fs.chmodSync(SPOOL_DIR, 0o700);
      dirHardened = true;
    }
  } catch (err) {
    errors += 1;
    console.warn('[SMDR] Unable to tighten spool directory permissions:', err instanceof Error ? err.message : String(err));
    return { dirHardened, filesHardened, errors };
  }

  let entries: string[];
  try {
    entries = fs.readdirSync(SPOOL_DIR);
  } catch (err) {
    errors += 1;
    console.warn('[SMDR] Unable to read spool directory for permission hardening:', err instanceof Error ? err.message : String(err));
    return { dirHardened, filesHardened, errors };
  }

  for (const name of entries) {
    if (!SPOOL_DATA_FILE_RE.test(name)) continue;
    const fullPath = path.resolve(SPOOL_DIR, name);
    if (!fullPath.startsWith(SPOOL_DIR + path.sep)) continue;
    try {
      const stat = fs.lstatSync(fullPath);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if ((stat.mode & 0o777) !== 0o600) {
        fs.chmodSync(fullPath, 0o600);
        filesHardened += 1;
      }
    } catch (err) {
      errors += 1;
      console.warn(`[SMDR] Unable to tighten permissions on ${name}:`, err instanceof Error ? err.message : String(err));
    }
  }

  return { dirHardened, filesHardened, errors };
}

function activeSpoolFileName(pbxId: number): string {
  assertValidPbxId(pbxId);
  return `pbx_${pbxId}.spool`;
}

function ackFileName(pbxId: number): string {
  assertValidPbxId(pbxId);
  return `pbx_${pbxId}.acks`;
}

function resolveMaxSegmentBytes(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return Math.trunc(override);
  }
  const envVal = Number(process.env.SMDR_SPOOL_MAX_SEGMENT_BYTES);
  if (Number.isFinite(envVal) && envVal > 0) {
    return Math.trunc(envVal);
  }
  return DEFAULT_MAX_SPOOL_SEGMENT_BYTES;
}

function nextRotatedSegmentFileName(pbxId: number, now: Date): string {
  assertValidPbxId(pbxId);
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, '')
    .slice(0, 15); // YYYYMMDDTHHMMSS
  for (let seq = 1; seq < 100_000; seq++) {
    const candidate = `pbx_${pbxId}.${stamp}.${String(seq).padStart(3, '0')}.spool`;
    const candidatePath = resolveSpoolFile(candidate);
    if (!fs.existsSync(candidatePath)) {
      return candidate;
    }
  }
  return `pbx_${pbxId}.${stamp}.${Date.now()}.spool`;
}

function parseSpoolLine(rawLine: string, fallbackFileName: string, lineIndex: number, fallbackIso: string): SpoolEntryRecord | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      id?: unknown;
      ts?: unknown;
      sourceType?: unknown;
      raw?: unknown;
      scope?: unknown;
      meta?: unknown;
    };
    if (typeof parsed.raw !== 'string') return null;
    const id =
      typeof parsed.id === 'string' && parsed.id.trim().length > 0
        ? parsed.id.trim()
        : `legacy:${fallbackFileName}:${lineIndex}`;
    const ts = typeof parsed.ts === 'string' && parsed.ts.trim().length > 0 ? parsed.ts : fallbackIso;
    const sourceType: 'tcp' | 'import' | 'simulator' =
      parsed.sourceType === 'import' || parsed.sourceType === 'simulator' ? parsed.sourceType : 'tcp';
    // The fallback fields support reading legacy files, but must never
    // determine the identity, date or parser mode of an automatic posting.
    const invalidCaptureMetadata = typeof parsed.id !== 'string' || !parsed.id.trim() ||
      typeof parsed.ts !== 'string' || !Number.isFinite(Date.parse(parsed.ts)) ||
      sourceType !== parsed.sourceType;
    const meta =
      parsed.meta && typeof parsed.meta === 'object' && !Array.isArray(parsed.meta)
        ? (parsed.meta as SpoolImportMeta)
        : undefined;
    return {
      id, ts, sourceType, raw: parsed.raw,
      ...(meta ? { meta } : {}),
      ...(invalidCaptureMetadata ? { invalidCaptureMetadata } : {}),
      ...(typeof parsed.scope === 'string' ? { scope: parsed.scope } : {}),
    };
  } catch {
    return null;
  }
}

export function readCommittedSpoolIds(pbxId: number): Set<string> {
  const ackPath = resolveSpoolFile(ackFileName(pbxId));
  const ids = new Set<string>();
  const st = fs.lstatSync(ackPath, { throwIfNoEntry: false });
  if (!st?.isFile()) return ids;
  const raw = fs.readFileSync(ackPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) ids.add(trimmed);
  }
  return ids;
}

// A crash can leave the final JSON or acknowledgement line unterminated.
// Preserve those bytes for inspection and start the next entry on its own line.
function appendLines(file: string, lines: string): void {
  const fd = fs.openSync(file, 'a+', 0o600);
  try {
    const size = fs.fstatSync(fd).size;
    if (size > 0) {
      const tail = Buffer.alloc(1);
      fs.readSync(fd, tail, 0, 1, size - 1);
      if (tail[0] !== 10) lines = '\n' + lines;
    }
    fs.writeFileSync(fd, lines, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export function markSpoolEntriesCommitted(pbxId: number, entryIds: string[]): void {
  assertValidPbxId(pbxId);
  const cleanIds = Array.from(
    new Set(
      entryIds
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && !/[\r\n]/.test(id))
    )
  );
  if (cleanIds.length === 0) return;
  const ackPath = resolveSpoolFile(ackFileName(pbxId));
  const st = fs.lstatSync(ackPath, { throwIfNoEntry: false });
  if (st && !st.isFile()) {
    throw new Error('Refusing to append to non-regular spool acknowledgement file.');
  }
  appendLines(ackPath, cleanIds.join('\n') + '\n');
}

export function markSpoolEntryCommitted(pbxId: number, entryId: string): void {
  markSpoolEntriesCommitted(pbxId, [entryId]);
}

export function rotateSpoolSegment(pbxId: number, now: Date = new Date()): {
  fileName: string;
  fullPath: string;
  sizeBytes: number;
} | null {
  const activeName = activeSpoolFileName(pbxId);
  const activePath = resolveSpoolFile(activeName);
  const st = fs.lstatSync(activePath, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.size === 0) return null;

  const rotatedName = nextRotatedSegmentFileName(pbxId, now);
  const rotatedPath = resolveSpoolFile(rotatedName);
  fs.renameSync(activePath, rotatedPath);
  return {
    fileName: rotatedName,
    fullPath: rotatedPath,
    sizeBytes: st.size,
  };
}

export function appendToDiskSpool(
  pbxId: number,
  rawLine: string,
  options?: {
    sourceType?: 'tcp' | 'import' | 'simulator';
    ts?: string;
    maxSegmentBytes?: number;
    meta?: SpoolImportMeta;
  }
): string {
  assertValidPbxId(pbxId);
  const entryId = crypto.randomUUID();
  const ts = options?.ts ?? new Date().toISOString();
  const sourceType = options?.sourceType ?? 'tcp';
  const payload: Record<string, unknown> = { id: entryId, ts, sourceType, raw: rawLine, scope: spoolScope };
  if (options?.meta) {
    payload.meta = options.meta;
  }
  const serialized = JSON.stringify(payload) + '\n';
  const entryBytes = Buffer.byteLength(serialized, 'utf8');
  const maxBytes = resolveMaxSegmentBytes(options?.maxSegmentBytes);

  const activePath = resolveSpoolFile(activeSpoolFileName(pbxId));
  const st = fs.lstatSync(activePath, { throwIfNoEntry: false });
  if (st) {
    if (!st.isFile()) {
      throw new Error('Refusing to append to non-regular spool file.');
    }
    if (st.size > 0 && st.size + entryBytes > maxBytes) {
      const parsedMs = Date.parse(ts);
      rotateSpoolSegment(pbxId, new Date(Number.isFinite(parsedMs) ? parsedMs : Date.now()));
    }
  }

  appendLines(activePath, serialized);
  return entryId;
}

export function listSpoolSegments(filterPbxId?: number): SpoolSegmentInfo[] {
  if (filterPbxId !== undefined) assertValidPbxId(filterPbxId);
  if (!fs.existsSync(SPOOL_DIR)) return [];
  const items: SpoolSegmentInfo[] = [];

  for (const fileName of fs.readdirSync(SPOOL_DIR)) {
    let pbxId: number | null = null;
    let isActive = false;

    const activeMatch = ACTIVE_SPOOL_RE.exec(fileName);
    if (activeMatch) {
      pbxId = Number(activeMatch[1]);
      isActive = true;
    } else {
      const rotMatch = ROTATED_SPOOL_RE.exec(fileName);
      if (rotMatch) {
        pbxId = Number(rotMatch[1]);
      }
    }

    if (!pbxId) continue;
    if (filterPbxId !== undefined && pbxId !== filterPbxId) continue;

    const fullPath = resolveSpoolFile(fileName);
    const st = fs.lstatSync(fullPath, { throwIfNoEntry: false });
    if (!st || !st.isFile()) continue;

    items.push({
      pbxId,
      fileName,
      fullPath,
      isActive,
      sizeBytes: st.size,
      mtimeMs: st.mtimeMs,
    });
  }

  return items.sort((a, b) => {
    if (a.pbxId !== b.pbxId) return a.pbxId - b.pbxId;
    if (a.isActive !== b.isActive) return a.isActive ? 1 : -1;
    return a.fileName.localeCompare(b.fileName);
  });
}

export function getSpoolStorageStats(): { spoolFiles: number; spoolSizeBytes: number } {
  if (!fs.existsSync(SPOOL_DIR)) {
    return { spoolFiles: 0, spoolSizeBytes: 0 };
  }
  let spoolFiles = 0;
  let spoolSizeBytes = 0;
  for (const fileName of fs.readdirSync(SPOOL_DIR)) {
    const fullPath = path.resolve(SPOOL_DIR, fileName);
    if (!fullPath.startsWith(SPOOL_DIR + path.sep)) continue;
    const st = fs.lstatSync(fullPath, { throwIfNoEntry: false });
    if (!st || !st.isFile()) continue;
    if (fileName.endsWith('.spool')) {
      spoolFiles += 1;
      spoolSizeBytes += st.size;
    } else if (fileName.endsWith('.acks')) {
      spoolSizeBytes += st.size;
    }
  }
  return { spoolFiles, spoolSizeBytes };
}

export function* readSpoolSegment(seg: SpoolSegmentInfo): Generator<SpoolEntryRecord> {
  const fallbackIso = new Date(seg.mtimeMs).toISOString();
  const lines = fs.readFileSync(seg.fullPath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseSpoolLine(lines[i], seg.fileName, i + 1, fallbackIso);
    if (parsed) yield parsed;
  }
}

export function listUncommittedSpoolEntries(filterPbxId?: number): UncommittedSpoolEntry[] {
  const segments = listSpoolSegments(filterPbxId);
  const ackCache = new Map<number, Set<string>>();
  const uncommitted: UncommittedSpoolEntry[] = [];

  for (const seg of segments) {
    let committed = ackCache.get(seg.pbxId);
    if (!committed) {
      committed = readCommittedSpoolIds(seg.pbxId);
      ackCache.set(seg.pbxId, committed);
    }

    for (const parsed of readSpoolSegment(seg)) {
      if (!committed.has(parsed.id)) {
        uncommitted.push({
          pbxId: seg.pbxId,
          fileName: seg.fileName,
          isActive: seg.isActive,
          entryId: parsed.id,
          scope: parsed.scope,
          invalidCaptureMetadata: parsed.invalidCaptureMetadata,
          ts: parsed.ts,
          sourceType: parsed.sourceType,
          raw: parsed.raw,
          ...(parsed.meta ? { meta: parsed.meta } : {}),
        });
      }
    }
  }

  return uncommitted;
}

function inspectSegmentForExpiry(
  seg: SpoolSegmentInfo,
  committed: Set<string>,
  cutoffMs: number
): boolean {
  const fallbackIso = new Date(seg.mtimeMs).toISOString();
  const content = fs.readFileSync(seg.fullPath, 'utf8');
  const lines = content.split(/\r?\n/);

  let validEntries = 0;
  let maxEntryTsMs = -Infinity;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const parsed = parseSpoolLine(trimmed, seg.fileName, i + 1, fallbackIso);
    if (!parsed || !committed.has(parsed.id)) {
      return false;
    }
    validEntries++;
    const tsMs = Date.parse(parsed.ts);
    const effectiveMs = Number.isFinite(tsMs) ? tsMs : seg.mtimeMs;
    if (effectiveMs > maxEntryTsMs) {
      maxEntryTsMs = effectiveMs;
    }
  }

  if (validEntries === 0) {
    // Only delete an empty rotated segment if older than cutoff; leave empty active file intact
    return !seg.isActive && seg.mtimeMs < cutoffMs;
  }

  return maxEntryTsMs < cutoffMs;
}

export function listExpiredCommittedSpoolSegments(
  spoolRetentionDays: number,
  now = Date.now()
): { segments: ExpiredSpoolSegment[]; totalBytes: number } {
  if (!Number.isFinite(spoolRetentionDays) || spoolRetentionDays <= 0) {
    return { segments: [], totalBytes: 0 };
  }

  const cutoffMs = now - spoolRetentionDays * 86_400_000;
  const allSegments = listSpoolSegments();
  const ackCache = new Map<number, Set<string>>();
  const expired: ExpiredSpoolSegment[] = [];
  let totalBytes = 0;

  for (const seg of allSegments) {
    let committed = ackCache.get(seg.pbxId);
    if (!committed) {
      committed = readCommittedSpoolIds(seg.pbxId);
      ackCache.set(seg.pbxId, committed);
    }

    if (inspectSegmentForExpiry(seg, committed, cutoffMs)) {
      expired.push(seg);
      totalBytes += seg.sizeBytes;
    }
  }

  return { segments: expired, totalBytes };
}

function compactSpoolAckFile(pbxId: number): void {
  const ackPath = resolveSpoolFile(ackFileName(pbxId));
  const st = fs.lstatSync(ackPath, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isFile()) {
    throw new Error('Refusing to compact non-regular spool acknowledgement file.');
  }

  const committed = readCommittedSpoolIds(pbxId);
  if (committed.size === 0) {
    fs.rmSync(ackPath, { force: true });
    return;
  }

  const remainingSegments = listSpoolSegments(pbxId);
  if (remainingSegments.length === 0) {
    fs.rmSync(ackPath, { force: true });
    return;
  }

  const liveCommitted = new Set<string>();
  for (const seg of remainingSegments) {
    const fallbackIso = new Date(seg.mtimeMs).toISOString();
    const lines = fs.readFileSync(seg.fullPath, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const parsed = parseSpoolLine(lines[i], seg.fileName, i + 1, fallbackIso);
      if (parsed && committed.has(parsed.id)) {
        liveCommitted.add(parsed.id);
      }
    }
  }

  if (liveCommitted.size === 0) {
    fs.rmSync(ackPath, { force: true });
    return;
  }

  const tmpPath = `${ackPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, Array.from(liveCommitted).join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, ackPath);
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }
}

export function pruneExpiredCommittedSpoolSegments(
  spoolRetentionDays: number,
  now = Date.now(),
  reviewed?: ExpiredSpoolSegment[],
  onRemoved?: (size: number) => void
): { prunedSegments: number; prunedBytes: number; files: string[] } {
  if (!Number.isFinite(spoolRetentionDays) || spoolRetentionDays <= 0) {
    return { prunedSegments: 0, prunedBytes: 0, files: [] };
  }

  const cutoffMs = now - spoolRetentionDays * 86_400_000;
  const allSegments = listSpoolSegments();
  const selected = reviewed && new Map(reviewed.map(seg => [seg.fileName, seg]));
  const touchedPbxIds = new Set<number>();
  const ackCache = new Map<number, Set<string>>();
  const removedFiles: string[] = [];
  let prunedSegments = 0;
  let prunedBytes = 0;

  for (const seg of allSegments) {
    if (selected) {
      const original = selected.get(seg.fileName);
      if (!original || original.sizeBytes !== seg.sizeBytes || original.mtimeMs !== seg.mtimeMs) continue;
    }
    let committed = ackCache.get(seg.pbxId);
    if (!committed) {
      committed = readCommittedSpoolIds(seg.pbxId);
      ackCache.set(seg.pbxId, committed);
    }

    if (!inspectSegmentForExpiry(seg, committed, cutoffMs)) {
      continue;
    }

    if (seg.isActive) {
      // Rotate active spool before verifying & pruning so concurrent writes are never lost
      const rotated = rotateSpoolSegment(seg.pbxId, new Date(now));
      if (!rotated) continue;
      const recheckSeg: SpoolSegmentInfo = {
        pbxId: seg.pbxId,
        fileName: rotated.fileName,
        fullPath: rotated.fullPath,
        isActive: false,
        sizeBytes: rotated.sizeBytes,
        mtimeMs: seg.mtimeMs,
      };
      if (!inspectSegmentForExpiry(recheckSeg, readCommittedSpoolIds(seg.pbxId), cutoffMs)) {
        continue;
      }
      fs.rmSync(rotated.fullPath, { force: true });
      prunedSegments += 1;
      prunedBytes += rotated.sizeBytes;
      onRemoved?.(rotated.sizeBytes);
      removedFiles.push(rotated.fileName);
      touchedPbxIds.add(seg.pbxId);
    } else {
      const resolved = resolveSpoolFile(seg.fileName);
      if (fs.existsSync(resolved)) {
        fs.rmSync(resolved, { force: true });
        prunedSegments += 1;
        prunedBytes += seg.sizeBytes;
        onRemoved?.(seg.sizeBytes);
        removedFiles.push(seg.fileName);
        touchedPbxIds.add(seg.pbxId);
      }
    }
  }

  for (const pbxId of touchedPbxIds) {
    compactSpoolAckFile(pbxId);
  }

  return { prunedSegments, prunedBytes, files: removedFiles };
}
