import {
  AlertCircle,
  Check,
  Eye,
  EyeOff,
  HelpCircle,
  Loader2,
  Lock,
  PhoneCall,
  RefreshCw,
  ShieldCheck,
  User,
} from 'lucide-react';
import { motion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { AudioWaveform } from './AudioWaveform.tsx';
import { ConnectionIndicator, OfflinePhoneBadge } from './ConnectionIndicator.tsx';
import { REMEMBERED_USERNAME_KEY } from './hooks.ts';
import type { AreaCodeOption, AuthTransitionMode, PhoneAuthState } from './types.ts';

const FALLBACK_PH_AREA_CODES: AreaCodeOption[] = [
  { area_code: '02', area_name: 'Metro Manila / NCR, Rizal, Bacoor, San Pedro', subscriber_length: 8 },
  { area_code: '032', area_name: 'Cebu (Cebu City, Mandaue, Lapu-Lapu)', subscriber_length: 7 },
  { area_code: '033', area_name: 'Iloilo & Guimaras', subscriber_length: 7 },
  { area_code: '034', area_name: 'Negros Occidental (Bacolod)', subscriber_length: 7 },
  { area_code: '035', area_name: 'Negros Oriental (Dumaguete) & Siquijor', subscriber_length: 7 },
  { area_code: '036', area_name: 'Aklan, Antique & Capiz', subscriber_length: 7 },
  { area_code: '038', area_name: 'Bohol (Tagbilaran)', subscriber_length: 7 },
  { area_code: '042', area_name: 'Aurora, Marinduque, Quezon & Romblon', subscriber_length: 7 },
  { area_code: '043', area_name: 'Batangas, Occidental Mindoro & Oriental Mindoro', subscriber_length: 7 },
  { area_code: '044', area_name: 'Bulacan & Nueva Ecija', subscriber_length: 7 },
  { area_code: '045', area_name: 'Pampanga (Angeles, Clark, San Fernando) & Tarlac', subscriber_length: 7 },
  { area_code: '046', area_name: 'Cavite (excl. Bacoor)', subscriber_length: 7 },
  { area_code: '047', area_name: 'Bataan & Zambales (Subic, Olongapo)', subscriber_length: 7 },
  { area_code: '048', area_name: 'Palawan (Puerto Princesa)', subscriber_length: 7 },
  { area_code: '049', area_name: 'Laguna (excl. San Pedro)', subscriber_length: 7 },
  { area_code: '052', area_name: 'Albay (Legazpi) & Catanduanes', subscriber_length: 7 },
  { area_code: '053', area_name: 'Leyte (Tacloban), Southern Leyte & Biliran', subscriber_length: 7 },
  { area_code: '054', area_name: 'Camarines Norte & Camarines Sur (Naga)', subscriber_length: 7 },
  { area_code: '055', area_name: 'Samar, Northern Samar & Eastern Samar', subscriber_length: 7 },
  { area_code: '056', area_name: 'Masbate & Sorsogon', subscriber_length: 7 },
  { area_code: '062', area_name: 'Zamboanga del Sur, Zamboanga Sibugay, Basilan & Zamboanga City', subscriber_length: 7 },
  { area_code: '063', area_name: 'Lanao del Norte (Iligan) & Lanao del Sur', subscriber_length: 7 },
  { area_code: '064', area_name: 'Cotabato, Maguindanao & Sultan Kudarat', subscriber_length: 7 },
  { area_code: '065', area_name: 'Zamboanga del Norte (Dipolog)', subscriber_length: 7 },
  { area_code: '068', area_name: 'Sulu & Tawi-Tawi', subscriber_length: 7 },
  { area_code: '072', area_name: 'La Union (San Fernando)', subscriber_length: 7 },
  { area_code: '074', area_name: 'Benguet (Baguio), Abra, Apayao, Ifugao, Kalinga & Mt. Province', subscriber_length: 7 },
  { area_code: '075', area_name: 'Pangasinan (Dagupan)', subscriber_length: 7 },
  { area_code: '077', area_name: 'Ilocos Norte (Laoag) & Ilocos Sur (Vigan)', subscriber_length: 7 },
  { area_code: '078', area_name: 'Cagayan, Isabela, Batanes, Nueva Vizcaya & Quirino', subscriber_length: 7 },
  { area_code: '082', area_name: 'Davao del Sur (Davao City) & Davao Occidental', subscriber_length: 7 },
  { area_code: '083', area_name: 'South Cotabato (General Santos) & Sarangani', subscriber_length: 7 },
  { area_code: '084', area_name: 'Davao del Norte (Tagum) & Davao de Oro', subscriber_length: 7 },
  { area_code: '085', area_name: 'Agusan del Norte (Butuan) & Agusan del Sur', subscriber_length: 7 },
  { area_code: '086', area_name: 'Surigao del Norte, Surigao del Sur & Dinagat Islands', subscriber_length: 7 },
  { area_code: '087', area_name: 'Davao Oriental (Mati)', subscriber_length: 7 },
  { area_code: '088', area_name: 'Misamis Oriental (Cagayan de Oro), Misamis Occ., Bukidnon & Camiguin', subscriber_length: 7 },
];

const LOCATION_AREA_HINTS: Array<[RegExp, string]> = [
  [/\b(manila|makati|bgc|taguig|ortigas|pasig|quezon city|qc|mandaluyong|pasay|alabang|muntinlupa|paranaque|marikina|caloocan|rizal|bacoor|san pedro|ncr)\b/i, '02'],
  [/\b(cebu|mandaue|lapu-lapu|lapulapu)\b/i, '032'],
  [/\b(iloilo|guimaras)\b/i, '033'],
  [/\b(bacolod|negros occidental)\b/i, '034'],
  [/\b(dumaguete|negros oriental|siquijor)\b/i, '035'],
  [/\b(aklan|kalibo|boracay|antique|capiz|roxas)\b/i, '036'],
  [/\b(bohol|tagbilaran)\b/i, '038'],
  [/\b(lucena|quezon|marinduque|romblon|aurora)\b/i, '042'],
  [/\b(batangas|lipa|mindoro)\b/i, '043'],
  [/\b(bulacan|malolos|nueva ecija|cabanatuan)\b/i, '044'],
  [/\b(pampanga|clark|angeles|tarlac)\b/i, '045'],
  [/\b(cavite|tagaytay|dasmari|imus)\b/i, '046'],
  [/\b(subic|olongapo|zambales|bataan|balanga)\b/i, '047'],
  [/\b(palawan|puerto princesa)\b/i, '048'],
  [/\b(laguna|santa rosa|sta\.?\s*rosa|calamba|bi[nñ]an)\b/i, '049'],
  [/\b(legazpi|albay|catanduanes)\b/i, '052'],
  [/\b(tacloban|leyte|ormoc|biliran)\b/i, '053'],
  [/\b(naga|camarines)\b/i, '054'],
  [/\b(samar|catbalogan|calbayog|borongan)\b/i, '055'],
  [/\b(sorsogon|masbate)\b/i, '056'],
  [/\b(zamboanga|basilan)\b/i, '062'],
  [/\b(iligan|lanao|marawi)\b/i, '063'],
  [/\b(cotabato|maguindanao|sultan kudarat)\b/i, '064'],
  [/\b(dipolog|dapitan)\b/i, '065'],
  [/\b(sulu|jolo|tawi)\b/i, '068'],
  [/\b(la union)\b/i, '072'],
  [/\b(baguio|benguet|abra|apayao|ifugao|kalinga)\b/i, '074'],
  [/\b(pangasinan|dagupan|urdaneta)\b/i, '075'],
  [/\b(laoag|vigan|ilocos)\b/i, '077'],
  [/\b(tuguegarao|cagayan valley|isabela|santiago|batanes|nueva vizcaya|quirino)\b/i, '078'],
  [/\b(davao city|davao del sur)\b/i, '082'],
  [/\b(general santos|gensan|koronadal|south cotabato|sarangani)\b/i, '083'],
  [/\b(tagum|davao del norte|davao de oro)\b/i, '084'],
  [/\b(butuan|agusan)\b/i, '085'],
  [/\b(surigao|dinagat)\b/i, '086'],
  [/\b(mati|davao oriental)\b/i, '087'],
  [/\b(cagayan de oro|cdo|misamis|bukidnon|camiguin)\b/i, '088'],
];

function inferAreaCodeFromLocation(location: string): string | null {
  for (const [pattern, code] of LOCATION_AREA_HINTS) {
    if (pattern.test(location)) return code;
  }
  return null;
}

export interface TouchscreenFormActions {
  submit: () => void;
  clear: () => void;
}

interface PhoneTouchscreenProps {
  needsBootstrap: boolean;
  envPasscodeActive: boolean;
  enterpriseName: string;
  defaultPbxLocation?: string;
  defaultPbxHomeAreaCode?: string;
  defaultPbxIpAddress?: string;
  defaultPbxSmdrPort?: number;
  areaCodes?: AreaCodeOption[];
  sessionNotice?: string;
  mode: 'bootstrap' | 'login';
  onModeChange: (mode: 'bootstrap' | 'login') => void;
  phoneState: PhoneAuthState;
  error: string;
  shakeTick: number;
  submitting: boolean;
  offHook: boolean;
  reducedMotion: boolean;
  pageVisible: boolean;
  soundEnabled: boolean;
  showPassword: boolean;
  onShowPasswordChange: (show: boolean) => void;
  showForgotHelp: boolean;
  onShowForgotHelpChange: (show: boolean) => void;
  transitionMode?: AuthTransitionMode;
  touchscreenRef?: RefObject<HTMLDivElement | null>;
  formActionsRef?: RefObject<TouchscreenFormActions | null>;
  onToggleSound: () => void;
  onInputFocusChange: (focused: boolean) => void;
  onClearError: () => void;
  onValidationError: (msg: string) => void;
  onSubmitLogin: (username: string, password: string) => Promise<void>;
  onSubmitBootstrap: (payload: {
    username: string;
    fullName: string;
    email: string;
    password: string;
    enterpriseName: string;
    pbxLocation: string;
    pbxHomeAreaCode: string;
    pbxIpAddress: string;
    pbxSmdrPort: number;
    clearSampleCalls: boolean;
  }) => Promise<void>;
}

function readRememberedUsername(): { username: string; remembered: boolean } {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { username: '', remembered: false };
    }
    const saved = window.localStorage.getItem(REMEMBERED_USERNAME_KEY);
    if (saved && saved.trim()) {
      return { username: saved.trim(), remembered: true };
    }
  } catch {
    // Ignore storage unavailability
  }
  return { username: '', remembered: false };
}

export function PhoneTouchscreen({
  needsBootstrap,
  envPasscodeActive,
  enterpriseName,
  defaultPbxLocation,
  defaultPbxHomeAreaCode,
  defaultPbxIpAddress,
  defaultPbxSmdrPort,
  areaCodes,
  sessionNotice,
  mode,
  onModeChange,
  phoneState,
  error,
  shakeTick,
  submitting,
  offHook,
  reducedMotion,
  pageVisible,
  soundEnabled,
  showPassword,
  onShowPasswordChange,
  showForgotHelp,
  onShowForgotHelpChange,
  transitionMode = 'none',
  touchscreenRef,
  formActionsRef,
  onToggleSound,
  onInputFocusChange,
  onClearError,
  onValidationError,
  onSubmitLogin,
  onSubmitBootstrap,
}: PhoneTouchscreenProps) {
  const [initialSaved] = useState(() => readRememberedUsername());
  const initialRememberedRef = useRef(initialSaved.remembered && Boolean(initialSaved.username));
  const availableAreaCodes = areaCodes && areaCodes.length > 0 ? areaCodes : FALLBACK_PH_AREA_CODES;

  const [username, setUsername] = useState(
    mode === 'bootstrap' ? 'admin' : initialSaved.username || ''
  );
  const [rememberUsername, setRememberUsername] = useState(initialSaved.remembered);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [entName, setEntName] = useState(needsBootstrap ? '' : enterpriseName || '');
  const [pbxLocation, setPbxLocation] = useState(needsBootstrap ? '' : defaultPbxLocation || '');
  const [pbxHomeAreaCode, setPbxHomeAreaCode] = useState(defaultPbxHomeAreaCode || '02');
  const [areaCodeTouched, setAreaCodeTouched] = useState(false);
  const [pbxIpAddress, setPbxIpAddress] = useState(defaultPbxIpAddress || '192.168.10.10');
  const [pbxSmdrPort, setPbxSmdrPort] = useState(String(defaultPbxSmdrPort || 1752));
  const [clearSampleCalls, setClearSampleCalls] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [activityTick, setActivityTick] = useState(0);

  const formRef = useRef<HTMLFormElement>(null);
  const companyInputRef = useRef<HTMLInputElement>(null);
  const usernameInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (mode === 'bootstrap' && !username.trim()) {
      setUsername('admin');
    }
    onShowForgotHelpChange(false);
    setCapsLockOn(false);
  }, [mode]);

  useEffect(() => {
    if (transitionMode !== 'none') return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    if (!window.matchMedia('(min-width: 768px)').matches) return;

    const raf = window.requestAnimationFrame(() => {
      if (mode === 'bootstrap') {
        companyInputRef.current?.focus();
      } else if (initialRememberedRef.current) {
        passwordInputRef.current?.focus();
      } else {
        usernameInputRef.current?.focus();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [mode, transitionMode]);

  useEffect(() => {
    if (offHook) {
      usernameInputRef.current?.focus();
    }
  }, [offHook]);

  function bumpActivity() {
    setActivityTick((t) => t + 1);
  }

  function handlePasswordKeyEvent(e: KeyboardEvent<HTMLInputElement>) {
    if (typeof e.getModifierState === 'function') {
      setCapsLockOn(e.getModifierState('CapsLock'));
    }
  }

  function persistRememberedUsername(user: string, remember: boolean) {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      if (remember && user.trim()) {
        window.localStorage.setItem(REMEMBERED_USERNAME_KEY, user.trim());
      } else {
        window.localStorage.removeItem(REMEMBERED_USERNAME_KEY);
      }
    } catch {
      // Ignore storage restrictions
    }
  }

  const executeSubmit = useCallback(async () => {
    if (submitting) return;
    onClearError();

    if (mode === 'bootstrap') {
      if (password !== confirmPassword) {
        onValidationError('Passwords do not match.');
        return;
      }
      if (password.length < 8) {
        onValidationError('Password must be at least 8 characters.');
        return;
      }
      await onSubmitBootstrap({
        username,
        fullName,
        email,
        password,
        enterpriseName: entName,
        pbxLocation,
        pbxHomeAreaCode,
        pbxIpAddress,
        pbxSmdrPort: Number(pbxSmdrPort) || 1752,
        clearSampleCalls,
      });
      return;
    }

    persistRememberedUsername(username, rememberUsername);
    await onSubmitLogin(username, password);
  }, [
    submitting,
    onClearError,
    mode,
    password,
    confirmPassword,
    onValidationError,
    onSubmitBootstrap,
    username,
    fullName,
    email,
    entName,
    pbxLocation,
    pbxHomeAreaCode,
    pbxIpAddress,
    pbxSmdrPort,
    clearSampleCalls,
    rememberUsername,
    onSubmitLogin,
  ]);

  const handleClearFields = useCallback(() => {
    if (submitting) return;
    setUsername('');
    setPassword('');
    setConfirmPassword('');
    setCapsLockOn(false);
    onClearError();
    usernameInputRef.current?.focus();
  }, [submitting, onClearError]);

  const handleSoftkeySubmit = useCallback(() => {
    if (formRef.current && !formRef.current.reportValidity()) {
      return;
    }
    void executeSubmit();
  }, [executeSubmit]);

  useEffect(() => {
    if (!formActionsRef) return;
    formActionsRef.current = {
      submit: handleSoftkeySubmit,
      clear: handleClearFields,
    };
  }, [formActionsRef, handleSoftkeySubmit, handleClearFields]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await executeSubmit();
  }

  const isAuthError = phoneState === 'AUTHENTICATION_FAILED';
  const isConnError = phoneState === 'CONNECTION_FAILED';
  const isConnected = phoneState === 'AUTHENTICATED';
  const isEntering = transitionMode === 'entering';
  const isExiting = transitionMode === 'exiting';

  return (
    <motion.div
      ref={touchscreenRef}
      className={`relative flex-1 min-w-0 rounded-[7px] bg-white/95 dark:bg-[#160c13]/95 text-slate-900 dark:text-slate-100 flex flex-col justify-between overflow-hidden ${
        mode === 'bootstrap' ? 'max-h-[60vh]' : ''
      }`}
      style={{
        boxShadow: isConnected
          ? '0 0 0 1.5px rgba(20, 184, 166, 0.55), 0 0 34px rgba(20, 184, 166, 0.32), inset 0 0 22px rgba(20, 184, 166, 0.10)'
          : 'inset 0 1px 0 rgba(255,255,255,0.85), inset 0 -10px 24px rgba(24,10,20,0.04)',
        transition: 'box-shadow 220ms cubic-bezier(0.16, 1, 0.3, 1)',
      }}
      initial={reducedMotion ? false : { opacity: isExiting ? 0 : 0.2 }}
      animate={
        isAuthError && shakeTick > 0 && !reducedMotion
          ? {
              opacity: 1,
              x: [0, -7, 7, -5, 5, -2, 0],
            }
          : { opacity: 1, x: 0 }
      }
      transition={
        isAuthError && shakeTick > 0
          ? { duration: 0.38, ease: 'easeInOut' }
          : isExiting
            ? { duration: 0.26, delay: 0.54, ease: 'easeOut' }
            : { duration: 0.55, ease: 'easeOut' }
      }
    >
      {/* Subtle glass reflection sheen across top-left corner */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute -top-12 -left-12 w-64 h-44 rotate-[-16deg] bg-gradient-to-b from-white/55 via-white/10 to-transparent dark:from-white/[0.06] dark:via-white/[0.01]"
        animate={{ opacity: isEntering ? 0 : 1 }}
        transition={{ duration: 0.22, delay: isEntering ? 0.18 : 0 }}
      />

      <motion.div
        className="relative z-10 flex flex-col justify-between h-full min-h-0"
        initial={isExiting && !reducedMotion ? { opacity: 0 } : false}
        animate={{ opacity: isEntering ? 0 : 1 }}
        transition={
          isEntering
            ? { duration: 0.22, delay: 0.28, ease: 'easeOut' }
            : isExiting
              ? { duration: 0.28, delay: 0.62, ease: 'easeOut' }
              : { duration: 0.15 }
        }
      >
        <div
          className={`px-4 pt-2 pb-2 sm:px-5 sm:pt-2.5 sm:pb-2 ${
            mode === 'bootstrap' ? 'flex-1 min-h-0 overflow-y-auto' : ''
          }`}
        >
          {/* Top LCD status bar with connection indicator, compact digital clock (12H/24H), and audio toggle */}
          <ConnectionIndicator
            phoneState={phoneState}
            soundEnabled={soundEnabled}
            reducedMotion={reducedMotion}
            onToggleSound={onToggleSound}
          />

          {/* MiCAS emblem + animated audio waveform + wordmark */}
          <div className="flex items-center gap-2.5 min-w-0 mb-1.5">
            <div className="w-8 h-8 rounded-lg shrink-0 grid place-items-center border border-[var(--accent-soft-border)] bg-[var(--accent-soft)] shadow-sm">
              <img
                src="/micas.png"
                alt=""
                referrerPolicy="no-referrer"
                className="w-5 h-5 rounded object-contain"
              />
            </div>

            <AudioWaveform
              phoneState={phoneState}
              activityTick={activityTick}
              reducedMotion={reducedMotion}
              pageVisible={pageVisible}
            />

            <div className="min-w-0 flex-1">
              <h1 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 font-display leading-none">
                MiCAS
              </h1>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                Mitel MiVoice Business Call Accounting
              </p>
            </div>
          </div>

          {mode === 'bootstrap' ? (
            <div className="mb-2 p-2.5 rounded-xl glass-notice">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100 mb-1">
                <ShieldCheck className="w-4 h-4 text-[var(--dashboard-accent)] shrink-0" aria-hidden="true" />
                <span>First-Time Administrator &amp; MiVB Setup</span>
              </div>
              <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
                Configure your company profile, primary MiVoice Business IP &amp; location, and Super Administrator credentials to commission this server.
              </p>
            </div>
          ) : (
            <div className="mb-1.5">
              <h2 className="text-base sm:text-[17px] font-bold tracking-tight text-slate-900 dark:text-slate-100 font-display">
                Sign in{enterpriseName ? ` to ${enterpriseName}` : ''}
              </h2>
              {envPasscodeActive && (
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Server configured with ADMIN_PASSCODE environment credentials.
                </p>
              )}
            </div>
          )}

          {mode === 'login' && sessionNotice && !error && (
            <div
              role="status"
              className="mb-2 text-xs text-amber-800 dark:text-amber-200 bg-amber-500/15 border border-amber-400/40 rounded-xl px-3 py-1.5"
            >
              {sessionNotice}
            </div>
          )}

          <form
            ref={formRef}
            key={mode}
            onSubmit={handleSubmit}
            className="space-y-2"
            noValidate={false}
          >
          {mode === 'bootstrap' && (
            <>
              <div className="glass-subsurface border rounded-xl p-3 space-y-2.5">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Company &amp; MiVoice Business Endpoint
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Company Name
                    </label>
                    <input
                      ref={companyInputRef}
                      type="text"
                      required
                      value={entName}
                      onFocus={() => onInputFocusChange(true)}
                      onBlur={() => onInputFocusChange(false)}
                      onChange={(e) => {
                        bumpActivity();
                        setEntName(e.target.value);
                      }}
                      placeholder="e.g. Acme Holdings Corp."
                      className="glass-input relative z-0 w-full px-3 py-2 text-xs rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      MiVoice Business Location
                    </label>
                    <input
                      type="text"
                      required
                      value={pbxLocation}
                      onFocus={() => onInputFocusChange(true)}
                      onBlur={() => onInputFocusChange(false)}
                      onChange={(e) => {
                        bumpActivity();
                        const val = e.target.value;
                        setPbxLocation(val);
                        if (!areaCodeTouched) {
                          const inferred = inferAreaCodeFromLocation(val);
                          if (inferred) setPbxHomeAreaCode(inferred);
                        }
                      }}
                      placeholder="e.g. Manila HQ or Cebu Branch"
                      className="glass-input relative z-0 w-full px-3 py-2 text-xs rounded-xl"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Location PH Area Code (Local vs. NDD Classification)
                  </label>
                  <select
                    value={pbxHomeAreaCode}
                    onFocus={() => onInputFocusChange(true)}
                    onBlur={() => onInputFocusChange(false)}
                    onChange={(e) => {
                      setAreaCodeTouched(true);
                      setPbxHomeAreaCode(e.target.value);
                    }}
                    className="glass-input relative z-0 w-full px-3 py-2 text-xs rounded-xl"
                  >
                    {availableAreaCodes.map((a) => (
                      <option key={a.area_code} value={a.area_code}>
                        {a.area_code} — {a.area_name} ({a.subscriber_length}-digit local)
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <div className="col-span-2">
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      MiVoice Business IP Address
                    </label>
                    <input
                      type="text"
                      required
                      value={pbxIpAddress}
                      onFocus={() => onInputFocusChange(true)}
                      onBlur={() => onInputFocusChange(false)}
                      onChange={(e) => {
                        bumpActivity();
                        setPbxIpAddress(e.target.value);
                      }}
                      placeholder="e.g. 192.168.10.10"
                      className="glass-input relative z-0 w-full px-3 py-2 text-xs font-mono rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      SMDR Port
                    </label>
                    <input
                      type="number"
                      required
                      min={1}
                      max={65535}
                      value={pbxSmdrPort}
                      onFocus={() => onInputFocusChange(true)}
                      onBlur={() => onInputFocusChange(false)}
                      onChange={(e) => {
                        bumpActivity();
                        setPbxSmdrPort(e.target.value);
                      }}
                      className="glass-input relative z-0 w-full px-3 py-2 text-xs font-mono tabular-nums rounded-xl"
                    />
                  </div>
                </div>

                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                  MiVoice Business controllers typically stream SMDR on TCP port 1752.
                </p>

                <label className="flex items-start gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer select-none pt-0.5">
                  <input
                    type="checkbox"
                    checked={clearSampleCalls}
                    onChange={(e) => setClearSampleCalls(e.target.checked)}
                    className="mt-0.5 rounded accent-[var(--accent-primary)]"
                  />
                  <span>
                    Start clean for production (clear sample calls, demo departments, employees, extensions, and trunks while keeping tariff plans &amp; area codes)
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onFocus={() => onInputFocusChange(true)}
                    onBlur={() => onInputFocusChange(false)}
                    onChange={(e) => {
                      bumpActivity();
                      setFullName(e.target.value);
                    }}
                    placeholder="e.g. Juan Dela Cruz"
                    className="glass-input relative z-0 w-full px-3 py-2 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Email
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onFocus={() => onInputFocusChange(true)}
                    onBlur={() => onInputFocusChange(false)}
                    onChange={(e) => {
                      bumpActivity();
                      setEmail(e.target.value);
                    }}
                    placeholder="e.g. admin@company.com"
                    className="glass-input relative z-0 w-full px-3 py-2 text-xs rounded-xl"
                  />
                </div>
              </div>
            </>
          )}

          {/* Username field */}
          <div>
            <label
              htmlFor="micas-login-username"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Username
            </label>
            <div className="relative">
              <User
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 z-10 w-4 h-4 text-slate-500 dark:text-slate-400"
                aria-hidden="true"
              />
              <input
                id="micas-login-username"
                ref={usernameInputRef}
                type="text"
                required
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                disabled={submitting}
                onFocus={() => onInputFocusChange(true)}
                onBlur={() => onInputFocusChange(false)}
                onChange={(e) => {
                  bumpActivity();
                  onClearError();
                  setUsername(e.target.value);
                }}
                placeholder="Enter username"
                className="glass-input relative z-0 w-full pl-9 pr-3.5 py-1.5 text-sm rounded-xl placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60"
              />
            </div>
          </div>

          {/* Password & optional Confirm Password */}
          <div className={mode === 'bootstrap' ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : ''}>
            <div>
              <label
                htmlFor="micas-login-password"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Password
              </label>
              <div className="relative">
                <Lock
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 z-10 w-4 h-4 text-slate-500 dark:text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="micas-login-password"
                  ref={passwordInputRef}
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete={mode === 'bootstrap' ? 'new-password' : 'current-password'}
                  value={password}
                  disabled={submitting}
                  onFocus={() => onInputFocusChange(true)}
                  onBlur={() => {
                    onInputFocusChange(false);
                    setCapsLockOn(false);
                  }}
                  onKeyDown={handlePasswordKeyEvent}
                  onKeyUp={handlePasswordKeyEvent}
                  onChange={(e) => {
                    bumpActivity();
                    onClearError();
                    setPassword(e.target.value);
                  }}
                  placeholder={mode === 'bootstrap' ? 'Minimum 8 characters' : 'Enter password'}
                  className="glass-input relative z-0 w-full pl-9 pr-10 py-1.5 text-sm rounded-xl placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => onShowPasswordChange(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 z-10 p-1 rounded-md text-slate-500 dark:text-slate-400 hover:text-[var(--dashboard-accent)] transition-colors cursor-pointer"
                >
                  {showPassword ? (
                    <EyeOff className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <Eye className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
              {capsLockOn && (
                <p
                  role="status"
                  aria-live="polite"
                  className="mt-1 flex items-center gap-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-300"
                >
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Caps Lock is on</span>
                </p>
              )}
            </div>

            {mode === 'bootstrap' && (
              <div>
                <label
                  htmlFor="micas-login-confirm-password"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Confirm Password
                </label>
                <div className="relative">
                  <Lock
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 z-10 w-4 h-4 text-slate-500 dark:text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    id="micas-login-confirm-password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={confirmPassword}
                    disabled={submitting}
                    onFocus={() => onInputFocusChange(true)}
                    onBlur={() => {
                      onInputFocusChange(false);
                      setCapsLockOn(false);
                    }}
                    onKeyDown={handlePasswordKeyEvent}
                    onKeyUp={handlePasswordKeyEvent}
                    onChange={(e) => {
                      bumpActivity();
                      onClearError();
                      setConfirmPassword(e.target.value);
                    }}
                    placeholder="Repeat password"
                    className="glass-input relative z-0 w-full pl-9 pr-10 py-2 text-sm rounded-xl placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 z-10 p-1 rounded-md text-slate-500 dark:text-slate-400 hover:text-[var(--dashboard-accent)] transition-colors cursor-pointer"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Remember username + Forgot password assistance (login mode) */}
          {mode === 'login' && (
            <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
              <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberUsername}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setRememberUsername(checked);
                    persistRememberedUsername(username, checked);
                  }}
                  className="w-4 h-4 rounded border-slate-300 accent-[var(--accent-primary)] cursor-pointer"
                />
                <span>Remember username</span>
              </label>

              <button
                type="button"
                aria-expanded={showForgotHelp}
                aria-controls="micas-forgot-password-help"
                onClick={() => onShowForgotHelpChange(!showForgotHelp)}
                className="text-xs font-medium text-[var(--dashboard-accent)] hover:underline cursor-pointer"
              >
                Forgot password?
              </button>
            </div>
          )}

          {mode === 'login' && showForgotHelp && (
            <div
              id="micas-forgot-password-help"
              role="note"
              className="flex items-start gap-2 rounded-xl glass-notice px-3 py-2 text-[11px] text-slate-700 dark:text-slate-300"
            >
              <HelpCircle
                className="w-3.5 h-3.5 text-[var(--dashboard-accent)] shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>
                Contact your MiCAS Super Administrator to reset your credentials under{' '}
                <strong className="font-semibold text-slate-900 dark:text-slate-100">
                  Administration &rarr; Users
                </strong>.
              </span>
            </div>
          )}

          {/* Authentication / Connection error banner */}
          {error && (
            <div
              role="alert"
              aria-live="assertive"
              className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-xs border ${
                isConnError
                  ? 'bg-amber-500/15 border-amber-400/40 text-amber-800 dark:text-amber-200'
                  : 'bg-red-500/15 border-red-400/40 text-red-700 dark:text-red-300'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {isConnError ? (
                  <OfflinePhoneBadge />
                ) : (
                  <>
                    <AlertCircle className="w-4 h-4 shrink-0 text-red-500 dark:text-red-400" aria-hidden="true" />
                    <span>{error}</span>
                  </>
                )}
              </div>

              {isConnError && (
                <button
                  type="button"
                  onClick={() => void executeSubmit()}
                  className="inline-flex items-center gap-1 shrink-0 font-semibold text-amber-900 dark:text-amber-200 hover:underline cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              )}
            </div>
          )}

          {isConnError && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {error} Verify the MiCAS service is running and try again.
            </p>
          )}

          {/* Primary Burgundy Sign In / Connected / Setup CTA */}
          <button
            type="submit"
            disabled={submitting}
            className={`w-full py-2 px-4 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap transition-all duration-200 ${
              isConnected
                ? 'bg-emerald-600 text-white border border-emerald-500 shadow-[0_0_24px_rgba(20,184,166,0.38)]'
                : 'glass-btn-primary disabled:opacity-65 disabled:cursor-not-allowed'
            }`}
          >
            {isConnected ? (
              <motion.span
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-2"
                initial={reducedMotion ? false : { scale: 0.78, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ duration: reducedMotion ? 0.01 : 0.2, ease: [0.16, 1, 0.3, 1] }}
              >
                <Check className="w-4 h-4 stroke-[2.6]" aria-hidden="true" />
                <span>Connected</span>
              </motion.span>
            ) : phoneState === 'AUTHENTICATING' ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Connecting...</span>
              </>
            ) : mode === 'bootstrap' ? (
              <span>Claim Super Administrator &amp; Launch</span>
            ) : (
              <span>Sign in</span>
            )}
          </button>

          {needsBootstrap && (
            <button
              type="button"
              onClick={() => onModeChange(mode === 'bootstrap' ? 'login' : 'bootstrap')}
              className="w-full text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 pt-0.5 cursor-pointer transition-colors"
            >
              {mode === 'bootstrap' ? 'Already have an account? Sign in' : 'Back to first-time setup'}
            </button>
          )}
          </form>
        </div>

        {/* Bottom segmented LCD softkey bar inspired by the Mitel 6940w touch softkeys */}
        <div
          role="group"
          aria-label="Phone display softkeys"
          className={`shrink-0 grid ${
            mode === 'login' ? 'grid-cols-5' : 'grid-cols-4'
          } divide-x divide-slate-200/90 dark:divide-white/10 border-t border-slate-200/90 dark:border-white/10 bg-slate-100/90 dark:bg-[#21121c]/95 text-[11px] font-medium select-none`}
        >
          <button
            type="button"
            disabled={submitting}
            onClick={handleSoftkeySubmit}
            className="h-8 px-1.5 inline-flex items-center justify-center whitespace-nowrap font-semibold text-[var(--dashboard-accent)] hover:bg-white/80 dark:hover:bg-white/[0.07] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {mode === 'bootstrap' ? 'Submit' : 'Sign in'}
          </button>

          <button
            type="button"
            aria-pressed={showPassword}
            onClick={() => onShowPasswordChange(!showPassword)}
            className={`h-8 px-1.5 inline-flex items-center justify-center whitespace-nowrap transition-colors cursor-pointer ${
              showPassword
                ? 'bg-white dark:bg-white/10 text-[var(--dashboard-accent)] font-semibold'
                : 'text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-white/[0.07]'
            }`}
          >
            {showPassword ? 'Hide' : 'Show'}
          </button>

          <button
            type="button"
            disabled={submitting}
            onClick={handleClearFields}
            className="h-8 px-1.5 inline-flex items-center justify-center whitespace-nowrap text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-white/[0.07] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            Clear
          </button>

          {mode === 'login' && (
            <button
              type="button"
              aria-expanded={showForgotHelp}
              aria-controls="micas-forgot-password-help"
              onClick={() => onShowForgotHelpChange(!showForgotHelp)}
              className={`h-8 px-1.5 inline-flex items-center justify-center whitespace-nowrap transition-colors cursor-pointer ${
                showForgotHelp
                  ? 'bg-white dark:bg-white/10 text-[var(--dashboard-accent)] font-semibold'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-white/[0.07]'
              }`}
            >
              Help
            </button>
          )}

          <button
            type="button"
            aria-pressed={soundEnabled}
            onClick={onToggleSound}
            className={`h-8 px-1.5 inline-flex items-center justify-center whitespace-nowrap transition-colors cursor-pointer ${
              soundEnabled
                ? 'text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-white/[0.07]'
                : 'text-slate-500 dark:text-slate-400 hover:bg-white/80 dark:hover:bg-white/[0.07]'
            }`}
          >
            Sound
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
