import { motion } from 'motion/react';
import { useLayoutEffect, useState, type RefObject } from 'react';
import type { AuthTransitionMode, TouchscreenRect } from './types.ts';

export interface FlipTransform {
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  scaledRadius: number;
}

export function measureTouchscreenRect(el: HTMLElement | null): TouchscreenRect | null {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  try {
    const rect = el.getBoundingClientRect();
    if (
      !Number.isFinite(rect.top) ||
      !Number.isFinite(rect.left) ||
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      return null;
    }
    return {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    };
  } catch {
    return null;
  }
}

export function computeFlipTransform(
  rect: TouchscreenRect,
  viewport: { width: number; height: number }
): FlipTransform {
  const vw = Math.max(viewport.width, 1);
  const vh = Math.max(viewport.height, 1);
  const sx = Math.min(1, Math.max(0.05, rect.width / vw));
  const sy = Math.min(1, Math.max(0.05, rect.height / vh));
  const minScale = Math.min(sx, sy);
  return {
    tx: rect.left,
    ty: rect.top,
    sx,
    sy,
    scaledRadius: Math.round(18 / minScale),
  };
}

interface LoginTransitionProps {
  transitionMode: AuthTransitionMode;
  originRect: TouchscreenRect | null;
  touchscreenRef: RefObject<HTMLDivElement | null>;
}

/**
 * Neutral, completely data-scrubbed workspace shell used strictly during
 * the initial 0-180ms of intentional logout so zero user or call data
 * remains visible during screen contraction.
 */
function ScrubbedLogoutPlaceholder() {
  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-10 flex glass-canvas pointer-events-none select-none overflow-hidden"
    >
      <div className="hidden md:flex w-[224px] shrink-0 m-[14px] mr-0 rounded-[22px] border border-white/15 bg-white/55 dark:bg-[#160b12]/70 p-4 flex-col gap-4">
        <div className="h-8 rounded-xl bg-black/5 dark:bg-white/5" />
        <div className="space-y-2.5 flex-1">
          <div className="h-7 rounded-lg bg-black/5 dark:bg-white/5" />
          <div className="h-7 rounded-lg bg-black/5 dark:bg-white/5 opacity-75" />
          <div className="h-7 rounded-lg bg-black/5 dark:bg-white/5 opacity-60" />
          <div className="h-7 rounded-lg bg-black/5 dark:bg-white/5 opacity-45" />
        </div>
        <div className="h-14 rounded-xl bg-black/5 dark:bg-white/5" />
      </div>
      <div className="flex-1 flex flex-col p-3.5 md:p-6 gap-4">
        <div className="h-14 rounded-[18px] border border-white/15 bg-white/55 dark:bg-[#160b12]/70" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="h-32 rounded-[20px] border border-white/15 bg-white/55 dark:bg-[#160b12]/70" />
          <div className="h-32 rounded-[20px] border border-white/15 bg-white/55 dark:bg-[#160b12]/70" />
          <div className="h-32 rounded-[20px] border border-white/15 bg-white/55 dark:bg-[#160b12]/70" />
          <div className="h-32 rounded-[20px] border border-white/15 bg-white/55 dark:bg-[#160b12]/70" />
        </div>
        <div className="flex-1 rounded-[20px] border border-white/15 bg-white/50 dark:bg-[#160b12]/65" />
      </div>
    </div>
  );
}

export function LoginTransition({
  transitionMode,
  originRect,
  touchscreenRef,
}: LoginTransitionProps) {
  const [exitTargetRect, setExitTargetRect] = useState<TouchscreenRect | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 800 }
  );

  useLayoutEffect(() => {
    if (typeof window !== 'undefined') {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    }
    if (transitionMode === 'exiting') {
      setExitTargetRect(measureTouchscreenRect(touchscreenRef.current));
    } else {
      setExitTargetRect(null);
    }
  }, [transitionMode, touchscreenRef]);

  if (transitionMode === 'none') return null;

  // Reduced-motion mode: clean minimal crossfade (~180ms)
  if (transitionMode === 'entering-reduced' || transitionMode === 'exiting-reduced') {
    return (
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-50">
        {transitionMode === 'exiting-reduced' && (
          <motion.div
            initial={{ opacity: 1 }}
            animate={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
          >
            <ScrubbedLogoutPlaceholder />
          </motion.div>
        )}
        {transitionMode === 'entering-reduced' && (
          <motion.div
            className="fixed inset-0 glass-canvas"
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 0.88, 0] }}
            transition={{ duration: 0.18, times: [0, 0.4, 1], ease: 'easeOut' }}
          />
        )}
      </div>
    );
  }

  // Forward Phase 3 (300-900ms): FLIP expand touchscreen surface from phone rect -> full viewport
  if (transitionMode === 'entering') {
    if (!originRect) {
      return (
        <motion.div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-50 glass-canvas"
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 0.95, 0] }}
          transition={{ duration: 0.45, delay: 0.25, times: [0, 0.45, 1], ease: 'easeOut' }}
        />
      );
    }

    const flip = computeFlipTransform(originRect, viewport);
    const startTransform = `translate3d(${flip.tx}px, ${flip.ty}px, 0) scale(${flip.sx}, ${flip.sy})`;
    const endTransform = 'translate3d(0px, 0px, 0) scale(1, 1)';

    return (
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-50 overflow-hidden"
      >
        <motion.div
          className="fixed top-0 left-0 w-screen h-[100dvh] origin-top-left glass-canvas border border-teal-400/20 will-change-transform"
          initial={{
            transform: startTransform,
            borderRadius: flip.scaledRadius,
            opacity: 0,
            boxShadow: '0 0 42px rgba(20, 184, 166, 0.24)',
          }}
          animate={{
            transform: [startTransform, startTransform, endTransform, endTransform],
            borderRadius: [flip.scaledRadius, flip.scaledRadius, 0, 0],
            opacity: [0, 1, 1, 0],
            boxShadow: [
              '0 0 42px rgba(20, 184, 166, 0.26)',
              '0 0 36px rgba(20, 184, 166, 0.18)',
              '0 0 0px rgba(20, 184, 166, 0)',
              '0 0 0px rgba(20, 184, 166, 0)',
            ],
          }}
          transition={{
            duration: 0.96,
            times: [0, 0.30, 0.72, 1],
            ease: [0.22, 1, 0.36, 1],
          }}
        >
          {/* Expanding interior surface sheen matching MiCAS touchscreen */}
          <div className="absolute inset-0 bg-gradient-to-br from-white/55 via-white/15 to-transparent dark:from-[#1b0f17]/70 dark:via-[#12090f]/45 dark:to-transparent" />
        </motion.div>
      </div>
    );
  }

  // Reverse Transition on Intentional Logout (0-840ms):
  // 1) Scrubbed neutral shell placeholder fades out (0-180ms)
  // 2) Full-viewport screen contracts smoothly back to touchscreen dimensions (140-620ms)
  const flip = exitTargetRect ? computeFlipTransform(exitTargetRect, viewport) : null;
  const fullTransform = 'translate3d(0px, 0px, 0) scale(1, 1)';
  const phoneTransform = flip
    ? `translate3d(${flip.tx}px, ${flip.ty}px, 0) scale(${flip.sx}, ${flip.sy})`
    : fullTransform;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50 overflow-hidden"
    >
      {/* Scrubbed neutral placeholder immediately replacing sensitive workspace content */}
      <motion.div
        initial={{ opacity: 1 }}
        animate={{ opacity: 0 }}
        transition={{ duration: 0.18, ease: 'easeOut' }}
      >
        <ScrubbedLogoutPlaceholder />
      </motion.div>

      {/* Contracting canvas returning into the IP phone touchscreen */}
      <motion.div
        className="fixed top-0 left-0 w-screen h-[100dvh] origin-top-left glass-canvas border border-white/15 will-change-transform"
        initial={{
          transform: fullTransform,
          borderRadius: 0,
          opacity: 0.92,
        }}
        animate={{
          transform: [fullTransform, fullTransform, phoneTransform, phoneTransform],
          borderRadius: [0, 0, flip ? flip.scaledRadius : 0, flip ? flip.scaledRadius : 0],
          opacity: [0.92, 0.98, 0.95, 0],
        }}
        transition={{
          duration: 0.84,
          times: [0, 0.16, 0.72, 1],
          ease: [0.22, 1, 0.36, 1],
        }}
      >
        <div className="absolute inset-0 bg-gradient-to-br from-white/50 via-white/15 to-transparent dark:from-[#1b0f17]/75 dark:via-[#12090f]/45 dark:to-transparent" />
      </motion.div>
    </div>
  );
}
