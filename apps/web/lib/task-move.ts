import { statusLabels, taskStatuses, TaskHttpError, type Task, type TaskFilters } from "./task-state";

export type Status = Task["status"];
export type Move = { taskId: string; from: Status; to: Status };
type Outcome = "confirmed" | "rejected" | "uncertain";
type Operation = Move & { id: number } & (
  | { phase: "pending"; dispatched: boolean }
  | { phase: "recheck"; outcome: Outcome }
);
type Snapshot = { operation?: Operation; blocked: ReadonlySet<string> };
const idle: Snapshot = { blocked: new Set() };

export function createMoveRegistry() {
  const states = new Map<string, Snapshot>();
  const listeners = new Set<() => void>();
  let nextId = 0;
  const read = (sprintId: string) => states.get(sprintId) ?? idle;

  function publish(sprintId: string, state: Snapshot) {
    if (!state.operation && !state.blocked.size) states.delete(sprintId);
    else states.set(sprintId, state);
    for (const listener of listeners) listener();
  }

  return {
    read,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    reserve(sprintId: string, move: Move) {
      const state = read(sprintId);
      if (state.operation || state.blocked.has(move.taskId) || move.from === move.to) return;
      const id = ++nextId;
      const identity = { ...move, id };
      publish(sprintId, { ...state, operation: { ...identity, phase: "pending", dispatched: false } });
      return {
        markDispatched() {
          const current = read(sprintId);
          if (current.operation?.id !== id || current.operation.phase !== "pending") return;
          publish(sprintId, { ...current, operation: { ...identity, phase: "pending", dispatched: true } });
        },
        settle(outcome: Outcome) {
          const current = read(sprintId);
          if (current.operation?.id !== id || current.operation.phase !== "pending") return;
          if (!current.operation.dispatched) {
            publish(sprintId, { blocked: current.blocked });
            return;
          }
          const blocked = outcome === "uncertain" ? new Set([...current.blocked, move.taskId]) : current.blocked;
          publish(sprintId, { blocked, operation: { ...identity, phase: "recheck", outcome } });
        },
      };
    },
    reconciled(sprintId: string, id: number) {
      const current = read(sprintId);
      if (current.operation?.id === id && current.operation.phase === "recheck") {
        publish(sprintId, { blocked: current.blocked });
      }
    },
  };
}

export const taskMoves = createMoveRegistry();
export const serverMoveSnapshot = () => idle;

export function resolveDrop(tasks: Task[], taskId: string, from: Status, target: unknown): Move | undefined {
  const to = taskStatuses.find((status) => status === target);
  if (to && to !== from && tasks.some((task) => task.id === taskId && task.status === from)) {
    return { taskId, from, to };
  }
}

export function filterTasks(tasks: Task[], { status, priority, assignee }: TaskFilters) {
  const assigneeId = assignee.trim().toLowerCase();
  return tasks.filter((task) => (!status || task.status === status) &&
    (!priority || task.priority === priority) && (!assigneeId || task.assignee_id === assigneeId));
}

export function replaceMovedTask(
  tasks: Task[], move: Move, filters: TaskFilters, saved?: Task,
) {
  return filterTasks(tasks.map((task) => task.id === move.taskId ? saved ?? { ...task, status: move.to } : task), filters);
}

export function isSiblingTaskList(key: unknown, base: string, current: string) {
  return typeof key === "string" && key !== current && (key === base || key.startsWith(`${base}?`));
}

export function moveRejection(error: unknown) {
  if (!(error instanceof TaskHttpError)) return;
  if (error.status === 401) return "Sign in again to move tasks.";
  if (error.status === 403) return "You do not have permission to move this task.";
  if (error.status === 404) return "This task was not found.";
  if (error.status === 429) return "Too many requests. Try again later.";
  if (error.status === 400 || error.status === 409) return "The server rejected the move.";
}

export function observedMove(move: Move, tasks: Task[]) {
  const task = tasks.find(({ id }) => id === move.taskId);
  return task ? `Current status: ${statusLabels[task.status]}.` : "The task is no longer visible.";
}
