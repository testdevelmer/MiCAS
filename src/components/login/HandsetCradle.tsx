import { motion } from 'motion/react';
import type { ReactNode } from 'react';

interface HandsetCradleProps {
  hovered: boolean;
  offHook: boolean;
  reducedMotion: boolean;
  children: ReactNode;
}

export function HandsetCradle({
  hovered,
  offHook,
  reducedMotion,
  children,
}: HandsetCradleProps) {
  const glowActive = hovered || offHook;

  return (
    <div className="relative flex flex-col items-center justify-center w-full h-full py-2">
      {/* Recessed physical handset cradle trough */}
      <div
        className="relative w-[132px] sm:w-[144px] h-[396px] sm:h-[430px] rounded-[28px] p-2 transition-shadow duration-300"
        style={{
          background: 'linear-gradient(160deg, #101318 0%, #171B21 55%, #11151A 100%)',
          boxShadow: glowActive
            ? 'inset 0 8px 20px rgba(0,0,0,0.85), inset 0 0 0 1px rgba(190,18,60,0.52), 0 0 24px rgba(136,19,55,0.28)'
            : 'inset 0 8px 20px rgba(0,0,0,0.85), inset 0 1px 0 rgba(255,255,255,0.06), 0 1px 0 rgba(255,255,255,0.08)',
        }}
      >
        {/* Subtle burgundy cradle backlight when handset is hovered or lifted */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-2 rounded-[22px]"
          style={{
            background:
              'radial-gradient(circle at 50% 50%, rgba(190,18,60,0.24) 0%, rgba(136,19,55,0.06) 55%, transparent 80%)',
          }}
          animate={
            reducedMotion
              ? { opacity: glowActive ? 0.85 : 0 }
              : { opacity: glowActive ? 1 : 0 }
          }
          transition={{ duration: 0.25 }}
        />

        {/* Top & bottom sculpted cradle rest brackets */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 right-2.5 top-[58px] h-16 rounded-2xl border border-white/[0.06] bg-[#1A1F26]/90 shadow-[inset_0_2px_6px_rgba(0,0,0,0.75)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 right-2.5 bottom-[54px] h-16 rounded-2xl border border-white/[0.06] bg-[#1A1F26]/90 shadow-[inset_0_2px_6px_rgba(0,0,0,0.75)] flex items-end justify-center pb-2.5 gap-2"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-amber-300/50 border border-black/70" />
          <span className="w-1.5 h-1.5 rounded-full bg-amber-300/50 border border-black/70" />
        </div>

        {/* Hookswitch plunger visible cleanly when handset is lifted Off Hook */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 -translate-x-1/2 top-[134px] w-7 h-4 rounded-md bg-[#2A313B] border border-white/10 shadow-md"
          animate={
            reducedMotion
              ? { opacity: offHook ? 1 : 0.25 }
              : {
                  y: offHook ? -4 : 0,
                  opacity: offHook ? 1 : 0.25,
                }
          }
          transition={{ type: 'spring', stiffness: 320, damping: 22 }}
        >
          <span
            className={`block mx-auto mt-1 w-2 h-1 rounded-full ${
              offHook ? 'bg-[#fb7185] shadow-[0_0_6px_#fb7185]' : 'bg-slate-600'
            }`}
          />
        </motion.div>

        {/* Handset rests cleanly above the cradle */}
        <div className="relative z-10 w-full h-full flex items-center justify-center">
          {children}
        </div>
      </div>
    </div>
  );
}
