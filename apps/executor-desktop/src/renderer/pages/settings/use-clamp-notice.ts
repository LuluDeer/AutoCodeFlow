import { useEffect, useRef, useState } from 'react';

/** 数值输入越界提示：6 秒自动消退，discard 时统一清空并撤定时器。 */
export function useClampNotice() {
  const [notice, setNotice] = useState<Record<string, string>>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => () => {
    for (const timer of Object.values(timers.current)) clearTimeout(timer);
  }, []);

  function report(key: string, value: number): void {
    setNotice((prev) => ({ ...prev, [key]: String(value) }));
    const existing = timers.current[key];
    if (existing) clearTimeout(existing);
    timers.current[key] = setTimeout(() => {
      setNotice((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      delete timers.current[key];
    }, 6000);
  }

  function clear(): void {
    setNotice({});
    for (const timer of Object.values(timers.current)) clearTimeout(timer);
    timers.current = {};
  }

  return { notice, report, clear };
}
