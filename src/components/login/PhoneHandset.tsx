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
  const facetGradId = `${uid}-handset-facet`;
  const ribGradId = `${uid}-handset-rib`;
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
          background: 'linear-gradient(180deg, #2B3038 0%, #1C2026 65%, #13161B 100%)',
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
          <span className="flex flex-col gap-[2px] shrink-0" aria-hidden="true">
            <span className="w-3 h-[2px] rounded-full bg-slate-400/60" />
            <span className="w-3 h-[2px] rounded-full bg-slate-400/60" />
            <span className="w-3 h-[2px] rounded-full bg-slate-400/60" />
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
      className="relative w-[108px] lg:w-[116px] h-[416px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] rounded-xl select-none"
      initial={reducedMotion ? false : { y: -10, opacity: 0.45 }}
      animate={
        reducedMotion
          ? { y: 0, x: 0, rotate: 0, scale: 1, opacity: 1 }
          : {
              y: offHook ? -12 : hovered ? -6 : 0,
              x: isError
                ? [0, -4, 4, -3, 3, 0]
                : offHook
                  ? -6
                  : 0,
              rotate: offHook ? -3.4 : hovered ? -1.2 : 0,
              scale: offHook ? 1.022 : hovered ? 1.01 : 1,
              opacity: 1,
            }
      }
      transition={
        isError && shakeTick > 0
          ? { duration: 0.36, ease: 'easeInOut' }
          : { type: 'spring', stiffness: 260, damping: 22 }
      }
    >
      {/* Faceted matte charcoal handset inspired by reference image */}
      <svg
        viewBox="0 0 118 455"
        className="w-full h-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={bodyGradId} x1="0%" y1="0%" x2="100%" y2="25%">
            <stop offset="0%" stopColor="#4A505A" />
            <stop offset="22%" stopColor="#353A42" />
            <stop offset="56%" stopColor="#262A31" />
            <stop offset="100%" stopColor="#16191E" />
          </linearGradient>

          <linearGradient id={facetGradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.16" />
            <stop offset="35%" stopColor="#FFFFFF" stopOpacity="0.04" />
            <stop offset="100%" stopColor="#000000" stopOpacity="0.34" />
          </linearGradient>

          <linearGradient id={ribGradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#4F5661" />
            <stop offset="50%" stopColor="#262A30" />
            <stop offset="100%" stopColor="#13161B" />
          </linearGradient>

          <linearGradient id={cordGradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#121519" />
            <stop offset="50%" stopColor="#3A414C" />
            <stop offset="100%" stopColor="#0F1216" />
          </linearGradient>

          <filter id={shadowFilterId} x="-35%" y="-12%" width="175%" height="136%">
            <feDropShadow
              dx={offHook ? 9 : hovered ? 6 : 4}
              dy={offHook ? 16 : hovered ? 11 : 7}
              stdDeviation={offHook ? 10 : hovered ? 7 : 4.5}
              floodColor="#05070A"
              floodOpacity={offHook ? 0.78 : 0.68}
            />
          </filter>
        </defs>

        {/* Short coiled cord exiting bottom mouthpiece into base */}
        <g fill="none" strokeLinecap="round">
          <path
            d="
              M 48 408
              L 48 417
              C 48 422, 36 422, 36 427
              C 36 432, 60 432, 60 437
              C 60 442, 38 443, 45 448
              C 51 452, 62 450, 66 446
            "
            stroke="#080A0D"
            strokeWidth="7"
            opacity="0.7"
          />
          <path
            d="
              M 48 408
              L 48 417
              C 48 422, 36 422, 36 427
              C 36 432, 60 432, 60 437
              C 60 442, 38 443, 45 448
              C 51 452, 62 450, 66 446
            "
            stroke={`url(#${cordGradId})`}
            strokeWidth="4.4"
          />
        </g>

        <g filter={`url(#${shadowFilterId})`}>
          {/* Sculpted angular 6900-series handset outline: wider top ear housing tapering cleanly into grip & mouthpiece */}
          <path
            d="
              M 28 8
              L 82 8
              C 93 8, 100 15, 100 28
              L 98 92
              C 96 126, 86 156, 82 204
              C 79 246, 80 296, 84 346
              L 86 392
              C 87 404, 79 412, 64 412
              L 30 412
              C 18 412, 12 404, 12 390
              L 13 336
              C 14 274, 14 214, 13 156
              L 12 34
              C 12 16, 18 8, 28 8
              Z
            "
            fill={`url(#${bodyGradId})`}
            stroke={offHook ? '#fb7185' : hovered ? '#64748b' : '#2C323B'}
            strokeWidth={offHook ? '1.6' : '1.1'}
          />

          {/* Left bevel spine facet highlight */}
          <path
            d="
              M 28 10
              L 48 10
              C 45 84, 44 166, 44 240
              C 44 310, 45 366, 48 410
              L 30 410
              C 19 410, 14 403, 14 390
              L 15 336
              C 16 274, 16 214, 15 156
              L 14 34
              C 14 17, 19 10, 28 10
              Z
            "
            fill={`url(#${facetGradId})`}
          />

          {/* Top crown optical/MWI translucent window notch */}
          <rect
            x="44"
            y="9"
            width="16"
            height="4"
            rx="1.5"
            fill={offHook ? '#fb7185' : isConnecting ? '#F59E0B' : '#94A3B8'}
            opacity={offHook || isConnecting ? '0.92' : '0.45'}
          />

          {/* Signature 6 horizontal tactile grip ribs near the top earpiece back */}
          {[22, 34, 46, 58, 70, 82].map((yPos) => (
            <g key={yPos}>
              <rect
                x="26"
                y={yPos}
                width="60"
                height="6.5"
                rx="2"
                fill={`url(#${ribGradId})`}
              />
              <rect
                x="27"
                y={yPos + 0.5}
                width="58"
                height="1"
                rx="0.5"
                fill="rgba(255,255,255,0.16)"
              />
            </g>
          ))}

          {/* Chamfered central spine crease down the sculpted grip */}
          <path
            d="M 46 102 C 44 190, 44 290, 46 398"
            fill="none"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth="1.2"
          />
          <path
            d="M 47.5 102 C 45.5 190, 45.5 290, 47.5 398"
            fill="none"
            stroke="rgba(0,0,0,0.45)"
            strokeWidth="1.2"
          />

          {/* Right outer bevel edge line */}
          <path
            d="M 86 104 C 81 154, 77 204, 78 278 C 79 330, 82 368, 83 402"
            fill="none"
            stroke="rgba(255,255,255,0.06)"
            strokeWidth="1"
          />

          {/* Subtle microphone slot near lower inner edge */}
          <rect x="44" y="384" width="16" height="3" rx="1.5" fill="#0B0D10" />

          {/* Authenticating subtle pulse dot on handset crown */}
          {isConnecting && (
            <circle cx="52" cy="11" r="2.2" fill="#FCD34D">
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
