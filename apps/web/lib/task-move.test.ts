import assert from "node:assert/strict";
import { test } from "node:test";
import { createSessionCoordinator } from "./api";
import { createMoveRegistry, filterTasks, isSiblingTaskList, moveRejection, observedMove, replaceMovedTask, resolveDrop, type Move } from "./task-move";
import { emptyFilters, TaskHttpError, updateTask, type Task } from "./task-state";

const sprint = "00000000-0000-4000-8000-000000000001";
const task: Task = {
  id: "00000000-0000-4000-8000-000000000002", sprint_id: sprint, title: "Review", status: "TODO",
  priority: "HIGH", assignee_id: "00000000-0000-4000-8000-000000000003", description: null,
};
const move: Move = { taskId: task.id, from: "TODO", to: "DONE" };
const peer = { ...move, taskId: "peer" };

function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((finish) => { resolve = finish; });
  return { promise, resolve };
}

test("a reserved move survives subscription cleanup and releases only after its own settlement and read", () => {
  const registry = createMoveRegistry();
  const leave = registry.subscribe(() => {});
  const ticket = registry.reserve(sprint, move);
  assert.ok(ticket);
  ticket.markDispatched();
  const operation = registry.read(sprint).operation;
  assert.ok(operation);
  assert.equal(operation.phase, "pending");
  leave();
  const returnToBoard = registry.subscribe(() => {});
  registry.reconciled(sprint, operation.id);
  assert.equal(registry.read(sprint).operation, operation);
  assert.equal(registry.reserve(sprint, peer), undefined);
  assert.ok(registry.reserve("other sprint", peer));
  ticket.settle("confirmed");
  assert.equal(registry.read(sprint).operation?.phase, "recheck");
  assert.equal(registry.reserve(sprint, peer), undefined);
  registry.reconciled(sprint, operation.id + 1);
  assert.ok(registry.read(sprint).operation);
  registry.reconciled(sprint, operation.id);
  assert.ok(registry.reserve(sprint, move));
  ticket.settle("uncertain");
  assert.equal(registry.read(sprint).blocked.size, 0);
  returnToBoard();
});

test("cancellation before dispatch clears the reservation without blocking the task", () => {
  const registry = createMoveRegistry();
  const ticket = registry.reserve(sprint, move);
  assert.ok(ticket);
  ticket.settle("uncertain");
  assert.equal(registry.read(sprint).operation, undefined);
  assert.equal(registry.read(sprint).blocked.size, 0);
  assert.ok(registry.reserve(sprint, move));
});

for (const outcome of ["uncertain", "rejected"] as const) {
  test(`a dispatched move classified as ${outcome} requires a fresh read and applies the correct task lock`, () => {
    const registry = createMoveRegistry();
    const ticket = registry.reserve(sprint, move);
    assert.ok(ticket);
    ticket.markDispatched();
    ticket.settle(outcome);
    const operation = registry.read(sprint).operation;
    assert.ok(operation);
    assert.equal(registry.reserve(sprint, peer), undefined);
    registry.reconciled(sprint, operation.id);
    assert.equal(registry.read(sprint).blocked.has(task.id), outcome === "uncertain");
    if (outcome === "uncertain") assert.equal(registry.reserve(sprint, move), undefined);
    else assert.ok(registry.reserve(sprint, move));
    if (outcome === "uncertain") assert.ok(registry.reserve(sprint, peer));
  });
}

test("the move dispatch callback waits for credentials and is skipped on cancellation", async () => {
  const credentials = deferredResponse();
  const log: string[] = [];
  const client = createSessionCoordinator(async (path) => {
    log.push(path);
    return path.endsWith("/logout") ? credentials.promise : new Response(null, { status: 401 });
  });
  const logout = client.signOut();
  const abort = new AbortController();
  const init = { method: "PATCH", body: '{"status":"DONE"}' };
  const options = { replayOnUnauthorized: false, onPatchDispatch: () => { log.push("dispatch"); } };
  const cancelled = assert.rejects(client.authenticatedApiFetch("/task", { ...init, signal: abort.signal }, options), { name: "AbortError" });
  const live = client.authenticatedApiFetch("/task", init, options);
  abort.abort();
  await cancelled;
  assert.deepEqual(log, ["/api/v1/auth/logout"]);
  credentials.resolve(new Response(null, { status: 500 }));
  await logout;
  assert.equal((await live).status, 401);
  assert.deepEqual(log, ["/api/v1/auth/logout", "dispatch", "/task"]);
});

test("the move PATCH passes the dispatch hook through and does not replay a 401", async (t) => {
  const log: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    log.push([new URL(url).pathname, options.method, options.body]);
    return new Response(null, { status: 401 });
  });
  await assert.rejects(updateTask(sprint, task.id, { status: "DONE" }, new AbortController().signal, {
    replayOnUnauthorized: false, onPatchDispatch() { log.push("dispatch"); },
  }), { status: 401 });
  assert.deepEqual(log, ["dispatch", [`/api/v1/tasks/${task.id}`, "PATCH", '{"status":"DONE"}']]);
});

test("drop validation uses the current filtered source and only accepts cross-column changes", () => {
  assert.deepEqual(resolveDrop([task], task.id, "TODO", "DONE"), move);
  assert.equal(resolveDrop([], task.id, "TODO", "DONE"), undefined);
  assert.equal(resolveDrop([task], task.id, "DONE", "TODO"), undefined);
  assert.equal(resolveDrop([task], task.id, "TODO", "TODO"), undefined);
  assert.equal(resolveDrop([task], task.id, "TODO", null), undefined);
});

test("optimistic rows retain order and respect filters and confirmed fields", () => {
  const other = { ...task, id: "other" };
  const saved: Task = { ...task, status: "DONE", priority: "LOW" };
  assert.deepEqual(replaceMovedTask([other, task], move, emptyFilters, saved), [other, saved]);
  assert.deepEqual(replaceMovedTask([other, task], move, { ...emptyFilters, status: "TODO" }), [other]);
  assert.deepEqual(filterTasks([task, saved], { status: "DONE", priority: "LOW", assignee: task.assignee_id!.toUpperCase() }), [saved]);
  assert.equal(task.status, "TODO");
});

test("cache key matching never invalidates other sprint or task detail data", () => {
  const base = "/api/v1/sprints/sprint-1/tasks";
  assert.equal(isSiblingTaskList(base, base, base), false);
  assert.equal(isSiblingTaskList(`${base}?status=DONE`, base, base), true);
  assert.equal(isSiblingTaskList(base, base, `${base}?status=DONE`), true);
  assert.equal(isSiblingTaskList(`${base}-other?status=DONE`, base, base), false);
  assert.equal(isSiblingTaskList("/api/v1/sprints/sprint-2/tasks", base, base), false);
  assert.equal(isSiblingTaskList(["task-dialog", task.id], base, base), false);
});

test("reconciliation describes each observed status without reclassifying an uncertain outcome", () => {
  assert.equal(observedMove(move, [{ ...task, status: "DONE" }]), "Current status: Done.");
  assert.equal(observedMove(move, [task]), "Current status: Todo.");
  assert.equal(observedMove(move, [{ ...task, status: "IN_PROGRESS" }]), "Current status: In Progress.");
  assert.equal(observedMove(move, []), "The task is no longer visible.");
  assert.match(moveRejection(new TaskHttpError(403)) ?? "", /permission/);
  assert.equal(moveRejection(new TaskHttpError(500)), undefined);
  assert.equal(moveRejection(new TypeError("Network failure")), undefined);
});
