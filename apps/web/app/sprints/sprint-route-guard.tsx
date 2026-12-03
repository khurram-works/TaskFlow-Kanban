"use client";

import { usePathname, useRouter } from "next/navigation";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { authenticatedApiFetch } from "@/lib/api";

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
  const [state, setState] = useState<"pending" | "ready" | "unavailable">("pending");

  // Invalidate the previous check during the route commit, before passive effects run.
  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function checkSession() {
      try {
        const response = await authenticatedApiFetch("/api/v1/sprints", { cache: "no-store", signal });
        if (signal.aborted) return;
        if (response.status === 200) setState("ready");
        else if (response.status === 401) router.replace("/auth/login");
        else setState("unavailable");
      } catch {
        if (!signal.aborted) setState("unavailable");
      }
    }

    void checkSession();
    return () => controller.abort();
  }, [attempt, router]);

  if (state === "ready") return children;
  if (state === "pending") return <SprintSessionLoading />;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col items-start gap-4 p-8">
      <p role="alert">Could not verify your session. Please try again.</p>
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
