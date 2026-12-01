import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { notImplemented } from "../middleware/errorHandler.js";

const router = Router();

router.use(requireAuth);

router.post("/tasks/:taskId/checklist", notImplemented);
router.patch("/tasks/:taskId/checklist/:itemId", notImplemented);
router.delete("/tasks/:taskId/checklist/:itemId", notImplemented);

export default router;
