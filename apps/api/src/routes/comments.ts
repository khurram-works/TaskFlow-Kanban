import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { notImplemented } from "../middleware/errorHandler.js";

const router = Router();

router.post("/tasks/:taskId/comments", requireAuth, notImplemented);
router.get("/tasks/:taskId/comments", requireAuth, notImplemented);

export default router;
