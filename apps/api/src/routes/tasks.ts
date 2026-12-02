import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { notImplemented } from "../middleware/errorHandler.js";

const router = Router();

router.get("/sprints/:sprintId/tasks", requireAuth, notImplemented);
router.post("/sprints/:sprintId/tasks", requireAuth, notImplemented);
router.get("/tasks/:id", requireAuth, notImplemented);
router.patch("/tasks/:id", requireAuth, notImplemented);
router.delete("/tasks/:id", requireAuth, notImplemented);

export default router;
