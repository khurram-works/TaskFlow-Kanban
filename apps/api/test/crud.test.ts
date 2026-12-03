import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Prisma, PrismaClient } from "@prisma/client";

const database = "taskflow_migration_verify_20261201174638205";
const migration = "20261201174638_init";
const origin = "http://127.0.0.1:3000";
const sprintFields = { name: "First sprint", start_date: "2026-01-01", end_date: "2026-01-08" };
const taskFields = { title: "First task", description: null, priority: "MEDIUM", assignee_id: null };

type Actor = { id: string; token: string };
type Sprint = {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  created_by: string;
  created_at: string;
  updated_at: string;
};
type Task = {
  id: string;
  sprint_id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  assignee_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};
type ChecklistItem = {
  id: string;
  task_id: string;
  content: string;
  is_complete: boolean;
  created_at: string;
  updated_at: string;
};

async function json<Body = Record<string, unknown>>(response: Response, status: number): Promise<Body> {
  assert.equal(response.status, status, response.url);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/);
  return await response.json() as Body;
}

async function expectError(response: Response, status: number, error: string, message: string) {
  assert.deepEqual(await json(response, status), { error, message });
}

test("sprint and task CRUD with the dedicated PostgreSQL database", async (t) => {
  const connection = process.env.TASKFLOW_VERIFY_DATABASE_URL;
  assert.ok(connection, "The dedicated local verification database URL is required");
  const target = URL.parse(connection);
  assert.ok(target && ["postgresql:", "postgres:"].includes(target.protocol) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) &&
    target.pathname === "/" + database && !target.searchParams.has("host") &&
    (target.searchParams.get("schema") ?? "public") === "public",
  "The dedicated local verification database URL is required");
  assert.ok(process.env.JWT_ACCESS_SECRET && process.env.JWT_REFRESH_SECRET, "Test signing secrets are required");
  Object.assign(process.env, { DATABASE_URL: connection, NODE_ENV: "test", WEB_ORIGIN: origin });

  const { prisma } = await import("../src/lib/prisma.js");
  const runId = randomUUID();
  const emails = ["owner", "assignee", "outsider", "manager", "admin"]
    .map((label) => `crud-test-${runId}-${label}@example.invalid`);
  const fixtureUsers = { email: { in: emails } };
  let safeToClean = false;
  t.after(async () => {
    try {
      if (safeToClean) {
        const users = await prisma.user.findMany({ where: fixtureUsers, select: { id: true } });
        const userId = { in: users.map(({ id }) => id) };
        const sprints = await prisma.sprint.findMany({ where: { createdBy: userId }, select: { id: true } });
        const sprintId = { in: sprints.map(({ id }) => id) };
        const fixtureTasks = { sprintId, createdBy: userId };
        const tasks = await prisma.task.findMany({ where: fixtureTasks, select: { id: true } });
        const taskId = { in: tasks.map(({ id }) => id) };

        assert.equal((await prisma.task.deleteMany({ where: fixtureTasks })).count, tasks.length);
        assert.equal((await prisma.sprint.deleteMany({ where: { id: sprintId } })).count, sprints.length);
        assert.equal((await prisma.user.deleteMany({ where: fixtureUsers })).count, users.length);
        const counts = await Promise.all([
          prisma.user.count({ where: fixtureUsers }),
          prisma.refreshToken.count({ where: { userId } }),
          prisma.sprint.count({ where: { id: sprintId } }),
          prisma.task.count({ where: { id: taskId } }),
          prisma.checklistItem.count({ where: { taskId } }),
          prisma.taskComment.count({ where: { taskId } }),
        ]);
        assert.deepEqual(counts, [0, 0, 0, 0, 0, 0]);
        t.diagnostic("Verified zero remaining test-owned users, sessions, sprints, tasks, checklist items, and comments");
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  const [identity] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  assert.equal(identity?.name, database);
  const rows = await prisma.$queryRaw<{ migration_name: string; finished: boolean; rolled_back: boolean }[]>`
    SELECT migration_name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back
    FROM public."_prisma_migrations"
  `;
  assert.deepEqual(rows, [{ migration_name: migration, finished: true, rolled_back: false }]);
  assert.equal(await prisma.user.count({ where: fixtureUsers }), 0);
  safeToClean = true;
  t.diagnostic(`Verified ${database} and ${migration} before creating fixtures`);

  const { createApp } = await import("../src/app.js");
  const server = createServer(createApp());
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const api = `http://127.0.0.1:${address.port}/api/v1`;

  function request(method: string, path: string, actor?: Actor, body?: unknown, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (actor) headers.set("Authorization", "Bearer " + actor.token);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    return fetch(api + path, { ...init, method, headers, body: body === undefined ? init.body : JSON.stringify(body) });
  }

  async function signup(index: number, role: "MEMBER" | "MANAGER" | "ADMIN" = "MEMBER"): Promise<Actor> {
    const { token, user } = await json<{ token: string; user: { id: string } }>(
      await request("POST", "/auth/signup", undefined, {
        email: emails[index], name: "CRUD fixture " + index, password: randomUUID(),
      }), 201,
    );
    if (role !== "MEMBER") await prisma.user.update({ where: { id: user.id }, data: { role } });
    return { id: user.id, token };
  }

  async function createSprint(actor: Actor, name = sprintFields.name): Promise<Sprint> {
    const { sprint } = await json<{ sprint: Sprint }>(
      await request("POST", "/sprints", actor, { ...sprintFields, name }), 201,
    );
    return sprint;
  }

  async function createTask(
    sprint: Sprint,
    actor: Actor,
    fields: Partial<Pick<Task, "title" | "description" | "priority" | "assignee_id">> = {},
  ): Promise<Task> {
    const { task } = await json<{ task: Task }>(
      await request("POST", `/sprints/${sprint.id}/tasks`, actor, { ...taskFields, ...fields }), 201,
    );
    return task;
  }

  async function listTaskIds(path: string, actor: Actor): Promise<string[]> {
    const tasks = await json<{ task: Task }[]>(await request("GET", path, actor), 200);
    return tasks.map(({ task }) => task.id);
  }

  async function createChecklistItem(taskId: string, actor: Actor, content = "Checklist fixture") {
    const { item } = await json<{ item: ChecklistItem }>(
      await request("POST", `/tasks/${taskId}/checklist`, actor, { content }), 201,
    );
    return item;
  }

  const owner = await signup(0);
  const assignee = await signup(1);
  const outsider = await signup(2);
  const manager = await signup(3, "MANAGER");
  const admin = await signup(4, "ADMIN");
  const sprint = await createSprint(owner);
  const managerSprint = await createSprint(manager, "Manager's sprint");
  const sprintPath = `/sprints/${sprint.id}`;
  const nestedPath = sprintPath + "/tasks";

  await t.test("sprint creation, listing, detail, and full PATCH use the documented JSON shapes", async () => {
    assert.deepEqual(Object.keys(sprint).sort(), [
      "created_at", "created_by", "end_date", "id", "name", "start_date", "updated_at",
    ]);
    assert.equal(sprint.created_by, owner.id);
    assert.equal(sprint.start_date, "2026-01-01T00:00:00.000Z");
    assert.deepEqual(await json(await request("GET", "/sprints", owner), 200), [{ sprint }]);
    assert.deepEqual(await json(await request("GET", "/sprints", outsider), 200), []);
    assert.deepEqual(await json(await request("GET", sprintPath, owner), 200), { sprint, tasks: [] });

    const update = { name: "Revised sprint", start_date: "2026-02-01T02:00:00+02:00", end_date: "2026-02-08" };
    const revised = await json<{ sprint: Sprint }>(await request("PATCH", sprintPath, owner, update), 200);
    assert.equal(revised.sprint.name, update.name);
    assert.equal(revised.sprint.start_date, "2026-02-01T00:00:00.000Z");
    assert.equal(revised.sprint.end_date, "2026-02-08T00:00:00.000Z");
    assert.equal(revised.sprint.created_by, owner.id);
    await json(await request("PATCH", sprintPath, admin, update), 200);
  });

  const assignedTask = await createTask(sprint, owner, { assignee_id: assignee.id });
  const managerTask = await createTask(sprint, admin, { title: "Assigned to manager", assignee_id: manager.id });
  const unassigned = await createTask(sprint, owner, { title: "Unassigned" });
  const taskPath = `/tasks/${assignedTask.id}`;

  await t.test("task creation and reads serialize snake_case and scope both list forms", async () => {
    assert.deepEqual(Object.keys(assignedTask).sort(), [
      "assignee_id", "created_at", "created_by", "description", "id", "priority",
      "sprint_id", "status", "title", "updated_at",
    ]);
    assert.equal(assignedTask.sprint_id, sprint.id);
    assert.equal(assignedTask.created_by, owner.id);
    assert.equal(assignedTask.assignee_id, assignee.id);
    assert.equal(assignedTask.status, "TODO");
    assert.equal(assignedTask.priority, "MEDIUM");
    assert.equal(managerTask.created_by, admin.id);
    assert.deepEqual(await json(await request("GET", taskPath, assignee), 200), { task: assignedTask, checklist: [] });
    assert.deepEqual(await json(await request("GET", nestedPath, assignee), 200), [{ task: assignedTask }]);
    const detail = await json<{ sprint: Sprint; tasks: Task[] }>(await request("GET", sprintPath, assignee), 200);
    assert.equal(detail.sprint.id, sprint.id);
    assert.deepEqual(detail.tasks, [assignedTask]);
    const assignedSprints = await json<{ sprint: Sprint }[]>(await request("GET", "/sprints", assignee), 200);
    assert.deepEqual(assignedSprints.map(({ sprint: item }) => item.id), [sprint.id]);
    assert.deepEqual(await json(await request("GET", nestedPath, manager), 200), [{ task: managerTask }]);
    for (const actor of [owner, admin]) {
      const tasks = await json<{ task: Task }[]>(await request("GET", nestedPath, actor), 200);
      assert.deepEqual(tasks.map(({ task }) => task.id).sort(), [assignedTask.id, managerTask.id, unassigned.id].sort());
      const sprintDetail = await json<{ tasks: Task[] }>(await request("GET", sprintPath, actor), 200);
      assert.deepEqual(sprintDetail.tasks.map(({ id }) => id).sort(), [assignedTask.id, managerTask.id, unassigned.id].sort());
    }
    const managed = await json<{ sprint: Sprint }[]>(await request("GET", "/sprints", manager), 200);
    assert.deepEqual(managed.map(({ sprint: item }) => item.id).sort(), [sprint.id, managerSprint.id].sort());
    const all = await json<{ sprint: Sprint }[]>(await request("GET", "/sprints", admin), 200);
    assert.ok([sprint.id, managerSprint.id].every((id) => all.some(({ sprint: item }) => item.id === id)));
  });

  await t.test("existing resources return 403 to callers without the applicable ownership or assignment", async () => {
    const denied: Array<[string, string, Actor, Record<string, unknown>?]> = [
      ["GET", sprintPath, outsider],
      ["PATCH", sprintPath, manager, sprintFields],
      ["PATCH", sprintPath, assignee, sprintFields],
      ["DELETE", sprintPath, manager],
      ["GET", nestedPath, outsider],
      ["POST", nestedPath, assignee, taskFields],
      ["POST", nestedPath, manager, taskFields],
      ["GET", taskPath, outsider],
      ["GET", taskPath, manager],
      ["GET", `/tasks/${unassigned.id}`, assignee],
      ["PATCH", taskPath, outsider, { status: "DONE" }],
      ["PATCH", taskPath, owner, { status: "DONE" }],
      ["PATCH", taskPath, manager, { status: "DONE" }],
      ["DELETE", taskPath, assignee],
      ["DELETE", `/tasks/${managerTask.id}`, manager],
    ];
    for (const [method, path, actor, body] of denied) {
      await expectError(await request(method, path, actor, body), 403, "Forbidden", "Insufficient permissions");
    }
    const managerOwned = await createTask(managerSprint, manager, { assignee_id: manager.id });
    const managerTaskPath = `/tasks/${managerOwned.id}`;
    await json(await request("PATCH", `/sprints/${managerSprint.id}`, manager, sprintFields), 200);
    const renamed = await json<{ task: Task }>(
      await request("PATCH", managerTaskPath, manager, { status: "IN_PROGRESS", title: "Renamed by assignee" }), 200,
    );
    assert.equal(renamed.task.title, "Renamed by assignee");
    await expectError(await request("PATCH", managerTaskPath, owner, { status: "DONE" }),
      403, "Forbidden", "Insufficient permissions");
    assert.deepEqual(await json(await request("DELETE", managerTaskPath, manager), 200), { message: "Task deleted" });
    assert.deepEqual(await json(await request("DELETE", `/sprints/${managerSprint.id}`, manager), 200),
      { message: "Sprint deleted" });
  });

  await t.test("task PATCH accepts a nonempty subset and enforces the current assignee", async () => {
    const started = await json<{ task: Task }>(
      await request("PATCH", taskPath, assignee, { status: "IN_PROGRESS", description: "In review" }), 200,
    );
    assert.deepEqual(started.task, { ...assignedTask, status: "IN_PROGRESS", description: "In review",
      updated_at: (await prisma.task.findUniqueOrThrow({ where: { id: assignedTask.id } })).updatedAt.toISOString() });
    const cleared = await json<{ task: Task }>(
      await request("PATCH", taskPath, assignee, { assignee_id: null }), 200,
    );
    assert.equal(cleared.task.assignee_id, null);
    await expectError(await request("PATCH", taskPath, assignee, { status: "DONE" }),
      403, "Forbidden", "Insufficient permissions");
    const reassigned = await json<{ task: Task }>(
      await request("PATCH", taskPath, admin, { assignee_id: assignee.id, priority: "HIGH" }), 200,
    );
    assert.equal(reassigned.task.assignee_id, assignee.id);
    assert.equal(reassigned.task.priority, "HIGH");
  });

  await t.test("all applicable handlers reject bad UUIDs and distinguish missing resources", async () => {
    const cases: Array<[string, (id: string) => string, "Sprint" | "Task", Record<string, unknown>?]> = [
      ["GET", (id) => `/sprints/${id}`, "Sprint"],
      ["PATCH", (id) => `/sprints/${id}`, "Sprint", sprintFields],
      ["DELETE", (id) => `/sprints/${id}`, "Sprint"],
      ["GET", (id) => `/sprints/${id}/tasks`, "Sprint"],
      ["POST", (id) => `/sprints/${id}/tasks`, "Sprint", taskFields],
      ["GET", (id) => `/tasks/${id}`, "Task"],
      ["PATCH", (id) => `/tasks/${id}`, "Task", { status: "DONE" }],
      ["DELETE", (id) => `/tasks/${id}`, "Task"],
    ];
    for (const [method, path, resource, body] of cases) {
      await expectError(await request(method, path("bad-uuid"), owner, body), 400, "Bad Request",
        path("bad-uuid").endsWith("/tasks") ? "Invalid sprintId UUID" : "Invalid id UUID");
      await expectError(await request(method, path(randomUUID()), owner, body), 404, "Not Found",
        `${resource} not found`);
      await expectError(await request(method, path("bad-uuid"), undefined, body),
        401, "Unauthorized", "Missing or expired token");
    }
  });

  await t.test("body validation rejects partial sprints, invalid task fields, and unknown assignees", async () => {
    for (const body of [
      {}, { name: "Partial" }, { name: "Missing end date", start_date: sprintFields.start_date },
      { ...sprintFields, name: "   " }, { ...sprintFields, start_date: "2026-02-30" },
      { ...sprintFields, end_date: "2025-01-01" },
      { ...sprintFields, end_date: "2026-01-01T02:00:00+02:00" },
      { ...sprintFields, created_by: outsider.id },
    ]) {
      await expectError(await request("PATCH", sprintPath, owner, body), 400, "Bad Request",
        "Invalid sprint request body");
      await expectError(await request("POST", "/sprints", owner, body), 400, "Bad Request",
        "Invalid sprint request body");
    }
    for (const body of [
      {}, { title: "Missing fields" }, { ...taskFields, title: "   " },
      { ...taskFields, assignee_id: "not-a-uuid" }, { ...taskFields, priority: "URGENT" },
      { ...taskFields, status: "DONE" },
    ]) {
      await expectError(await request("POST", nestedPath, owner, body), 400, "Bad Request", "Invalid task request body");
    }
    for (const body of [
      {}, { status: "todo" }, { priority: "URGENT" }, { assignee_id: "invalid" },
      { description: 23 }, { sprint_id: randomUUID() }, { created_by: outsider.id },
    ]) {
      await expectError(await request("PATCH", taskPath, assignee, body), 400, "Bad Request",
        "Invalid task request body");
    }
    const unknown = randomUUID();
    await expectError(await request("POST", nestedPath, owner, {
      ...taskFields, title: "Unknown assignee", assignee_id: unknown,
    }), 400, "Bad Request", "Assignee not found");
    await expectError(await request("PATCH", taskPath, assignee, { assignee_id: unknown }),
      400, "Bad Request", "Assignee not found");
    assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: assignedTask.id } })).assigneeId, assignee.id);
  });

  await t.test("title uniqueness is enforced on create and rename per sprint", async () => {
    const conflict = "A task with that title already exists in this sprint";
    await expectError(await request("POST", nestedPath, owner, taskFields), 409, "Conflict", conflict);
    await expectError(await request("PATCH", taskPath, assignee, { title: unassigned.title }), 409, "Conflict", conflict);
    assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: assignedTask.id } })).title, taskFields.title);
    const another = await createSprint(owner, "Another sprint");
    const sameTitle = await createTask(another, owner);
    assert.equal(sameTitle.title, assignedTask.title);
    const results = await Promise.all([
      request("POST", nestedPath, owner, { ...taskFields, title: "Concurrent duplicate" }),
      request("POST", nestedPath, owner, { ...taskFields, title: "Concurrent duplicate" }),
    ]);
    assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409]);
    await expectError(results.find(({ status }) => status === 409)!, 409, "Conflict", conflict);
  });

  await t.test("task list filters combine within the sprint and preserve caller visibility", async () => {
    const filterSprint = await createSprint(owner, "Filter fixture");
    const siblingSprint = await createSprint(owner, "Other filter fixture");
    const path = `/sprints/${filterSprint.id}/tasks`;
    assert.deepEqual(await listTaskIds(path + "?status=DONE&page=1", owner), []);

    const ownDone = randomUUID();
    const ownTodo = randomUUID();
    const ownLow = randomUUID();
    const otherDone = randomUUID();
    const unassigned = randomUUID();
    await prisma.task.createMany({
      data: [
        { id: ownDone, title: "Own done", status: "DONE", priority: "HIGH", assigneeId: assignee.id },
        { id: ownTodo, title: "Own todo", status: "TODO", priority: "HIGH", assigneeId: assignee.id },
        { id: ownLow, title: "Own low priority", status: "DONE", priority: "LOW", assigneeId: assignee.id },
        { id: otherDone, title: "Other done", status: "DONE", priority: "HIGH", assigneeId: manager.id },
        { id: unassigned, title: "Unassigned todo", status: "TODO", priority: "HIGH" },
        {
          title: "Done in another sprint", status: "DONE", priority: "HIGH",
          assigneeId: assignee.id, sprintId: siblingSprint.id,
        },
      ].map((task) => ({ sprintId: filterSprint.id, createdBy: owner.id, ...task })),
    });

    assert.deepEqual((await listTaskIds(path + "?status=DONE", owner)).sort(), [ownDone, ownLow, otherDone].sort());
    assert.deepEqual((await listTaskIds(path + "?priority=HIGH", owner)).sort(),
      [ownDone, ownTodo, otherDone, unassigned].sort());
    assert.deepEqual((await listTaskIds(path + "?assignee=" + assignee.id, owner)).sort(),
      [ownDone, ownTodo, ownLow].sort());
    assert.deepEqual(await listTaskIds(path + "?status=DONE&priority=HIGH&assignee=" + assignee.id, owner), [ownDone]);
    assert.deepEqual(await listTaskIds(path + "?assignee=" + randomUUID(), owner), []);

    const doneHigh = path + "?status=DONE&priority=HIGH";
    const otherAssigneePage = doneHigh + "&assignee=" + manager.id + "&pageSize=1";
    assert.deepEqual(await listTaskIds(doneHigh, assignee), [ownDone]);
    assert.deepEqual(await listTaskIds(otherAssigneePage, assignee), []);
    assert.deepEqual(await listTaskIds(otherAssigneePage, owner), [otherDone]);
    assert.deepEqual(await listTaskIds(otherAssigneePage, admin), [otherDone]);
    assert.deepEqual(await listTaskIds(doneHigh, manager), [otherDone]);
    await expectError(await request("GET", otherAssigneePage, outsider), 403, "Forbidden", "Insufficient permissions");
    await expectError(await request("GET", otherAssigneePage), 401, "Unauthorized", "Missing or expired token");
    await expectError(await request("GET", `/sprints/${randomUUID()}/tasks?status=DONE`, owner), 404,
      "Not Found", "Sprint not found");
  });

  await t.test("task list rejects invalid, repeated, and unknown query parameters", async () => {
    for (const query of [
      "status=", "status=done", "status=IN_REVIEW", "status=TODO&status=TODO",
      "status%5B%5D=TODO", "priority=high", "priority=URGENT", "priority%5Bvalue%5D=HIGH",
      "assignee=null", "assignee=invalid", "assignee=",
      "page=", "page=0", "page=-1", "page=01", "page=1.0", "page=1e2",
      "page=%2B1", "page=%201", "page=1%0A", "page=1&%70age=2", "page=9007199254740993",
      "page=2147483649&pageSize=1", "pageSize=0", "pageSize=101", "pageSize=2&pageSize=2",
      "pageSize%5B%5D=5", "search=task", "sort=created_at", "unknown=1", "__proto__=ignored",
    ]) {
      await expectError(await request("GET", nestedPath + "?" + query, owner), 400, "Bad Request",
        "Invalid task list query");
    }
  });

  await t.test("task list pagination is opt-in and runs after filtering, visibility, and stable ordering", async () => {
    const pagedSprint = await createSprint(owner, "Pagination fixture");
    const path = `/sprints/${pagedSprint.id}/tasks`;
    const fixture = { sprintId: pagedSprint.id, createdBy: owner.id, assigneeId: assignee.id };
    const baseTime = Date.UTC(2026, 0, 1);
    const ids = Array.from({ length: 23 }, () => randomUUID()).sort().reverse();
    const matching = ids.map((id, index) => ({
      ...fixture,
      id,
      title: "Matching task " + index,
      status: "DONE",
      createdAt: new Date(baseTime + Math.floor(index / 2) * 1000),
    }));
    const visibleNonmatch = randomUUID();
    await prisma.task.createMany({
      data: [
        ...matching,
        {
          ...fixture, id: visibleNonmatch, title: "Visible but not done", status: "TODO",
          createdAt: new Date(baseTime - 1000),
        },
        {
          ...fixture, assigneeId: manager.id, title: "Done but not visible", status: "DONE",
          createdAt: new Date(baseTime - 1000),
        },
      ],
    });

    const expectedIds = matching
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .map(({ id }) => id);
    const filtered = path + "?status=DONE";
    assert.deepEqual(await listTaskIds(path, assignee), [visibleNonmatch, ...expectedIds]);
    assert.deepEqual(await listTaskIds(filtered, assignee), expectedIds);
    assert.deepEqual(await listTaskIds(filtered + "&page=1", assignee), expectedIds.slice(0, 20));
    assert.deepEqual(await listTaskIds(filtered + "&page=2", assignee), expectedIds.slice(20));
    assert.deepEqual(await listTaskIds(filtered + "&pageSize=2", assignee), expectedIds.slice(0, 2));
    assert.deepEqual(await listTaskIds(filtered + "&page=2&pageSize=2", assignee), expectedIds.slice(2, 4));
    assert.deepEqual(await listTaskIds(filtered + "&pageSize=100", assignee), expectedIds);
    assert.deepEqual(await listTaskIds(filtered + "&page=3", assignee), []);
  });

  await t.test("sprint deletion is restricted and task deletion cascades to checklist items and comments", async () => {
    const disposable = await createSprint(owner, "Deletion fixture");
    const child = await createTask(disposable, owner);
    const parentPath = `/sprints/${disposable.id}`;
    const childPath = `/tasks/${child.id}`;
    const item = await prisma.checklistItem.create({ data: { taskId: child.id, content: "A checklist item" } });
    const comment = await prisma.taskComment.create({
      data: { taskId: child.id, userId: owner.id, content: "A comment" },
    });

    const detail = await json<{ task: Task; checklist: unknown[] }>(await request("GET", childPath, owner), 200);
    assert.deepEqual(detail, { task: child, checklist: [{
      id: item.id, task_id: child.id, content: item.content, is_complete: false,
      created_at: item.createdAt.toISOString(), updated_at: item.updatedAt.toISOString(),
    }] });
    await expectError(await request("DELETE", parentPath, owner), 409, "Conflict",
      "Cannot delete a sprint that contains tasks");
    assert.deepEqual(await json(await request("GET", parentPath, owner), 200), { sprint: disposable, tasks: [child] });
    assert.equal(await prisma.task.count({ where: { id: child.id } }), 1);
    assert.deepEqual(await json(await request("DELETE", childPath, owner), 200), { message: "Task deleted" });
    assert.equal(await prisma.task.count({ where: { id: child.id } }), 0);
    assert.equal(await prisma.checklistItem.count({ where: { id: item.id } }), 0);
    assert.equal(await prisma.taskComment.count({ where: { id: comment.id } }), 0);
    await expectError(await request("DELETE", childPath, owner), 404, "Not Found", "Task not found");
    const adminDeleted = await createTask(disposable, owner);
    assert.deepEqual(await json(await request("DELETE", `/tasks/${adminDeleted.id}`, admin), 200),
      { message: "Task deleted" });
    assert.deepEqual(await json(await request("DELETE", parentPath, admin), 200), { message: "Sprint deleted" });
    await expectError(await request("GET", parentPath, owner), 404, "Not Found", "Sprint not found");
  });

  await t.test("sprint deletion preserves P2003 handling and sanitizes unrelated restriction errors", async (t) => {
    const delegate = prisma.sprint;
    const originalDeleteMany = delegate.deleteMany;
    const logError = t.mock.method(console, "error", () => {});
    let injected: Error = new Prisma.PrismaClientKnownRequestError("Fixture foreign-key error", {
      code: "P2003",
      clientVersion: Prisma.prismaVersion.client,
      meta: { constraint: "tasks_sprint_id_fkey" },
    });
    const deleteMany = t.mock.fn(async () => { throw injected; });
    // Prisma delegates expose virtual methods, so install the mock as a value.
    Object.defineProperty(delegate, "deleteMany", { configurable: true, writable: true, value: deleteMany });
    try {
      await expectError(await request("DELETE", sprintPath, owner), 409, "Conflict",
        "Cannot delete a sprint that contains tasks");

      injected = new Prisma.PrismaClientUnknownRequestError(
        'ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { ' +
        'code: "23001", message: "Restriction on \\"other_sprint_fkey\\"", severity: "ERROR", ' +
        'detail: Some("Related to \\"tasks_sprint_id_fkey\\"") }) })',
        { clientVersion: Prisma.prismaVersion.client },
      );
      await expectError(await request("DELETE", sprintPath, owner), 500, "Internal Server Error", "Unexpected failures");
      assert.equal(deleteMany.mock.callCount(), 2);
      assert.equal(logError.mock.callCount(), 1);
    } finally {
      delegate.deleteMany = originalDeleteMany;
    }
  });

  await t.test("two competing reassignments can succeed only once for the current assignee", async () => {
    const task = await createTask(sprint, owner, { title: "Concurrent reassignment", assignee_id: assignee.id });
    const path = `/tasks/${task.id}`;
    const responses = await Promise.all([
      request("PATCH", path, assignee, { assignee_id: manager.id, status: "IN_PROGRESS" }),
      request("PATCH", path, assignee, { assignee_id: outsider.id, status: "DONE" }),
    ]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 403]);
    const winner = await json<{ task: Task }>(responses.find(({ status }) => status === 200)!, 200);
    await expectError(responses.find(({ status }) => status === 403)!, 403, "Forbidden", "Insufficient permissions");
    const saved = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(saved.assigneeId, winner.task.assignee_id);
    assert.equal(saved.status, winner.task.status);
  });

  await t.test("a task creation racing sprint deletion cannot leave an orphan", async () => {
    const raced = await createSprint(owner, "Concurrent deletion");
    const path = `/sprints/${raced.id}`;
    const [created, deleted] = await Promise.all([
      request("POST", path + "/tasks", owner, taskFields),
      request("DELETE", path, owner),
    ]);
    if (created.status === 201) {
      const { task } = await json<{ task: Task }>(created, 201);
      await expectError(deleted, 409, "Conflict", "Cannot delete a sprint that contains tasks");
      assert.equal(await prisma.task.count({ where: { id: task.id, sprintId: raced.id } }), 1);
      assert.equal(await prisma.sprint.count({ where: { id: raced.id } }), 1);
    } else {
      await expectError(created, 404, "Not Found", "Sprint not found");
      assert.deepEqual(await json(deleted, 200), { message: "Sprint deleted" });
      assert.equal(await prisma.task.count({ where: { sprintId: raced.id } }), 0);
      assert.equal(await prisma.sprint.count({ where: { id: raced.id } }), 0);
    }
  });

  await t.test("assignee and admin can add, complete, reopen, and delete checklist items", async () => {
    const task = await createTask(sprint, owner, { title: "Checklist lifecycle", assignee_id: assignee.id });
    const detailPath = `/tasks/${task.id}`;
    const item = await createChecklistItem(task.id, assignee, "  Publish release notes  ");
    const itemPath = detailPath + "/checklist/" + item.id;
    const saved = await prisma.checklistItem.findUniqueOrThrow({ where: { id: item.id } });
    assert.deepEqual(item, {
      id: saved.id,
      task_id: task.id,
      content: "Publish release notes",
      is_complete: false,
      created_at: saved.createdAt.toISOString(),
      updated_at: saved.updatedAt.toISOString(),
    });

    for (const reader of [owner, assignee, admin]) {
      const detail = await json<{ task: Task; checklist: ChecklistItem[] }>(await request("GET", detailPath, reader), 200);
      assert.deepEqual(detail, { task, checklist: [item] });
    }
    await expectError(await request("GET", detailPath, outsider), 403, "Forbidden", "Insufficient permissions");

    // Backdate the fixture so this check doesn't depend on clock resolution.
    const oldUpdate = new Date("2020-01-01T00:00:00.000Z");
    await prisma.checklistItem.update({ where: { id: item.id }, data: { updatedAt: oldUpdate } });
    const { item: completed } = await json<{ item: ChecklistItem }>(
      await request("PATCH", itemPath, admin, { is_complete: true }), 200,
    );
    const completedRow = await prisma.checklistItem.findUniqueOrThrow({ where: { id: item.id } });
    assert.equal(completedRow.isComplete, true);
    assert.ok(completedRow.updatedAt > oldUpdate);
    assert.deepEqual(completed, { ...item, is_complete: true, updated_at: completedRow.updatedAt.toISOString() });

    const { item: reopened } = await json<{ item: ChecklistItem }>(
      await request("PATCH", itemPath, assignee, { is_complete: false }), 200,
    );
    assert.deepEqual(reopened, { ...completed, is_complete: false, updated_at: reopened.updated_at });
    assert.ok(Date.parse(reopened.updated_at) >= Date.parse(completed.updated_at));
    assert.equal((await prisma.checklistItem.findUniqueOrThrow({ where: { id: item.id } })).isComplete, false);
    assert.deepEqual(await json(await request("DELETE", itemPath, assignee), 200), { message: "Checklist item deleted" });
    await expectError(await request("DELETE", itemPath, assignee), 404, "Not Found", "Checklist item not found");
    assert.deepEqual(await json(await request("GET", detailPath, assignee), 200), { task, checklist: [] });

    const cascadeItem = await createChecklistItem(task.id, admin);
    await json(await request("DELETE", detailPath, owner), 200);
    assert.equal(await prisma.checklistItem.count({ where: { id: cascadeItem.id } }), 0);
  });

  await t.test("checklist mutations enforce assignment, parent permission, and cookie Origin", async () => {
    const task = await createTask(sprint, owner, { title: "Checklist permissions", assignee_id: assignee.id });
    const listPath = `/tasks/${task.id}/checklist`;
    const item = await createChecklistItem(task.id, admin);
    const itemPath = listPath + "/" + item.id;
    const mutations = [
      ["POST", listPath, { content: "Denied checklist content" }],
      ["PATCH", itemPath, { is_complete: true }],
      ["DELETE", itemPath, undefined],
    ] as const;

    for (const [method, path, body] of mutations) {
      for (const unauthorized of [owner, manager, outsider]) {
        await expectError(await request(method, path, unauthorized, body), 403, "Forbidden", "Insufficient permissions");
      }
      await expectError(await request(method, path, undefined, body), 401, "Unauthorized", "Missing or expired token");
    }
    const missingItemPath = listPath + "/" + randomUUID();
    await expectError(await request("PATCH", missingItemPath, owner, { is_complete: true }), 403, "Forbidden",
      "Insufficient permissions");
    await expectError(await request("DELETE", missingItemPath, owner), 403, "Forbidden", "Insufficient permissions");
    assert.equal(await prisma.checklistItem.count({ where: { taskId: task.id } }), 1);
    assert.equal((await prisma.checklistItem.findUniqueOrThrow({ where: { id: item.id } })).isComplete, false);

    const cookie = { Cookie: "access_token=" + assignee.token };
    const body = { content: "Checklist from trusted origin" };
    for (const headers of [cookie, { ...cookie, Origin: "http://127.0.0.1:3001" }]) {
      await expectError(await request("POST", listPath, undefined, body, { headers }), 403, "Forbidden",
        "Request origin is not allowed");
    }
    await json(await request("POST", listPath, undefined, body, { headers: { ...cookie, Origin: origin } }), 201);

    const unassigned = await createTask(sprint, owner, { title: "Unassigned checklist" });
    const unassignedPath = `/tasks/${unassigned.id}/checklist`;
    const adminItem = await createChecklistItem(unassigned.id, admin);
    const adminItemPath = unassignedPath + "/" + adminItem.id;
    await expectError(await request("POST", unassignedPath, owner, body), 403, "Forbidden", "Insufficient permissions");
    await expectError(await request("PATCH", adminItemPath, owner, { is_complete: true }), 403, "Forbidden",
      "Insufficient permissions");
    await expectError(await request("DELETE", adminItemPath, owner), 403, "Forbidden", "Insufficient permissions");
    const { item: adminUpdated } = await json<{ item: ChecklistItem }>(
      await request("PATCH", adminItemPath, admin, { is_complete: true }), 200,
    );
    assert.equal(adminUpdated.is_complete, true);
    assert.deepEqual(await json(await request("DELETE", adminItemPath, admin), 200),
      { message: "Checklist item deleted" });
  });

  await t.test("checklist mutations reject invalid input and scope items to the requested task", async () => {
    const task = await createTask(sprint, owner, { title: "Checklist validation", assignee_id: assignee.id });
    const otherTask = await createTask(sprint, owner, { title: "Checklist cross-task fixture", assignee_id: assignee.id });
    const path = `/tasks/${task.id}/checklist`;
    const item = await createChecklistItem(task.id, assignee);
    const otherItem = await createChecklistItem(otherTask.id, assignee);
    const itemPath = path + "/" + item.id;
    const postBody = { content: "Valid checklist content" };
    const patchBody = { is_complete: true };

    for (const body of [
      {}, [], { content: null }, { content: 1 }, { content: "" }, { content: " \t\n " },
      { content: "bad\0content" }, { ...postBody, is_complete: true }, { ...postBody, task_id: otherTask.id },
    ]) {
      await expectError(await request("POST", path, assignee, body), 400, "Bad Request", "Invalid checklist request body");
    }
    for (const body of [
      {}, { is_complete: null }, { is_complete: "true" }, { is_complete: 1 }, { ...patchBody, content: "Extra" },
    ]) {
      await expectError(await request("PATCH", itemPath, assignee, body), 400, "Bad Request",
        "Invalid checklist request body");
    }
    await expectError(await request("POST", path, assignee, undefined, {
      headers: { "Content-Type": "text/plain" }, body: JSON.stringify(postBody),
    }), 400, "Bad Request", "Invalid checklist request body");

    const invalidTask = "/tasks/bad-uuid/checklist";
    const missingTask = `/tasks/${randomUUID()}/checklist`;
    for (const [method, suffix, body] of [["POST", "", postBody], ["PATCH", "/" + item.id, patchBody],
      ["DELETE", "/" + item.id, undefined]] as const) {
      await expectError(await request(method, invalidTask + suffix, assignee, body), 400, "Bad Request",
        "Invalid taskId UUID");
      await expectError(await request(method, missingTask + suffix, assignee, body), 404, "Not Found", "Task not found");
    }
    for (const [method, body] of [["PATCH", patchBody], ["DELETE", undefined]] as const) {
      await expectError(await request(method, path + "/bad-uuid", assignee, body), 400, "Bad Request",
        "Invalid itemId UUID");
      for (const id of [randomUUID(), otherItem.id]) {
        await expectError(await request(method, path + "/" + id, assignee, body), 404, "Not Found",
          "Checklist item not found");
      }
    }
    const row = await prisma.checklistItem.findUniqueOrThrow({ where: { id: otherItem.id } });
    assert.equal(row.taskId, otherTask.id);
    assert.equal(row.isComplete, false);
    assert.equal(await prisma.checklistItem.count({ where: { taskId: task.id } }), 1);
    assert.equal((await prisma.checklistItem.findUniqueOrThrow({ where: { id: item.id } })).isComplete, false);
  });

  await t.test("a blocked checklist mutation rechecks the assignee after concurrent reassignment", async () => {
    const task = await createTask(sprint, owner, { title: "Checklist reassignment", assignee_id: assignee.id });
    const path = `/tasks/${task.id}/checklist`;
    // Separate clients keep the test independent of the API client's pool size.
    const blocker = new PrismaClient({ datasourceUrl: connection });
    const observer = new PrismaClient({ datasourceUrl: connection });
    const controller = new AbortController();
    let pending: Promise<{ response: Response } | { error: unknown }> | undefined;
    try {
      for (const client of [blocker, observer]) {
        const [identity] = await client.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
        assert.equal(identity.name, database);
      }
      await blocker.$transaction(async (tx) => {
        const [{ pid: blockingPid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await tx.task.update({ where: { id: task.id }, data: { assigneeId: manager.id } });
        pending = request("POST", path, assignee, { content: "Former assignee must not add this" }, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
        }).then((response) => ({ response }), (error: unknown) => ({ error }));

        const deadline = performance.now() + 3_000;
        while (performance.now() < deadline) {
          const [row] = await observer.$queryRaw<{ blocked: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database()
                AND wait_event_type = 'Lock'
                AND ${blockingPid}::int = ANY(pg_blocking_pids(pid))
            ) AS blocked
          `;
          if (row.blocked) return;
          await delay(25);
        }
        assert.fail("The checklist request never waited on the reassignment transaction");
      }, { timeout: 10_000 });

      assert.ok(pending);
      const result = await pending;
      if ("error" in result) throw result.error;
      await expectError(result.response, 403, "Forbidden", "Insufficient permissions");
      assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).assigneeId, manager.id);
      assert.equal(await prisma.checklistItem.count({ where: { taskId: task.id } }), 0);
      await createChecklistItem(task.id, manager);
    } finally {
      controller.abort();
      await pending;
      await Promise.all([blocker.$disconnect(), observer.$disconnect()]);
    }
  });

  await t.test("a blocked checklist update returns 404 after concurrent parent task deletion", async () => {
    const task = await createTask(sprint, owner, { title: "Checklist parent deletion", assignee_id: assignee.id });
    const item = await createChecklistItem(task.id, assignee);
    const path = `/tasks/${task.id}/checklist/${item.id}`;
    const blocker = new PrismaClient({ datasourceUrl: connection });
    const observer = new PrismaClient({ datasourceUrl: connection });
    const controller = new AbortController();
    let pending: Promise<{ response: Response } | { error: unknown }> | undefined;
    try {
      for (const client of [blocker, observer]) {
        const [identity] = await client.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
        assert.equal(identity.name, database);
      }
      await blocker.$transaction(async (tx) => {
        const [{ pid: blockingPid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await tx.task.delete({ where: { id: task.id } });
        pending = request("PATCH", path, assignee, { is_complete: true }, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
        }).then((response) => ({ response }), (error: unknown) => ({ error }));

        const deadline = performance.now() + 3_000;
        while (performance.now() < deadline) {
          const [row] = await observer.$queryRaw<{ blocked: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database()
                AND wait_event_type = 'Lock'
                AND strpos(query, 'FOR SHARE') > 0
                AND ${blockingPid}::int = ANY(pg_blocking_pids(pid))
            ) AS blocked
          `;
          if (row.blocked) return;
          await delay(25);
        }
        assert.fail("The checklist request never waited on the parent task deletion");
      }, { timeout: 10_000 });

      assert.ok(pending);
      const result = await pending;
      if ("error" in result) throw result.error;
      await expectError(result.response, 404, "Not Found", "Task not found");
      assert.equal(await prisma.task.count({ where: { id: task.id } }), 0);
      assert.equal(await prisma.checklistItem.count({ where: { taskId: task.id } }), 0);
    } finally {
      controller.abort();
      await pending;
      await Promise.all([blocker.$disconnect(), observer.$disconnect()]);
    }
  });

  await t.test("comment endpoints still return their authenticated placeholders", async () => {
    for (const method of ["GET", "POST"]) {
      await expectError(await request(method, taskPath + "/comments", admin), 501,
        "Not Implemented", "Endpoint stub — not yet implemented");
    }
  });
});
