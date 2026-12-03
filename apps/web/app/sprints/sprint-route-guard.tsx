"use client";

import { usePathname, useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { fetchSprintList, SprintHttpError, type SprintRow } from "@/lib/sprint-state";
import { SprintDataProvider } from "./sprint-data-provider";

type CheckState = "pending" | "unavailable" | "forbidden" | {
  id: number;
  controller: AbortController;
  rows: SprintRow[];
};

export function SprintSessionLoading() {
  return <p role="status" className="mx-auto w-full max-w-3xl p-8">Checking your session…</p>;
}

export function SprintRouteGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return <SessionCheck key={pathname}>{children}</SessionCheck>;
}

function SessionCheck({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<CheckState>("pending");
  const sequence = useRef(0);

  // Invalidate the previous check during the route commit, before passive effects run.
  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const id = ++sequence.current;

    async function checkSession() {
      try {
        const rows = await fetchSprintList(signal);
        if (!signal.aborted) setState({ id, controller, rows });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof SprintHttpError && error.status === 401) router.replace("/auth/login");
        else setState(error instanceof SprintHttpError && error.status === 403 ? "forbidden" : "unavailable");
      }
    }

    void checkSession();
    return () => controller.abort();
  }, [attempt, router]);

  if (typeof state === "object") {
    const { id, controller, rows } = state;
    const denyAccess = (status: 401 | 403) => {
      if (controller.signal.aborted) return;
      controller.abort();
      if (status === 401) router.replace("/auth/login");
      else setState("forbidden");
    };
    return (
      <SprintDataProvider key={id} initialRows={rows} signal={controller.signal} denyAccess={denyAccess} fallback={<SprintSessionLoading />}>
        {children}
      </SprintDataProvider>
    );
  }
  if (state === "pending") return <SprintSessionLoading />;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col items-start gap-4 p-8">
      <p role="alert">{state === "forbidden" ? "You do not have access to these sprints." : "Could not verify your session. Please try again."}</p>
      <button
        className="rounded-md border border-foreground/25 px-4 py-2"
        type="button"
        onClick={() => {
          setState("pending");
          setAttempt((current) => current + 1);
        }}
      >
        Retry
      </button>
    </main>
  );
}
