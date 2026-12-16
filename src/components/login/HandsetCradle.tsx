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
      {/* Shallow angular Mitel 6900-style left handset cradle trough */}
      <div
        className="relative w-[130px] lg:w-[138px] h-[360px] sm:h-[382px] rounded-[12px] p-1.5 transition-shadow duration-300"
        style={{
          background: 'linear-gradient(168deg, #101318 0%, #161A20 55%, #0E1116 100%)',
          boxShadow: glowActive
            ? 'inset 0 6px 16px rgba(0,0,0,0.88), inset 0 0 0 1px rgba(190,18,60,0.45), 0 0 18px rgba(136,19,55,0.22)'
            : 'inset 0 6px 16px rgba(0,0,0,0.88), inset 0 1px 0 rgba(255,255,255,0.05), 0 1px 0 rgba(255,255,255,0.06)',
        }}
      >
        {/* Subtle burgundy cradle highlight when handset is hovered or off-hook */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-1.5 rounded-[10px]"
          style={{
            background:
              'radial-gradient(circle at 50% 48%, rgba(190,18,60,0.20) 0%, rgba(136,19,55,0.05) 55%, transparent 80%)',
          }}
          animate={
            reducedMotion
              ? { opacity: glowActive ? 0.85 : 0 }
              : { opacity: glowActive ? 1 : 0 }
          }
          transition={{ duration: 0.25 }}
        />

        {/* Shallow recessed ear & mouthpiece support pockets */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 right-2.5 top-[42px] h-14 rounded-lg border border-white/[0.05] bg-[#13171D]/90 shadow-[inset_0_2px_6px_rgba(0,0,0,0.8)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 right-2.5 bottom-[54px] h-14 rounded-lg border border-white/[0.05] bg-[#13171D]/90 shadow-[inset_0_2px_6px_rgba(0,0,0,0.8)]"
        />

        {/* Magnetic/mechanical hookswitch tongue revealed when handset lifts off-hook */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 -translate-x-1/2 top-[112px] w-7 h-3.5 rounded-[3px] bg-[#242A33] border border-white/10 shadow-md"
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
          className="pointer-events-none absolute bottom-2 right-4 w-5 h-3 rounded-[3px] bg-[#090B0E] border border-white/10 shadow-inner flex items-center justify-center"
        >
          <span className="w-2 h-1 rounded-full bg-[#1F252E]" />
        </div>

        {/* Corded handset resting in the shallow cradle */}
        <div className="relative z-10 w-full h-full flex items-start justify-center pt-1">
          {children}
        </div>
      </div>
    </div>
  );
}
