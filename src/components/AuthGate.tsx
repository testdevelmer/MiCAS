import { motion } from 'motion/react';
import { useState } from 'react';
import type { SessionUser } from '../types/smdr.ts';
import { AnimatedBackground } from './login/AnimatedBackground.tsx';
import { PhoneChassis } from './login/PhoneChassis.tsx';
import { PhoneTouchscreen } from './login/PhoneTouchscreen.tsx';
import {
  useAuthenticationState,
  useHandsetInteraction,
  usePageVisibility,
  usePhoneSound,
  useReducedMotion,
} from './login/hooks.ts';
import type { AreaCodeOption } from './login/types.ts';

interface AuthGateProps {
  needsBootstrap: boolean;
  envPasscodeActive: boolean;
  enterpriseName: string;
  defaultPbxLocation?: string;
  defaultPbxHomeAreaCode?: string;
  defaultPbxIpAddress?: string;
  defaultPbxSmdrPort?: number;
  areaCodes?: AreaCodeOption[];
  sessionNotice?: string;
  onAuthenticated: (user: SessionUser, enterpriseName?: string) => void;
}

export function AuthGate({
  needsBootstrap,
  envPasscodeActive,
  enterpriseName,
  defaultPbxLocation,
  defaultPbxHomeAreaCode,
  defaultPbxIpAddress,
  defaultPbxSmdrPort,
  areaCodes,
  sessionNotice,
  onAuthenticated,
}: AuthGateProps) {
  const [mode, setMode] = useState<'bootstrap' | 'login'>(needsBootstrap ? 'bootstrap' : 'login');
  const [inputFocused, setInputFocused] = useState(false);

  const reducedMotion = useReducedMotion();
  const pageVisible = usePageVisibility();
  const { soundEnabled, toggleSound, playTone } = usePhoneSound();
  const handset = useHandsetInteraction(reducedMotion);

  const auth = useAuthenticationState({
    reducedMotion,
    offHook: handset.offHook,
    inputFocused,
    onAuthenticated,
    onSoundCue: playTone,
  });

  function handleToggleOffHook() {
    const nextOffHook = !handset.offHook;
    handset.toggleOffHook();
    playTone(nextOffHook ? 'pickup' : 'hangup');
  }

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden flex items-center justify-center px-4 pt-8 pb-14 sm:px-6 md:pt-10 md:pb-24">
      <AnimatedBackground
        phoneState={auth.phoneState}
        reducedMotion={reducedMotion}
        pageVisible={pageVisible}
      />

      <motion.main
        aria-label="MiCAS IP Phone Login"
        className="relative z-10 w-full flex flex-col items-center justify-center"
        animate={
          auth.phoneState === 'AUTHENTICATED' && !reducedMotion
            ? { scale: 1.02, opacity: 0.96 }
            : { scale: 1, opacity: 1 }
        }
        transition={{ duration: 0.38, ease: [0.16, 1, 0.3, 1] }}
      >
        <PhoneChassis
          phoneState={auth.phoneState}
          mode={mode}
          hovered={handset.hovered}
          offHook={handset.offHook}
          shakeTick={auth.shakeTick}
          reducedMotion={reducedMotion}
          pageVisible={pageVisible}
          onHoverChange={handset.setHovered}
          onToggleOffHook={handleToggleOffHook}
        >
          <PhoneTouchscreen
            needsBootstrap={needsBootstrap}
            envPasscodeActive={envPasscodeActive}
            enterpriseName={enterpriseName}
            defaultPbxLocation={defaultPbxLocation}
            defaultPbxHomeAreaCode={defaultPbxHomeAreaCode}
            defaultPbxIpAddress={defaultPbxIpAddress}
            defaultPbxSmdrPort={defaultPbxSmdrPort}
            areaCodes={areaCodes}
            sessionNotice={sessionNotice}
            mode={mode}
            onModeChange={(nextMode) => {
              auth.clearErrorState();
              setMode(nextMode);
            }}
            phoneState={auth.phoneState}
            error={auth.error}
            shakeTick={auth.shakeTick}
            submitting={auth.submitting}
            offHook={handset.offHook}
            reducedMotion={reducedMotion}
            pageVisible={pageVisible}
            soundEnabled={soundEnabled}
            onToggleSound={toggleSound}
            onInputFocusChange={setInputFocused}
            onClearError={auth.clearErrorState}
            onValidationError={auth.triggerValidationError}
            onSubmitLogin={auth.submitLogin}
            onSubmitBootstrap={auth.submitBootstrap}
          />
        </PhoneChassis>

        <p className="mt-10 md:mt-20 text-[11px] text-slate-500 dark:text-slate-400 text-center select-none">
          Develop by: elmertech.work
        </p>
      </motion.main>
    </div>
  );
}
