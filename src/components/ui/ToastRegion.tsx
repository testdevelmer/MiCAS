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
  const activeIdsRef = useRef<number[]>([]);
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
    activeIdsRef.current = activeIdsRef.current.filter((itemId) => itemId !== id);
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, [clearTimer]);

  const notify = useCallback((message: string, tone: ToastTone = 'info') => {
    const trimmed = message.trim();
    if (!trimmed) return;
    const id = nextIdRef.current++;
    const nextIds = [...activeIdsRef.current, id];
    const overflow = nextIds.length - MAX_TOASTS;
    if (overflow > 0) {
      const evictedIds = nextIds.splice(0, overflow);
      for (const evictedId of evictedIds) {
        clearTimer(evictedId);
      }
    }
    activeIdsRef.current = nextIds;
    setToasts((prev) => [...prev.slice(-(MAX_TOASTS - 1)), { id, tone, message: trimmed }]);
    if (tone === 'error') return;
    const timer = window.setTimeout(() => {
      timersRef.current.delete(id);
      activeIdsRef.current = activeIdsRef.current.filter((itemId) => itemId !== id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4000);
    timersRef.current.set(id, timer);
  }, [clearTimer]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
      activeIdsRef.current = [];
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
      <ToastRegion toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

function ToastRegion({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss: (id: number) => void }) {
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
            role={toast.tone === 'error' ? 'alert' : 'status'}
            className="ui-toast-item rounded-[14px] px-3.5 py-2.5 flex items-start gap-2.5 text-xs"
          >
            <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${accentClass}`} aria-hidden="true" />
            <p className="flex-1 min-w-0 leading-snug text-strong">{toast.message}</p>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="p-0.5 rounded-md text-muted hover:text-strong transition-colors shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
