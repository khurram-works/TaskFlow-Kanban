import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { notImplemented } from "../middleware/errorHandler.js";

const router = Router();

router.post("/tasks/:taskId/checklist", requireAuth, notImplemented);
router.patch("/tasks/:taskId/checklist/:itemId", requireAuth, notImplemented);
router.delete("/tasks/:taskId/checklist/:itemId", requireAuth, notImplemented);

export default router;
