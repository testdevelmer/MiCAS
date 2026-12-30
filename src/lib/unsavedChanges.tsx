import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Modal } from '../components/ui/Modal.tsx';

interface LeaveOptions {
  onCancel?: () => void;
  /** A draft that survives this particular navigation, e.g. switching billing periods. */
  preservedId?: string;
}

interface UnsavedChangesContextValue {
  hasUnsavedChanges: boolean;
  setDirty: (id: string, dirty: boolean) => void;
  confirmLeave: (action: () => void, options?: LeaveOptions) => void;
}

const UnsavedChangesContext = createContext<UnsavedChangesContextValue>({
  hasUnsavedChanges: false,
  setDirty: () => {},
  confirmLeave: (action) => action(),
});

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const dirtyIdsRef = useRef(new Set<string>());
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const pendingActionRef = useRef<(LeaveOptions & { action: () => void }) | null>(null);
  const [pendingAction, setPendingAction] = useState<(LeaveOptions & { action: () => void }) | null>(null);

  const setDirty = useCallback((id: string, dirty: boolean) => {
    const set = dirtyIdsRef.current;
    const had = set.has(id);
    if (dirty && !had) {
      set.add(id);
      setHasUnsavedChanges(true);
    } else if (!dirty && had) {
      set.delete(id);
      setHasUnsavedChanges(set.size > 0);
    }
  }, []);

  const confirmLeave = useCallback((action: () => void, options?: LeaveOptions) => {
    if (![...dirtyIdsRef.current].some(id => id !== options?.preservedId)) {
      action();
      return;
    }
    const previous = pendingActionRef.current;
    const next = { action, ...options };
    pendingActionRef.current = next;
    setPendingAction(next);
    if (previous?.onCancel) {
      previous.onCancel();
    }
  }, []);

  const dismissPending = useCallback(() => {
    const cancel = pendingActionRef.current?.onCancel;
    pendingActionRef.current = null;
    setPendingAction(null);
    cancel?.();
  }, []);

  const proceedPending = useCallback(() => {
    const { action: proceed, preservedId } = pendingActionRef.current ?? {};
    pendingActionRef.current = null;
    const dirty = dirtyIdsRef.current;
    for (const id of dirty) if (id !== preservedId) dirty.delete(id);
    setHasUnsavedChanges(dirty.size > 0);
    setPendingAction(null);
    proceed?.();
  }, []);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Required for older Chromium/Safari builds to show the native leave confirmation prompt.
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedChanges]);

  const value = useMemo<UnsavedChangesContextValue>(
    () => ({ hasUnsavedChanges, setDirty, confirmLeave }),
    [hasUnsavedChanges, setDirty, confirmLeave],
  );

  return (
    <UnsavedChangesContext.Provider value={value}>
      {children}
      <Modal
        open={pendingAction !== null}
        onClose={dismissPending}
        ariaLabelledBy="unsaved-changes-title"
        size="sm"
        panelClassName="p-5 space-y-4"
      >
        <div>
          <h2 id="unsaved-changes-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Discard unsaved changes?
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
            You have unsaved edits on this page. Leaving now will discard them.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={dismissPending}
            className="glass-btn-secondary px-3 py-1.5 rounded-[10px] text-xs font-medium"
          >
            Stay on page
          </button>
          <button
            type="button"
            onClick={proceedPending}
            className="px-3 py-1.5 rounded-[10px] text-xs font-medium bg-red-600 text-white hover:bg-red-700"
          >
            Discard changes
          </button>
        </div>
      </Modal>
    </UnsavedChangesContext.Provider>
  );
}

/**
 * Registers whether the calling form/view currently has unsaved edits.
 * Automatically clears its dirty flag when unmounted.
 */
export function useUnsavedChanges(isDirty: boolean, explicitId?: string): void {
  const autoId = useId();
  const id = explicitId ?? autoId;
  const { setDirty } = useContext(UnsavedChangesContext);

  useEffect(() => {
    setDirty(id, isDirty);
    return () => {
      setDirty(id, false);
    };
  }, [id, isDirty, setDirty]);
}

export function useConfirmUnsavedChanges() {
  return useContext(UnsavedChangesContext);
}
