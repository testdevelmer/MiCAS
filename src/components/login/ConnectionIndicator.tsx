import { PhoneCall, PhoneOff, SignalHigh, Volume2, VolumeX, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PhoneAuthState } from './types.ts';

interface ConnectionIndicatorProps {
  phoneState: PhoneAuthState;
  soundEnabled: boolean;
  onToggleSound: () => void;
}

function formatClock(date: Date): string {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function ConnectionIndicator({
  phoneState,
  soundEnabled,
  onToggleSound,
}: ConnectionIndicatorProps) {
  const [clockText, setClockText] = useState(() => formatClock(new Date()));

  useEffect(() => {
    const id = window.setInterval(() => {
      setClockText(formatClock(new Date()));
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  const isOffHook = phoneState === 'OFF_HOOK';
  const isConnecting = phoneState === 'AUTHENTICATING';
  const isConnected = phoneState === 'AUTHENTICATED';
  const isOffline = phoneState === 'CONNECTION_FAILED';

  return (
    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pb-3 mb-3 border-b border-[var(--glass-line)] select-none">
      <div className="flex items-center gap-2">
        {isOffline ? (
          <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
            <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Offline</span>
          </span>
        ) : isConnecting ? (
          <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
            <PhoneCall className="w-3.5 h-3.5 animate-pulse" aria-hidden="true" />
            <span>Connecting...</span>
          </span>
        ) : isConnected ? (
          <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
            <SignalHigh className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Connected</span>
          </span>
        ) : isOffHook ? (
          <span className="inline-flex items-center gap-1 font-medium text-[var(--dashboard-accent)]">
            <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Off Hook</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300">
            <SignalHigh className="w-3.5 h-3.5 text-[var(--dashboard-accent)]" aria-hidden="true" />
            <span className="font-medium">VoIP Ready</span>
          </span>
        )}
      </div>

      <div className="flex items-center gap-2.5">
        <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
          {clockText}
        </span>
        <button
          type="button"
          onClick={onToggleSound}
          aria-pressed={soundEnabled}
          aria-label={soundEnabled ? 'Mute phone audio cues' : 'Enable phone audio cues'}
          title={soundEnabled ? 'Mute phone audio cues' : 'Enable phone audio cues'}
          className="p-1 rounded-md text-slate-400 hover:text-[var(--dashboard-accent)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
        >
          {soundEnabled ? (
            <Volume2 className="w-3.5 h-3.5 text-[var(--dashboard-accent)]" aria-hidden="true" />
          ) : (
            <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}

export function OfflinePhoneBadge() {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">
      <PhoneOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>Server unreachable</span>
    </span>
  );
}
