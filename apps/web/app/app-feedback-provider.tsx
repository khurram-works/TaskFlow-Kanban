"use client";

import { createContext, useContext, useRef, useState, type ReactNode } from "react";

type CreateGate = { phase: "idle" | "sending" | "recheck"; attempt: number };
type Toast = { kind: "success" | "error"; message: string };
type Feedback = {
  createGate: CreateGate;
  beginCreate: () => ((uncertain: boolean) => void) | undefined;
  allowAnotherCreate: (attempt: number) => void;
  beginLoading: (label: string, signal: AbortSignal) => () => void;
  notify: (toast: Toast) => void;
};

const FeedbackContext = createContext<Feedback | null>(null);

export function useAppFeedback() {
  const feedback = useContext(FeedbackContext);
  if (!feedback) throw new Error("AppFeedbackProvider is required.");
  return feedback;
}

export function AppFeedbackProvider({ children }: { children: ReactNode }) {
  const [createGate, setCreateGate] = useState<CreateGate>({ phase: "idle", attempt: 0 });
  const gate = useRef(createGate);
  const [loading, setLoading] = useState<{ token: symbol; label: string }[]>([]);
  const [toast, setToast] = useState<Toast>();

  function updateGate(next: CreateGate) {
    gate.current = next;
    setCreateGate(next);
  }

  function beginCreate() {
    if (gate.current.phase !== "idle") return;
    const attempt = gate.current.attempt + 1;
    updateGate({ phase: "sending", attempt });
    return (uncertain: boolean) => {
      if (gate.current.attempt !== attempt || gate.current.phase !== "sending") return;
      updateGate({ phase: uncertain ? "recheck" : "idle", attempt });
    };
  }

  function allowAnotherCreate(attempt: number) {
    if (gate.current.phase === "recheck" && gate.current.attempt === attempt) {
      updateGate({ phase: "idle", attempt });
    }
  }

  function beginLoading(label: string, signal: AbortSignal) {
    const token = Symbol();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal.removeEventListener("abort", release);
      setLoading((current) => current.filter((entry) => entry.token !== token));
    };
    if (!signal.aborted) {
      signal.addEventListener("abort", release, { once: true });
      setLoading((current) => [...current, { token, label }]);
    }
    return release;
  }

  const foreground = loading.at(-1);
  return (
    <FeedbackContext.Provider value={{ createGate, beginCreate, allowAnotherCreate, beginLoading, notify: setToast }}>
      {children}
      <div role="status" className={foreground
        ? "pointer-events-none fixed inset-x-4 top-4 z-50 mx-auto w-fit max-w-full rounded-md border border-foreground/20 bg-background px-4 py-2 shadow-lg"
        : "sr-only"}>
        {foreground?.label}
      </div>
      {toast && (
        <div className="fixed inset-x-4 bottom-4 z-50 mx-auto flex w-fit max-w-full items-start gap-4 rounded-md border border-foreground/20 bg-background p-4 shadow-lg">
          <p role={toast.kind === "error" ? "alert" : "status"}>{toast.message}</p>
          <button type="button" className="shrink-0 underline" onClick={() => setToast(undefined)} aria-label="Dismiss notification">
            Dismiss
          </button>
        </div>
      )}
    </FeedbackContext.Provider>
  );
}
