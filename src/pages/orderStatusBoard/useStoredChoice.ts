import { useCallback, useEffect, useState } from 'react';

/**
 * One of the fixed `options`, remembered in this browser for the current user.
 * `options` must be a constant: a new array on every render would read the storage again.
 */
export function useStoredChoice<Value extends string>(
  prefix: string,
  userId: string | undefined,
  options: ReadonlyArray<{ value: Value }>,
  fallback: Value,
): [Value, (value: Value) => void] {
  const storageKey = `${prefix}.${userId ?? 'anonymous'}`;
  const read = useCallback((): Value => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      return options.find((option) => option.value === raw)?.value ?? fallback;
    } catch {
      return fallback;
    }
  }, [fallback, options, storageKey]);
  const [choice, setChoice] = useState<Value>(read);

  useEffect(() => {
    setChoice(read());
  }, [read]);

  const updateChoice = useCallback((value: Value) => {
    setChoice(value);
    try {
      window.localStorage.setItem(storageKey, value);
    } catch {
      // Browser storage can be blocked; the in-memory choice still applies.
    }
  }, [storageKey]);

  return [choice, updateChoice];
}
