import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import { config } from "./config.js";
import { ApiError, errorHandler } from "./middleware/errorHandler.js";
import authRoutes from "./routes/auth.js";
import sprintsRoutes from "./routes/sprints.js";
import tasksRoutes from "./routes/tasks.js";
import checklistRoutes from "./routes/checklist.js";
import commentsRoutes from "./routes/comments.js";

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(
    cors({
      origin: config.webOrigin,
      credentials: true,
    })
  );
  app.use(express.json());
  app.use(cookieParser());
  app.use(
    rateLimit({
      windowMs: 60 * 60 * 1000,
      max: 500,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );

  const v1 = express.Router();

  v1.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  v1.use("/auth", authRoutes);
  v1.use("/sprints", sprintsRoutes);
  v1.use(tasksRoutes);
  v1.use(checklistRoutes);
  v1.use(commentsRoutes);
  v1.use((_req, _res, next) => {
    next(new ApiError(404, "Not Found", "Route not found"));
  });

  app.use("/api/v1", v1);
  app.use(errorHandler);

  return app;
}
