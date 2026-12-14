import {
  AlertCircle,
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
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AudioWaveform } from './AudioWaveform.tsx';
import { ConnectionIndicator, OfflinePhoneBadge } from './ConnectionIndicator.tsx';
import { LoginTransition } from './LoginTransition.tsx';
import { REMEMBERED_USERNAME_KEY } from './hooks.ts';
import type { AreaCodeOption, PhoneAuthState } from './types.ts';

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
  onToggleSound,
  onInputFocusChange,
  onClearError,
  onValidationError,
  onSubmitLogin,
  onSubmitBootstrap,
}: PhoneTouchscreenProps) {
  const initialSaved = readRememberedUsername();
  const availableAreaCodes = areaCodes && areaCodes.length > 0 ? areaCodes : FALLBACK_PH_AREA_CODES;

  const [username, setUsername] = useState(
    mode === 'bootstrap' ? 'admin' : initialSaved.username || ''
  );
  const [rememberUsername, setRememberUsername] = useState(initialSaved.remembered);
  const [showForgotHelp, setShowForgotHelp] = useState(false);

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
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [activityTick, setActivityTick] = useState(0);

  const usernameInputRef = useRef<HTMLInputElement>(null);

  // When the user switches between bootstrap and login, preserve sensible username defaults
  useEffect(() => {
    if (mode === 'bootstrap' && !username.trim()) {
      setUsername('admin');
    }
    setShowForgotHelp(false);
  }, [mode]);

  // Lifting the handset off-hook naturally focuses the Username field
  useEffect(() => {
    if (offHook) {
      usernameInputRef.current?.focus();
    }
  }, [offHook]);

  function bumpActivity() {
    setActivityTick((t) => t + 1);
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

  async function executeSubmit() {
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
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await executeSubmit();
  }

  const isAuthError = phoneState === 'AUTHENTICATION_FAILED';
  const isConnError = phoneState === 'CONNECTION_FAILED';
  const isConnected = phoneState === 'AUTHENTICATED';

  return (
    <div className="relative flex-1 min-w-0 rounded-[20px] bg-[#0B0E12] p-[5px] shadow-[inset_0_2px_8px_rgba(0,0,0,0.85),0_1px_0_rgba(255,255,255,0.08)]">
      {/* Recessed crisp LCD touchscreen panel */}
      <motion.div
        className={`relative rounded-[16px] bg-white text-[#0F172A] px-5 py-4 sm:px-8 sm:py-6 flex flex-col justify-between overflow-hidden ${
          mode === 'bootstrap' ? 'max-h-[78vh] overflow-y-auto' : 'min-h-[420px] sm:min-h-[448px]'
        }`}
        style={{
          boxShadow:
            'inset 0 1px 0 rgba(255,255,255,0.9), inset 0 -10px 24px rgba(15,23,42,0.03), 0 0 28px rgba(0, 156, 156, 0.08)',
        }}
        initial={reducedMotion ? false : { opacity: 0.2 }}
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
            : { duration: 0.55, ease: 'easeOut' }
        }
      >
        {/* Subtle glass reflection sheen across top-left LCD corner */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-12 -left-12 w-64 h-44 rotate-[-16deg] bg-gradient-to-b from-slate-100/60 via-white/10 to-transparent"
        />

        {/* Connected confirmation screen overlay */}
        <LoginTransition visible={isConnected} reducedMotion={reducedMotion} />

        <div className="relative z-10 flex flex-col h-full">
          {/* LCD micro status bar */}
          <ConnectionIndicator
            phoneState={phoneState}
            soundEnabled={soundEnabled}
            onToggleSound={onToggleSound}
          />

          {/* MiCAS emblem + animated audio waveform + wordmark */}
          <div className="flex items-center gap-3 mb-5">
            <div className="w-10 h-10 rounded-xl shrink-0 grid place-items-center bg-[#EDF3F7] border border-slate-200/80 shadow-xs">
              <img
                src="/micas.png"
                alt=""
                referrerPolicy="no-referrer"
                className="w-7 h-7 rounded-md object-contain"
              />
            </div>

            <AudioWaveform
              phoneState={phoneState}
              activityTick={activityTick}
              reducedMotion={reducedMotion}
              pageVisible={pageVisible}
            />

            <div className="min-w-0">
              <h1 className="text-xl sm:text-[22px] font-bold tracking-tight text-[#0F172A] font-display leading-none">
                MiCAS
              </h1>
              <p className="text-[11px] text-slate-500 mt-1 truncate">
                Mitel MiVoice Business Call Accounting
              </p>
            </div>
          </div>

          {mode === 'bootstrap' ? (
            <div className="mb-4 p-3 rounded-xl bg-[#EDF3F7] border border-[#009C9C]/25">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A] mb-1">
                <ShieldCheck className="w-4 h-4 text-[#009C9C] shrink-0" aria-hidden="true" />
                <span>First-Time Administrator &amp; MiVB Setup</span>
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Configure your company profile, primary MiVoice Business IP &amp; location, and Super Administrator credentials to commission this server.
              </p>
            </div>
          ) : (
            <div className="mb-4">
              <h2 className="text-xl font-bold tracking-tight text-[#0F172A] font-display">
                Sign in{enterpriseName ? ` to ${enterpriseName}` : ''}
              </h2>
              {envPasscodeActive && (
                <p className="text-xs text-slate-500 mt-1">
                  Server configured with ADMIN_PASSCODE environment credentials.
                </p>
              )}
            </div>
          )}

          {mode === 'login' && sessionNotice && !error && (
            <div
              role="status"
              className="mb-3.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2"
            >
              {sessionNotice}
            </div>
          )}

          <form
            key={mode}
            onSubmit={handleSubmit}
            className="space-y-3.5"
            noValidate={false}
          >
            {mode === 'bootstrap' && (
              <>
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                  <div className="text-xs font-semibold text-slate-800">
                    Company &amp; MiVoice Business Endpoint
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Company Name
                      </label>
                      <input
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
                        className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-[#0F172A] placeholder:text-slate-400 focus:outline-none focus-visible:outline-none focus:border-[#009C9C] focus:ring-2 focus:ring-[#009C9C]/20"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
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
                        className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-[#0F172A] placeholder:text-slate-400 focus:outline-none focus-visible:outline-none focus:border-[#009C9C] focus:ring-2 focus:ring-[#009C9C]/20"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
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
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-[#0F172A] focus:outline-none focus-visible:outline-none focus:border-[#009C9C] focus:ring-2 focus:ring-[#009C9C]/20"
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
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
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
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 bg-white text-[#0F172A] focus:outline-none focus-visible:outline-none focus:border-[#009C9C] focus:ring-2 focus:ring-[#009C9C]/20"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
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
                        className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-lg border border-slate-300 bg-white text-[#0F172A] focus:outline-none focus-visible:outline-none focus:border-[#009C9C] focus:ring-2 focus:ring-[#009C9C]/20"
                      />
                    </div>
                  </div>

                  <p className="text-[11px] text-slate-500">
                    MiVoice Business controllers typically stream SMDR on TCP port 1752.
                  </p>

                  <label className="flex items-start gap-2 text-[11px] text-slate-600 cursor-pointer select-none pt-0.5">
                    <input
                      type="checkbox"
                      checked={clearSampleCalls}
                      onChange={(e) => setClearSampleCalls(e.target.checked)}
                      className="mt-0.5 rounded accent-[#009C9C]"
                    />
                    <span>
                      Start clean for production (clear sample calls, demo departments, employees, extensions, and trunks while keeping tariff plans &amp; area codes)
                    </span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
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
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-[#0F172A] focus:outline-none focus-visible:outline-none focus:border-[#009C9C] focus:ring-2 focus:ring-[#009C9C]/20"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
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
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-[#0F172A] focus:outline-none focus-visible:outline-none focus:border-[#009C9C] focus:ring-2 focus:ring-[#009C9C]/20"
                    />
                  </div>
                </div>
              </>
            )}

            {/* Username field */}
            <div>
              <label
                htmlFor="micas-login-username"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Username
              </label>
              <div className="relative">
                <User
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="micas-login-username"
                  ref={usernameInputRef}
                  type="text"
                  required
                  autoComplete="username"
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
                  className="w-full pl-9 pr-3.5 py-2.5 text-sm rounded-lg border border-slate-300 bg-white text-[#0F172A] placeholder:text-slate-400 transition-all focus:outline-none focus-visible:outline-none focus:border-[#009C9C] focus:ring-3 focus:ring-[#009C9C]/20 disabled:bg-slate-50 disabled:text-slate-500"
                />
              </div>
            </div>

            {/* Password & optional Confirm Password */}
            <div className={mode === 'bootstrap' ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : ''}>
              <div>
                <label
                  htmlFor="micas-login-password"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <Lock
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    id="micas-login-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete={mode === 'bootstrap' ? 'new-password' : 'current-password'}
                    value={password}
                    disabled={submitting}
                    onFocus={() => onInputFocusChange(true)}
                    onBlur={() => onInputFocusChange(false)}
                    onChange={(e) => {
                      bumpActivity();
                      onClearError();
                      setPassword(e.target.value);
                    }}
                    placeholder={mode === 'bootstrap' ? 'Minimum 8 characters' : 'Enter password'}
                    className="w-full pl-9 pr-10 py-2.5 text-sm rounded-lg border border-slate-300 bg-white text-[#0F172A] placeholder:text-slate-400 transition-all focus:outline-none focus-visible:outline-none focus:border-[#009C9C] focus:ring-3 focus:ring-[#009C9C]/20 disabled:bg-slate-50 disabled:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {mode === 'bootstrap' && (
                <div>
                  <label
                    htmlFor="micas-login-confirm-password"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Confirm Password
                  </label>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400"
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
                      onBlur={() => onInputFocusChange(false)}
                      onChange={(e) => {
                        bumpActivity();
                        onClearError();
                        setConfirmPassword(e.target.value);
                      }}
                      placeholder="Repeat password"
                      className="w-full pl-9 pr-10 py-2.5 text-sm rounded-lg border border-slate-300 bg-white text-[#0F172A] placeholder:text-slate-400 transition-all focus:outline-none focus-visible:outline-none focus:border-[#009C9C] focus:ring-3 focus:ring-[#009C9C]/20 disabled:bg-slate-50 disabled:text-slate-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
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
                <label className="inline-flex items-center gap-2 text-slate-600 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberUsername}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setRememberUsername(checked);
                      persistRememberedUsername(username, checked);
                    }}
                    className="w-4 h-4 rounded border-slate-300 accent-[#009C9C] cursor-pointer"
                  />
                  <span>Remember username</span>
                </label>

                <button
                  type="button"
                  onClick={() => setShowForgotHelp((prev) => !prev)}
                  className="text-xs font-medium text-[#007D80] hover:text-[#009C9C] hover:underline cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>
            )}

            {mode === 'login' && showForgotHelp && (
              <div
                role="note"
                className="flex items-start gap-2 rounded-lg border border-[#009C9C]/25 bg-[#EDF3F7] px-3 py-2 text-[11px] text-slate-600"
              >
                <HelpCircle className="w-3.5 h-3.5 text-[#009C9C] shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Contact your MiCAS Super Administrator to reset your credentials under{' '}
                  <strong className="font-semibold text-slate-800">Admin &rarr; Users</strong>.
                </span>
              </div>
            )}

            {/* Authentication / Connection error banner */}
            {error && (
              <div
                role="alert"
                aria-live="assertive"
                className={`flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-xs border ${
                  isConnError
                    ? 'bg-amber-50 border-amber-300 text-amber-800'
                    : 'bg-red-50 border-red-200 text-red-700'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {isConnError ? (
                    <OfflinePhoneBadge />
                  ) : (
                    <>
                      <AlertCircle className="w-4 h-4 shrink-0 text-red-500" aria-hidden="true" />
                      <span>{error}</span>
                    </>
                  )}
                </div>

                {isConnError && (
                  <button
                    type="button"
                    onClick={() => void executeSubmit()}
                    className="inline-flex items-center gap-1 shrink-0 font-semibold text-amber-900 hover:text-amber-700 underline cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                )}
              </div>
            )}

            {isConnError && (
              <p className="text-[11px] text-slate-500">
                {error} Verify the MiCAS service is running and try again.
              </p>
            )}

            {/* Primary Teal Sign In / Setup CTA */}
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 rounded-lg text-sm font-semibold text-white inline-flex items-center justify-center gap-2 cursor-pointer transition-all disabled:opacity-70 disabled:cursor-not-allowed shadow-[0_6px_16px_-4px_rgba(0,156,156,0.45)] hover:brightness-105 active:translate-y-[0.5px]"
              style={{
                background:
                  phoneState === 'AUTHENTICATING'
                    ? 'linear-gradient(135deg, #007D80 0%, #006669 100%)'
                    : 'linear-gradient(135deg, #009C9C 0%, #007D80 100%)',
              }}
            >
              {phoneState === 'AUTHENTICATING' ? (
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
                className="w-full text-xs text-slate-500 hover:text-[#0F172A] pt-1 cursor-pointer transition-colors"
              >
                {mode === 'bootstrap' ? 'Already have an account? Sign in' : 'Back to first-time setup'}
              </button>
            )}
          </form>
        </div>
      </motion.div>
    </div>
  );
}
