"use client";

import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type SubmitEvent } from "react";
import { submitCredentials } from "@/lib/api";

const inputClass = "w-full rounded-md border border-foreground/25 bg-background px-3 py-2";
const subscribeToHydration = () => () => {};

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const submission = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const signup = mode === "signup";

  useLayoutEffect(() => () => submission.current?.abort(), []);

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || submission.current) return;

    const form = event.currentTarget;
    const fields = new FormData(form);
    const email = String(fields.get("email") ?? "");
    const password = String(fields.get("password") ?? "");
    const name = String(fields.get("name") ?? "");
    const controller = new AbortController();
    submission.current = controller;
    setPending(true);
    setError(undefined);

    try {
      const response = await submitCredentials(
        signup ? { mode, email, name, password } : { mode, email, password },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        if (response.ok) {
          const passwordField = form.elements.namedItem("password");
          if (passwordField instanceof HTMLInputElement) passwordField.value = "";
          router.replace("/sprints");
          return;
        }
        if (!signup && response.status === 401) setError("Invalid email or password.");
        else if (signup && response.status === 409) setError("This email is already registered.");
        else if (response.status === 400) setError("Check the form fields and try again.");
        else setError("Could not submit the form. Please try again.");
      }
    } catch {
      if (!controller.signal.aborted) setError("Could not reach the API. Please try again.");
    } finally {
      submission.current = null;
      setPending(false);
    }
  }

  return (
    <form method="post" onSubmit={handleSubmit} aria-busy={pending}>
      {!hydrated && <p role="status" className="mb-4 text-sm">JavaScript is required to submit this form.</p>}
      <fieldset disabled={!hydrated || pending} className="flex flex-col gap-4">
        {signup && (
          <label className="flex flex-col gap-1 text-sm">
            Name
            <input className={inputClass} name="name" autoComplete="name" required />
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">
          Email
          <input className={inputClass} name="email" type="email" autoComplete="email" required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Password
          <input
            className={inputClass}
            name="password"
            type="password"
            autoComplete={signup ? "new-password" : "current-password"}
            aria-describedby={signup ? "password-requirements" : undefined}
            required
          />
          {signup && <span id="password-requirements">Use 15 to 128 characters.</span>}
        </label>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
        <button className="self-start rounded-md bg-foreground px-4 py-2 text-background" type="submit">
          {pending ? "Submitting…" : signup ? "Sign up" : "Log in"}
        </button>
      </fieldset>
    </form>
  );
}
