"use client";

import { useState, type FormEvent } from "react";
import { emptyFilters, isTaskUuid, priorityLabels, statusLabels, taskPriorities, taskStatuses, type TaskFilters } from "@/lib/task-state";

export function FilterBar({ apply, locked }: { apply: (filters: TaskFilters) => void; locked: boolean }) {
  const [draft, setDraft] = useState(emptyFilters);
  const [error, setError] = useState("");
  const control = "w-full rounded border border-foreground/25 bg-background px-2 py-1";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    const assignee = draft.assignee.trim();
    if (assignee && !isTaskUuid(assignee)) {
      setError("Enter a valid assignee UUID.");
      return;
    }
    setError("");
    apply({ ...draft, assignee });
  }

  return (
    <form aria-label="Task filters" className="flex flex-wrap items-end gap-3" onSubmit={submit}>
      <label>
        Status
        <select name="status" className={control} value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value })}>
          <option value="">All statuses</option>
          {taskStatuses.map((status) => <option key={status} value={status}>{statusLabels[status]}</option>)}
        </select>
      </label>
      <label>
        Priority
        <select name="priority" className={control} value={draft.priority} onChange={(event) => setDraft({ ...draft, priority: event.target.value })}>
          <option value="">All priorities</option>
          {taskPriorities.map((priority) => <option key={priority} value={priority}>{priorityLabels[priority]}</option>)}
        </select>
      </label>
      <label>
        Assignee UUID
        <input name="assignee" className={control} value={draft.assignee}
          aria-invalid={Boolean(error)} aria-describedby={error ? "filter-assignee-error" : undefined}
          onChange={(event) => { setDraft({ ...draft, assignee: event.target.value }); setError(""); }} />
      </label>
      <button className="underline" type="submit" disabled={locked}>Apply filters</button>
      <button className="underline" type="button" disabled={locked} onClick={() => { setDraft(emptyFilters); setError(""); apply(emptyFilters); }}>
        Clear filters
      </button>
      {error && <p id="filter-assignee-error" className="basis-full" role="alert">{error}</p>}
    </form>
  );
}
