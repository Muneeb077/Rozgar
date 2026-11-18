import { useEffect, useState } from 'react';

/** `value`, updated `ms` after it stops changing (search boxes that drive IPC calls). */
export function useDebouncedValue<V>(value: V, ms = 250): V {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}
