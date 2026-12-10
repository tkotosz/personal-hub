import { useCallback, useState } from 'react';
import { SessionExpired, type UserError } from './api.ts';

/**
 * Shared by the screens: runs an API call, tracks "busy", turns failures into a message
 * (or a logout when the session ended), and shows a mutation's user errors.
 */
export function useApi(onSessionExpired: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
      setBusy(true);
      setError(null);
      try {
        return await action();
      } catch (e) {
        if (e instanceof SessionExpired) onSessionExpired();
        else setError(e instanceof Error ? e.message : String(e));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [onSessionExpired],
  );

  /** True when the mutation succeeded; otherwise its user errors become the message. */
  const succeeded = (result: { userErrors: UserError[] } | undefined): boolean => {
    if (result === undefined) return false;
    if (result.userErrors.length > 0) {
      setError(result.userErrors.map((e) => e.message).join(' '));
      return false;
    }
    return true;
  };

  return { busy, error, setError, run, succeeded };
}
