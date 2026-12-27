import { isSafeRegexPattern } from '../lib/regex-safety.ts';

export { isSafeRegexPattern };

const MAX_REGEX_CACHE_ENTRIES = 512;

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
