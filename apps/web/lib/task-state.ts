import { authenticatedApiFetch, SessionSupersededError } from "./api";

export const taskStatuses = ["TODO", "IN_PROGRESS", "DONE"] as const;
export const taskPriorities = ["LOW", "MEDIUM", "HIGH"] as const;
export const statusLabels = { TODO: "Todo", IN_PROGRESS: "In Progress", DONE: "Done" };
export const priorityLabels = { LOW: "Low", MEDIUM: "Medium", HIGH: "High" };

type TaskStatus = typeof taskStatuses[number];
type TaskPriority = typeof taskPriorities[number];

export type Task = {
  id: string;
  sprint_id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  assignee_id: string | null;
};

export type ChecklistEntry = { id: string; task_id: string; content: string; is_complete: boolean };
export type TaskDetail = { task: Task; checklist: ChecklistEntry[] };
export type TaskFilters = { status: string; priority: string; assignee: string };
export type TaskFields = Pick<Task, "title" | "description" | "assignee_id" | "priority" | "status">;
type TaskInput = Omit<TaskFields, "status">;

export const emptyFilters: TaskFilters = { status: "", priority: "", assignee: "" };

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const deadlineMs = 10_000;

export function isTaskUuid(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

function isChoice<T extends string>(choices: readonly T[], value: unknown): value is T {
  return typeof value === "string" && choices.some((choice) => choice === value);
}

export class TaskHttpError extends Error {
  constructor(readonly status: number) {
    super("The task request was not successful.");
  }
}

export function taskReadError(error: unknown, resource: "sprint" | "task") {
  if (error instanceof TaskHttpError) {
    if (error.status === 403) return `You do not have access to this ${resource}.`;
    if (error.status === 404) return `This ${resource} was not found.`;
  }
  return `Could not load this ${resource}. Please try again.`;
}

export function taskWriteRejection(error: unknown) {
  if (!(error instanceof TaskHttpError)) return undefined;
  const messages: Record<number, string> = {
    400: "Check the task fields and assignee UUID, then try again.",
    401: "Your session could not be verified. Sign in again before retrying.",
    403: "You do not have permission to make this change.",
    404: "The sprint, task, or checklist item was not found.",
    409: "This change conflicts with existing data. Task titles must be unique within a sprint.",
    429: "Too many requests. Wait before trying again.",
  };
  return messages[error.status];
}

export function isObsoleteTaskRequest(signal: AbortSignal, error: unknown) {
  return signal.aborted || error instanceof SessionSupersededError;
}

export function taskListKey(sprintId: string, { status, priority, assignee }: TaskFilters = emptyFilters) {
  if (!isTaskUuid(sprintId)) throw new Error("Invalid sprint ID.");
  const query = new URLSearchParams();
  if (status) {
    if (!isChoice(taskStatuses, status)) throw new Error("Choose a valid status.");
    query.set("status", status);
  }
  if (priority) {
    if (!isChoice(taskPriorities, priority)) throw new Error("Choose a valid priority.");
    query.set("priority", priority);
  }
  const uuid = assignee.trim();
  if (uuid) {
    if (!isTaskUuid(uuid)) throw new Error("Enter a valid assignee UUID.");
    query.set("assignee", uuid.toLowerCase());
  }
  return `/api/v1/sprints/${sprintId}/tasks${query.size ? `?${query}` : ""}`;
}

export function groupTasks(tasks: Task[]) {
  const columns: Record<TaskStatus, Task[]> = { TODO: [], IN_PROGRESS: [], DONE: [] };
  for (const task of tasks) columns[task.status].push(task);
  return columns;
}

export function validateTaskFields(fields: TaskFields): { value: TaskFields } | { error: string } {
  const title = fields.title.trim();
  const assignee = fields.assignee_id?.trim() || null;
  if (!title || title.includes("\0")) return { error: "Enter a valid task title." };
  if (fields.description?.includes("\0")) return { error: "The description contains an invalid character." };
  if (assignee && !isTaskUuid(assignee)) return { error: "Enter a valid assignee UUID." };
  if (!isChoice(taskPriorities, fields.priority) || !isChoice(taskStatuses, fields.status)) {
    return { error: "Choose a valid status and priority." };
  }
  return {
    value: {
      title, description: fields.description || null, assignee_id: assignee?.toLowerCase() ?? null,
      priority: fields.priority, status: fields.status,
    },
  };
}

export function taskCreateBody({ title, description, priority, assignee_id }: TaskFields): TaskInput {
  return { title, description, priority, assignee_id };
}

export function taskPatchBody(current: TaskFields, original: TaskFields): Partial<TaskFields> {
  const patch: Partial<TaskFields> = {};
  if (current.title !== original.title) patch.title = current.title;
  if ((current.description ?? "") !== (original.description ?? "")) patch.description = current.description || null;
  if (current.priority !== original.priority) patch.priority = current.priority;
  if (current.status !== original.status) patch.status = current.status;
  if (current.assignee_id !== original.assignee_id) patch.assignee_id = current.assignee_id;
  return patch;
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid task response.");
  }
  return value as Record<string, unknown>;
}

function parseTask(value: unknown, sprintId: string, taskId?: string): Task {
  const { id, sprint_id, title, description, status, priority, assignee_id } = record(value);
  if (!isTaskUuid(id) || (taskId !== undefined && id !== taskId) || sprint_id !== sprintId ||
      typeof title !== "string" || !title.trim() || (description !== null && typeof description !== "string") ||
      !isChoice(taskStatuses, status) || !isChoice(taskPriorities, priority) ||
      (assignee_id !== null && !isTaskUuid(assignee_id))) {
    throw new Error("Invalid task response.");
  }
  return { id, sprint_id, title, description, status, priority, assignee_id };
}

function parseChecklistEntry(value: unknown, taskId: string, itemId?: string): ChecklistEntry {
  const { id, task_id, content, is_complete } = record(value);
  if (!isTaskUuid(id) || (itemId !== undefined && id !== itemId) || task_id !== taskId ||
      typeof content !== "string" || !content.trim() || typeof is_complete !== "boolean") {
    throw new Error("Invalid checklist response.");
  }
  return { id, task_id, content, is_complete };
}

async function taskRequest(
  path: string, signal: AbortSignal, expected: number, init?: RequestInit,
  options?: Parameters<typeof authenticatedApiFetch>[2],
) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]);
  const response = await authenticatedApiFetch(path, {
    ...init, cache: "no-store", redirect: "error", signal: deadline,
  }, init?.method === "POST" ? { replayOnUnauthorized: false } : options);
  if (!response.ok) throw new TaskHttpError(response.status);
  if (response.status !== expected) throw new Error("Unexpected task response.");
  const body: unknown = await response.json();
  deadline.throwIfAborted();
  return body;
}

export async function fetchTasks(sprintId: string, key: string, signal: AbortSignal): Promise<Task[]> {
  const body = await taskRequest(key, signal, 200);
  if (!Array.isArray(body)) throw new Error("Invalid task list response.");
  return body.map((row: unknown) => parseTask(record(row).task, sprintId));
}

function taskPath(taskId: string) {
  if (!isTaskUuid(taskId)) throw new Error("Invalid task ID.");
  return `/api/v1/tasks/${taskId}`;
}

export async function fetchTaskDetail(sprintId: string, taskId: string, signal: AbortSignal): Promise<TaskDetail> {
  const { task, checklist } = record(await taskRequest(taskPath(taskId), signal, 200));
  if (!Array.isArray(checklist)) throw new Error("Invalid checklist response.");
  return {
    task: parseTask(task, sprintId, taskId),
    checklist: checklist.map((item: unknown) => parseChecklistEntry(item, taskId)),
  };
}

export async function createTask(sprintId: string, fields: TaskFields, signal: AbortSignal) {
  const { task } = record(await taskRequest(taskListKey(sprintId), signal, 201, {
    method: "POST", body: JSON.stringify(taskCreateBody(fields)),
  }));
  return parseTask(task, sprintId);
}

export async function updateTask(
  sprintId: string, taskId: string, fields: Partial<TaskFields>, signal: AbortSignal,
  options?: Parameters<typeof authenticatedApiFetch>[2],
) {
  const { task } = record(await taskRequest(taskPath(taskId), signal, 200, {
    method: "PATCH", body: JSON.stringify(fields),
  }, options));
  return parseTask(task, sprintId, taskId);
}

export async function toggleChecklist(taskId: string, itemId: string, isComplete: boolean, signal: AbortSignal) {
  if (!isTaskUuid(itemId)) throw new Error("Invalid checklist item ID.");
  const { item } = record(await taskRequest(`${taskPath(taskId)}/checklist/${itemId}`, signal, 200, {
    method: "PATCH", body: JSON.stringify({ is_complete: isComplete }),
  }));
  return parseChecklistEntry(item, taskId, itemId);
}
