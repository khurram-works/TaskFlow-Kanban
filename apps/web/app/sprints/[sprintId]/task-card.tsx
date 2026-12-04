"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState } from "react";
import useSWR from "swr";
import { fetchTaskDetail, priorityLabels, statusLabels, taskReadError, TaskHttpError, type Task } from "@/lib/task-state";
import { Modal } from "../modal";
import { useSprintScope } from "../sprint-data-provider";
import { ChecklistItem } from "./checklist-item";

export function TaskCard({ task }: { task: Task }) {
  const [request, setRequest] = useState<AbortController>();
  const active = useRef<AbortController>(null);
  useLayoutEffect(() => () => active.current?.abort(), []);

  function open() {
    if (active.current) return;
    active.current = new AbortController();
    setRequest(active.current);
  }

  function close() {
    active.current?.abort();
    active.current = null;
    setRequest(undefined);
  }

  return (
    <article className="rounded border border-foreground/20 p-3">
      <h3>
        <button type="button" className="break-words text-left font-medium underline" aria-haspopup="dialog" onClick={open}>
          {task.title}
        </button>
      </h3>
      <p className="text-sm">{priorityLabels[task.priority]} priority</p>
      {request && (
        <Modal title={task.title} close={close}>
          <TaskDetails task={task} request={request} />
        </Modal>
      )}
    </article>
  );
}

function TaskDetails({ task, request }: { task: Task; request: AbortController }) {
  const { signal: routeSignal, denyAccess } = useSprintScope();
  const signal = AbortSignal.any([routeSignal, request.signal]);
  const { data, error, mutate, isValidating } = useSWR(
    ["task-dialog", task.id, request],
    () => fetchTaskDetail(task.sprint_id, task.id, signal),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      onError(error) {
        if (!signal.aborted && error instanceof TaskHttpError && error.status === 401) denyAccess(401);
      },
    },
  );
  if (error) {
    return (
      <div className="mt-4" role="alert">
        {taskReadError(error, "task")}{" "}
        <button className="underline" type="button" disabled={isValidating} onClick={() => void mutate().catch(() => {})}>Retry</button>
      </div>
    );
  }
  if (!data) return <p className="mt-4" role="status">Loading task details…</p>;

  return (
    <div className="mt-4 grid gap-3">
      <p className="whitespace-pre-wrap break-words">{data.task.description || "No description."}</p>
      <p>{statusLabels[data.task.status]} · {priorityLabels[data.task.priority]} priority</p>
      <p className="break-words">{data.task.assignee_id ? `Assignee: ${data.task.assignee_id}` : "Unassigned"}</p>
      <h3 className="font-medium">Checklist</h3>
      {data.checklist.length ? (
        <ul className="grid gap-2">
          {data.checklist.map((item) => (
            <ChecklistItem key={item.id} item={item} signal={signal} onConfirmed={(updated) => {
              void mutate((current) => current && {
                ...current,
                checklist: current.checklist.map((entry) => entry.id === updated.id ? updated : entry),
              }, { revalidate: false });
            }} />
          ))}
        </ul>
      ) : <p>No checklist items.</p>}
      <Link className="w-fit underline" href={`/sprints/${task.sprint_id}/tasks/${task.id}/edit`}>Edit task</Link>
    </div>
  );
}
