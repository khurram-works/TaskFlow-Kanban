import { Prisma } from "@prisma/client";
import { Router } from "express";
import {
  crudRoute, databaseConstraint, forbidden, matchesConstraint, missing, readBody, readId,
  serializeSprint, serializeTask, sprintBody, visibleSprints, visibleTasks,
} from "../lib/crudHttp.js";
import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/auth.js";
import { ApiError } from "../middleware/errorHandler.js";

const router = Router();
// Prisma 6 renders PostgreSQL 18's RESTRICT error without structured metadata.
const sprintRestrictError =
  /^ConnectorError\([^\r\n]*PostgresError \{ code: "23001", message: "(?:[^"\\\r\n]|\\.)*?\\"tasks_sprint_id_fkey\\"/m;

async function rejectSprintAccess(id: string): Promise<never> {
  const sprint = await prisma.sprint.findUnique({ where: { id }, select: { id: true } });
  throw sprint ? forbidden() : missing("Sprint");
}

router.get("/", requireAuth, crudRoute(async (_req, res, actor) => {
  const sprints = await prisma.sprint.findMany({ where: visibleSprints(actor) });
  res.json(sprints.map((sprint) => ({ sprint: serializeSprint(sprint) })));
}));

router.post("/", requireAuth, crudRoute(async (req, res, actor) => {
  const { name, start_date, end_date } = readBody(req, sprintBody, "sprint");
  const sprint = await prisma.sprint.create({
    data: { name, startDate: start_date, endDate: end_date, createdBy: actor.id },
  });
  res.status(201).json({ sprint: serializeSprint(sprint) });
}));

router.get("/:id", requireAuth, crudRoute(async (req, res, actor) => {
  const id = readId(req, "id");
  const sprint = await prisma.sprint.findFirst({
    where: { id, ...visibleSprints(actor) },
    include: { tasks: { where: visibleTasks(actor) } },
  });
  if (!sprint) return rejectSprintAccess(id);
  res.json({ sprint: serializeSprint(sprint), tasks: sprint.tasks.map(serializeTask) });
}));

router.patch("/:id", requireAuth, crudRoute(async (req, res, actor) => {
  const id = readId(req, "id");
  const { name, start_date, end_date } = readBody(req, sprintBody, "sprint");
  const [sprint] = await prisma.sprint.updateManyAndReturn({
    where: { id, createdBy: actor.role === "ADMIN" ? undefined : actor.id },
    data: { name, startDate: start_date, endDate: end_date },
  });
  if (!sprint) return rejectSprintAccess(id);
  res.json({ sprint: serializeSprint(sprint) });
}));

router.delete("/:id", requireAuth, crudRoute(async (req, res, actor) => {
  const id = readId(req, "id");
  const result = await prisma.sprint.deleteMany({
    where: { id, createdBy: actor.role === "ADMIN" ? undefined : actor.id },
  }).catch((error: unknown) => {
    const violation = databaseConstraint(error, "P2003");
    // This migration defines just one foreign key referencing sprints.
    const foreignKeyMatches = violation && (violation.target == null ||
      matchesConstraint(violation.target, "tasks_sprint_id_fkey", "sprint_id"));
    const restrictMatches = error instanceof Prisma.PrismaClientUnknownRequestError &&
      sprintRestrictError.test(error.message);
    if (foreignKeyMatches || restrictMatches) {
      throw new ApiError(409, "Conflict", "Cannot delete a sprint that contains tasks");
    }
    throw error;
  });
  if (result.count === 0) return rejectSprintAccess(id);
  res.json({ message: "Sprint deleted" });
}));

export default router;
