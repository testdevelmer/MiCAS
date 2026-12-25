const MAX_REGEX_CACHE_ENTRIES = 512;

function readQuantifierAfter(pattern: string, start: number): number | null {
  let i = start;
  while (i < pattern.length && /\s/.test(pattern[i])) i++;
  const ch = pattern[i];
  if (ch === '+' || ch === '*' || ch === '?') return i + 1;
  if (ch === '{') {
    const m = pattern.slice(i).match(/^\{\d+(?:,\d*)?\}/);
    if (m) return i + m[0].length;
  }
  return null;
}

export function isSafeRegexPattern(pattern: string): { ok: boolean; error?: string } {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > 60) {
    return { ok: false, error: 'Digit pattern must be 1 to 60 characters.' };
  }
  if (trimmed === '*') return { ok: true };

  // Reject backreferences and lookarounds, which can trigger exponential backtracking
  if (/\\[1-9]/.test(trimmed) || /\(\?(?:=|!|<=|<!)/.test(trimmed)) {
    return { ok: false, error: 'Digit pattern contains unsupported regex constructs.' };
  }

  // Scan balanced groups and reject adjacent quantifiers or quantified groups with inner quantifiers/alternations
  const stack: Array<{ hasQuantifier: boolean; hasAlternation: boolean }> = [];
  let inCharClass = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') inCharClass = false;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === '(') {
      stack.push({ hasQuantifier: false, hasAlternation: false });
      if (trimmed[i + 1] === '?' && trimmed[i + 2] === ':') {
        i += 2;
      }
      continue;
    }
    if (ch === '|') {
      if (stack.length > 0) stack[stack.length - 1].hasAlternation = true;
      continue;
    }
    if (ch === ')') {
      const group = stack.pop();
      if (!group) {
        return { ok: false, error: 'Invalid digit pattern syntax. Use "*" or a valid regular expression (e.g. ^09).' };
      }
      const quantEnd = readQuantifierAfter(trimmed, i + 1);
      if (quantEnd !== null) {
        if (group.hasQuantifier || group.hasAlternation) {
          return { ok: false, error: 'Digit pattern contains unsafe nested quantifiers.' };
        }
        if (readQuantifierAfter(trimmed, quantEnd) !== null) {
          return { ok: false, error: 'Digit pattern contains unsafe nested quantifiers.' };
        }
        if (stack.length > 0) stack[stack.length - 1].hasQuantifier = true;
        i = quantEnd - 1;
      } else if (stack.length > 0) {
        if (group.hasQuantifier) stack[stack.length - 1].hasQuantifier = true;
        if (group.hasAlternation) stack[stack.length - 1].hasAlternation = true;
      }
      continue;
    }
    if (ch === '+' || ch === '*' || ch === '?' || ch === '{') {
      const quantEnd = readQuantifierAfter(trimmed, i);
      if (quantEnd !== null) {
        if (readQuantifierAfter(trimmed, quantEnd) !== null) {
          return { ok: false, error: 'Digit pattern contains unsafe nested quantifiers.' };
        }
        if (stack.length > 0) stack[stack.length - 1].hasQuantifier = true;
        i = quantEnd - 1;
      }
    }
  }

  try {
    new RegExp(trimmed);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Invalid digit pattern syntax. Use "*" or a valid regular expression (e.g. ^09).' };
  }
}

const compiledPatternCache = new Map<string, RegExp | null>();

/**
 * Compile and cache a digit pattern only if it passes safety validation.
 * Returns null for unsafe or invalid patterns so callers can fall back to literal matching.
 */
export function getCompiledSafeRegex(pattern: string): RegExp | null {
  const trimmed = pattern.trim();
  const cached = compiledPatternCache.get(trimmed);
  if (cached !== undefined) return cached;

  let compiled: RegExp | null = null;
  if (isSafeRegexPattern(trimmed).ok) {
    try {
      compiled = new RegExp(trimmed);
    } catch {
      compiled = null;
    }
  }

  if (compiledPatternCache.size >= MAX_REGEX_CACHE_ENTRIES) {
    const oldestKey = compiledPatternCache.keys().next().value;
    if (oldestKey !== undefined) compiledPatternCache.delete(oldestKey);
  }
  compiledPatternCache.set(trimmed, compiled);
  return compiled;
}
