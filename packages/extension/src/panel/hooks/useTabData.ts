import { useCallback, useEffect, useRef, useState } from "react";

export interface TabData<T> {
  data: T | undefined;
  error: string;
  loading: boolean;
  reload: () => Promise<void>;
}

/**
 * Load data for the tab an inspector pane shows.
 * - An answer for a previous tab never overwrites the current tab's data.
 * - With pollMs, polls never overlap (a slow answer is not stacked with new requests).
 * - A failed reload keeps the last good data and reports the error.
 */
export function useTabData<T>(
  tabId: number | undefined,
  fetcher: (tabId: number) => Promise<T>,
  opts: { pollMs?: number } = {},
): TabData<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;

  const reload = useCallback(async () => {
    if (tabId === undefined || inFlight.current) return;
    const gen = generation.current;
    inFlight.current = true;
    setLoading(true);
    try {
      const v = await fetchRef.current(tabId);
      if (gen !== generation.current) return;
      setData(v);
      setError("");
    } catch (e) {
      if (gen === generation.current) setError((e as Error).message);
    } finally {
      if (gen === generation.current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  }, [tabId]);

  useEffect(() => {
    // a new tab: forget the old tab's data and any answer still on its way
    generation.current++;
    inFlight.current = false;
    setData(undefined);
    setError("");
    void reload();
    if (!opts.pollMs) return;
    const t = setInterval(() => void reload(), opts.pollMs);
    return () => clearInterval(t);
  }, [reload, opts.pollMs]);

  return { data, error, loading, reload };
}
