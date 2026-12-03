import { Prisma } from "@prisma/client";
import { Router } from "express";
import {
  createChecklistItemBody, crudRoute, forbidden, missing, patchChecklistItemBody,
  readBody, readId, serializeChecklistItem,
} from "../lib/crudHttp.js";
import { prisma } from "../lib/prisma.js";
import { requireAuth, type AuthUser } from "../middleware/auth.js";

const router = Router();

async function mutateChecklist<Result>(
  taskId: string,
  actor: AuthUser,
  mutation: (tx: Prisma.TransactionClient) => Promise<Result>,
): Promise<Result> {
  return prisma.$transaction(async (tx) => {
    // Hold task assignment and existence stable until the checklist mutation commits.
    const [task] = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "tasks"
      WHERE "id" = ${taskId}::uuid
        AND (${actor.role === "ADMIN"}::boolean OR "assignee_id" = ${actor.id}::uuid)
      FOR SHARE
    `;
    if (!task) {
      const exists = await tx.task.findUnique({ where: { id: taskId }, select: { id: true } });
      throw exists ? forbidden() : missing("Task");
    }
    return mutation(tx);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

router.post("/tasks/:taskId/checklist", requireAuth, crudRoute(async (req, res, actor) => {
  const taskId = readId(req, "taskId");
  const { content } = readBody(req, createChecklistItemBody, "checklist");
  const item = await mutateChecklist(taskId, actor, (tx) =>
    tx.checklistItem.create({ data: { taskId, content } }),
  );
  res.status(201).json({ item: serializeChecklistItem(item) });
}));

router.patch("/tasks/:taskId/checklist/:itemId", requireAuth, crudRoute(async (req, res, actor) => {
  const taskId = readId(req, "taskId");
  const itemId = readId(req, "itemId");
  const { is_complete } = readBody(req, patchChecklistItemBody, "checklist");
  const item = await mutateChecklist(taskId, actor, async (tx) => {
    const [updated] = await tx.checklistItem.updateManyAndReturn({
      where: { id: itemId, taskId },
      data: { isComplete: is_complete },
    });
    if (!updated) throw missing("Checklist item");
    return updated;
  });
  res.json({ item: serializeChecklistItem(item) });
}));

router.delete("/tasks/:taskId/checklist/:itemId", requireAuth, crudRoute(async (req, res, actor) => {
  const taskId = readId(req, "taskId");
  const itemId = readId(req, "itemId");
  await mutateChecklist(taskId, actor, async (tx) => {
    const { count } = await tx.checklistItem.deleteMany({ where: { id: itemId, taskId } });
    if (count === 0) throw missing("Checklist item");
  });
  res.json({ message: "Checklist item deleted" });
}));

export default router;
