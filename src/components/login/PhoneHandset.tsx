import * as React from 'react';
import { motion } from 'motion/react';
export function PhoneHandset({
  phoneState,
  hovered,
  offHook,
  shakeTick,
  reducedMotion,
  compact = false,
  onHoverChange,
  onToggleOffHook,
}: {
  phoneState: import('./types').PhoneAuthState;
  hovered: boolean;
  offHook: boolean;
  shakeTick: number;
  reducedMotion: boolean;
  compact?: boolean;
  onHoverChange: (hovered: boolean) => void;
  onToggleOffHook: () => void;
}) {
  const gradientId = React.useId().replace(/:/g, '');
  const failed = phoneState === 'AUTHENTICATION_FAILED';
  const connecting = phoneState === 'AUTHENTICATING';
  return compact ? (
    <motion.button
      type="button"
      onClick={onToggleOffHook}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      aria-pressed={offHook}
      aria-label={offHook ? 'Place handset on hook' : 'Pick up handset'}
      className="group relative flex items-center justify-between w-full px-4 py-2.5 rounded-2xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
      style={{
        background: 'linear-gradient(180deg, #2D333C 0%, #1D2228 60%, #15191E 100%)',
        boxShadow: offHook
          ? '0 10px 22px -6px rgba(190, 18, 60, 0.40), inset 0 1px 0 rgba(255,255,255,0.16)'
          : '0 6px 14px -4px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255,255,255,0.12)',
      }}
      animate={
        reducedMotion
          ? void 0
          : {
              y: offHook ? -3 : hovered ? -1.5 : 0,
              x: failed ? [0, -4, 4, -3, 3, 0] : 0,
            }
      }
      transition={{
        type: 'spring',
        stiffness: 320,
        damping: 22,
      }}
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
        className={`text-[11px] font-medium px-2 py-0.5 rounded-md transition-colors ${offHook ? 'bg-[#be123c]/30 text-[#fda4af]' : 'bg-white/5 text-slate-400 group-hover:text-slate-200'}`}
      >
        {offHook ? 'Place On Hook' : 'Pick Up'}
      </span>
    </motion.button>
  ) : (
    <motion.button
      type="button"
      onClick={onToggleOffHook}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      aria-pressed={offHook}
      aria-label={offHook ? 'Place handset on hook' : 'Pick up handset'}
      className="relative block w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] rounded-[24px] select-none"
      initial={
        !reducedMotion && {
          y: -14,
          opacity: 0.4,
        }
      }
      animate={
        reducedMotion
          ? {
              y: 0,
              x: 0,
              rotate: 0,
              scale: 1,
              opacity: 1,
            }
          : {
              y: offHook ? -14 : hovered ? -7 : 0,
              x: failed ? [0, -4, 4, -3, 3, 0] : offHook ? -6 : 0,
              rotate: offHook ? -3.2 : hovered ? -1.4 : 0,
              scale: offHook ? 1.028 : hovered ? 1.015 : 1,
              opacity: 1,
            }
      }
      transition={
        failed && shakeTick > 0
          ? {
              duration: 0.36,
              ease: 'easeInOut',
            }
          : {
              type: 'spring',
              stiffness: 260,
              damping: 22,
            }
      }
    >
      <svg
        viewBox="0 0 100 600"
        preserveAspectRatio="none"
        className="w-full h-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`${gradientId}-body`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#40464F" />
            <stop offset="9%" stopColor="#2B3037" />
            <stop offset="50%" stopColor="#22262C" />
            <stop offset="88%" stopColor="#1A1D22" />
            <stop offset="100%" stopColor="#0E1013" />
          </linearGradient>
          <linearGradient id={`${gradientId}-sheen`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fff" stopOpacity="0.02" />
            <stop offset="38%" stopColor="#fff" stopOpacity="0.09" />
            <stop offset="100%" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
          <filter id={`${gradientId}-drop`} x="-40%" y="-10%" width="190%" height="130%">
            <feDropShadow
              dx={offHook ? 12 : 5}
              dy={offHook ? 14 : 6}
              stdDeviation={offHook ? 10 : 5}
              floodColor="#000"
              floodOpacity="0.6"
            />
          </filter>
        </defs>
        <g filter={`url(#${gradientId}-drop)`}>
          <path
            d="M7 20 C7 9 11 6 20 5 Q50 1 80 5 C89 6 94 9 94 20 C96 140 93 250 91 330 C90 420 89 500 88 572 C87 588 80 593 68 595 Q50 598 32 595 C20 593 13 588 12 572 C10 480 8 400 8 320 C7 220 6 120 7 20 Z"
            fill={`url(#${gradientId}-body)`}
            stroke={offHook ? '#fb7185' : hovered ? '#8A95A6' : '#4A525D'}
            strokeWidth={offHook ? 1.8 : 1}
            vectorEffect="non-scaling-stroke"
          />
          <rect x="18" y="178" width="64" height="400" rx="20" fill={`url(#${gradientId}-sheen)`} />
          <path
            d="M16 14 C17 70 16 120 15 176 M85 14 C84 70 85 120 86 176"
            fill="none"
            stroke="#fff"
            strokeOpacity="0.14"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
          {[0, 1, 2, 3, 4].map((e) => (
            <g key={e}>
              <rect x="21" y={40 + e * 29} width="58" height="9" rx="2" fill="#07080A" />
              <rect x="21" y={49 + e * 29} width="58" height="2" rx="1" fill="#fff" opacity="0.2" />
            </g>
          ))}
          {connecting && (
            <circle cx="50" cy="20" r="3" fill="#F59E0B">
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
