import { useRef } from 'react';
import { ApiError, apiFetch, newRequestKey } from './api.ts';

// A missing response may mean the server committed. Retry that operation
// until a definitive response, keeping each billing scope independent.
export function useRerate() {
  const pending = useRef(new Map<number | undefined, string>());
  return async (periodId?: number) => {
    const requestKey = pending.current.get(periodId) ?? newRequestKey();
    pending.current.set(periodId, requestKey);
    try {
      const result = await apiFetch<{ rerated: number; replayed?: boolean }>('/api/v1/rating/rerate', {
        method: 'POST',
        body: JSON.stringify({ periodId, requestKey }),
      });
      pending.current.delete(periodId);
      return result;
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408) {
        pending.current.delete(periodId);
        throw err;
      }
      throw new Error('Re-rating could not be confirmed. Retry here to check the same request.');
    }
  };
}
