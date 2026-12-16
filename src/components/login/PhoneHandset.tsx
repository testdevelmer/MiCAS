import { motion } from 'motion/react';
import { useId } from 'react';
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
  const uid = useId().replace(/:/g, '');
  const bodyGradId = `${uid}-handset-body`;
  const spineGradId = `${uid}-handset-spine`;
  const capGradId = `${uid}-handset-cap`;
  const cordGradId = `${uid}-handset-cord`;
  const shadowFilterId = `${uid}-handset-shadow`;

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
        className="group relative flex items-center justify-between w-full px-3.5 py-2 rounded-lg border border-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
        style={{
          background: 'linear-gradient(180deg, #252A32 0%, #191D23 65%, #12151A 100%)',
          boxShadow: offHook
            ? '0 8px 18px -6px rgba(190, 18, 60, 0.40), inset 0 1px 0 rgba(255,255,255,0.14)'
            : '0 4px 10px -4px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255,255,255,0.10)',
        }}
        animate={
          reducedMotion
            ? undefined
            : {
                y: offHook ? -2.5 : hovered ? -1 : 0,
                x: isError ? [0, -4, 4, -3, 3, 0] : 0,
              }
        }
        transition={{ type: 'spring', stiffness: 320, damping: 22 }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex gap-1 shrink-0" aria-hidden="true">
            <span className="w-1 h-2.5 rounded-full bg-slate-500/60" />
            <span className="w-1 h-2.5 rounded-full bg-slate-500/60" />
            <span className="w-1 h-2.5 rounded-full bg-slate-500/60" />
          </span>
          <span className="text-xs font-medium tracking-wide text-slate-200 truncate">
            {offHook ? 'Handset Off Hook' : 'Corded Handset'}
          </span>
        </div>
        <span
          className={`text-[11px] font-medium px-2 py-0.5 rounded shrink-0 transition-colors ${
            offHook
              ? 'bg-[#be123c]/30 text-[#fda4af]'
              : 'bg-white/5 text-slate-400 group-hover:text-slate-200'
          }`}
        >
          {offHook ? 'On Hook' : 'Pick Up'}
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
      className="relative w-[112px] lg:w-[118px] h-[346px] sm:h-[364px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] rounded-xl select-none"
      initial={reducedMotion ? false : { y: -10, opacity: 0.45 }}
      animate={
        reducedMotion
          ? { y: 0, x: 0, rotate: 0, scale: 1, opacity: 1 }
          : {
              y: offHook ? -12 : hovered ? -6 : 0,
              x: isError
                ? [0, -4, 4, -3, 3, 0]
                : offHook
                  ? -5
                  : 0,
              rotate: offHook ? -3.4 : hovered ? -1.4 : 0,
              scale: offHook ? 1.024 : hovered ? 1.012 : 1,
              opacity: 1,
            }
      }
      transition={
        isError && shakeTick > 0
          ? { duration: 0.36, ease: 'easeInOut' }
          : { type: 'spring', stiffness: 260, damping: 22 }
      }
    >
      {/* Original Mitel 6900-inspired slim matte-black corded handset with coiled cord */}
      <svg
        viewBox="0 0 120 390"
        className="w-full h-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={bodyGradId} x1="12%" y1="0%" x2="92%" y2="100%">
            <stop offset="0%" stopColor="#323842" />
            <stop offset="28%" stopColor="#21262E" />
            <stop offset="72%" stopColor="#171B21" />
            <stop offset="100%" stopColor="#0E1115" />
          </linearGradient>

          <linearGradient id={spineGradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.16" />
            <stop offset="30%" stopColor="#FFFFFF" stopOpacity="0.05" />
            <stop offset="100%" stopColor="#000000" stopOpacity="0.38" />
          </linearGradient>

          <linearGradient id={capGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#2C323B" />
            <stop offset="100%" stopColor="#14181E" />
          </linearGradient>

          <linearGradient id={cordGradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#121519" />
            <stop offset="45%" stopColor="#363D47" />
            <stop offset="100%" stopColor="#0F1216" />
          </linearGradient>

          <filter id={shadowFilterId} x="-35%" y="-15%" width="170%" height="145%">
            <feDropShadow
              dx={offHook ? 9 : hovered ? 5 : 3}
              dy={offHook ? 15 : hovered ? 10 : 6}
              stdDeviation={offHook ? 10 : hovered ? 7 : 4.5}
              floodColor="#05070A"
              floodOpacity={offHook ? 0.75 : 0.62}
            />
          </filter>
        </defs>

        {/* Coiled handset cord descending from mouthpiece boot into the desk phone base socket */}
        <g fill="none" strokeLinecap="round">
          <path
            d="
              M 56 324
              L 56 333
              C 56 338, 43 338, 43 343
              C 43 348, 69 348, 69 353
              C 69 358, 43 358, 43 363
              C 43 368, 69 368, 69 373
              C 69 378, 46 379, 51 384
              C 57 389, 76 388, 86 382
            "
            stroke="#080A0D"
            strokeWidth="7.2"
            opacity="0.7"
          />
          <path
            d="
              M 56 324
              L 56 333
              C 56 338, 43 338, 43 343
              C 43 348, 69 348, 69 353
              C 69 358, 43 358, 43 363
              C 43 368, 69 368, 69 373
              C 69 378, 46 379, 51 384
              C 57 389, 76 388, 86 382
            "
            stroke={`url(#${cordGradId})`}
            strokeWidth="4.6"
          />
        </g>

        <g filter={`url(#${shadowFilterId})`}>
          {/* Slim gently curved matte-black 6900-series handset silhouette */}
          <path
            d="
              M 56 12
              C 79 12, 92 22, 93 46
              L 93 74
              C 93 96, 80 112, 77 142
              C 74 176, 74 202, 77 236
              C 80 264, 92 276, 92 296
              L 91 310
              C 90 322, 78 328, 56 328
              C 36 328, 25 322, 24 310
              L 23 296
              C 23 276, 36 262, 39 234
              C 43 200, 43 174, 39 140
              C 36 112, 22 96, 22 74
              L 22 46
              C 23 22, 36 12, 56 12
              Z
            "
            fill={`url(#${bodyGradId})`}
            stroke={offHook ? '#fb7185' : hovered ? '#64748b' : '#2C323B'}
            strokeWidth={offHook ? '1.5' : '1.1'}
          />

          {/* Subtle satin bevel highlight along left spine */}
          <path
            d="
              M 56 14
              C 77 14, 90 23, 91 46
              L 91 74
              C 91 96, 78 112, 75 142
              C 72 176, 72 202, 75 236
              C 78 264, 90 276, 90 296
              L 89 309
              C 88 320, 77 326, 56 326
              C 37 326, 27 320, 26 309
              L 25 296
              C 25 276, 38 262, 41 234
              C 45 200, 45 174, 41 140
              C 38 112, 24 96, 24 74
              L 24 46
              C 25 23, 37 14, 56 14
              Z
            "
            fill={`url(#${spineGradId})`}
          />

          {/* Slim contoured earpiece bezel */}
          <rect
            x="29"
            y="21"
            width="56"
            height="72"
            rx="18"
            fill={`url(#${capGradId})`}
            opacity="0.88"
          />

          {/* Crisp linear speaker grille slots */}
          <g fill="#0A0C10" opacity="0.9">
            <rect x="44" y="45" width="26" height="2.4" rx="1.2" />
            <rect x="41" y="51" width="32" height="2.4" rx="1.2" />
            <rect x="44" y="57" width="26" height="2.4" rx="1.2" />
            <rect x="48" y="63" width="18" height="2.4" rx="1.2" />
          </g>

          {/* Subtle chamfered bridge spine ridge */}
          <rect
            x="45"
            y="132"
            width="24"
            height="108"
            rx="10"
            fill="none"
            stroke="rgba(255,255,255,0.06)"
            strokeWidth="1"
          />

          {/* Compact mouthpiece cap + microphone slit */}
          <rect
            x="30"
            y="272"
            width="54"
            height="48"
            rx="16"
            fill={`url(#${capGradId})`}
            opacity="0.85"
          />
          <rect x="46" y="301" width="22" height="3.2" rx="1.6" fill="#080A0D" />
          <rect x="47" y="301.4" width="20" height="0.9" rx="0.45" fill="rgba(255,255,255,0.08)" />

          {/* Cord strain-relief collar at mouthpiece base */}
          <rect x="51" y="325" width="10" height="6" rx="2" fill="#14181E" stroke="#2D333D" strokeWidth="0.7" />

          {/* Subtle amber pulse near earpiece while authenticating */}
          {isConnecting && (
            <circle cx="57" cy="29" r="2.6" fill="#F59E0B">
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
