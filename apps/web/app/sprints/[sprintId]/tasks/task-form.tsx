"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import useSWR from "swr";
import {
  createTask, fetchTaskDetail, fetchTasks, isObsoleteTaskRequest, isTaskUuid, priorityLabels, statusLabels,
  TaskHttpError, taskListKey, taskPatchBody, taskPriorities, taskReadError, taskStatuses, taskWriteRejection,
  updateTask, validateTaskFields, type Task, type TaskFields,
} from "@/lib/task-state";
import { useAppFeedback } from "../../../app-feedback-provider";
import { useSprintScope } from "../../sprint-data-provider";
import { TaskCard } from "../task-card";

const blank: TaskFields = { title: "", description: null, assignee_id: null, priority: "MEDIUM", status: "TODO" };
const inputClass = "w-full rounded border border-foreground/25 bg-background px-3 py-2";

export function TaskForm({ sprintId, taskId }: { sprintId: string; taskId?: string }) {
  const router = useRouter();
  const { signal, denyAccess } = useSprintScope();
  const { beginLoading } = useAppFeedback();
  const validRoute = isTaskUuid(sprintId) && (taskId === undefined || isTaskUuid(taskId));
  const board = validRoute ? `/sprints/${sprintId}` : "/sprints";
  const heading = taskId ? "Edit task" : "Create task";
  const pending = useRef(false);
  const createLocked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<TaskFields>();
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState<{ title: string; match?: Task | null }>();
  const { data, error: loadError, mutate } = useSWR(
    validRoute && taskId ? ["task-edit", sprintId, taskId] : null,
    ([, sprintId, taskId]) => fetchTaskDetail(sprintId, taskId, signal),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      onError(error) {
        if (error instanceof TaskHttpError && error.status === 401) denyAccess(401);
      },
    },
  );
  const fields = draft ?? data?.task ?? blank;

  function change<Field extends keyof TaskFields>(field: Field, value: TaskFields[Field]) {
    setDraft({ ...fields, [field]: value });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validRoute || signal.aborted || pending.current || createLocked.current || (taskId && !data)) return;
    const checked = validateTaskFields(fields);
    if ("error" in checked) {
      setError(checked.error);
      return;
    }
    const patch = data && taskPatchBody(checked.value, data.task);
    if (patch && Object.keys(patch).length === 0) {
      setError("Change at least one field before saving.");
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    const release = beginLoading("Saving task…", signal);
    try {
      if (taskId && patch) await updateTask(sprintId, taskId, patch, signal);
      else await createTask(sprintId, checked.value, signal);
      if (!signal.aborted) {
        setDraft(undefined);
        router.push(board);
      }
    } catch (error) {
      if (signal.aborted) return;
      const rejection = taskWriteRejection(error);
      if (!taskId && !rejection) {
        // A superseded response may belong to a create that already committed.
        createLocked.current = true;
        setUncertain({ title: checked.value.title });
      } else if (!isObsoleteTaskRequest(signal, error)) {
        setError(rejection ?? "Could not confirm the update. Check the task before trying again.");
      }
    } finally {
      release();
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  async function recheck() {
    if (!uncertain || uncertain.match !== undefined || signal.aborted || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const tasks = await fetchTasks(sprintId, taskListKey(sprintId), signal);
      if (!signal.aborted) setUncertain({ ...uncertain, match: tasks.find(({ title }) => title === uncertain.title) ?? null });
    } catch (error) {
      if (isObsoleteTaskRequest(signal, error)) return;
      if (error instanceof TaskHttpError && error.status === 401) denyAccess(401);
      else setError(taskReadError(error, "sprint"));
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  function acknowledgeUncertainCreate() {
    if (signal.aborted || pending.current || uncertain?.match !== null) return;
    createLocked.current = false;
    setUncertain(undefined);
  }

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-4 p-8">
      <h1 className="text-2xl font-semibold" id="task-form-heading">{heading}</h1>
      <Link className="w-fit underline" href={board}>Back to board</Link>
      {!validRoute && <p role="alert">The sprint or task ID is invalid.</p>}
      {loadError && (
        <p role="alert">{taskReadError(loadError, "task")}{" "}
          <button type="button" className="underline" onClick={() => void mutate().catch(() => {})}>Retry</button>
        </p>
      )}
      {validRoute && taskId && !data && !loadError && <p role="status">Loading task…</p>}
      {validRoute && !loadError && (!taskId || data) && (
        <form aria-labelledby="task-form-heading" aria-busy={busy} onSubmit={submit}>
          <fieldset disabled={busy || Boolean(uncertain)} className="grid gap-3">
            <label>Title<input name="title" className={inputClass} required value={fields.title} onChange={(event) => change("title", event.target.value)} /></label>
            <label>Description<textarea name="description" className={inputClass} value={fields.description ?? ""} onChange={(event) => change("description", event.target.value)} /></label>
            <label>
              Priority
              <select name="priority" className={inputClass} value={fields.priority} onChange={(event) => change("priority", event.target.value as TaskFields["priority"])}>
                {taskPriorities.map((value) => <option key={value} value={value}>{priorityLabels[value]}</option>)}
              </select>
            </label>
            {taskId && (
              <label>
                Status
                <select name="status" className={inputClass} value={fields.status} onChange={(event) => change("status", event.target.value as TaskFields["status"])}>
                  {taskStatuses.map((value) => <option key={value} value={value}>{statusLabels[value]}</option>)}
                </select>
              </label>
            )}
            <label>Assignee UUID<input name="assignee_id" className={inputClass} value={fields.assignee_id ?? ""} onChange={(event) => change("assignee_id", event.target.value)} /></label>
            <button type="submit" className="w-fit rounded border border-foreground/25 px-3 py-2">{taskId ? "Save task" : "Create task"}</button>
          </fieldset>
        </form>
      )}
      {uncertain?.match ? (
        <section aria-label="Confirmed task creation" className="grid gap-2">
          <p role="status">Task creation confirmed. Open the task to view its details.</p>
          <TaskCard task={uncertain.match} />
        </section>
      ) : uncertain && (
        <section aria-label="Unconfirmed task creation" className="grid gap-2">
          <p>Could not confirm creation. Recheck the board before submitting again.</p>
          {uncertain.match === undefined ? (
            <button type="button" className="w-fit underline" disabled={busy} onClick={() => void recheck()}>Recheck board</button>
          ) : (
            <>
              <p role="status">No visible task has this title yet. The earlier request could still have succeeded.</p>
              <button type="button" className="w-fit underline" onClick={acknowledgeUncertainCreate}>Review complete. Enable form</button>
            </>
          )}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
