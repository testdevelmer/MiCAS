import { motion } from 'motion/react';
import type { PhoneAuthState } from './types.ts';

interface AudioWaveformProps {
  phoneState: PhoneAuthState;
  activityTick: number;
  reducedMotion: boolean;
  pageVisible: boolean;
}

// Symmetric 9-bar vertical capsule profile echoing VoIP carrier bars
const BAR_HEIGHTS = [10, 18, 28, 20, 34, 22, 29, 17, 10];

export function AudioWaveform({
  phoneState,
  activityTick,
  reducedMotion,
  pageVisible,
}: AudioWaveformProps) {
  const active =
    phoneState === 'INITIALIZING' ||
    phoneState === 'OFF_HOOK' ||
    phoneState === 'INPUT_FOCUSED' ||
    phoneState === 'AUTHENTICATING' ||
    phoneState === 'AUTHENTICATED';

  const shouldAnimate = !reducedMotion && pageVisible;

  return (
    <div
      aria-hidden="true"
      className="inline-flex items-center gap-[3.5px] h-9 px-0.5 select-none"
      data-activity-tick={activityTick}
    >
      {BAR_HEIGHTS.map((baseH, idx) => {
        const isConnecting = phoneState === 'AUTHENTICATING';
        const isOffHook = phoneState === 'OFF_HOOK';
        const isError = phoneState === 'AUTHENTICATION_FAILED';
        const isConnected = phoneState === 'AUTHENTICATED';

        const peakScale = isConnecting
          ? 1.24
          : isOffHook
            ? 1.18
            : active
              ? 1.12
              : 1.06;

        const duration = isConnecting ? 0.65 : isOffHook ? 1.1 : 2.6;
        const barColor = isError
          ? '#EF4444'
          : isConnected
            ? '#22C55E'
            : idx % 2 === 0
              ? 'var(--dashboard-accent, #881337)'
              : 'var(--accent-gradient-end, #be123c)';

        return (
          <motion.span
            key={`${idx}-${Math.floor(activityTick / 2)}`}
            className="w-[3.5px] rounded-full origin-center"
            style={{
              height: `${baseH}px`,
              backgroundColor: barColor,
            }}
            animate={
              shouldAnimate
                ? {
                    scaleY:
                      phoneState === 'INPUT_FOCUSED' && activityTick > 0
                        ? [0.9, idx % 2 === 0 ? 1.22 : 0.78, 1]
                        : [0.82, peakScale, 0.88, 1],
                    opacity: isError ? [0.7, 1, 0.7] : [0.85, 1, 0.88],
                  }
                : { scaleY: 1, opacity: 1 }
            }
            transition={{
              duration,
              delay: idx * 0.06,
              repeat: Infinity,
              repeatType: 'mirror',
              ease: 'easeInOut',
            }}
          />
        );
      })}
    </div>
  );
}
