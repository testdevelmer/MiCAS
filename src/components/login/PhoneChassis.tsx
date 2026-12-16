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
        mode === 'bootstrap' ? 'max-w-[920px]' : 'max-w-[820px]'
      }`}
      initial={
        reducedMotion || isExiting || isExitingReduced
          ? false
          : { opacity: 0, y: 18, scale: 0.985 }
      }
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: reducedMotion ? 0.01 : 0.72, ease: [0.16, 1, 0.3, 1] }}
    >
      {/* Top-left subtle raised contour molding over handset cradle matching physical IP phone */}
      <motion.div
        aria-hidden="true"
        className="hidden md:block absolute -top-2.5 left-6 w-[178px] h-7 rounded-t-[28px] bg-[#21252B] border-t border-x border-white/10 shadow-[0_-4px_12px_rgba(0,0,0,0.22)]"
        initial={isExiting ? { opacity: 0 } : false}
        animate={{ opacity: hardwareAnimateOpacity }}
        transition={hardwareTransition}
      />

      {/* Main matte charcoal-black wireless IP desk phone chassis */}
      <div className="relative rounded-[28px] sm:rounded-[34px] p-4 sm:p-5 md:p-6 overflow-visible">
        {/* Independent chassis body + shadows + sheen so hardware dissolves while touchscreen stays anchored */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[28px] sm:rounded-[34px] overflow-hidden"
          initial={isExiting ? { opacity: 0 } : false}
          animate={{ opacity: hardwareAnimateOpacity }}
          transition={hardwareTransition}
          style={{
            background:
              'linear-gradient(155deg, #2B3038 0%, #21252B 42%, #191D23 76%, #14181D 100%)',
            boxShadow:
              '0 32px 64px -18px rgba(15, 23, 42, 0.45), 0 12px 26px -10px rgba(15, 23, 42, 0.30), inset 0 1px 1px rgba(255, 255, 255, 0.14), inset 0 -2px 4px rgba(0, 0, 0, 0.65)',
          }}
        >
          {/* Subtle matte plastic micro-grain & mouse-tracked studio sheen */}
          <div
            className="pointer-events-none absolute inset-0 transition-opacity duration-300"
            style={{
              background: `radial-gradient(520px circle at ${sheenPos.x}% ${sheenPos.y}%, rgba(255,255,255,0.06), transparent 60%)`,
            }}
          />

          {/* Beveled outer hairline accent */}
          <div className="pointer-events-none absolute inset-[2px] rounded-[26px] sm:rounded-[32px] border border-white/[0.06]" />
        </motion.div>

        {/* Upper-right Status LED bezel mount */}
        <motion.div
          className="relative z-20 flex items-center justify-between mb-3 md:mb-0 md:block"
          initial={isExiting ? { opacity: 0 } : false}
          animate={{ opacity: hardwareAnimateOpacity }}
          transition={hardwareTransition}
        >
          {/* Mobile compact handset mounted cleanly above touchscreen */}
          <div className="w-full mr-3 md:hidden">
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

          <div className="md:absolute md:top-0 md:right-1">
            <StatusLED
              phoneState={phoneState}
              reducedMotion={reducedMotion}
              pageVisible={pageVisible}
            />
          </div>
        </motion.div>

        {/* Desktop & tablet two-column hardware shell: Left Wireless Handset Dock + Right Touchscreen */}
        <div className="relative z-10 flex flex-col md:flex-row items-stretch gap-5 md:pt-4">
          <motion.div
            className="hidden md:flex flex-col items-center justify-center w-[166px] lg:w-[178px] shrink-0"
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

          {/* Right touchscreen bezel + display (kept at opacity 1 during Phase 2) */}
          <div className="flex-1 min-w-0 flex items-stretch">{children}</div>
        </div>
      </div>
    </motion.div>
  );
}
