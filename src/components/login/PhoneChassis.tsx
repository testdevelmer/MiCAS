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
  submitting: boolean;
  showPassword: boolean;
  showForgotHelp: boolean;
  soundEnabled: boolean;
  transitionMode?: AuthTransitionMode;
  onHoverChange: (hovered: boolean) => void;
  onToggleOffHook: () => void;
  onSoftkeySubmit: () => void;
  onSoftkeyTogglePassword: () => void;
  onSoftkeyClear: () => void;
  onSoftkeyToggleHelp: () => void;
  onSoftkeyToggleSound: () => void;
  children: ReactNode;
}

const LEFT_PROG_KEYS = [
  { id: 'L1', active: true },
  { id: 'L2', active: false },
  { id: 'L3', active: false },
  { id: 'L4', active: false },
  { id: 'L5', active: false },
];

const RIGHT_PROG_KEYS = [
  { id: 'R1', active: false },
  { id: 'R2', active: false },
  { id: 'R3', active: false },
  { id: 'R4', active: false },
  { id: 'R5', active: false },
];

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
  { digit: '0', letters: '+' },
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
  submitting,
  showPassword,
  showForgotHelp,
  soundEnabled,
  transitionMode = 'none',
  onHoverChange,
  onToggleOffHook,
  onSoftkeySubmit,
  onSoftkeyTogglePassword,
  onSoftkeyClear,
  onSoftkeyToggleHelp,
  onSoftkeyToggleSound,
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
        mode === 'bootstrap'
          ? 'max-w-[840px] min-[1200px]:max-w-[1120px]'
          : 'max-w-[760px] min-[1200px]:max-w-[1040px]'
      }`}
      initial={
        reducedMotion || isExiting || isExitingReduced
          ? false
          : { opacity: 0, y: 16, scale: 0.988 }
      }
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: reducedMotion ? 0.01 : 0.68, ease: [0.16, 1, 0.3, 1] }}
    >
      {/* Main angular matte-black Mitel 6900-series (6930w-inspired) desk phone chassis */}
      <div className="relative rounded-[14px] sm:rounded-[18px] p-3 sm:p-4 overflow-visible">
        {/* Independent angular low-profile hardware shell so chassis dissolves cleanly while display expands */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[14px] sm:rounded-[18px] overflow-hidden"
          initial={isExiting ? { opacity: 0 } : false}
          animate={{ opacity: hardwareAnimateOpacity }}
          transition={hardwareTransition}
          style={{
            background:
              'linear-gradient(162deg, #252A31 0%, #1B1F25 40%, #13161B 82%, #0E1115 100%)',
            boxShadow:
              '0 28px 58px -18px rgba(10, 15, 28, 0.56), 0 10px 24px -10px rgba(10, 15, 28, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -2px 5px rgba(0, 0, 0, 0.72)',
          }}
        >
          {/* Directional matte polycarbonate micro-sheen */}
          <div
            className="pointer-events-none absolute inset-0 transition-opacity duration-300"
            style={{
              background: `radial-gradient(560px circle at ${sheenPos.x}% ${sheenPos.y}%, rgba(255,255,255,0.055), transparent 62%)`,
            }}
          />

          {/* Crisp chamfered inner bezel ridge */}
          <div className="pointer-events-none absolute inset-[2px] rounded-[12px] sm:rounded-[16px] border border-white/[0.06]" />
        </motion.div>

        {/* Top hardware strip: Mobile compact corded handset bar + top-right MWI Light Bar */}
        <motion.div
          className="relative z-20 flex items-center justify-between gap-3 mb-2.5 md:mb-2"
          initial={isExiting ? { opacity: 0 } : false}
          animate={{ opacity: hardwareAnimateOpacity }}
          transition={hardwareTransition}
        >
          <div className="w-full md:hidden">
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

          <div className="hidden md:flex items-center gap-2 pl-1 select-none" aria-hidden="true">
            <span className="h-1.5 w-1.5 rounded-full bg-slate-500/50" />
            <span className="text-[10px] font-mono uppercase tracking-[0.18em] text-slate-400/75">
              Enterprise IP Telephony
            </span>
          </div>

          <StatusLED
            phoneState={phoneState}
            reducedMotion={reducedMotion}
            pageVisible={pageVisible}
          />
        </motion.div>

        {/* Three-zone Mitel 6930w-inspired desk phone deck:
            [Left Corded Handset Cradle] | [Center Display + Side Programmable Keys + Bottom Softkeys] | [>=1200px Nav Cluster + Dialpad] */}
        <div className="relative z-10 flex flex-col md:flex-row items-stretch gap-3 lg:gap-4">
          {/* Left shallow cradle & curved corded matte-black handset */}
          <motion.div
            className="hidden md:flex flex-col items-center justify-center w-[136px] lg:w-[144px] shrink-0"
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

          {/* Center Display Module: Side Programmable Keys + LCD Display + Softkey Row */}
          <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
            <div className="flex items-stretch gap-1.5 rounded-[12px] bg-[#0B0E12] p-1.5 border border-white/[0.08] shadow-[inset_0_2px_8px_rgba(0,0,0,0.85),0_1px_0_rgba(255,255,255,0.06)] flex-1 min-w-0">
              {/* Left programmable self-labeling keys (decorative only, non-focusable) */}
              <motion.div
                aria-hidden="true"
                className="hidden sm:flex flex-col justify-between py-4 px-0.5 w-5 shrink-0 select-none pointer-events-none"
                initial={isExiting ? { opacity: 0 } : false}
                animate={{ opacity: hardwareAnimateOpacity }}
                transition={hardwareTransition}
              >
                {LEFT_PROG_KEYS.map((key) => (
                  <div
                    key={key.id}
                    className="h-7 w-full rounded-[4px] bg-gradient-to-b from-[#262B33] to-[#161A20] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.65)] flex items-center justify-end pr-1"
                  >
                    <span
                      className={`w-1 h-2.5 rounded-full ${
                        key.active
                          ? 'bg-emerald-400/90 shadow-[0_0_5px_rgba(52,211,153,0.75)]'
                          : 'bg-slate-600/60'
                      }`}
                    />
                  </div>
                ))}
              </motion.div>

              {/* Center LCD display slot (stays anchored at opacity 1 for FLIP transition) */}
              <div className="flex-1 min-w-0 flex items-stretch">{children}</div>

              {/* Right programmable self-labeling keys (decorative only, non-focusable) */}
              <motion.div
                aria-hidden="true"
                className="hidden sm:flex flex-col justify-between py-4 px-0.5 w-5 shrink-0 select-none pointer-events-none"
                initial={isExiting ? { opacity: 0 } : false}
                animate={{ opacity: hardwareAnimateOpacity }}
                transition={hardwareTransition}
              >
                {RIGHT_PROG_KEYS.map((key) => (
                  <div
                    key={key.id}
                    className="h-7 w-full rounded-[4px] bg-gradient-to-b from-[#262B33] to-[#161A20] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.65)] flex items-center justify-start pl-1"
                  >
                    <span className="w-1 h-2.5 rounded-full bg-slate-600/60" />
                  </div>
                ))}
              </motion.div>
            </div>

            {/* Hardware Softkeys under the display: real interactive <button> controls */}
            <motion.div
              role="group"
              aria-label="Phone display softkeys"
              className={`grid gap-1.5 sm:gap-2 pt-0.5 ${
                mode === 'bootstrap' ? 'grid-cols-4' : 'grid-cols-5'
              }`}
              initial={isExiting ? { opacity: 0 } : false}
              animate={{ opacity: hardwareAnimateOpacity }}
              transition={hardwareTransition}
            >
              <button
                type="button"
                onClick={onSoftkeySubmit}
                disabled={submitting}
                className="group relative flex flex-col items-center justify-center py-1.5 px-1 rounded-[7px] bg-gradient-to-b from-[#282D35] to-[#171B21] hover:from-[#303741] hover:to-[#1D2229] active:translate-y-[0.5px] border border-white/12 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_2px_4px_rgba(0,0,0,0.5)] text-[11px] font-semibold text-slate-100 disabled:opacity-55 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                <span
                  aria-hidden="true"
                  className="w-4 h-[2px] rounded-full mb-1 bg-emerald-400/85 group-hover:bg-emerald-300"
                />
                <span className="truncate">{mode === 'bootstrap' ? 'Submit' : 'Sign in'}</span>
              </button>

              <button
                type="button"
                onClick={onSoftkeyTogglePassword}
                aria-pressed={showPassword}
                className="group relative flex flex-col items-center justify-center py-1.5 px-1 rounded-[7px] bg-gradient-to-b from-[#282D35] to-[#171B21] hover:from-[#303741] hover:to-[#1D2229] active:translate-y-[0.5px] border border-white/12 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_2px_4px_rgba(0,0,0,0.5)] text-[11px] font-medium text-slate-200 cursor-pointer transition-colors"
              >
                <span
                  aria-hidden="true"
                  className={`w-4 h-[2px] rounded-full mb-1 ${
                    showPassword ? 'bg-amber-400' : 'bg-slate-500/75 group-hover:bg-slate-300'
                  }`}
                />
                <span className="truncate">{showPassword ? 'Hide' : 'Show'}</span>
              </button>

              <button
                type="button"
                onClick={onSoftkeyClear}
                disabled={submitting}
                className="group relative flex flex-col items-center justify-center py-1.5 px-1 rounded-[7px] bg-gradient-to-b from-[#282D35] to-[#171B21] hover:from-[#303741] hover:to-[#1D2229] active:translate-y-[0.5px] border border-white/12 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_2px_4px_rgba(0,0,0,0.5)] text-[11px] font-medium text-slate-200 disabled:opacity-55 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                <span
                  aria-hidden="true"
                  className="w-4 h-[2px] rounded-full mb-1 bg-slate-500/75 group-hover:bg-slate-300"
                />
                <span className="truncate">Clear</span>
              </button>

              {mode === 'login' && (
                <button
                  type="button"
                  onClick={onSoftkeyToggleHelp}
                  aria-expanded={showForgotHelp}
                  aria-controls="micas-forgot-password-help"
                  className="group relative flex flex-col items-center justify-center py-1.5 px-1 rounded-[7px] bg-gradient-to-b from-[#282D35] to-[#171B21] hover:from-[#303741] hover:to-[#1D2229] active:translate-y-[0.5px] border border-white/12 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_2px_4px_rgba(0,0,0,0.5)] text-[11px] font-medium text-slate-200 cursor-pointer transition-colors"
                >
                  <span
                    aria-hidden="true"
                    className={`w-4 h-[2px] rounded-full mb-1 ${
                      showForgotHelp ? 'bg-[#fb7185]' : 'bg-slate-500/75 group-hover:bg-slate-300'
                    }`}
                  />
                  <span className="truncate">Help</span>
                </button>
              )}

              <button
                type="button"
                onClick={onSoftkeyToggleSound}
                aria-pressed={soundEnabled}
                className="group relative flex flex-col items-center justify-center py-1.5 px-1 rounded-[7px] bg-gradient-to-b from-[#282D35] to-[#171B21] hover:from-[#303741] hover:to-[#1D2229] active:translate-y-[0.5px] border border-white/12 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_2px_4px_rgba(0,0,0,0.5)] text-[11px] font-medium text-slate-200 cursor-pointer transition-colors"
              >
                <span
                  aria-hidden="true"
                  className={`w-4 h-[2px] rounded-full mb-1 ${
                    soundEnabled ? 'bg-teal-400' : 'bg-slate-500/75 group-hover:bg-slate-300'
                  }`}
                />
                <span className="truncate">Sound</span>
              </button>
            </motion.div>
          </div>

          {/* Right column (>= 1200px only): Navigation cluster + 3x4 DTMF dialpad (decorative only) */}
          <motion.div
            aria-hidden="true"
            className="hidden min-[1200px]:flex flex-col justify-between w-[204px] shrink-0 rounded-[12px] bg-[#12151A]/90 border border-white/[0.06] p-3 select-none pointer-events-none shadow-[inset_0_2px_8px_rgba(0,0,0,0.65)]"
            initial={isExiting ? { opacity: 0 } : false}
            animate={{ opacity: hardwareAnimateOpacity }}
            transition={hardwareTransition}
          >
            {/* Top Navigation Cluster + Feature Keys */}
            <div className="flex flex-col items-center gap-2.5">
              <div className="flex items-center justify-between w-full gap-2">
                {/* Left quick-feature key pair */}
                <div className="flex flex-col gap-2">
                  <div className="w-8 h-6 rounded-[5px] bg-gradient-to-b from-[#252A33] to-[#171B21] border border-white/10 grid place-items-center">
                    <span className="w-3 h-[2px] rounded-full bg-slate-400/70" />
                  </div>
                  <div className="w-8 h-6 rounded-[5px] bg-gradient-to-b from-[#252A33] to-[#171B21] border border-white/10 grid place-items-center">
                    <span className="w-2.5 h-2.5 rounded-full border border-slate-400/70" />
                  </div>
                </div>

                {/* Circular 4-way navigation ring with center OK key */}
                <div className="relative w-[78px] h-[78px] rounded-full bg-gradient-to-b from-[#262C35] to-[#16191F] border border-white/12 shadow-[inset_0_1px_1px_rgba(255,255,255,0.14),0_4px_10px_rgba(0,0,0,0.55)] grid place-items-center">
                  <span className="absolute top-1.5 text-[8px] font-bold text-slate-400 leading-none">
                    &#9650;
                  </span>
                  <span className="absolute bottom-1.5 text-[8px] font-bold text-slate-400 leading-none">
                    &#9660;
                  </span>
                  <span className="absolute left-1.5 text-[8px] font-bold text-slate-400 leading-none">
                    &#9664;
                  </span>
                  <span className="absolute right-1.5 text-[8px] font-bold text-slate-400 leading-none">
                    &#9654;
                  </span>
                  <div className="w-8 h-8 rounded-full bg-gradient-to-b from-[#1C2027] to-[#101318] border border-white/10 shadow-inner grid place-items-center text-[9px] font-semibold tracking-wider text-slate-300">
                    OK
                  </div>
                </div>

                {/* Right call-control key pair */}
                <div className="flex flex-col gap-2">
                  <div className="w-8 h-6 rounded-[5px] bg-gradient-to-b from-[#252A33] to-[#171B21] border border-white/10 grid place-items-center">
                    <span className="w-2.5 h-2 rounded-[1px] border border-slate-400/70" />
                  </div>
                  <div className="w-8 h-6 rounded-[5px] bg-gradient-to-b from-[#252A33] to-[#171B21] border border-white/10 grid place-items-center">
                    <span className="w-3 h-[2px] rounded-full bg-rose-400/70" />
                  </div>
                </div>
              </div>
            </div>

            {/* 3x4 Enterprise DTMF Dialpad */}
            <div className="grid grid-cols-3 gap-1.5 my-2">
              {DIALPAD_KEYS.map((key) => (
                <div
                  key={key.digit}
                  className="relative h-8 rounded-[5px] bg-gradient-to-b from-[#272C34] to-[#171B21] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_2px_4px_rgba(0,0,0,0.5)] flex flex-col items-center justify-center leading-none"
                >
                  <span className="text-[12px] font-semibold text-slate-200 font-mono">
                    {key.digit}
                  </span>
                  {key.letters && (
                    <span className="text-[7px] tracking-[0.08em] text-slate-400 mt-0.5">
                      {key.letters}
                    </span>
                  )}
                  {key.bump && (
                    <span className="absolute bottom-1 right-1.5 w-1 h-[2px] rounded-full bg-slate-400/55" />
                  )}
                </div>
              ))}
            </div>

            {/* Bottom acoustic speaker grille & volume rocker bar */}
            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="flex flex-col gap-1 flex-1">
                <div className="h-[2px] w-full rounded-full bg-[#090B0E] shadow-[0_1px_0_rgba(255,255,255,0.05)]" />
                <div className="h-[2px] w-full rounded-full bg-[#090B0E] shadow-[0_1px_0_rgba(255,255,255,0.05)]" />
                <div className="h-[2px] w-full rounded-full bg-[#090B0E] shadow-[0_1px_0_rgba(255,255,255,0.05)]" />
              </div>
              <div className="flex items-center rounded-[5px] bg-[#1D2229] border border-white/10 divide-x divide-white/10 text-[10px] font-mono text-slate-400 shrink-0">
                <span className="px-2 py-0.5">&minus;</span>
                <span className="px-2 py-0.5">+</span>
              </div>
            </div>
          </motion.div>
        </div>
      </div>
    </motion.div>
  );
}
