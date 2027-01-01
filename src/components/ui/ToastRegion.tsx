import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

interface ToastContextValue {
  notify: (message: string, tone?: ToastTone) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const NOOP_TOAST: ToastContextValue = {
  notify: () => {},
  success: () => {},
  error: () => {},
  info: () => {},
  dismiss: () => {},
};

export function useToast(): ToastContextValue {
  return useContext(ToastContext) ?? NOOP_TOAST;
}

const MAX_TOASTS = 5;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);
  const activeRef = useRef<ToastItem[]>([]);
  const reading = useRef<{ hovered?: number; focused?: number }>({});
  const timersRef = useRef<Map<number, number>>(new Map());

  const clearTimer = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
  }, []);

  const dismiss = useCallback((id: number) => {
    clearTimer(id);
    activeRef.current = activeRef.current.filter(item => item.id !== id);
    setToasts(activeRef.current);
  }, [clearTimer]);

  const notify = useCallback((message: string, tone: ToastTone = 'info') => {
    const trimmed = message.trim();
    if (!trimmed) return;
    const id = nextIdRef.current++;
    const next = [...activeRef.current];
    if (next.length >= MAX_TOASTS) {
      // A burst of routine messages must not remove an error being read.
      const available = (item: ToastItem) =>
        item.id !== reading.current.hovered && item.id !== reading.current.focused;
      const victim = next.find(item => item.tone !== 'error' && available(item))
        ?? (tone === 'error' ? next.find(available) : undefined);
      if (!victim) return;
      clearTimer(victim.id);
      next.splice(next.indexOf(victim), 1);
    }
    next.push({ id, tone, message: trimmed });
    activeRef.current = next;
    setToasts(next);
    if (tone === 'error') return;
    const timer = window.setTimeout(() => dismiss(id), 4000);
    timersRef.current.set(id, timer);
  }, [clearTimer, dismiss]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
      activeRef.current = [];
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({
      notify,
      success: (message: string) => notify(message, 'success'),
      error: (message: string) => notify(message, 'error'),
      info: (message: string) => notify(message, 'info'),
      dismiss,
    }),
    [notify, dismiss],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastRegion toasts={toasts} onDismiss={dismiss}
        onReading={(mode, id) => { reading.current[mode] = id; }} />
    </ToastContext.Provider>
  );
}

function ToastRegion({ toasts, onDismiss, onReading }: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
  onReading: (mode: 'hovered' | 'focused', id?: number) => void;
}) {
  return (
    <div className="ui-toast-region">
      {toasts.map((toast) => {
        const Icon =
          toast.tone === 'success' ? CheckCircle2 : toast.tone === 'error' ? AlertCircle : Info;
        const accentClass =
          toast.tone === 'success'
            ? 'text-emerald-700 dark:text-emerald-300'
            : toast.tone === 'error'
              ? 'text-rose-700 dark:text-rose-300'
              : 'text-[var(--dashboard-accent)]';
        return (
          <div
            key={toast.id}
            onPointerEnter={() => onReading('hovered', toast.id)}
            onPointerLeave={() => onReading('hovered')}
            onFocus={() => onReading('focused', toast.id)}
            onBlur={() => onReading('focused')}
            role={toast.tone === 'error' ? 'alert' : 'status'}
            className="ui-toast-item rounded-[14px] px-3.5 py-2.5 flex items-start gap-2.5 text-xs"
          >
            <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${accentClass}`} aria-hidden="true" />
            <p className="flex-1 min-w-0 [overflow-wrap:anywhere] leading-snug text-strong">{toast.message}</p>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="inline-flex items-center justify-center min-h-6 min-w-6 rounded-md text-muted hover:text-strong transition-colors shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
