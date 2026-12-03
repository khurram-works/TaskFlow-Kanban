"use client";

import Link from "next/link";
import { useRef, useState, type SubmitEvent } from "react";
import useSWR from "swr";
import useSWRMutation from "swr/mutation";
import {
  confirmedCreateRejection, createSprint, fetchSprintList, reconcileCreatedSprint,
  sprintListKey, SprintHttpError, validateSprintInput, type SprintInput, type SprintRow,
} from "@/lib/sprint-state";
import { useAppFeedback } from "../app-feedback-provider";
import { useSprintScope } from "./sprint-data-provider";

const inputClass = "w-full rounded-md border border-foreground/25 bg-background px-3 py-2";
const buttonClass = "w-fit rounded-md border border-foreground/25 px-4 py-2 disabled:opacity-50";

export function SprintList() {
  const { signal, denyAccess } = useSprintScope();
  const { createGate, beginCreate, allowAnotherCreate, beginLoading, notify } = useAppFeedback();
  const [formError, setFormError] = useState<string>();
  const [recheckError, setRecheckError] = useState(false);
  const [checkedAttempt, setCheckedAttempt] = useState<number>();
  const recheckInFlight = useRef(false);
  const [rechecking, setRechecking] = useState(false);
  const sending = createGate.phase === "sending";
  const needsRecheck = createGate.phase === "recheck";
  const rechecked = needsRecheck && checkedAttempt === createGate.attempt;

  function handleReadAccess(error: unknown) {
    if (error instanceof SprintHttpError && (error.status === 401 || error.status === 403)) {
      denyAccess(error.status);
    }
  }

  const { data: rows = [], error, isValidating, mutate } = useSWR<SprintRow[]>(sprintListKey, () => fetchSprintList(signal), {
    revalidateOnMount: false,
    onError: handleReadAccess,
  });
  const { trigger } = useSWRMutation(sprintListKey, (_key, { arg }: { arg: SprintInput }) => createSprint(arg, signal));

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (signal.aborted || createGate.phase !== "idle") return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const validated = validateSprintInput({
      name: String(fields.get("name") ?? ""),
      start_date: String(fields.get("start_date") ?? ""),
      end_date: String(fields.get("end_date") ?? ""),
    });
    if ("error" in validated) {
      setFormError(validated.error);
      return;
    }
    const finish = beginCreate();
    if (!finish) return;

    setFormError(undefined);
    const releaseLoading = beginLoading("Creating sprint…", signal);
    let uncertain = true;
    try {
      await trigger(validated.value, {
        optimisticData: (current: SprintRow[] = []): SprintRow[] => [
          ...current,
          { kind: "pending", key: "pending-sprint", sprint: validated.value },
        ],
        populateCache: (sprint, current) => signal.aborted ? current ?? [] : reconcileCreatedSprint(sprint, current),
        rollbackOnError: () => !signal.aborted,
        revalidate: false,
      });
      uncertain = false;
      if (signal.aborted) return;
      form.reset();
      notify({ kind: "success", message: "Sprint created." });
      void mutate();
    } catch (error) {
      const rejection = confirmedCreateRejection(error);
      uncertain = !rejection;
      if (signal.aborted) return;
      if (error instanceof SprintHttpError && error.status === 401) denyAccess(401);
      else if (rejection) notify({ kind: "error", message: rejection });
    } finally {
      finish(uncertain);
      releaseLoading();
    }
  }

  async function recheck() {
    if (signal.aborted || !needsRecheck || recheckInFlight.current) return;
    recheckInFlight.current = true;
    setRechecking(true);
    setRecheckError(false);
    try {
      // A successful explicit GET is required even if focus or reconnect already refreshed the cache.
      await mutate(() => fetchSprintList(signal), {
        populateCache: (freshRows, current) => signal.aborted ? current ?? [] : freshRows,
        revalidate: false,
        throwOnError: true,
      });
      if (!signal.aborted) setCheckedAttempt(createGate.attempt);
    } catch (error) {
      if (signal.aborted) return;
      handleReadAccess(error);
      if (!signal.aborted) setRecheckError(true);
    } finally {
      recheckInFlight.current = false;
      if (!signal.aborted) setRechecking(false);
    }
  }

  function continueToNewAttempt() {
    if (!rechecked || signal.aborted) return;
    allowAnotherCreate(createGate.attempt);
    setCheckedAttempt(undefined);
  }

  return (
    <>
      <section aria-label="Sprint list" aria-busy={isValidating} className="flex flex-col gap-3">
        {error && (
          <div className="flex flex-col gap-2">
            <p role="alert">Could not refresh the sprint list.</p>
            <button type="button" className={buttonClass} onClick={() => void mutate()} disabled={isValidating}>Retry</button>
          </div>
        )}
        {rows.length === 0 && !error && <p>No sprints yet.</p>}
        {rows.length > 0 && (
          <ul className="grid gap-2">
            {rows.map((row) => {
              const { sprint } = row;
              return (
                <li key={row.kind === "saved" ? row.sprint.id : row.key} className="flex flex-col gap-1 rounded-md border border-foreground/20 p-3 sm:flex-row sm:justify-between sm:gap-4">
                  {row.kind === "saved"
                    ? <Link href={`/sprints/${row.sprint.id}`} className="break-words font-medium underline">{sprint.name}</Link>
                    : <span className="break-words font-medium">{sprint.name}</span>}
                  <span className="text-sm">
                    <time dateTime={sprint.start_date}>{sprint.start_date.slice(0, 10)}</time> to{" "}
                    <time dateTime={sprint.end_date}>{sprint.end_date.slice(0, 10)}</time>
                    {row.kind === "pending" && " · Pending"}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <form aria-labelledby="create-sprint-label" aria-busy={sending} onSubmit={submit}>
        <h2 id="create-sprint-label" className="mb-3 text-lg font-semibold">Create a sprint</h2>
        <fieldset disabled={createGate.phase !== "idle"} className="grid gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Name
            <input name="name" required className={inputClass} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              Start date
              <input name="start_date" type="date" required className={inputClass} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              End date
              <input name="end_date" type="date" required className={inputClass} />
            </label>
          </div>
          {formError && <p role="alert">{formError}</p>}
          <button type="submit" className={buttonClass}>Create sprint</button>
        </fieldset>
      </form>

      {needsRecheck && (
        <section aria-label="Unconfirmed sprint creation" className="flex flex-col items-start gap-2">
          <p role="status">{rechecked
            ? "Review the refreshed list. A missing sprint does not prove the earlier request failed."
            : "Creation could not be confirmed. Recheck the sprint list before creating again."}</p>
          {recheckError && <p role="alert">Could not recheck the sprint list. Try again.</p>}
          {rechecked
            ? <button type="button" className={buttonClass} onClick={continueToNewAttempt}>Continue to a new attempt</button>
            : <button type="button" className={buttonClass} onClick={() => void recheck()} disabled={rechecking}>
                {rechecking ? "Rechecking sprint list…" : "Recheck sprint list"}
              </button>}
        </section>
      )}
    </>
  );
}
