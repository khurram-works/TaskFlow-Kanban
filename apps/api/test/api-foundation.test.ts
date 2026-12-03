import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";
import express, { type Express } from "express";
import { errorHandler } from "../src/middleware/errorHandler.js";

async function startServer(t: TestContext, app: Express) {
  const server = createServer(app);
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;

  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  }));

  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

async function assertJson(
  response: Response,
  status: number,
  body: Record<string, unknown>,
  context?: string,
) {
  assert.equal(response.status, status, context);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/, context);
  assert.deepEqual(await response.json(), body, context);
}

test("versioned API foundation", async (t) => {
  Object.assign(process.env, {
    DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test",
    JWT_ACCESS_SECRET: "foundation-test-access-secret-32-bytes",
    JWT_REFRESH_SECRET: "foundation-test-refresh-secret-32-bytes",
    WEB_ORIGIN: "http://127.0.0.1:3000",
  });
  const { createApp } = await import("../src/app.js");
  const apiUrl = `${await startServer(t, createApp())}/api/v1`;

  await t.test("health responds with JSON", async () => {
    await assertJson(await fetch(`${apiUrl}/health`), 200, { ok: true });
  });

  await t.test("all registered protected routes require authentication", async () => {
    const routes = [
      ["GET", "/sprints"],
      ["POST", "/sprints"],
      ["GET", "/sprints/sprint-id"],
      ["PATCH", "/sprints/sprint-id"],
      ["DELETE", "/sprints/sprint-id"],
      ["GET", "/sprints/sprint-id/tasks"],
      ["POST", "/sprints/sprint-id/tasks"],
      ["GET", "/tasks/task-id"],
      ["PATCH", "/tasks/task-id"],
      ["DELETE", "/tasks/task-id"],
      ["POST", "/tasks/task-id/checklist"],
      ["PATCH", "/tasks/task-id/checklist/item-id"],
      ["DELETE", "/tasks/task-id/checklist/item-id"],
      ["GET", "/tasks/task-id/comments"],
      ["POST", "/tasks/task-id/comments"],
    ];

    for (const [method, path] of routes) {
      const response = await fetch(`${apiUrl}${path}`, { method });
      await assertJson(response, 401, {
        error: "Unauthorized",
        message: "Missing or expired token",
      }, `${method} ${path}`);
    }
  });

  await t.test("auth validates requests without reaching the database", async () => {
    const routes = [
      ["/auth/signup", 400, "Bad Request", "Invalid authentication request body"],
      ["/auth/login", 400, "Bad Request", "Invalid authentication request body"],
      ["/auth/refresh", 401, "Unauthorized", "Missing or expired token"],
    ] as const;

    for (const [path, status, error, message] of routes) {
      const response = await fetch(`${apiUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      await assertJson(response, status, { error, message }, path);
    }
  });

  await t.test("unmatched paths and unsupported methods return JSON 404", async () => {
    const requests = [
      ["GET", "/no-such-route"],
      ["PUT", "/sprints"],
      ["GET", "/sprints/sprint-id/extra"],
      ["GET", "/tasks/task-id/checklist"],
    ];

    for (const [method, path] of requests) {
      const response = await fetch(`${apiUrl}${path}`, { method });
      await assertJson(response, 404, {
        error: "Not Found",
        message: "Route not found",
      }, `${method} ${path}`);
    }
  });

  await t.test("malformed JSON returns a sanitized JSON 400", async () => {
    const response = await fetch(`${apiUrl}/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"private":"sample"',
    });
    await assertJson(response, 400, {
      error: "Bad Request",
      message: "Malformed JSON body",
    });
  });

  await t.test("malformed encoded route parameters return a sanitized JSON 400", async () => {
    for (const path of ["/tasks/%ZZ", "/sprints/%FF/tasks"]) {
      await assertJson(await fetch(`${apiUrl}${path}`), 400, {
        error: "Bad Request",
        message: "Malformed route parameter",
      }, path);
    }
  });
});

test("unexpected errors return the generic JSON 500", async (t) => {
  const app = express();
  const logError = t.mock.method(console, "error", () => {});
  app.get("/unexpected", () => {
    throw new Error("Internal detail");
  });
  app.use(errorHandler);
  const baseUrl = await startServer(t, app);

  await assertJson(await fetch(`${baseUrl}/unexpected`), 500, {
    error: "Internal Server Error",
    message: "Unexpected failures",
  });
  assert.equal(logError.mock.callCount(), 1);
});
