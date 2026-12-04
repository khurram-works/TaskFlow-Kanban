import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createTask, fetchTaskDetail, fetchTasks, groupTasks, TaskHttpError, taskCreateBody, taskListKey,
  taskPatchBody, taskWriteRejection, toggleChecklist, updateTask, validateTaskFields, type Task,
} from "./task-state";

const sprintId = "08e77a51-524e-49e6-a289-034cc985e392";
const taskId = "504744c7-4aa3-4af5-960b-3f7873d8e4d5";
const assignee = "aef136cb-5b3a-42e4-925e-26023942def0";
const itemId = "41b70a48-a853-44c4-badb-2385603a9499";
const task: Task = {
  id: taskId, sprint_id: sprintId, title: "Prepare release", description: "Confirm checks",
  status: "TODO", priority: "MEDIUM", assignee_id: assignee,
};
const checklist = { id: itemId, task_id: taskId, content: "Verify build", is_complete: false };
const signal = () => new AbortController().signal;

test("task filters use the exact canonical query and omit pagination and unset fields", () => {
  const base = `/api/v1/sprints/${sprintId}/tasks`;
  assert.equal(taskListKey(sprintId), base);
  assert.equal(taskListKey(sprintId, { assignee: "", status: "", priority: "HIGH" }), `${base}?priority=HIGH`);
  assert.equal(
    taskListKey(sprintId, { status: "IN_PROGRESS", priority: "LOW", assignee: ` ${assignee.toUpperCase()} ` }),
    `${base}?status=IN_PROGRESS&priority=LOW&assignee=${assignee}`,
  );
  assert.throws(() => taskListKey("invalid"));
  assert.throws(() => taskListKey(sprintId, { status: "", priority: "", assignee: "bad&priority=HIGH" }));
  assert.throws(() => taskListKey(sprintId, { status: "todo", priority: "", assignee: "" }));
});

test("groups visible tasks by API status and preserves the server order in each column", () => {
  const next = { ...task, title: "Second" };
  const done = { ...task, status: "DONE" as const };
  const working = { ...task, status: "IN_PROGRESS" as const };
  assert.deepEqual(groupTasks([task, done, next, working]), {
    TODO: [task, next], IN_PROGRESS: [working], DONE: [done],
  });
});

test("validates task form values, keeps description whitespace and sends only changed edit fields", () => {
  const input = { ...task, title: "  Release  ", assignee_id: " ", description: "" };
  const result = validateTaskFields(input);
  assert.ok("value" in result);
  assert.deepEqual(taskCreateBody(result.value), { title: "Release", assignee_id: null, description: null, priority: "MEDIUM" });
  assert.deepEqual(taskPatchBody(result.value, task), { title: "Release", assignee_id: null, description: null });
  assert.deepEqual(taskPatchBody(task, task), {});
  assert.deepEqual(taskPatchBody({ ...task, status: "DONE" }, task), { status: "DONE" });
  const multiline = validateTaskFields({ ...task, description: " first\n second " });
  assert.ok("value" in multiline);
  assert.equal(multiline.value.description, " first\n second ");
  for (const extra of [{ title: "   " }, { title: "a\0b" }, { description: "\0" }, { assignee_id: "not a UUID" }]) {
    assert.ok("error" in validateTaskFields({ ...task, ...extra }));
  }
});

test("edit treats empty descriptions as equivalent and still sends intentionally cleared descriptions", () => {
  const original = { ...task, description: "" };
  const statusOnly = validateTaskFields({ ...original, status: "DONE" });
  assert.ok("value" in statusOnly);
  assert.deepEqual(taskPatchBody(statusOnly.value, original), { status: "DONE" });
  assert.deepEqual(taskPatchBody({ ...original, description: null }, original), {});
  assert.deepEqual(taskPatchBody(original, { ...original, description: null }), {});
  assert.deepEqual(taskPatchBody(original, { ...original, description: "Original text" }), { description: null });
  assert.deepEqual(taskPatchBody({ ...original, description: "  " }, original), { description: "  " });
});

test("uses the API response wrappers and rejects tasks or checklist rows with a different parent", async (t) => {
  const responses = [
    [{ task }], { task, checklist: [checklist] }, [task],
    [{ task: { ...task, sprint_id: assignee } }],
    { task: { ...task, id: assignee }, checklist: [] },
    { task, checklist: [{ ...checklist, task_id: assignee }] },
  ];
  const transport = t.mock.method(globalThis, "fetch", async () => Response.json(responses.shift()));
  const key = taskListKey(sprintId);
  assert.deepEqual(await fetchTasks(sprintId, key, signal()), [task]);
  assert.deepEqual(await fetchTaskDetail(sprintId, taskId, signal()), { task, checklist: [checklist] });
  await assert.rejects(fetchTasks(sprintId, key, signal()), /Invalid task response/);
  await assert.rejects(fetchTasks(sprintId, key, signal()), /Invalid task response/);
  await assert.rejects(fetchTaskDetail(sprintId, taskId, signal()), /Invalid task response/);
  await assert.rejects(fetchTaskDetail(sprintId, taskId, signal()), /Invalid checklist response/);
  assert.equal(transport.mock.callCount(), 6);
});

test("create, edit, and checklist writes send the expected methods and payloads", async (t) => {
  const item = { ...checklist, is_complete: true };
  const replies = [
    Response.json({ task }, { status: 201 }),
    Response.json({ task: { ...task, title: "Renamed" } }),
    Response.json({ item }),
  ];
  const requests: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({ path: new URL(url).pathname, method: init.method, body: JSON.parse(String(init.body)) });
    assert.equal(init.credentials, "include");
    return replies.shift()!;
  });
  assert.deepEqual(await createTask(sprintId, task, signal()), task);
  assert.equal((await updateTask(sprintId, taskId, { title: "Renamed" }, signal())).title, "Renamed");
  assert.deepEqual(await toggleChecklist(taskId, itemId, true, signal()), item);
  assert.deepEqual(requests, [
    { path: taskListKey(sprintId), method: "POST", body: taskCreateBody(task) },
    { path: `/api/v1/tasks/${taskId}`, method: "PATCH", body: { title: "Renamed" } },
    { path: `/api/v1/tasks/${taskId}/checklist/${itemId}`, method: "PATCH", body: { is_complete: true } },
  ]);
});

test("an initial create 401 sends one POST and does not expose the server message", async (t) => {
  const transport = t.mock.method(globalThis, "fetch", async () => Response.json({ message: "private detail" }, { status: 401 }));
  await assert.rejects(createTask(sprintId, task, signal()), (error: unknown) => {
    assert.ok(error instanceof TaskHttpError);
    assert.equal(error.status, 401);
    assert.match(taskWriteRejection(error) ?? "", /Sign in again/);
    assert.doesNotMatch(error.message, /private detail/);
    return true;
  });
  assert.equal(transport.mock.callCount(), 1);
  assert.equal(taskWriteRejection(new TaskHttpError(500)), undefined);
});
