"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import useSWR, { useSWRConfig } from "swr";
import {
  emptyFilters, fetchTasks, groupTasks, isTaskUuid, taskListKey, taskReadError, TaskHttpError, updateTask,
} from "@/lib/task-state";
import { filterTasks, isSiblingTaskList, moveRejection, observedMove, replaceMovedTask, resolveDrop, serverMoveSnapshot, taskMoves, type Status } from "@/lib/task-move";
import { useSprintScope } from "../sprint-data-provider";
import { useVisibleSprints } from "../sprint-selector";
import { BoardDrag } from "./board-drag";
import { FilterBar } from "./filter-bar";

function isAccessDenial(error: unknown): error is TaskHttpError {
  return error instanceof TaskHttpError && [401, 403, 404].includes(error.status);
}

export function KanbanBoard({ sprintId }: { sprintId: string }) {
  const { signal, denyAccess } = useSprintScope();
  const sprint = useVisibleSprints()?.find((row) => row.kind === "saved" && row.sprint.id === sprintId);
  const [filters, setFilters] = useState(emptyFilters);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState("");
  const [accessDenial, setAccessDenial] = useState<TaskHttpError>();
  const [refreshFailure, setRefreshFailure] = useState<Error>();
  const [retry, setRetry] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const { mutate: scopedMutate } = useSWRConfig();
  const { operation, blocked } = useSyncExternalStore(taskMoves.subscribe, () => taskMoves.read(sprintId), serverMoveSnapshot);
  const base = isTaskUuid(sprintId) ? taskListKey(sprintId) : null;
  const key = base ? taskListKey(sprintId, filters) : null;
  const { data, error, mutate, isValidating } = useSWR(key, (path) => fetchTasks(sprintId, path, signal), {
    isPaused: () => Boolean(taskMoves.read(sprintId).operation),
    onError(error) {
      if (signal.aborted || !isAccessDenial(error)) return;
      setAccessDenial(error);
      if (error.status === 401) denyAccess(401);
    },
    onSuccess() {
      if (!signal.aborted && !taskMoves.read(sprintId).operation) setAccessDenial(undefined);
    },
  });
  const readError = refreshFailure ?? error ?? accessDenial;
  const unavailable = Boolean(accessDenial) || isAccessDenial(readError);
  const tasks = unavailable ? undefined : data;
  const columns = tasks && groupTasks(tasks);

  useEffect(() => {
    if (operation?.phase !== "recheck" || !key || !base || signal.aborted) return;
    const controller = new AbortController();
    const readSignal = AbortSignal.any([signal, controller.signal]);

    async function reconcile(currentBase: string, currentKey: string, move: typeof operation & { phase: "recheck" }) {
      try {
        const fresh = await fetchTasks(sprintId, currentBase, readSignal);
        if (readSignal.aborted || taskMoves.read(sprintId).operation?.id !== move.id) return;
        await Promise.all([
          mutate(filterTasks(fresh, filters), { revalidate: false }),
          scopedMutate((candidate: unknown) => isSiblingTaskList(candidate, currentBase, currentKey), undefined, { revalidate: true }),
        ]);
        if (readSignal.aborted) return;
        setAccessDenial(undefined);
        setRefreshFailure(undefined);
        if (move.outcome === "uncertain") setNotice(`Move outcome is uncertain. ${observedMove(move, fresh)} Dragging this task stays disabled.`);
        if (move.outcome === "confirmed") setNotice(`Move saved. ${observedMove(move, fresh)}`);
        taskMoves.reconciled(sprintId, move.id);
      } catch (failure) {
        if (readSignal.aborted) return;
        if (isAccessDenial(failure)) setAccessDenial(failure);
        if (failure instanceof TaskHttpError && failure.status === 401) denyAccess(401);
        else setRefreshFailure(failure instanceof Error ? failure : new Error("Refresh failed."));
      } finally {
        if (!readSignal.aborted) setRetrying(false);
      }
    }

    void reconcile(base, key, operation);
    return () => controller.abort();
  }, [base, key, operation, retry, signal, sprintId, filters, mutate, scopedMutate, denyAccess]);

  async function moveTask(id: string, from: Status, destination: unknown) {
    if (!tasks || signal.aborted) return;
    const move = resolveDrop(tasks, id, from, destination);
    const ticket = move && taskMoves.reserve(sprintId, move);
    if (!move || !ticket) return;
    setNotice("");
    let outcome: "confirmed" | "rejected" | "uncertain" = "uncertain";
    try {
      const savedRows = await mutate(async (current = tasks) => {
        const saved = await updateTask(sprintId, id, { status: move.to }, signal, {
          replayOnUnauthorized: false, onPatchDispatch: ticket.markDispatched,
        });
        if (saved.status !== move.to) throw new Error("Unexpected move status.");
        outcome = "confirmed";
        return replaceMovedTask(current, move, filters, saved);
      }, {
        optimisticData: (current = tasks) => replaceMovedTask(current, move, filters),
        rollbackOnError: () => !signal.aborted,
        populateCache: false,
        revalidate: false,
        throwOnError: true,
      });
      if (!signal.aborted && savedRows) {
        await mutate(savedRows, { revalidate: false });
        if (!signal.aborted) setNotice("Move saved.");
      }
    } catch (failure) {
      const rejection = moveRejection(failure);
      if (rejection) outcome = "rejected";
      if (!signal.aborted) {
        if (failure instanceof TaskHttpError && failure.status === 401) denyAccess(401);
        else {
          const current = taskMoves.read(sprintId).operation;
          const dispatched = current?.phase === "pending" && current.dispatched;
          setNotice(rejection ?? (dispatched ? "Could not confirm the move. Checking the board." : "The move was canceled before it was sent."));
        }
      }
    } finally {
      ticket.settle(outcome);
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-8">
      <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold">{!unavailable && sprint ? sprint.sprint.name : "Sprint board"}</h1>
      {!key && <p role="alert">This sprint ID is invalid.</p>}
      {key && (
        <>
          {!unavailable && <FilterBar locked={dragging || Boolean(operation)} apply={(next) => {
            if (!dragging && !taskMoves.read(sprintId).operation) setFilters(next);
          }} />}
          <p role="status" data-move-feedback className="empty:sr-only">
            {operation?.phase === "pending"
              ? `Saving task move…${filters.status && filters.status !== operation.to ? " The destination is hidden by the active filter." : ""}`
              : notice}
          </p>
          {readError && (
            <div role="alert">
              {taskReadError(readError, "sprint")}{" "}
              <button className="underline" type="button" disabled={isValidating || retrying || (Boolean(operation) && !refreshFailure)} onClick={() => {
                if (operation) {
                  setRetrying(true);
                  setRetry((attempt) => attempt + 1);
                } else void mutate().catch(() => {});
              }}>
                Retry
              </button>
            </div>
          )}
          {!tasks && !readError && <p role="status">{operation ? "Waiting to refresh the board…" : "Loading tasks…"}</p>}
          {tasks && (
            <>
              <Link className="w-fit underline" href={`/sprints/${sprintId}/tasks/create`}>Create task</Link>
              {tasks.length === 0 && <p>No matching tasks.</p>}
            </>
          )}
          {columns && (
            <BoardDrag columns={columns} locked={Boolean(operation)} blocked={blocked} signal={signal}
              heading={heading} statusFilter={filters.status} onDragging={setDragging} onMove={moveTask} />
          )}
        </>
      )}
    </main>
  );
}
