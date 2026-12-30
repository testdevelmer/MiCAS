import { useLayoutEffect, useRef, useState } from 'react';

// A browser permission prompt can outlive the record or report being copied.
export function useClipboardFeedback(selection: unknown, variant?: unknown) {
  const [copied, setCopied] = useState(false);
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    setCopied(false);
    return () => {
      generation.current++;
      window.clearTimeout(timer.current);
    };
  }, [selection, variant]);

  async function copy(text: string, onFailure: () => void) {
    const current = ++generation.current;
    window.clearTimeout(timer.current);
    setCopied(false);
    try {
      await navigator.clipboard.writeText(text);
      if (generation.current !== current) return;
      setCopied(true);
      timer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      if (generation.current === current) onFailure();
    }
  }

  return { copied, copy };
}
