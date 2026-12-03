import assert from "node:assert/strict";
import { test } from "node:test";
import { apiUrl } from "./api";
import {
  confirmedCreateRejection, createSprint, fetchSprintList, parseSprintList, reconcileCreatedSprint,
  sprintListKey, SprintHttpError, validateSprintInput, type SprintRow,
} from "./sprint-state";

const input = { name: "First sprint", start_date: "2028-02-29", end_date: "2028-03-04" };
const sprint = {
  id: "bc1daab8-0a1b-4fa6-8e0a-6c01e7cdc377",
  name: input.name,
  start_date: `${input.start_date}T00:00:00.000Z`,
  end_date: `${input.end_date}T00:00:00.000Z`,
};
const saved = { kind: "saved", sprint } as const;

test("sprint inputs trim the name and require real, ordered date-only values", () => {
  assert.deepEqual(validateSprintInput({ ...input, name: `  ${input.name} ` }), { value: input });
  for (const invalid of [
    { name: "  " }, { name: "Sprint\0" }, { start_date: "2027-02-29" }, { start_date: "0000-01-01" },
    { start_date: sprint.start_date }, { end_date: input.start_date }, { end_date: "2028-02-28" },
  ]) {
    assert.ok("error" in validateSprintInput({ ...input, ...invalid }));
  }
});

test("sprint list accepts the API wrapper and rejects malformed records", () => {
  assert.deepEqual(parseSprintList([]), []);
  assert.deepEqual(parseSprintList([{ sprint: { ...sprint, created_by: "extra" } }]), [saved]);
  for (const invalid of [[sprint], { sprint }, [{ sprint: null }], [{ sprint: { ...sprint, id: "bad" } }],
    [{ sprint: { ...sprint, end_date: input.end_date } }]]) {
    assert.throws(() => parseSprintList(invalid), /Invalid sprint/);
  }
});

test("a confirmed sprint replaces the pending row without duplicating saved IDs", () => {
  const other: SprintRow = { kind: "saved", sprint: { ...sprint, id: "another", name: "Existing sprint" } };
  const pending: SprintRow = { kind: "pending", key: "pending", sprint: input };
  assert.deepEqual(reconcileCreatedSprint(sprint, [other, saved, pending]), [other, saved]);
});

test("GET and POST use the approved wrappers, cookie transport, and exact create body", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, request?: RequestInit) =>
    request?.method === "POST" ? Response.json({ sprint }, { status: 201 }) : Response.json([{ sprint }]));
  const signal = new AbortController().signal;
  assert.deepEqual(await fetchSprintList(signal), [saved]);
  assert.deepEqual(await createSprint(input, signal), sprint);
  const [[readUrl, read], [writeUrl, write]] = fetch.mock.calls.map(({ arguments: args }) => args);
  assert.equal(readUrl, apiUrl(sprintListKey));
  assert.equal(writeUrl, readUrl);
  assert.equal(read?.cache, "no-store");
  assert.equal(write?.credentials, "include");
  assert.equal(write?.redirect, "error");
  assert.deepEqual(JSON.parse(String(write?.body)), input);
});

test("create distinguishes confirmed rejection from unknown outcomes", async (t) => {
  for (const status of [400, 401, 403, 409, 429]) {
    assert.ok(confirmedCreateRejection(new SprintHttpError(status)));
  }
  for (const error of [new SprintHttpError(500), new TypeError(), new DOMException("Timed out", "TimeoutError")]) {
    assert.equal(confirmedCreateRejection(error), undefined);
  }
  t.mock.method(globalThis, "fetch", async () => Response.json({ unexpected: true }, { status: 201 }));
  await assert.rejects(createSprint(input, new AbortController().signal), (error: unknown) =>
    error instanceof Error && !confirmedCreateRejection(error));
});

test("a create timeout aborts the transport without resending the POST", async (t) => {
  const timeout = new AbortController();
  const deadline = t.mock.method(AbortSignal, "timeout", () => timeout.signal);
  const fetch = t.mock.method(globalThis, "fetch", (_url: string, request?: RequestInit) => new Promise<Response>((_, reject) => {
    request?.signal?.addEventListener("abort", () => reject(request.signal?.reason), { once: true });
  }));
  const result = assert.rejects(createSprint(input, new AbortController().signal), { name: "TimeoutError" });
  assert.deepEqual(deadline.mock.calls[0].arguments, [10_000]);
  assert.equal(fetch.mock.callCount(), 1);
  timeout.abort(new DOMException("Timed out", "TimeoutError"));
  await result;
  assert.equal(fetch.mock.callCount(), 1);
});
