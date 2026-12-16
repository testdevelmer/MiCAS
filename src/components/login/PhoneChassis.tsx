import {
  ArrowLeftRight,
  Headphones,
  MicOff,
  Pause,
  PhoneOff,
  RotateCw,
  Settings,
  User,
  Voicemail,
  Volume1,
  Volume2,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { HandsetCradle } from './HandsetCradle.tsx';
import { PhoneHandset } from './PhoneHandset.tsx';
import { StatusLED } from './StatusLED.tsx';
import type { AuthTransitionMode, PhoneAuthState } from './types.ts';

interface PhoneChassisProps {
  phoneState: PhoneAuthState;
  mode: 'bootstrap' | 'login';
  hovered: boolean;
  offHook: boolean;
  shakeTick: number;
  reducedMotion: boolean;
  pageVisible: boolean;
  transitionMode?: AuthTransitionMode;
  onHoverChange: (hovered: boolean) => void;
  onToggleOffHook: () => void;
  children: ReactNode;
}

const DIALPAD_KEYS = [
  { digit: '1', letters: '' },
  { digit: '2', letters: 'ABC' },
  { digit: '3', letters: 'DEF' },
  { digit: '4', letters: 'GHI' },
  { digit: '5', letters: 'JKL', bump: true },
  { digit: '6', letters: 'MNO' },
  { digit: '7', letters: 'PQRS' },
  { digit: '8', letters: 'TUV' },
  { digit: '9', letters: 'WXYZ' },
  { digit: '*', letters: '' },
  { digit: '0', letters: '' },
  { digit: '#', letters: '' },
];

export function PhoneChassis({
  phoneState,
  mode,
  hovered,
  offHook,
  shakeTick,
  reducedMotion,
  pageVisible,
  transitionMode = 'none',
  onHoverChange,
  onToggleOffHook,
  children,
}: PhoneChassisProps) {
  const [sheenPos, setSheenPos] = useState({ x: 50, y: 20 });

  const isEntering = transitionMode === 'entering';
  const isEnteringReduced = transitionMode === 'entering-reduced';
  const isExiting = transitionMode === 'exiting';
  const isExitingReduced = transitionMode === 'exiting-reduced';

  const hardwareAnimateOpacity = isEntering || isEnteringReduced ? 0 : 1;
  const hardwareTransition = isEntering
    ? { duration: 0.35, delay: 0.15, ease: [0.22, 1, 0.36, 1] as const }
    : isEnteringReduced || isExitingReduced
      ? { duration: 0.16, ease: 'easeOut' as const }
      : isExiting
        ? { duration: 0.36, delay: 0.46, ease: [0.16, 1, 0.3, 1] as const }
        : { duration: 0.25, ease: 'easeOut' as const };

  function handlePointerMove(e: MouseEvent<HTMLDivElement>) {
    if (reducedMotion || transitionMode !== 'none') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / Math.max(rect.width, 1)) * 100);
    const y = Math.round(((e.clientY - rect.top) / Math.max(rect.height, 1)) * 100);
    setSheenPos({ x, y });
  }

  return (
    <motion.div
      onMouseMove={handlePointerMove}
      className={`relative w-full mx-auto transition-[max-width] duration-300 ${
        mode === 'bootstrap' ? 'max-w-[900px]' : 'max-w-[830px]'
      }`}
      initial={
        reducedMotion || isExiting || isExitingReduced
          ? false
          : { opacity: 0, y: 16, scale: 0.988 }
      }
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: reducedMotion ? 0.01 : 0.68, ease: [0.16, 1, 0.3, 1] }}
    >
      {/* Subtle angled rear desk-stand leg silhouette visible on desktop right edge */}
      <motion.div
        aria-hidden="true"
        className="hidden md:block pointer-events-none absolute -right-2.5 bottom-7 w-4 h-28 rounded-r-lg bg-gradient-to-b from-[#2A2F37] to-[#12151A] border border-white/10 shadow-[4px_8px_16px_rgba(0,0,0,0.45)]"
        initial={isExiting ? { opacity: 0 } : false}
        animate={{ opacity: hardwareAnimateOpacity }}
        transition={hardwareTransition}
      />

      {/* Main matte-charcoal Mitel 6900-series (6940w-style) touchscreen desk phone chassis */}
      <div className="relative rounded-[14px] sm:rounded-[18px] p-2 sm:p-2.5 overflow-visible">
        {/* Independent chassis body so hardware dissolves cleanly while touchscreen stays anchored */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[14px] sm:rounded-[18px] overflow-hidden"
          initial={isExiting ? { opacity: 0 } : false}
          animate={{ opacity: hardwareAnimateOpacity }}
          transition={hardwareTransition}
          style={{
            background:
              'linear-gradient(164deg, #272B32 0%, #1C2026 42%, #14181D 84%, #0E1115 100%)',
            boxShadow:
              '0 28px 56px -18px rgba(10, 15, 28, 0.56), 0 10px 24px -10px rgba(10, 15, 28, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -2px 5px rgba(0, 0, 0, 0.72)',
          }}
        >
          {/* Directional matte plastic micro-sheen */}
          <div
            className="pointer-events-none absolute inset-0 transition-opacity duration-300"
            style={{
              background: `radial-gradient(560px circle at ${sheenPos.x}% ${sheenPos.y}%, rgba(255,255,255,0.055), transparent 62%)`,
            }}
          />
          <div className="pointer-events-none absolute inset-[2px] rounded-[12px] sm:rounded-[16px] border border-white/[0.06]" />
        </motion.div>

        {/* Mobile compact corded handset bar + top-right MWI Light Bar */}
        <motion.div
          className="relative z-20 flex items-center justify-between gap-3 mb-2 md:hidden"
          initial={isExiting ? { opacity: 0 } : false}
          animate={{ opacity: hardwareAnimateOpacity }}
          transition={hardwareTransition}
        >
          <div className="w-full">
            <PhoneHandset
              phoneState={phoneState}
              hovered={hovered}
              offHook={offHook}
              shakeTick={shakeTick}
              reducedMotion={reducedMotion}
              compact
              onHoverChange={onHoverChange}
              onToggleOffHook={onToggleOffHook}
            />
          </div>
          <StatusLED
            phoneState={phoneState}
            reducedMotion={reducedMotion}
            pageVisible={pageVisible}
          />
        </motion.div>

        {/* Two-column desktop deck matching the reference photo:
            [Left Vertical Handset + Speaker Grille] | [Right Edge-to-Edge Touchscreen + Brushed Silver Trim + Lower Keypad Deck] */}
        <div className="relative z-10 flex flex-col md:flex-row items-stretch gap-3">
          {/* Left sculpted corded handset & perforated speaker bay */}
          <motion.div
            className="hidden md:flex flex-col items-center justify-center w-[134px] lg:w-[146px] shrink-0"
            initial={isExiting ? { opacity: 0 } : false}
            animate={{ opacity: hardwareAnimateOpacity }}
            transition={hardwareTransition}
          >
            <HandsetCradle
              hovered={hovered}
              offHook={offHook}
              reducedMotion={reducedMotion}
            >
              <PhoneHandset
                phoneState={phoneState}
                hovered={hovered}
                offHook={offHook}
                shakeTick={shakeTick}
                reducedMotion={reducedMotion}
                onHoverChange={onHoverChange}
                onToggleOffHook={onToggleOffHook}
              />
            </HandsetCradle>
          </motion.div>

          {/* Right stack: Upper Glossy Touchscreen Bezel + Brushed Silver Accent + Lower Keypad Deck */}
          <div className="flex-1 min-w-0 flex flex-col">
            {/* Upper Glossy Black Edge-to-Edge Display Housing */}
            <div className="relative rounded-t-[10px] rounded-b-[4px] bg-[#07090C] p-1.5 border border-white/[0.08] shadow-[inset_0_2px_8px_rgba(0,0,0,0.9)] flex-1 flex flex-col min-w-0">
              {/* Top glossy bezel header with desktop top-right MWI Light Bar */}
              <motion.div
                className="hidden md:flex items-center justify-between px-2 pb-1"
                initial={isExiting ? { opacity: 0 } : false}
                animate={{ opacity: hardwareAnimateOpacity }}
                transition={hardwareTransition}
              >
                <div className="flex items-center gap-1.5 select-none" aria-hidden="true">
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-600/70" />
                  <span className="text-[9px] font-mono uppercase tracking-[0.2em] text-slate-400/75">
                    MiCAS Touch Console
                  </span>
                </div>

                <StatusLED
                  phoneState={phoneState}
                  reducedMotion={reducedMotion}
                  pageVisible={pageVisible}
                />
              </motion.div>

              {/* Center LCD display slot (stays anchored at opacity 1 for FLIP transition) */}
              <div className="flex-1 min-w-0 flex items-stretch">{children}</div>
            </div>

            {/* Brushed metallic silver trim strip separating upper display from lower keypad deck */}
            <motion.div
              aria-hidden="true"
              className="hidden md:block h-[2px] w-full my-1 rounded-full"
              style={{
                background:
                  'linear-gradient(90deg, rgba(100,116,139,0.5) 0%, rgba(226,232,240,0.88) 45%, rgba(148,163,184,0.65) 100%)',
              }}
              initial={isExiting ? { opacity: 0 } : false}
              animate={{ opacity: hardwareAnimateOpacity }}
              transition={hardwareTransition}
            />

            {/* Lower Hardware Keypad Deck directly below display (decorative only, non-focusable) */}
            <motion.div
              aria-hidden="true"
              className="hidden md:grid grid-cols-[1fr_2.45fr_1fr] gap-2.5 lg:gap-3.5 px-2.5 py-1 rounded-[10px] bg-[#191D23]/95 border border-white/[0.06] shadow-[inset_0_2px_8px_rgba(0,0,0,0.6)] select-none pointer-events-none"
              initial={isExiting ? { opacity: 0 } : false}
              animate={{ opacity: hardwareAnimateOpacity }}
              transition={hardwareTransition}
            >
              {/* Left 4 function keys + bottom wide Volume (- / +) rocker */}
              <div className="grid grid-rows-5 gap-1">
                <div className="h-[18px] rounded-[4px] bg-gradient-to-b from-[#2E343D] to-[#1D2127] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.6)] grid place-items-center text-slate-300">
                  <User className="w-3 h-3" />
                </div>
                <div className="h-[18px] rounded-[4px] bg-gradient-to-b from-[#2E343D] to-[#1D2127] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.6)] grid place-items-center text-slate-300">
                  <ArrowLeftRight className="w-3 h-3" />
                </div>
                <div className="h-[18px] rounded-[4px] bg-gradient-to-b from-[#2E343D] to-[#1D2127] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.6)] grid place-items-center text-slate-300">
                  <Voicemail className="w-3 h-3" />
                </div>
                <div className="h-[18px] rounded-[4px] bg-gradient-to-b from-[#2E343D] to-[#1D2127] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.6)] grid place-items-center text-slate-300">
                  <Settings className="w-3 h-3" />
                </div>
                <div className="h-[18px] rounded-[4px] bg-gradient-to-b from-[#2E343D] to-[#1D2127] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.6)] flex items-center justify-around px-2 text-slate-300">
                  <Volume1 className="w-3 h-3" />
                  <span className="h-2.5 w-px bg-white/10" />
                  <Volume2 className="w-3 h-3" />
                </div>
              </div>

              {/* Center 3x4 DTMF Dialpad */}
              <div className="grid grid-cols-3 grid-rows-4 gap-1">
                {DIALPAD_KEYS.map((key) => (
                  <div
                    key={key.digit}
                    className="relative h-full min-h-[22px] rounded-[4px] bg-gradient-to-b from-[#303640] to-[#1E2229] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_2px_3px_rgba(0,0,0,0.55)] flex items-center justify-center gap-1 px-1.5 leading-none"
                  >
                    <span className="text-[11px] font-semibold text-slate-100 font-mono">
                      {key.digit}
                    </span>
                    {key.letters && (
                      <span className="text-[7px] tracking-[0.06em] text-slate-400 font-medium">
                        {key.letters}
                      </span>
                    )}
                    {key.bump && (
                      <span className="absolute bottom-[2.5px] left-1/2 -translate-x-1/2 w-2 h-[1.5px] rounded-full bg-slate-400/60" />
                    )}
                  </div>
                ))}
              </div>

              {/* Right 5 call-control keys (Goodbye/Red, Redial, Hold, Mute, Speaker/Headset) */}
              <div className="grid grid-rows-5 gap-1">
                <div className="h-[18px] rounded-[4px] bg-gradient-to-b from-[#2E343D] to-[#1D2127] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.6)] grid place-items-center text-rose-500">
                  <PhoneOff className="w-3 h-3" />
                </div>
                <div className="h-[18px] rounded-[4px] bg-gradient-to-b from-[#2E343D] to-[#1D2127] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.6)] grid place-items-center text-slate-300">
                  <RotateCw className="w-3 h-3" />
                </div>
                <div className="h-[18px] rounded-[4px] bg-gradient-to-b from-[#2E343D] to-[#1D2127] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.6)] grid place-items-center text-slate-300">
                  <Pause className="w-3 h-3" />
                </div>
                <div className="h-[18px] rounded-[4px] bg-gradient-to-b from-[#2E343D] to-[#1D2127] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.6)] grid place-items-center text-slate-300">
                  <MicOff className="w-3 h-3" />
                </div>
                <div className="h-[18px] rounded-[4px] bg-gradient-to-b from-[#2E343D] to-[#1D2127] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.6)] flex items-center justify-center gap-1 text-slate-300">
                  <Volume2 className="w-3 h-3" />
                  <span className="text-[8px] text-slate-500">/</span>
                  <Headphones className="w-2.5 h-2.5" />
                </div>
              </div>
            </motion.div>
          </div>
        </div>
      </div>
    </motion.div>
  );
}
