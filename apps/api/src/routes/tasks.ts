import { Router } from "express";
import {
  createTaskBody, crudRoute, databaseConstraint, forbidden, matchesConstraint, missing,
  patchTaskBody, readBody, readId, readTaskListQuery, serializeChecklistItem, serializeTask, visibleSprints, visibleTasks,
} from "../lib/crudHttp.js";
import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/auth.js";
import { ApiError } from "../middleware/errorHandler.js";

const router = Router();

async function rejectTaskAccess(id: string): Promise<never> {
  const task = await prisma.task.findUnique({ where: { id }, select: { id: true } });
  throw task ? forbidden() : missing("Task");
}

function taskWriteError(error: unknown, creating = false): never {
  const unique = databaseConstraint(error, "P2002");
  if (unique && matchesConstraint(unique.target, "tasks_sprint_id_title_key", "sprint_id", "title")) {
    throw new ApiError(409, "Conflict", "A task with that title already exists in this sprint");
  }

  const foreignKey = databaseConstraint(error, "P2003");
  if (foreignKey && creating && matchesConstraint(foreignKey.target, "tasks_sprint_id_fkey", "sprint_id")) {
    throw missing("Sprint");
  }
  if (foreignKey && matchesConstraint(foreignKey.target, "tasks_assignee_id_fkey", "assignee_id")) {
    throw new ApiError(400, "Bad Request", "Assignee not found");
  }
  throw error;
}

router.get("/sprints/:sprintId/tasks", requireAuth, crudRoute(async (req, res, actor) => {
  const id = readId(req, "sprintId");
  const { filters, pagination } = readTaskListQuery(req);
  const sprint = await prisma.sprint.findFirst({
    where: { id, ...visibleSprints(actor) },
    select: {
      tasks: {
        where: { AND: [visibleTasks(actor), filters] },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        ...pagination,
      },
    },
  });
  if (!sprint) {
    const exists = await prisma.sprint.findUnique({ where: { id }, select: { id: true } });
    throw exists ? forbidden() : missing("Sprint");
  }
  res.json(sprint.tasks.map((task) => ({ task: serializeTask(task) })));
}));

router.post("/sprints/:sprintId/tasks", requireAuth, crudRoute(async (req, res, actor) => {
  const sprintId = readId(req, "sprintId");
  const { title, description, priority, assignee_id } = readBody(req, createTaskBody, "task");
  const sprint = await prisma.sprint.findUnique({ where: { id: sprintId }, select: { createdBy: true } });
  if (!sprint) throw missing("Sprint");
  if (actor.role !== "ADMIN" && sprint.createdBy !== actor.id) throw forbidden();

  const task = await prisma.task.create({
    data: { sprintId, title, description, priority, assigneeId: assignee_id, createdBy: actor.id },
  }).catch((error: unknown) => taskWriteError(error, true));
  res.status(201).json({ task: serializeTask(task) });
}));

router.get("/tasks/:id", requireAuth, crudRoute(async (req, res, actor) => {
  const id = readId(req, "id");
  const task = await prisma.task.findFirst({
    where: { id, ...visibleTasks(actor) },
    include: { checklist: true },
  });
  if (!task) return rejectTaskAccess(id);
  res.json({ task: serializeTask(task), checklist: task.checklist.map(serializeChecklistItem) });
}));

router.patch("/tasks/:id", requireAuth, crudRoute(async (req, res, actor) => {
  const id = readId(req, "id");
  const { assignee_id, ...fields } = readBody(req, patchTaskBody, "task");
  const [task] = await prisma.task.updateManyAndReturn({
    where: { id, assigneeId: actor.role === "ADMIN" ? undefined : actor.id },
    data: { ...fields, assigneeId: assignee_id },
  }).catch((error: unknown) => taskWriteError(error));
  if (!task) return rejectTaskAccess(id);
  res.json({ task: serializeTask(task) });
}));

router.delete("/tasks/:id", requireAuth, crudRoute(async (req, res, actor) => {
  const id = readId(req, "id");
  const result = await prisma.task.deleteMany({
    where: { id, sprint: actor.role === "ADMIN" ? undefined : { is: { createdBy: actor.id } } },
  });
  if (result.count === 0) return rejectTaskAccess(id);
  res.json({ message: "Task deleted" });
}));

export default router;
