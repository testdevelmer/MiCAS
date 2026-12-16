import { AnimatePresence, motion } from 'motion/react';
import { memo, useEffect, useMemo, useState } from 'react';

export const CLOCK_FORMAT_STORAGE_KEY = 'micas_clock_format';

export type ClockFormatMode = 'auto' | '12h' | '24h';

export interface PhoneClockParts {
  timeMain: string;
  period: string | null;
  dateLabel: string;
  isoDateTime: string;
  resolvedHour12: boolean;
}

export function detectLocaleHour12(locale?: string): boolean {
  try {
    const resolved = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions();
    if (typeof resolved.hour12 === 'boolean') {
      return resolved.hour12;
    }
    if (resolved.hourCycle) {
      return resolved.hourCycle === 'h11' || resolved.hourCycle === 'h12';
    }
  } catch {
    // Fallback cleanly to 12-hour display
  }
  return true;
}

export function resolveHour12(mode: ClockFormatMode, locale?: string): boolean {
  if (mode === '12h') return true;
  if (mode === '24h') return false;
  return detectLocaleHour12(locale);
}

export function readStoredClockFormat(): ClockFormatMode {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'auto';
    const raw = window.localStorage.getItem(CLOCK_FORMAT_STORAGE_KEY);
    if (raw === '12h' || raw === '24h' || raw === 'auto') {
      return raw;
    }
  } catch {
    // Ignore storage unavailability
  }
  return 'auto';
}

export function persistClockFormat(mode: ClockFormatMode): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (mode === 'auto') {
      window.localStorage.removeItem(CLOCK_FORMAT_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CLOCK_FORMAT_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage restrictions
  }
}

export function formatPhoneClockParts(
  date: Date,
  mode: ClockFormatMode = 'auto',
  locale?: string
): PhoneClockParts {
  const resolvedHour12 = resolveHour12(mode, locale);
  let timeMain = '';
  let period: string | null = null;

  try {
    const timeFormatter = new Intl.DateTimeFormat(locale, {
      hour: resolvedHour12 ? 'numeric' : '2-digit',
      minute: '2-digit',
      hour12: resolvedHour12,
      ...(resolvedHour12 ? {} : { hourCycle: 'h23' as const }),
    });
    const parts = timeFormatter.formatToParts(date);
    const nonPeriod: string[] = [];
    for (const part of parts) {
      if (part.type === 'dayPeriod') {
        period = part.value.trim().toUpperCase();
      } else {
        nonPeriod.push(part.value);
      }
    }
    timeMain = nonPeriod.join('').trim();
  } catch {
    const hours = date.getHours();
    const mins = String(date.getMinutes()).padStart(2, '0');
    if (resolvedHour12) {
      period = hours >= 12 ? 'PM' : 'AM';
      const h12 = hours % 12 || 12;
      timeMain = `${h12}:${mins}`;
    } else {
      timeMain = `${String(hours).padStart(2, '0')}:${mins}`;
    }
  }

  let dateLabel = '';
  try {
    dateLabel = new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(date);
  } catch {
    dateLabel = date.toDateString();
  }

  return {
    timeMain,
    period,
    dateLabel,
    isoDateTime: date.toISOString(),
    resolvedHour12,
  };
}

export function msUntilNextMinute(date: Date): number {
  const remaining = (60 - date.getSeconds()) * 1000 - date.getMilliseconds() + 30;
  return Math.max(250, Math.min(60_500, remaining));
}

interface PhoneDigitalClockProps {
  reducedMotion: boolean;
  compact?: boolean;
}

export const PhoneDigitalClock = memo(function PhoneDigitalClock({
  reducedMotion,
  compact = false,
}: PhoneDigitalClockProps) {
  const [now, setNow] = useState<Date>(() => new Date());
  const [formatMode, setFormatMode] = useState<ClockFormatMode>(() => readStoredClockFormat());

  useEffect(() => {
    let timerId: number | null = null;
    let active = true;

    const scheduleNextTick = () => {
      if (!active) return;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      const current = new Date();
      timerId = window.setTimeout(() => {
        if (!active) return;
        const fresh = new Date();
        setNow(fresh);
        scheduleNextTick();
      }, msUntilNextMinute(current));
    };

    const resyncClock = () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      setNow(new Date());
      scheduleNextTick();
    };

    scheduleNextTick();
    document.addEventListener('visibilitychange', resyncClock);
    window.addEventListener('focus', resyncClock);
    window.addEventListener('pageshow', resyncClock);

    return () => {
      active = false;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      document.removeEventListener('visibilitychange', resyncClock);
      window.removeEventListener('focus', resyncClock);
      window.removeEventListener('pageshow', resyncClock);
    };
  }, []);

  const parts = useMemo(() => formatPhoneClockParts(now, formatMode), [now, formatMode]);

  function handleToggleFormat() {
    const nextMode: ClockFormatMode = parts.resolvedHour12 ? '24h' : '12h';
    setFormatMode(nextMode);
    persistClockFormat(nextMode);
  }

  return (
    <div
      className="flex flex-col items-end text-right shrink-0 select-none min-w-0"
      aria-live="off"
      aria-atomic="false"
    >
      <div className="flex items-baseline justify-end gap-1.5">
        <time
          dateTime={parts.isoDateTime}
          className="inline-flex items-baseline gap-1 font-display tabular-nums tracking-tight text-slate-900 dark:text-slate-100"
        >
          {reducedMotion ? (
            <span
              className={
                compact
                  ? 'text-[13px] sm:text-sm font-bold leading-none'
                  : 'text-lg sm:text-[21px] font-bold leading-none'
              }
            >
              {parts.timeMain}
            </span>
          ) : (
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={parts.timeMain}
                initial={{ opacity: 0.45, y: 2 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -2 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                className={
                  compact
                    ? 'text-[13px] sm:text-sm font-bold leading-none'
                    : 'text-lg sm:text-[21px] font-bold leading-none'
                }
              >
                {parts.timeMain}
              </motion.span>
            </AnimatePresence>
          )}
          {parts.period && (
            <span
              className={
                compact
                  ? 'text-[10px] font-semibold tracking-wide text-slate-600 dark:text-slate-300 leading-none'
                  : 'text-[11px] font-semibold tracking-wide text-slate-600 dark:text-slate-300 leading-none'
              }
            >
              {parts.period}
            </span>
          )}
        </time>

        <button
          type="button"
          onClick={handleToggleFormat}
          aria-label={`Switch to ${parts.resolvedHour12 ? '24-hour' : '12-hour'} clock format`}
          title={`Clock format: ${parts.resolvedHour12 ? '12-hour' : '24-hour'} (click to switch)`}
          className="text-[10px] font-mono font-semibold text-slate-600 dark:text-slate-300 hover:text-[var(--dashboard-accent)] bg-black/[0.04] dark:bg-white/[0.07] transition-colors cursor-pointer whitespace-nowrap shrink-0 px-1.5 py-0.5 rounded focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
        >
          {parts.resolvedHour12 ? '12H' : '24H'}
        </button>
      </div>

      <span
        className={`mt-0.5 font-medium text-slate-500 dark:text-slate-400 leading-tight whitespace-nowrap ${
          compact ? 'text-[10px]' : 'text-[11px]'
        }`}
      >
        {parts.dateLabel}
      </span>
    </div>
  );
});
