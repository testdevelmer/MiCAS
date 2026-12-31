import { AUTO_DETECT_PROFILE_CODE, SMDR_PROFILES, type SmdrProfileDefinition } from './profiles.ts';

export interface ParsedFieldDetail {
  name: string;
  label: string;
  start: number;
  end: number;
  rawSlice: string;
  value: string;
  type: string;
}

export interface SmdrParseOptions {
  mode?: 'live' | 'historical';
  importYear?: number | null;
  startDate?: string | null;
  endDate?: string | null;
}

export interface ParsedSmdrResult {
  ok: boolean;
  recordType: 'call' | 'time_change' | 'clock_malfunction' | 'unknown';
  profileCode: string | null;
  startedAtIso?: string;
  yearInferred?: boolean;
  durationSec?: number;
  timeToAnswerSec?: number | null;
  longCallFlag?: boolean;
  callingParty?: string;
  calledParty?: string;
  dialedDigits?: string | null;
  trunkNumber?: string | null;
  completionStatus?: string;
  transferFlag?: string | null;
  thirdParty?: string | null;
  accountCode?: string | null;
  systemId?: string | null;
  ani?: string | null;
  dnis?: string | null;
  callIdentifier?: string | null;
  callSequenceId?: string | null;
  associatedCallId?: string | null;
  networkOli?: string | null;
  callingLocation?: string | null;
  calledLocation?: string | null;
  fields?: ParsedFieldDetail[];
  diagnostics: string[];
  errorCode?: string;
  errorMessage?: string;
}

export function cleanTelnetAndLineEndings(rawChunk: string, preserveNewlines = false): string {
  // Strip RFC 854 Telnet IAC sequences, NUL bytes, and CR (plus LF unless preserving line boundaries)
  // without trimming fixed-width SMDR spaces.
  let cleaned = '';
  for (let i = 0; i < rawChunk.length; i++) {
    const code = rawChunk.charCodeAt(i);
    if (code === 0xff) {
      if (i + 1 >= rawChunk.length) break; // drop trailing lone IAC
      const cmd = rawChunk.charCodeAt(i + 1);
      if (cmd === 0xff) {
        // Escaped literal 0xFF byte (2 bytes total)
        cleaned += '\xff';
        i += 1;
        continue;
      }
      if (cmd === 0xfa) {
        // Subnegotiation: IAC SB ... IAC SE (0xFF 0xF0), bounded to end of chunk
        i += 2;
        while (i < rawChunk.length) {
          if (rawChunk.charCodeAt(i) === 0xff && i + 1 < rawChunk.length) {
            const subNext = rawChunk.charCodeAt(i + 1);
            if (subNext === 0xf0) {
              i += 1;
              break;
            }
            if (subNext === 0xff) {
              i += 1;
            }
          }
          i += 1;
        }
        continue;
      }
      if (cmd >= 0xfb && cmd <= 0xfe) {
        // 3-byte option negotiation: WILL / WONT / DO / DONT + option byte
        i += 2;
        continue;
      }
      // All other 2-byte Telnet commands (NOP, DM, BRK, GA, etc.)
      i += 1;
      continue;
    }
    if (code === 0x00 || code === 0x0d || (!preserveNewlines && code === 0x0a)) continue;
    cleaned += rawChunk[i];
  }
  return cleaned;
}

function parseDurationToSeconds(rawDuration: string): number | null {
  const trimmed = rawDuration.trim();
  if (!trimmed) return 0;
  // Format HHHH:MM:SS or HH:MM:SS or MM:SS
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})$/.exec(trimmed);
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if ((match[1] && minutes > 59) || seconds > 59) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function buildValidUtcDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): Date | null {
  const dt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() + 1 !== month || dt.getUTCDate() !== day) {
    return null;
  }
  return dt;
}

type DateParseOutcome =
  | { ok: true; iso: string; yearInferred: boolean; warnings: string[] }
  | { ok: false; errorCode: string; errorMessage: string };

const FUTURE_SKEW_TOLERANCE_MS = 36 * 3600 * 1000;

function parseDateAndTime(
  dateStr: string,
  timeStr: string,
  referenceDate: Date,
  options?: SmdrParseOptions
): DateParseOutcome {
  const dTrim = dateStr.trim();
  const tTrim = timeStr.trim();
  const dMatch = /^(\d{2})\/(\d{2})$/.exec(dTrim);
  if (!dMatch) {
    return {
      ok: false,
      errorCode: 'INVALID_TIMESTAMP',
      errorMessage: `Invalid SMDR date '${dateStr}' or start time '${timeStr}' at fixed offsets.`,
    };
  }
  const month = Number(dMatch[1]);
  const day = Number(dMatch[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return {
      ok: false,
      errorCode: 'INVALID_TIMESTAMP',
      errorMessage: `Invalid SMDR date '${dateStr}' or start time '${timeStr}' at fixed offsets.`,
    };
  }

  let hour = 0;
  let minute = 0;
  let second = 0;
  const tMatch24 = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(tTrim);
  const tMatch12 = /^(\d{2}):(\d{2})(?::(\d{2}))?([APap])$/.exec(tTrim);
  if (tMatch24) {
    hour = Number(tMatch24[1]);
    minute = Number(tMatch24[2]);
    second = tMatch24[3] ? Number(tMatch24[3]) : 0;
  } else if (tMatch12) {
    hour = Number(tMatch12[1]);
    if (hour < 1 || hour > 12) {
      return {
        ok: false,
        errorCode: 'INVALID_TIMESTAMP',
        errorMessage: `Invalid SMDR date '${dateStr}' or start time '${timeStr}' at fixed offsets.`,
      };
    }
    minute = Number(tMatch12[2]);
    second = tMatch12[3] ? Number(tMatch12[3]) : 0;
    const meridiem = tMatch12[4].toUpperCase();
    if (meridiem === 'P' && hour < 12) hour += 12;
    if (meridiem === 'A' && hour === 12) hour = 0;
  } else {
    return {
      ok: false,
      errorCode: 'INVALID_TIMESTAMP',
      errorMessage: `Invalid SMDR date '${dateStr}' or start time '${timeStr}' at fixed offsets.`,
    };
  }

  if (hour > 23 || minute > 59 || second > 59) {
    return {
      ok: false,
      errorCode: 'INVALID_TIMESTAMP',
      errorMessage: `Invalid SMDR date '${dateStr}' or start time '${timeStr}' at fixed offsets.`,
    };
  }

  const hasExplicitRange = Boolean(options?.startDate && options?.endDate);
  const hasExplicitYear = typeof options?.importYear === 'number' && Number.isInteger(options.importYear);
  const mode = options?.mode ?? (hasExplicitRange || hasExplicitYear ? 'historical' : 'live');
  const warnings: string[] = [];

  if (mode === 'live') {
    // Live TCP Dec/Jan rollover handling
    const refYear = referenceDate.getUTCFullYear();
    const refMonth = referenceDate.getUTCMonth() + 1;
    let inferredYear = refYear;
    if (refMonth === 1 && month === 12) {
      inferredYear = refYear - 1;
      warnings.push('Year rollover applied (December SMDR record received in January).');
    } else if (refMonth === 12 && month === 1) {
      inferredYear = refYear + 1;
      warnings.push('Year rollover applied (January SMDR record received in December).');
    }

    const dt = buildValidUtcDate(inferredYear, month, day, hour, minute, second);
    if (!dt) {
      return {
        ok: false,
        errorCode: 'INVALID_TIMESTAMP',
        errorMessage: `Invalid SMDR date '${dateStr}' or start time '${timeStr}' at fixed offsets.`,
      };
    }
    return { ok: true, iso: dt.toISOString(), yearInferred: true, warnings };
  }

  // Historical import/reprocess mode: never blindly roll forward into next year
  const futureCutoffMs = referenceDate.getTime() + FUTURE_SKEW_TOLERANCE_MS;

  if (hasExplicitRange) {
    const startDate = options!.startDate!;
    const endDate = options!.endDate!;
    const startYear = Number(startDate.slice(0, 4));
    const endYear = Number(endDate.slice(0, 4));
    const matchedDates: Array<{ year: number; dt: Date }> = [];

    for (let y = startYear; y <= endYear; y++) {
      const dt = buildValidUtcDate(y, month, day, hour, minute, second);
      if (!dt) continue;
      const isoDay = `${y}-${pad2(month)}-${pad2(day)}`;
      if (isoDay >= startDate && isoDay <= endDate) {
        matchedDates.push({ year: y, dt });
      }
    }

    if (matchedDates.length === 0) {
      return {
        ok: false,
        errorCode: 'DATE_OUTSIDE_IMPORT_RANGE',
        errorMessage: `Historical SMDR date '${dTrim}' falls outside the selected range ${startDate} to ${endDate}.`,
      };
    }
    if (matchedDates.length > 1) {
      return {
        ok: false,
        errorCode: 'AMBIGUOUS_HISTORICAL_YEAR',
        errorMessage: `Historical SMDR date '${dTrim}' matches multiple years (${matchedDates.map((m) => m.year).join(', ')}) within ${startDate} to ${endDate}; specify a narrower range or explicit year.`,
      };
    }

    const chosen = matchedDates[0];
    if (chosen.dt.getTime() > futureCutoffMs) {
      return {
        ok: false,
        errorCode: 'FUTURE_RECORD_DATE',
        errorMessage: `Resolved historical timestamp ${chosen.dt.toISOString()} is in the future relative to receipt time (${referenceDate.toISOString()}); held for review.`,
      };
    }
    warnings.push(`Resolved historical year ${chosen.year} from import range ${startDate}..${endDate}.`);
    return { ok: true, iso: chosen.dt.toISOString(), yearInferred: false, warnings };
  }

  if (hasExplicitYear) {
    const explicitYear = options!.importYear!;
    const dt = buildValidUtcDate(explicitYear, month, day, hour, minute, second);
    if (!dt) {
      return {
        ok: false,
        errorCode: 'INVALID_TIMESTAMP',
        errorMessage: `Invalid SMDR date '${dateStr}' for historical year ${explicitYear}.`,
      };
    }
    if (dt.getTime() > futureCutoffMs) {
      return {
        ok: false,
        errorCode: 'FUTURE_RECORD_DATE',
        errorMessage: `Resolved historical timestamp ${dt.toISOString()} is in the future relative to receipt time (${referenceDate.toISOString()}); held for review.`,
      };
    }
    warnings.push(`Applied explicit historical import year ${explicitYear}.`);
    return { ok: true, iso: dt.toISOString(), yearInferred: false, warnings };
  }

  // Unscoped historical import: hold Dec/Jan boundary records or future dates for review
  const refYear = referenceDate.getUTCFullYear();
  const refMonth = referenceDate.getUTCMonth() + 1;
  if ((refMonth === 12 && month === 1) || (refMonth === 1 && month === 12)) {
    return {
      ok: false,
      errorCode: 'AMBIGUOUS_HISTORICAL_YEAR',
      errorMessage: `Historical SMDR date '${dTrim}' crosses a Dec/Jan year boundary when received in ${refYear}-${pad2(refMonth)}; specify an explicit import year or date range.`,
    };
  }

  const dt = buildValidUtcDate(refYear, month, day, hour, minute, second);
  if (!dt) {
    return {
      ok: false,
      errorCode: 'INVALID_TIMESTAMP',
      errorMessage: `Invalid SMDR date '${dateStr}' or start time '${timeStr}' at fixed offsets.`,
    };
  }
  if (dt.getTime() > futureCutoffMs) {
    return {
      ok: false,
      errorCode: 'FUTURE_RECORD_DATE',
      errorMessage: `Historical SMDR date '${dTrim}' resolves to future timestamp ${dt.toISOString()} relative to ${referenceDate.toISOString()}; specify an explicit historical year or date range.`,
    };
  }

  return { ok: true, iso: dt.toISOString(), yearInferred: true, warnings };
}

const MIN_TRIMMED_LENGTH: Record<string, number> = {
  standard_90: 65,
  mivb_standard_90: 65,
  extended_101: 74,
  standard_112: 91,
  extended_120: 102,
  standard_131: 113,
  extended_139: 121,
  level1_169: 102,
  level2_207: 170,
  mivb_level2_207: 108,
};

function isValidTimeSlice(timeStr: string, requireSeconds: boolean): boolean {
  const tTrim = timeStr.trim();
  if (requireSeconds) {
    const m24 = /^(\d{2}):(\d{2}):(\d{2})$/.exec(tTrim);
    if (m24) return Number(m24[1]) <= 23 && Number(m24[2]) <= 59 && Number(m24[3]) <= 59;
    const m12 = /^(\d{2}):(\d{2}):(\d{2})([APap])$/.exec(tTrim);
    if (m12) {
      const h = Number(m12[1]);
      return h >= 1 && h <= 12 && Number(m12[2]) <= 59 && Number(m12[3]) <= 59;
    }
    return false;
  }
  const m24 = /^(\d{2}):(\d{2})$/.exec(tTrim);
  if (m24) return Number(m24[1]) <= 23 && Number(m24[2]) <= 59;
  const m12 = /^(\d{2}):(\d{2})([APap])$/.exec(tTrim);
  if (m12) {
    const h = Number(m12[1]);
    return h >= 1 && h <= 12 && Number(m12[2]) <= 59;
  }
  return false;
}

function evaluateProfileFitness(
  rawLine: string,
  profile: SmdrProfileDefinition
): { valid: boolean; exactLength: boolean; trimmedMatch: boolean; score: number } {
  const rawLen = rawLine.length;
  const trimmedEndLen = rawLine.replace(/ +$/, '').length;
  const exactLength = rawLen === profile.recordLength;

  if (trimmedEndLen > profile.recordLength) {
    return { valid: false, exactLength, trimmedMatch: false, score: -1 };
  }

  const minLen = MIN_TRIMMED_LENGTH[profile.code] ?? profile.recordLength;
  const trimmedMatch = !exactLength && trimmedEndLen >= minLen;
  if (!exactLength && !trimmedMatch) {
    return { valid: false, exactLength: false, trimmedMatch: false, score: -1 };
  }

  const flag = rawLine[0] ?? ' ';
  if (![' ', '%', '+', '-', '*'].includes(flag)) {
    return { valid: false, exactLength, trimmedMatch, score: -1 };
  }

  // Verify single-space fixed-width separators between adjacent core fields
  for (let i = 0; i < profile.fields.length - 1; i++) {
    const curr = profile.fields[i];
    const next = profile.fields[i + 1];
    if (next.start === curr.end + 1 && curr.end < rawLen && curr.end < 75) {
      if (rawLine[curr.end] !== ' ') {
        return { valid: false, exactLength, trimmedMatch, score: -1 };
      }
    }
  }

  const byName = new Map<string, string>();
  for (const spec of profile.fields) {
    byName.set(spec.name, rawLine.slice(spec.start, spec.end).trim());
  }

  const dMatch = /^(\d{2})\/(\d{2})$/.exec(byName.get('date') ?? '');
  if (!dMatch) return { valid: false, exactLength, trimmedMatch, score: -1 };
  const month = Number(dMatch[1]);
  const day = Number(dMatch[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return { valid: false, exactLength, trimmedMatch, score: -1 };
  }
  const dateProbe = new Date(Date.UTC(2024, month - 1, day));
  if (dateProbe.getUTCMonth() + 1 !== month || dateProbe.getUTCDate() !== day) {
    return { valid: false, exactLength, trimmedMatch, score: -1 };
  }

  const startTimeSpec = profile.fields.find((f) => f.name === 'start_time');
  const requireSeconds = (startTimeSpec ? startTimeSpec.end - startTimeSpec.start : 5) >= 8;
  if (!isValidTimeSlice(byName.get('start_time') ?? '', requireSeconds)) {
    return { valid: false, exactLength, trimmedMatch, score: -1 };
  }

  const rawDuration = byName.get('duration') ?? '';
  if ((profile.code === 'mivb_standard_90' && !/^\d{2}:\d{2}:\d{2}$/.test(rawDuration)) ||
      (rawDuration && (!rawDuration.includes(':') || parseDurationToSeconds(rawDuration) === null))) {
    return { valid: false, exactLength, trimmedMatch, score: -1 };
  }

  const tta = byName.get('time_to_answer') ?? '';
  if (tta && !/^(\d+|\*+)$/.test(tta)) {
    return { valid: false, exactLength, trimmedMatch, score: -1 };
  }

  const calling = byName.get('calling_party') ?? '';
  const called = byName.get('called_party') ?? '';
  if (!calling && !called) {
    return { valid: false, exactLength, trimmedMatch, score: -1 };
  }

  const comp = byName.get('completion_status') ?? '';
  if (comp.length > 1) {
    return { valid: false, exactLength, trimmedMatch, score: -1 };
  }

  // Prefer exact length match, then tightest fitting profile for trimmed lines
  const score = (exactLength ? 1000 : 500) - (profile.recordLength - trimmedEndLen);
  return { valid: true, exactLength, trimmedMatch, score };
}

export function selectParserProfile(
  rawLine: string,
  configuredProfileCode?: string | null
): { profile: SmdrProfileDefinition | null; reason: string } {
  const len = rawLine.length;
  const isAuto = !configuredProfileCode || configuredProfileCode === AUTO_DETECT_PROFILE_CODE;
  const allProfiles = Object.values(SMDR_PROFILES);

  // 1. Check explicit configured profile first when not in Auto-Detect mode
  if (!isAuto && Object.prototype.hasOwnProperty.call(SMDR_PROFILES, configuredProfileCode)) {
    const cfg = SMDR_PROFILES[configuredProfileCode];
    const fit = evaluateProfileFitness(rawLine, cfg);
    if (cfg.recordLength === len && fit.valid) {
      return { profile: cfg, reason: `Matched configured profile ${cfg.code} (${len} chars)` };
    }
    if (fit.trimmedMatch && fit.valid) {
      return {
        profile: cfg,
        reason: `Matched configured profile ${cfg.code} (${len} chars; trimmed from ${cfg.recordLength})`,
      };
    }
  }

  // 2. Evaluate structural and length fitness across supported fixed-width layouts
  const candidates = allProfiles
    .map((profile) => ({ profile, fit: evaluateProfileFitness(rawLine, profile) }))
    .filter((item) => item.fit.valid)
    .sort((a, b) => b.fit.score - a.fit.score);

  if (candidates.length > 0) {
    const best = candidates[0];
    const modeLabel = best.fit.exactLength
      ? `${best.profile.code} (${len} chars)`
      : `${best.profile.code} (${len} chars; normalized to ${best.profile.recordLength}-char layout)`;
    return {
      profile: best.profile,
      reason: isAuto
        ? `Auto-detected ${modeLabel}`
        : `Auto-detected ${modeLabel}; differs from controller default (${configuredProfileCode})`,
    };
  }

  // 3. Preserve exact-length fallback so records with bad date/duration surface specific field errors
  const nativeStandard = SMDR_PROFILES.mivb_standard_90;
  const looksLikeNativeStandard = len === nativeStandard.recordLength && rawLine[13] === ' ' &&
    (configuredProfileCode === nativeStandard.code || /^[0-9]{2}:/.test(rawLine.slice(14, 17)) ||
      /[Pp]/.test(rawLine[12] ?? ''));
  const nativeLevel2 = SMDR_PROFILES.mivb_level2_207;
  const looksLikeNativeLevel2 =
    (len === nativeLevel2.recordLength ||
      (len >= MIN_TRIMMED_LENGTH.mivb_level2_207 &&
        len < nativeLevel2.recordLength &&
        rawLine[6] === ' ' &&
        rawLine[27] === ' ' &&
        /^\d{2}\/\d{2}$/.test(rawLine.slice(1, 6)) &&
        /^\d{2}:\d{2}:\d{2}/.test(rawLine.slice(7, 15)))) &&
    rawLine[16] === ' ' &&
    (configuredProfileCode === nativeLevel2.code || /^\d{4}:/.test(rawLine.slice(17, 22)) ||
      rawLine[27] === ' ');
  const exactFallback = looksLikeNativeStandard
    ? nativeStandard
    : looksLikeNativeLevel2
      ? nativeLevel2
      : allProfiles.find((p) => p.recordLength === len);
  if (exactFallback) {
    const trimmedSuffix = len < exactFallback.recordLength ? `; trimmed from ${exactFallback.recordLength}` : '';
    return {
      profile: exactFallback,
      reason: isAuto
        ? `Detected ${exactFallback.code} by record layout (${len} chars${trimmedSuffix})`
        : exactFallback.code === configuredProfileCode
          ? `Matched configured profile ${exactFallback.code} (${len} chars${trimmedSuffix})`
          : `Auto-selected ${exactFallback.code} (${len} chars${trimmedSuffix}); differs from controller default (${configuredProfileCode})`,
    };
  }

  return {
    profile: null,
    reason: `Unsupported fixed-width length ${len}; expected MiVB formats (90, 101, 112, 120, 131, 139, 169, or 207 chars)`,
  };
}

// Copying native MiVB records from a console can remove the blank flag at
// column zero. Require the native header and validate the shifted layout.
function missingNativeFlag(line: string): boolean {
  return /^\d{2}\/\d{2} \d{2}:\d{2}:\d{2}[ APap] \d{4}:\d{2}:\d{2} /.test(line)
    && evaluateProfileFitness(' ' + line, SMDR_PROFILES.mivb_level2_207).valid;
}

export function isSmdrCallRecordHeader(cleanedLine: string): boolean {
  if (missingNativeFlag(cleanedLine)) return true;
  return /^[ %+\-*]\d{2}\/\d{2}\s+\d{2}:\d{2}/.test(cleanedLine);
}

export function isSmdrSpecialRecordLine(cleanedLine: string): boolean {
  return (
    (cleanedLine.startsWith('*') && /TIME\s*CHANGE/i.test(cleanedLine)) ||
    cleanedLine.startsWith('?') ||
    /CLOCK\s*MALFUNCTION/i.test(cleanedLine)
  );
}

const TERMINAL_WRAP_WIDTHS = new Set([72, 80, 100, 120, 132]);

export function validateWrappedSmdrGroup(
  lines: string[],
  hadBlankLineInside: boolean,
  configuredProfileCode?: string | null,
  receivedAt: Date = new Date(),
  parseOptions?: SmdrParseOptions
):
  | { ok: true; reconstructedLine: string; parsed: ParsedSmdrResult }
  | { ok: false; reconstructedLine: string; errorCode: string; errorMessage: string; profileCode: string | null } {
  const joinedLines = lines.join('\n');
  if (lines.length < 2 || hadBlankLineInside) {
    return {
      ok: false,
      reconstructedLine: joinedLines,
      errorCode: 'AMBIGUOUS_LINE_BREAK',
      errorMessage: 'Multi-line SMDR record contains embedded or blank line breaks; held in quarantine for review.',
      profileCode: null,
    };
  }

  const wrapWidth = lines[0].length;
  if (!TERMINAL_WRAP_WIDTHS.has(wrapWidth)) {
    return {
      ok: false,
      reconstructedLine: joinedLines,
      errorCode: 'AMBIGUOUS_LINE_BREAK',
      errorMessage: `Multi-line SMDR break at column ${wrapWidth} is not a uniform terminal wrap width; held in quarantine for review.`,
      profileCode: null,
    };
  }

  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i].length !== wrapWidth) {
      return {
        ok: false,
        reconstructedLine: joinedLines,
        errorCode: 'AMBIGUOUS_LINE_BREAK',
        errorMessage: 'Multi-line SMDR chunks have inconsistent line widths; held in quarantine for review.',
        profileCode: null,
      };
    }
  }

  const lastChunk = lines[lines.length - 1];
  if (lastChunk.length === 0 || lastChunk.length > wrapWidth) {
    return {
      ok: false,
      reconstructedLine: joinedLines,
      errorCode: 'AMBIGUOUS_LINE_BREAK',
      errorMessage: 'Multi-line SMDR final segment has inconsistent length; held in quarantine for review.',
      profileCode: null,
    };
  }

  const reconstructedLine = lines.join('');
  const { profile } = selectParserProfile(reconstructedLine, configuredProfileCode);
  if (!profile) {
    return {
      ok: false,
      reconstructedLine: joinedLines,
      errorCode: 'AMBIGUOUS_LINE_BREAK',
      errorMessage: `Wrapped SMDR group (joined ${reconstructedLine.length} chars) does not match a valid MiVB fixed-width profile.`,
      profileCode: null,
    };
  }

  const fitness = evaluateProfileFitness(reconstructedLine, profile);
  const validBoundary =
    fitness.valid &&
    (reconstructedLine.length === profile.recordLength ||
      (reconstructedLine.length > wrapWidth && reconstructedLine.length >= (MIN_TRIMMED_LENGTH[profile.code] ?? profile.recordLength)));

  if (!validBoundary) {
    return {
      ok: false,
      reconstructedLine: joinedLines,
      errorCode: 'AMBIGUOUS_LINE_BREAK',
      errorMessage: `Wrapped SMDR group failed fixed-width field boundary validation for ${profile.code}.`,
      profileCode: profile.code,
    };
  }

  const parsed = parseSmdrRecord(reconstructedLine, configuredProfileCode, receivedAt, parseOptions);
  if (!parsed.ok) {
    // Preserve full reconstructed line when structural layout is valid and failure is historical year/date or field value review
    if (
      parsed.errorCode === 'AMBIGUOUS_HISTORICAL_YEAR' ||
      parsed.errorCode === 'FUTURE_RECORD_DATE' ||
      parsed.errorCode === 'DATE_OUTSIDE_IMPORT_RANGE'
    ) {
      return { ok: true, reconstructedLine, parsed };
    }
    return {
      ok: false,
      reconstructedLine: joinedLines,
      errorCode: parsed.errorCode ?? 'AMBIGUOUS_LINE_BREAK',
      errorMessage: parsed.errorMessage ?? 'Wrapped SMDR group failed field validation.',
      profileCode: parsed.profileCode ?? profile.code,
    };
  }

  return { ok: true, reconstructedLine, parsed };
}

export function parseSmdrRecord(
  rawLineInput: string,
  configuredProfileCode?: string | null,
  receivedAt: Date = new Date(),
  options?: SmdrParseOptions
): ParsedSmdrResult {
  let rawLine = cleanTelnetAndLineEndings(rawLineInput);
  const diagnostics: string[] = [];
  const restoredFlag = missingNativeFlag(rawLine);
  if (restoredFlag) {
    rawLine = ' ' + rawLine;
    diagnostics.push('Restored the missing blank MiVB flag column for field extraction.');
  }

  if (!rawLine || rawLine.length === 0) {
    return {
      ok: false,
      recordType: 'unknown',
      profileCode: null,
      diagnostics,
      errorCode: 'EMPTY_RECORD',
      errorMessage: 'Empty SMDR line received.',
    };
  }

  // Special records: Time Change & Clock Malfunction
  if (rawLine.startsWith('*') && /TIME\s*CHANGE/i.test(rawLine)) {
    return {
      ok: true,
      recordType: 'time_change',
      profileCode: configuredProfileCode ?? 'special',
      startedAtIso: receivedAt.toISOString(),
      callingParty: 'SYSTEM',
      calledParty: 'TIME_CHANGE',
      completionStatus: 'S',
      diagnostics: ['MiVB controller time-change notification recorded.'],
    };
  }

  if (rawLine.startsWith('?') || /CLOCK\s*MALFUNCTION/i.test(rawLine)) {
    return {
      ok: true,
      recordType: 'clock_malfunction',
      profileCode: configuredProfileCode ?? 'special',
      startedAtIso: receivedAt.toISOString(),
      callingParty: 'SYSTEM',
      calledParty: 'CLOCK_ERR',
      completionStatus: 'E',
      diagnostics: ['MiVB controller clock-malfunction special record flagged.'],
    };
  }

  const { profile, reason } = selectParserProfile(rawLine, configuredProfileCode);
  diagnostics.push(reason);

  if (!profile) {
    return {
      ok: false,
      recordType: 'unknown',
      profileCode: null,
      diagnostics,
      errorCode: 'UNKNOWN_FORMAT_LENGTH',
      errorMessage: reason,
    };
  }

  // Fixed-width slice extraction — NEVER split by whitespace!
  const fieldMap: Record<string, string> = {};
  const fields: ParsedFieldDetail[] = [];

  for (const spec of profile.fields) {
    const rawSlice = rawLine.slice(spec.start, spec.end);
    const trimmed = rawSlice.trim();
    fieldMap[spec.name] = trimmed;
    // Keep inspector offsets relative to the original captured text.
    if (restoredFlag && spec.start === 0) continue;
    fields.push({
      name: spec.name,
      label: spec.label,
      start: spec.start - Number(restoredFlag),
      end: spec.end - Number(restoredFlag),
      rawSlice,
      value: trimmed,
      type: spec.type,
    });
  }

  const dtParsed = parseDateAndTime(fieldMap.date ?? '', fieldMap.start_time ?? '', receivedAt, options);
  if (!dtParsed.ok) {
    return {
      ok: false,
      recordType: 'unknown',
      profileCode: profile.code,
      fields,
      diagnostics,
      errorCode: dtParsed.errorCode,
      errorMessage: dtParsed.errorMessage,
    };
  }
  diagnostics.push(...dtParsed.warnings);

  const durationSec = parseDurationToSeconds(fieldMap.duration ?? '');
  if (durationSec === null || (profile.code === 'mivb_standard_90' && !/^\d{2}:\d{2}:\d{2}$/.test(fieldMap.duration ?? ''))) {
    return {
      ok: false,
      recordType: 'unknown',
      profileCode: profile.code,
      fields,
      diagnostics,
      errorCode: 'INVALID_DURATION',
      errorMessage: `Invalid call duration '${fieldMap.duration}' at fixed offsets.`,
    };
  }

  if (!fieldMap.calling_party && !fieldMap.called_party) {
    return {
      ok: false,
      recordType: 'unknown',
      profileCode: profile.code,
      fields,
      diagnostics,
      errorCode: 'MISSING_PARTIES',
      errorMessage: 'Both calling party and called party fields are blank.',
    };
  }

  if (profile.code === 'mivb_standard_90' && !evaluateProfileFitness(rawLine, profile).valid) {
    return {
      ok: false,
      recordType: 'unknown',
      profileCode: profile.code,
      fields,
      diagnostics,
      errorCode: 'INVALID_LAYOUT',
      errorMessage: 'Native Standard SMDR record has unexpected field separators or values.',
    };
  }

  const ttaRaw = fieldMap.time_to_answer ?? '';
  let timeToAnswerSec: number | null = null;
  if (ttaRaw && /^\d+$/.test(ttaRaw)) {
    timeToAnswerSec = Number(ttaRaw);
  }

  // Determine trunk identifier from called, calling, or transfer third party (e.g. T001, X002, CO12)
  const isTrunkToken = (v: string) => /^[TXC]/i.test(v);
  let trunkNumber: string | null = null;
  if (isTrunkToken(fieldMap.called_party ?? '')) trunkNumber = fieldMap.called_party;
  else if (isTrunkToken(fieldMap.calling_party ?? '')) trunkNumber = fieldMap.calling_party;
  else if (isTrunkToken(fieldMap.third_party ?? '')) trunkNumber = fieldMap.third_party;

  return {
    ok: true,
    recordType: 'call',
    profileCode: profile.code,
    startedAtIso: dtParsed.iso,
    yearInferred: dtParsed.yearInferred,
    durationSec,
    timeToAnswerSec,
    longCallFlag: ['-', '%', '+'].includes(fieldMap.long_call_flag),
    callingParty: fieldMap.calling_party || 'UNKNOWN',
    calledParty: fieldMap.called_party || 'UNKNOWN',
    dialedDigits: fieldMap.dialed_digits || null,
    trunkNumber,
    completionStatus: fieldMap.completion_status || 'A',
    transferFlag: fieldMap.transfer_flag || null,
    thirdParty: fieldMap.third_party || null,
    accountCode: fieldMap.account_code || null,
    systemId: fieldMap.system_id || null,
    ani: fieldMap.ani || null,
    dnis: fieldMap.dnis || null,
    callIdentifier: fieldMap.call_identifier || null,
    callSequenceId: fieldMap.call_sequence_id || null,
    associatedCallId: fieldMap.associated_call_id || null,
    networkOli: fieldMap.network_oli || null,
    callingLocation: fieldMap.calling_location || null,
    calledLocation: fieldMap.called_location || null,
    fields,
    diagnostics,
  };
}
