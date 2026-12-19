import * as React from 'react';
import { PhoneCall, PhoneOff, SignalHigh, Volume2, VolumeX, WifiOff } from 'lucide-react';
export function ConnectionIndicator({
  phoneState,
  soundEnabled,
  onToggleSound,
  children,
  message,
}: {
  phoneState: import('./types').PhoneAuthState;
  soundEnabled: boolean;
  onToggleSound: () => void;
  children?: React.ReactNode;
  message?: string;
}) {
  return (
    <div className="flex items-center justify-between text-[11px] text-white bg-[#1E3F7A] px-3 py-1.5 select-none">
      <div className="flex items-center gap-2 min-w-0" role="status">
        {message ? (
          <span className="font-medium truncate tabular-nums">{message}</span>
        ) : phoneState === 'CONNECTION_FAILED' ? (
          <span className="inline-flex items-center gap-1 font-medium text-amber-300">
            <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{'Offline'}</span>
          </span>
        ) : phoneState === 'AUTHENTICATING' ? (
          <span className="inline-flex items-center gap-1 font-medium text-amber-300">
            <PhoneCall className="w-3.5 h-3.5 animate-pulse" aria-hidden="true" />
            <span>{'Connecting...'}</span>
          </span>
        ) : phoneState === 'AUTHENTICATED' ? (
          <span className="inline-flex items-center gap-1 font-medium text-emerald-300">
            <SignalHigh className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{'Connected'}</span>
          </span>
        ) : phoneState === 'OFF_HOOK' ? (
          <span className="inline-flex items-center gap-1 font-medium text-sky-200">
            <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{'Off Hook'}</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-white">
            <SignalHigh className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="font-medium">{'VoIP Ready'}</span>
          </span>
        )}
      </div>
      <div className="flex items-center gap-1">
        {children}
        <button
          type="button"
          onClick={onToggleSound}
          aria-pressed={soundEnabled}
          aria-label={soundEnabled ? 'Mute phone audio cues' : 'Enable phone audio cues'}
          title={soundEnabled ? 'Mute phone audio cues' : 'Enable phone audio cues'}
          className="p-1 rounded-md text-white/80 hover:text-white hover:bg-white/15 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-white/70"
        >
          {soundEnabled ? (
            <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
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
      <span>{'Server unreachable'}</span>
    </span>
  );
}
