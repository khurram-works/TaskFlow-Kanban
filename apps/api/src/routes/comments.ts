import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { notImplemented } from "../middleware/errorHandler.js";

const router = Router();

router.use(requireAuth);

router.post("/tasks/:taskId/comments", notImplemented);
router.get("/tasks/:taskId/comments", notImplemented);

export default router;
