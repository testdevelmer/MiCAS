import type { ReactNode, Ref } from 'react';

interface WorkspaceFeedbackProps {
  notice?: string;
  error?: string;
  errorRef?: Ref<HTMLDivElement>;
  errorAction?: ReactNode;
  children?: ReactNode;
}

// Keep feedback outside the tablist so only tabs participate in arrow-key navigation.
export function WorkspaceFeedback({ notice, error, errorRef, errorAction, children }: WorkspaceFeedbackProps) {
  if (!notice && !error && !children) return null;
  return (
    <div className="min-w-0 flex-1 basis-48 space-y-2 text-xs [overflow-wrap:anywhere]">
      {notice && (
        <div role="status" className="glass-notice px-3 py-2.5 rounded-[14px] text-slate-900 dark:text-slate-100">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" ref={errorRef} tabIndex={errorRef ? -1 : undefined}
          className="scroll-mt-24 flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-[14px] border border-red-400/40 bg-red-500/15 backdrop-blur-sm text-red-900 dark:text-red-200">
          <span className="min-w-0">{error}</span>
          {errorAction}
        </div>
      )}
      {children}
    </div>
  );
}
