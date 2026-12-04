"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { signOut } from "@/lib/api";
import { useAppFeedback } from "../app-feedback-provider";
import { useSprintScope } from "./sprint-data-provider";
import { SprintSelector } from "./sprint-selector";

export function Dashboard({ children }: { children: ReactNode }) {
  const { signal, denyAccess } = useSprintScope();
  const { beginLoading } = useAppFeedback();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function leaveAccount() {
    if (pending.current || signal.aborted) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const release = beginLoading("Signing out…", signal);
    try {
      // A requested sign-out finishes even if the user leaves this layout.
      const response = await signOut();
      if (signal.aborted) return;
      if (response.status === 200) denyAccess(401);
      else setError("Could not confirm sign-out. Please try again.");
    } catch {
      if (!signal.aborted) setError("Could not confirm sign-out. Please try again.");
    } finally {
      pending.current = false;
      release();
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <header className="mx-auto flex w-full max-w-5xl flex-wrap items-start gap-x-6 gap-y-3 px-8 pt-8 text-sm">
        <nav aria-label="Main" className="flex gap-4">
          <Link className="underline" href="/">Home</Link>
          <Link className="underline" href="/sprints">Sprints</Link>
        </nav>
        <SprintSelector />
        <details>
          <summary className="cursor-pointer">Account</summary>
          <button className="underline" type="button" disabled={busy} onClick={() => void leaveAccount()}>
            {busy ? "Signing out…" : "Sign out"}
          </button>
          {error && <p role="alert">{error}</p>}
        </details>
      </header>
      {children}
    </>
  );
}
