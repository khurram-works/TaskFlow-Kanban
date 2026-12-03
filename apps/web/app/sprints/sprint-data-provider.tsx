"use client";

import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { SWRConfig, useSWRConfig } from "swr";
import { sprintListKey, type SprintRow } from "@/lib/sprint-state";

type SprintScope = { signal: AbortSignal; denyAccess: (status: 401 | 403) => void };
const SprintScopeContext = createContext<SprintScope | null>(null);

export function useSprintScope() {
  const scope = useContext(SprintScopeContext);
  if (!scope) throw new Error("SprintDataProvider is required.");
  return scope;
}

type Props = SprintScope & { initialRows: SprintRow[]; fallback: ReactNode; children: ReactNode };

export function SprintDataProvider({ signal, denyAccess, initialRows, fallback, children }: Props) {
  const [cache] = useState(() => new Map());
  const subscribe = useCallback((changed: () => void) => {
    signal.addEventListener("abort", changed);
    return () => signal.removeEventListener("abort", changed);
  }, [signal]);
  const active = useSyncExternalStore(subscribe, () => !signal.aborted, () => false);

  if (!active) return fallback;
  return (
    <SprintScopeContext.Provider value={{ signal, denyAccess }}>
      <SWRConfig value={{ provider: () => cache, shouldRetryOnError: false }}>
        <SeedSprintCache initialRows={initialRows} signal={signal} fallback={fallback}>
          {children}
        </SeedSprintCache>
      </SWRConfig>
    </SprintScopeContext.Provider>
  );
}

function SeedSprintCache({ initialRows, signal, fallback, children }: Omit<Props, "denyAccess">) {
  const { mutate } = useSWRConfig();
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    let current = true;
    if (!signal.aborted) {
      void mutate(sprintListKey, initialRows, { populateCache: true, revalidate: false }).then(() => {
        if (current && !signal.aborted) setSeeded(true);
      });
    }
    return () => { current = false; };
  }, [initialRows, mutate, signal]);

  return seeded ? children : fallback;
}
