import { Check } from 'lucide-react';
import { motion } from 'motion/react';

interface LoginTransitionProps {
  visible: boolean;
  reducedMotion: boolean;
}

export function LoginTransition({ visible, reducedMotion }: LoginTransitionProps) {
  if (!visible) return null;

  return (
    <motion.div
      role="status"
      aria-live="polite"
      className="absolute inset-0 z-30 flex flex-col items-center justify-center rounded-[18px] bg-white/95 dark:bg-[#160c13]/95 backdrop-blur-sm"
      initial={reducedMotion ? false : { opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: reducedMotion ? 0.01 : 0.25, ease: [0.16, 1, 0.3, 1] }}
    >
      <motion.div
        className="w-14 h-14 rounded-full bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center mb-3 shadow-[0_0_24px_rgba(34,197,94,0.28)]"
        initial={reducedMotion ? false : { scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 320, damping: 20 }}
      >
        <Check className="w-7 h-7 text-emerald-600 dark:text-emerald-400 stroke-[2.5]" aria-hidden="true" />
      </motion.div>
      <p className="text-base font-bold text-slate-900 dark:text-slate-100 font-display tracking-tight">
        Connected
      </p>
      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
        Launching MiCAS workspace...
      </p>
    </motion.div>
  );
}
