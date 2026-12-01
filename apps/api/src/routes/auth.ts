import { Router } from "express";
import { notImplemented } from "../middleware/errorHandler.js";

const router = Router();

router.post("/signup", notImplemented);
router.post("/login", notImplemented);
router.post("/refresh", notImplemented);
router.delete("/logout", notImplemented);

export default router;
