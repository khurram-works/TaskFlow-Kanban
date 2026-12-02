import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { notImplemented } from "../middleware/errorHandler.js";

const router = Router();

router.get("/", requireAuth, notImplemented);
router.post("/", requireAuth, notImplemented);
router.get("/:id", requireAuth, notImplemented);
router.patch("/:id", requireAuth, notImplemented);
router.delete("/:id", requireAuth, notImplemented);

export default router;
