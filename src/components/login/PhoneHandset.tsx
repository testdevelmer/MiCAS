import { motion } from 'motion/react';
import type { PhoneAuthState } from './types.ts';

interface PhoneHandsetProps {
  phoneState: PhoneAuthState;
  hovered: boolean;
  offHook: boolean;
  shakeTick: number;
  reducedMotion: boolean;
  compact?: boolean;
  onHoverChange: (hovered: boolean) => void;
  onToggleOffHook: () => void;
}

export function PhoneHandset({
  phoneState,
  hovered,
  offHook,
  shakeTick,
  reducedMotion,
  compact = false,
  onHoverChange,
  onToggleOffHook,
}: PhoneHandsetProps) {
  const isError = phoneState === 'AUTHENTICATION_FAILED';
  const isConnecting = phoneState === 'AUTHENTICATING';

  if (compact) {
    return (
      <motion.button
        type="button"
        onClick={onToggleOffHook}
        onMouseEnter={() => onHoverChange(true)}
        onMouseLeave={() => onHoverChange(false)}
        aria-pressed={offHook}
        aria-label={offHook ? 'Place handset on hook' : 'Pick up handset'}
        className="group relative flex items-center justify-between w-full px-4 py-2.5 rounded-2xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009C9C]"
        style={{
          background: 'linear-gradient(180deg, #2D333C 0%, #1D2228 60%, #15191E 100%)',
          boxShadow: offHook
            ? '0 10px 22px -6px rgba(0, 156, 156, 0.35), inset 0 1px 0 rgba(255,255,255,0.16)'
            : '0 6px 14px -4px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255,255,255,0.12)',
        }}
        animate={
          reducedMotion
            ? undefined
            : {
                y: offHook ? -3 : hovered ? -1.5 : 0,
                x: isError ? [0, -4, 4, -3, 3, 0] : 0,
              }
        }
        transition={{ type: 'spring', stiffness: 320, damping: 22 }}
      >
        <div className="flex items-center gap-2.5">
          <span className="flex gap-1" aria-hidden="true">
            <span className="w-1 h-1 rounded-full bg-slate-500/70" />
            <span className="w-1 h-1 rounded-full bg-slate-500/70" />
            <span className="w-1 h-1 rounded-full bg-slate-500/70" />
          </span>
          <span className="text-xs font-medium tracking-wide text-slate-200">
            {offHook ? 'Handset Off Hook' : 'IP Desk Handset'}
          </span>
        </div>
        <span
          className={`text-[11px] font-medium px-2 py-0.5 rounded-md transition-colors ${
            offHook
              ? 'bg-[#009C9C]/25 text-[#5EEAD4]'
              : 'bg-white/5 text-slate-400 group-hover:text-slate-200'
          }`}
        >
          {offHook ? 'Place On Hook' : 'Pick Up'}
        </span>
      </motion.button>
    );
  }

  return (
    <motion.button
      type="button"
      onClick={onToggleOffHook}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      aria-pressed={offHook}
      aria-label={offHook ? 'Place handset on hook' : 'Pick up handset'}
      className="relative w-[118px] sm:w-[126px] h-[392px] sm:h-[422px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009C9C] rounded-[34px] select-none"
      initial={reducedMotion ? false : { y: -14, opacity: 0.4 }}
      animate={
        reducedMotion
          ? { y: 0, x: 0, rotate: 0, scale: 1, opacity: 1 }
          : {
              y: offHook ? -14 : hovered ? -7 : 0,
              x: isError
                ? [0, -4, 4, -3, 3, 0]
                : offHook
                  ? -6
                  : 0,
              rotate: offHook ? -3.2 : hovered ? -1.4 : 0,
              scale: offHook ? 1.028 : hovered ? 1.015 : 1,
              opacity: 1,
            }
      }
      transition={
        isError && shakeTick > 0
          ? { duration: 0.36, ease: 'easeInOut' }
          : { type: 'spring', stiffness: 260, damping: 22 }
      }
    >
      {/* Realistic 3D-shaded matte charcoal-black ergonomic handset SVG */}
      <svg
        viewBox="0 0 130 430"
        className="w-full h-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          {/* Matte charcoal body gradient */}
          <linearGradient id="handset-body" x1="15%" y1="0%" x2="90%" y2="100%">
            <stop offset="0%" stopColor="#353B45" />
            <stop offset="28%" stopColor="#232830" />
            <stop offset="68%" stopColor="#1B1F26" />
            <stop offset="100%" stopColor="#111419" />
          </linearGradient>

          {/* Specular satin highlight along the left spine */}
          <linearGradient id="handset-highlight" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.18" />
            <stop offset="35%" stopColor="#FFFFFF" stopOpacity="0.06" />
            <stop offset="100%" stopColor="#000000" stopOpacity="0.35" />
          </linearGradient>

          {/* Subtle earpiece & mouthpiece contour bevel */}
          <radialGradient id="earpiece-cap" cx="42%" cy="34%" r="60%">
            <stop offset="0%" stopColor="#3F4652" />
            <stop offset="65%" stopColor="#232830" />
            <stop offset="100%" stopColor="#14181D" />
          </radialGradient>

          <filter id="handset-drop" x="-30%" y="-15%" width="160%" height="140%">
            <feDropShadow
              dx={offHook ? 10 : hovered ? 6 : 3}
              dy={offHook ? 18 : hovered ? 12 : 7}
              stdDeviation={offHook ? 11 : hovered ? 8 : 5}
              floodColor="#05070A"
              floodOpacity={offHook ? 0.72 : 0.6}
            />
          </filter>
        </defs>

        <g filter="url(#handset-drop)">
          {/* Main ergonomic sculpted handset silhouette: flared earpiece top, waisted grip, flared mouthpiece bottom */}
          <path
            d="
              M 65 8
              C 96 8, 114 26, 114 58
              L 114 96
              C 114 126, 98 144, 96 178
              L 96 254
              C 98 288, 114 308, 114 338
              L 114 374
              C 114 404, 96 420, 65 420
              C 34 420, 16 404, 16 374
              L 16 338
              C 16 308, 32 288, 34 254
              L 34 178
              C 32 144, 16 126, 16 96
              L 16 58
              C 16 26, 34 8, 65 8
              Z
            "
            fill="url(#handset-body)"
            stroke={offHook ? '#14B8A6' : hovered ? '#475569' : '#2C323B'}
            strokeWidth={offHook ? '1.6' : '1.1'}
          />

          {/* Matte tactile sheen overlay */}
          <path
            d="
              M 65 10
              C 94 10, 112 28, 112 58
              L 112 96
              C 112 125, 96 144, 94 178
              L 94 254
              C 96 288, 112 308, 112 338
              L 112 374
              C 112 402, 94 418, 65 418
              C 36 418, 18 402, 18 374
              L 18 338
              C 18 308, 34 288, 36 254
              L 36 178
              C 34 144, 18 125, 18 96
              L 18 58
              C 18 28, 36 10, 65 10
              Z
            "
            fill="url(#handset-highlight)"
          />

          {/* Earpiece sculpted dome */}
          <rect
            x="24"
            y="18"
            width="82"
            height="104"
            rx="38"
            fill="url(#earpiece-cap)"
            opacity="0.82"
          />

          {/* Earpiece acoustic speaker micro-perforations */}
          <g fill="#0C0F13" opacity="0.85">
            {[-12, 0, 12].map((dx) =>
              [-12, 0, 12].map((dy) => (
                <circle key={`${dx}-${dy}`} cx={65 + dx} cy={62 + dy} r="2.1" />
              ))
            )}
          </g>

          {/* Subtle center grip ridge */}
          <rect
            x="44"
            y="168"
            width="42"
            height="94"
            rx="20"
            fill="none"
            stroke="rgba(255,255,255,0.06)"
            strokeWidth="1"
          />

          {/* Mouthpiece sculpted dome */}
          <rect
            x="24"
            y="308"
            width="82"
            height="102"
            rx="38"
            fill="url(#earpiece-cap)"
            opacity="0.78"
          />

          {/* Mouthpiece acoustic microphone slit */}
          <rect x="52" y="366" width="26" height="4.5" rx="2.25" fill="#0A0D10" />
          <rect x="53" y="366.5" width="24" height="1" rx="0.5" fill="rgba(255,255,255,0.08)" />

          {/* Connecting subtle pulse dot near earpiece when authenticating */}
          {isConnecting && (
            <circle cx="65" cy="34" r="3" fill="#F59E0B">
              <animate
                attributeName="opacity"
                values="0.35;1;0.35"
                dur="0.75s"
                repeatCount="indefinite"
              />
            </circle>
          )}
        </g>
      </svg>
    </motion.button>
  );
}
