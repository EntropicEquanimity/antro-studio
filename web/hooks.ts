import { useCallback, useEffect, useState } from "react";
import { get } from "./api";

export function useLoad<T>(path: string, deps: unknown[] = []): { data?: T; error?: string; reload: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    get<T>(path).then((d) => live && (setData(d), setError(undefined))).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [path, n, ...deps]);
  return { data, error, reload: useCallback(() => setN((x) => x + 1), []) };
}

