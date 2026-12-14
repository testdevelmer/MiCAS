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
    <div className="flex items-center justify-between text-[11px] text-slate-500 pb-3 mb-3 border-b border-slate-200/80 select-none">
      <div className="flex items-center gap-2">
        {isOffline ? (
          <span className="inline-flex items-center gap-1 font-medium text-amber-600">
            <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Offline</span>
          </span>
        ) : isConnecting ? (
          <span className="inline-flex items-center gap-1 font-medium text-amber-600">
            <PhoneCall className="w-3.5 h-3.5 animate-pulse" aria-hidden="true" />
            <span>Connecting...</span>
          </span>
        ) : isConnected ? (
          <span className="inline-flex items-center gap-1 font-medium text-emerald-600">
            <SignalHigh className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Connected</span>
          </span>
        ) : isOffHook ? (
          <span className="inline-flex items-center gap-1 font-medium text-[#007D80]">
            <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Off Hook</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-slate-500">
            <SignalHigh className="w-3.5 h-3.5 text-[#009C9C]" aria-hidden="true" />
            <span className="font-medium text-slate-600">VoIP Ready</span>
          </span>
        )}
      </div>

      <div className="flex items-center gap-2.5">
        <span className="font-mono tabular-nums text-[11px] text-slate-500">{clockText}</span>
        <button
          type="button"
          onClick={onToggleSound}
          aria-pressed={soundEnabled}
          aria-label={soundEnabled ? 'Mute phone audio cues' : 'Enable phone audio cues'}
          title={soundEnabled ? 'Mute phone audio cues' : 'Enable phone audio cues'}
          className="p-1 rounded-md text-slate-400 hover:text-[#007D80] hover:bg-slate-100 transition-colors cursor-pointer"
        >
          {soundEnabled ? (
            <Volume2 className="w-3.5 h-3.5 text-[#009C9C]" aria-hidden="true" />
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
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
      <PhoneOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>Server unreachable</span>
    </span>
  );
}
