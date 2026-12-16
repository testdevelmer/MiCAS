import { PhoneCall, PhoneOff, SignalHigh, Volume2, VolumeX, WifiOff } from 'lucide-react';
import { PhoneDigitalClock } from './PhoneDigitalClock.tsx';
import type { PhoneAuthState } from './types.ts';

interface ConnectionIndicatorProps {
  phoneState: PhoneAuthState;
  soundEnabled: boolean;
  reducedMotion: boolean;
  onToggleSound: () => void;
}

export function ConnectionIndicator({
  phoneState,
  soundEnabled,
  reducedMotion,
  onToggleSound,
}: ConnectionIndicatorProps) {
  const isOffHook = phoneState === 'OFF_HOOK';
  const isConnecting = phoneState === 'AUTHENTICATING';
  const isConnected = phoneState === 'AUTHENTICATED';
  const isOffline = phoneState === 'CONNECTION_FAILED';

  return (
    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 pb-1.5 mb-2 border-b border-[var(--glass-line)] select-none">
      <div className="flex items-center gap-1.5 shrink-0">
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

      <div className="flex items-center gap-2 min-w-0">
        <PhoneDigitalClock reducedMotion={reducedMotion} compact />

        <button
          type="button"
          onClick={onToggleSound}
          aria-pressed={soundEnabled}
          aria-label={soundEnabled ? 'Mute phone audio cues' : 'Enable phone audio cues'}
          title={soundEnabled ? 'Mute phone audio cues' : 'Enable phone audio cues'}
          className="p-1.5 rounded-md text-slate-500 dark:text-slate-400 hover:text-[var(--dashboard-accent)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer shrink-0"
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
