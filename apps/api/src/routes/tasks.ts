import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { notImplemented } from "../middleware/errorHandler.js";

const router = Router();

router.use(requireAuth);

router.get("/sprints/:sprintId/tasks", notImplemented);
router.post("/sprints/:sprintId/tasks", notImplemented);
router.get("/tasks/:id", notImplemented);
router.patch("/tasks/:id", notImplemented);
router.delete("/tasks/:id", notImplemented);

export default router;
