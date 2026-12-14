import { motion } from 'motion/react';
import type { PhoneAuthState } from './types.ts';

interface AnimatedBackgroundProps {
  phoneState: PhoneAuthState;
  reducedMotion: boolean;
  pageVisible: boolean;
}

const WAVE_STRANDS = [
  { d: 'M-80 280 C 120 190, 260 360, 480 270 S 840 190, 1080 280 S 1340 350, 1520 265', width: 1.6, opacity: 0.34, dur: 9 },
  { d: 'M-80 296 C 140 212, 280 374, 495 288 S 860 210, 1095 295 S 1350 362, 1520 282', width: 1.2, opacity: 0.25, dur: 11 },
  { d: 'M-80 314 C 110 236, 300 388, 510 306 S 870 230, 1110 310 S 1360 374, 1520 300', width: 1.0, opacity: 0.20, dur: 13 },
  { d: 'M-80 332 C 130 258, 310 396, 520 324 S 885 252, 1125 326 S 1370 384, 1520 318', width: 0.9, opacity: 0.16, dur: 14.5 },
  { d: 'M-80 262 C 100 172, 245 344, 465 252 S 825 170, 1065 262 S 1320 335, 1520 248', width: 1.1, opacity: 0.22, dur: 10.5 },
];

export function AnimatedBackground({
  phoneState,
  reducedMotion,
  pageVisible,
}: AnimatedBackgroundProps) {
  const shouldAnimate = !reducedMotion && pageVisible;
  const activeBoost =
    phoneState === 'AUTHENTICATING' || phoneState === 'OFF_HOOK' ? 1.25 : 1;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 overflow-hidden select-none"
    >
      {/* Cool studio gradient backdrop matching the IP phone desktop surface */}
      <div
        className="absolute inset-0 transition-colors duration-500"
        style={{
          background:
            'radial-gradient(80% 65% at 50% 25%, #F6FAFC 0%, #EDF3F7 52%, #DCE6EE 100%)',
        }}
      />
      <div
        className="absolute inset-0 opacity-0 dark:opacity-100 transition-opacity duration-500"
        style={{
          background:
            'radial-gradient(80% 65% at 50% 25%, #16202A 0%, #0F161E 56%, #090D12 100%)',
        }}
      />

      {/* Subtle ambient teal glow behind the phone */}
      <motion.div
        className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[920px] h-[520px] rounded-full blur-3xl"
        style={{
          background:
            phoneState === 'AUTHENTICATION_FAILED'
              ? 'radial-gradient(circle, rgba(239,68,68,0.12) 0%, transparent 65%)'
              : 'radial-gradient(circle, rgba(0,156,156,0.13) 0%, transparent 65%)',
        }}
        animate={
          shouldAnimate
            ? {
                scale: [1, 1.03 * activeBoost, 1],
                opacity: [0.65, 0.9, 0.65],
              }
            : { scale: 1, opacity: 0.7 }
        }
        transition={{
          duration: 6,
          repeat: Infinity,
          ease: 'easeInOut',
        }}
      />

      {/* Dual-wing sinusoidal teal carrier waveforms */}
      <svg
        viewBox="0 0 1440 580"
        preserveAspectRatio="none"
        className="absolute inset-x-0 top-1/2 -translate-y-1/2 w-full h-[380px] sm:h-[460px]"
      >
        <defs>
          <linearGradient id="micas-bg-wave" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#009C9C" stopOpacity="0.1" />
            <stop offset="18%" stopColor="#009C9C" stopOpacity="0.85" />
            <stop offset="50%" stopColor="#14B8A6" stopOpacity="0.25" />
            <stop offset="82%" stopColor="#009C9C" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#009C9C" stopOpacity="0.1" />
          </linearGradient>
        </defs>

        {WAVE_STRANDS.map((strand, idx) => (
          <motion.path
            key={idx}
            d={strand.d}
            fill="none"
            stroke="url(#micas-bg-wave)"
            strokeWidth={strand.width}
            strokeOpacity={strand.opacity}
            animate={
              shouldAnimate
                ? {
                    y: idx % 2 === 0 ? [-6, 6, -6] : [5, -5, 5],
                    opacity: [strand.opacity * 0.8, strand.opacity * 1.15, strand.opacity * 0.8],
                  }
                : { y: 0, opacity: strand.opacity }
            }
            transition={{
              duration: strand.dur,
              repeat: Infinity,
              ease: 'easeInOut',
            }}
          />
        ))}
      </svg>
    </div>
  );
}
