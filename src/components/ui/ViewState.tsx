interface ViewStateProps {
  title: string;
  loading: string;
  error: string;
  onRetry: () => void;
  busy?: boolean;
}

export function ViewState({ title, loading, error, onRetry, busy }: ViewStateProps) {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-strong">{title}</h1>
      {error ? (
        <div role="alert" className="glass-panel p-5 text-xs flex flex-wrap items-center justify-between gap-3">
          <span className="text-red-700 dark:text-red-300 [overflow-wrap:anywhere]">{error}</span>
          <button type="button" className="glass-btn-secondary px-3 py-2 text-strong" disabled={busy} onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : <p role="status" className="text-xs text-muted">{loading}</p>}
    </div>
  );
}
