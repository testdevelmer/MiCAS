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
    <div className="relative flex flex-col items-center justify-center w-full h-full">
      {/* Left cradle bay with recessed speaker dot-matrix grille echoing the 6940 reference */}
      <div
        className="relative w-[132px] lg:w-[144px] h-full min-h-[418px] rounded-[12px] p-1.5 transition-shadow duration-300 overflow-visible"
        style={{
          background: 'linear-gradient(170deg, #13161B 0%, #191D23 55%, #101318 100%)',
          boxShadow: glowActive
            ? 'inset 0 6px 18px rgba(0,0,0,0.86), inset 0 0 0 1px rgba(190,18,60,0.48), 0 0 20px rgba(136,19,55,0.22)'
            : 'inset 0 6px 18px rgba(0,0,0,0.88), inset 0 1px 0 rgba(255,255,255,0.05), 0 1px 0 rgba(255,255,255,0.06)',
        }}
      >
        {/* Perforated acoustic speaker grille tucked beside the handset cradle */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-1.5 top-[152px] w-11 h-[156px] rounded-md opacity-75"
          style={{
            backgroundImage: 'radial-gradient(circle, #06080A 1.15px, transparent 1.25px)',
            backgroundSize: '5.5px 5.5px',
          }}
        />

        {/* Subtle burgundy backlight when handset is hovered or lifted off-hook */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-1.5 rounded-[10px]"
          style={{
            background:
              'radial-gradient(circle at 45% 45%, rgba(190,18,60,0.22) 0%, rgba(136,19,55,0.06) 55%, transparent 80%)',
          }}
          animate={
            reducedMotion
              ? { opacity: glowActive ? 0.85 : 0 }
              : { opacity: glowActive ? 1 : 0 }
          }
          transition={{ duration: 0.25 }}
        />

        {/* Upper & lower contoured cradle pockets */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-2 right-4 top-[36px] h-14 rounded-lg border border-white/[0.05] bg-[#101318]/90 shadow-[inset_0_2px_6px_rgba(0,0,0,0.8)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-2 right-4 bottom-[54px] h-14 rounded-lg border border-white/[0.05] bg-[#101318]/90 shadow-[inset_0_2px_6px_rgba(0,0,0,0.8)]"
        />

        {/* Hookswitch plunger visible under the upper cradle rest */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute left-[42%] -translate-x-1/2 top-[112px] w-6 h-3.5 rounded-[3px] bg-[#252B34] border border-white/10 shadow-md"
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
            className={`block mx-auto mt-1 w-2.5 h-1 rounded-full ${
              offHook ? 'bg-[#fb7185] shadow-[0_0_6px_#fb7185]' : 'bg-slate-600'
            }`}
          />
        </motion.div>

        {/* Bottom cord entry socket into the desk phone base */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-2.5 left-1/2 -translate-x-1/2 w-5 h-2.5 rounded-[3px] bg-[#080A0D] border border-white/10 shadow-inner"
        />

        {/* Corded handset resting vertically on the left */}
        <div className="relative z-10 w-full h-full flex items-center justify-start pl-0.5">
          {children}
        </div>
      </div>
    </div>
  );
}
