import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ViewErrorBoundaryProps {
  viewKey: string;
  children: ReactNode;
}

interface ViewErrorBoundaryState {
  hasError: boolean;
  chunkFailed: boolean;
}

export class ViewErrorBoundary extends Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  state: ViewErrorBoundaryState = { hasError: false, chunkFailed: false };

  static getDerivedStateFromError(error: Error): ViewErrorBoundaryState {
    return {
      hasError: true,
      chunkFailed: error?.name === 'ChunkLoadError' ||
        /loading chunk|dynamically imported module|importing a module script|module script failed|preload CSS/i.test(error?.message ?? ''),
    };
  }

  componentDidUpdate(prevProps: ViewErrorBoundaryProps) {
    if (prevProps.viewKey !== this.props.viewKey && this.state.hasError) {
      this.setState({ hasError: false, chunkFailed: false });
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('MiCAS view failed', this.props.viewKey, error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="glass-panel p-6 flex flex-col items-start gap-3 max-w-xl"
        >
          <div className="flex items-center gap-2 text-rose-700 dark:text-rose-300 font-semibold text-sm">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>This view failed to load</span>
          </div>
          <p className="text-xs text-muted leading-relaxed">
            {this.state.chunkFailed
              ? 'A page resource could not load. Check your connection and reload to get the latest version of MiCAS.'
              : 'MiCAS could not display this view. Try again. If the problem continues, contact your administrator.'}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, chunkFailed: false })}
              className="glass-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
            >
              <span>Try again</span>
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reload</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
