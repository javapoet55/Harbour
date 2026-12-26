import { useEffect, useRef, useState } from 'react';

/**
 * The same functions on every render, each running its latest version. Memoized rows can take them as props
 * without being redrawn whenever their parent is.
 */
export function useStableActions<T extends object>(actions: T): T {
  const latest = useRef(actions);
  useEffect(() => { latest.current = actions; });
  // The ref is read only when an action runs, never while rendering.
  // eslint-disable-next-line react-hooks/refs
  const [stable] = useState(() => Object.fromEntries(Object.keys(actions).map((name) => [
    name, (...args: unknown[]) => (latest.current as Record<string, (...args: unknown[]) => unknown>)[name](...args),
  ])) as T);
  return stable;
}
