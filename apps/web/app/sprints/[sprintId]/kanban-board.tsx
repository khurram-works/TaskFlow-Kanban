"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import {
  emptyFilters, fetchTasks, groupTasks, isTaskUuid, statusLabels, taskListKey, taskReadError, TaskHttpError, taskStatuses,
} from "@/lib/task-state";
import { useSprintScope } from "../sprint-data-provider";
import { useVisibleSprints } from "../sprint-selector";
import { FilterBar } from "./filter-bar";
import { TaskCard } from "./task-card";

export function KanbanBoard({ sprintId }: { sprintId: string }) {
  const { signal, denyAccess } = useSprintScope();
  const sprint = useVisibleSprints()?.find((row) => row.kind === "saved" && row.sprint.id === sprintId);
  const [filters, setFilters] = useState(emptyFilters);
  const key = isTaskUuid(sprintId) ? taskListKey(sprintId, filters) : null;
  const { data, error, mutate, isValidating } = useSWR(key, (path) => fetchTasks(sprintId, path, signal), {
    onError(error) {
      if (error instanceof TaskHttpError && error.status === 401) denyAccess(401);
    },
  });
  const unavailable = error instanceof TaskHttpError && [401, 403, 404].includes(error.status);
  const tasks = unavailable ? undefined : data;
  const columns = tasks && groupTasks(tasks);

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-8">
      <h1 className="text-2xl font-semibold">{!unavailable && sprint ? sprint.sprint.name : "Sprint board"}</h1>
      {!key && <p role="alert">This sprint ID is invalid.</p>}
      {key && (
        <>
          {!unavailable && <FilterBar apply={setFilters} />}
          {error && (
            <div role="alert">
              {taskReadError(error, "sprint")}{" "}
              <button className="underline" type="button" disabled={isValidating} onClick={() => void mutate().catch(() => {})}>
                Retry
              </button>
            </div>
          )}
          {!tasks && !error && <p role="status">Loading tasks…</p>}
          {tasks && (
            <>
              <Link className="w-fit underline" href={`/sprints/${sprintId}/tasks/create`}>Create task</Link>
              {tasks.length === 0 && <p>No matching tasks.</p>}
            </>
          )}
          {columns && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {taskStatuses.map((status) => (
                <section key={status} aria-labelledby={`column-${status}`} className="min-w-0 rounded-lg border border-foreground/15 p-4">
                  <h2 id={`column-${status}`} className="font-medium">{statusLabels[status]}</h2>
                  <ul className="mt-3 grid gap-3">
                    {columns[status].map((task) => <li key={task.id}><TaskCard task={task} /></li>)}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </main>
  );
}
