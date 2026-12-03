import { Prisma, type ChecklistItem, type Sprint, type Task } from "@prisma/client";
import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import type { AuthUser } from "../middleware/auth.js";
import { ApiError } from "../middleware/errorHandler.js";
import { unauthorizedToken } from "./authHttp.js";

const uuid = z.string().uuid();
const text = z.string().refine((value) => !value.includes("\0"));
const name = z.string().trim().min(1).pipe(text);
const taskStatus = z.enum(["TODO", "IN_PROGRESS", "DONE"]);
const taskPriority = z.enum(["LOW", "MEDIUM", "HIGH"]);
const date = z.union([z.string().date(), z.string().datetime({ offset: true })])
  .transform((value) => new Date(value))
  .refine((value) => Number.isFinite(value.getTime()));

export const sprintBody = z.object({
  name,
  start_date: date,
  end_date: date,
}).strict().refine(({ start_date, end_date }) => end_date > start_date);

const taskFields = {
  title: name,
  description: text.nullable(),
  priority: taskPriority,
  assignee_id: uuid.nullable(),
};

export const createTaskBody = z.object(taskFields).strict();
export const patchTaskBody = z.object({
  ...taskFields,
  status: taskStatus,
}).partial().strict().refine((input) => Object.keys(input).length > 0);

export const createChecklistItemBody = z.object({ content: name }).strict();
export const patchChecklistItemBody = z.object({ is_complete: z.boolean() }).strict();

const positiveInteger = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().safe());
const taskListQuery = z.object({
  status: taskStatus.optional(),
  priority: taskPriority.optional(),
  assignee: uuid.optional(),
  page: positiveInteger.optional(),
  pageSize: positiveInteger.pipe(z.number().max(100)).optional(),
}).strict();

export function readTaskListQuery(req: Request) {
  // Keep every occurrence of each key for validation before Express's query parser can combine them.
  const queryStart = req.originalUrl.indexOf("?");
  const parameters = new URLSearchParams(queryStart === -1 ? "" : req.originalUrl.slice(queryStart + 1));
  const values = Object.fromEntries(parameters);
  const parsed = taskListQuery.safeParse(values);
  if (!parsed.success || parameters.size !== Object.keys(values).length) {
    throw new ApiError(400, "Bad Request", "Invalid task list query");
  }

  const { status, priority, assignee, page, pageSize } = parsed.data;
  const take = pageSize ?? 20;
  const skip = ((page ?? 1) - 1) * take;
  if (skip > 2_147_483_647) {
    throw new ApiError(400, "Bad Request", "Invalid task list query");
  }
  return {
    filters: { status, priority, assigneeId: assignee },
    pagination: page === undefined && pageSize === undefined ? undefined : { skip, take },
  };
}

export function crudRoute(
  handler: (req: Request, res: Response, actor: AuthUser) => Promise<void>,
): RequestHandler {
  return async (req, res, next) => {
    try {
      if (!req.user) throw unauthorizedToken();
      await handler(req, res, req.user);
    } catch (error) {
      next(error);
    }
  };
}

export function readBody<Schema extends z.ZodTypeAny>(
  req: Request,
  schema: Schema,
  resource: "sprint" | "task" | "checklist",
): z.output<Schema> {
  const result = schema.safeParse(req.body);
  if (!req.is("application/json") || !result.success) {
    throw new ApiError(400, "Bad Request", `Invalid ${resource} request body`);
  }
  return result.data;
}

export function readId(req: Request, parameter: "id" | "sprintId" | "taskId" | "itemId"): string {
  const result = uuid.safeParse(req.params[parameter]);
  if (!result.success) throw new ApiError(400, "Bad Request", `Invalid ${parameter} UUID`);
  return result.data;
}

export function forbidden(): ApiError {
  return new ApiError(403, "Forbidden", "Insufficient permissions");
}

export function missing(resource: "Sprint" | "Task" | "Checklist item"): ApiError {
  return new ApiError(404, "Not Found", `${resource} not found`);
}

export function visibleSprints(actor: AuthUser): Prisma.SprintWhereInput {
  if (actor.role === "ADMIN") return {};
  return { OR: [{ createdBy: actor.id }, { tasks: { some: { assigneeId: actor.id } } }] };
}

export function visibleTasks(actor: AuthUser): Prisma.TaskWhereInput {
  if (actor.role === "ADMIN") return {};
  return { OR: [{ sprint: { is: { createdBy: actor.id } } }, { assigneeId: actor.id }] };
}

export function databaseConstraint(
  error: unknown,
  code: "P2002" | "P2003",
): { target: unknown } | undefined {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== code) return;
  return { target: code === "P2002" ? error.meta?.target : error.meta?.constraint };
}

export function matchesConstraint(target: unknown, constraint: string, ...fields: string[]): boolean {
  return target === constraint || (
    Array.isArray(target) && target.length === fields.length && fields.every((field, i) => target[i] === field)
  );
}

export function serializeSprint(sprint: Sprint) {
  return {
    id: sprint.id,
    name: sprint.name,
    start_date: sprint.startDate.toISOString(),
    end_date: sprint.endDate.toISOString(),
    created_by: sprint.createdBy,
    created_at: sprint.createdAt.toISOString(),
    updated_at: sprint.updatedAt.toISOString(),
  };
}

export function serializeTask(task: Task) {
  return {
    id: task.id,
    sprint_id: task.sprintId,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    assignee_id: task.assigneeId,
    created_by: task.createdBy,
    created_at: task.createdAt.toISOString(),
    updated_at: task.updatedAt.toISOString(),
  };
}

export function serializeChecklistItem(item: ChecklistItem) {
  return {
    id: item.id,
    task_id: item.taskId,
    content: item.content,
    is_complete: item.isComplete,
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}
