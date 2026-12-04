import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { apiFetch, apiUrl, createSessionCoordinator, SessionRefreshError, SessionSupersededError } from "./api";

const sprints = "/api/v1/sprints";
const refreshPath = "/api/v1/auth/refresh";
const loginPath = "/api/v1/auth/login";
const signupPath = "/api/v1/auth/signup";
const logoutPath = "/api/v1/auth/logout";
const credentials = { email: "fixture@example.invalid", password: "a test-only password" };

function response(status: number) {
  return new Response(null, { status });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test("sign-out waits for the refresh transport and stops stale replays", { timeout: 2000 }, async () => {
  const refresh = deferred<Response>();
  const logout = deferred<Response>();
  const calls: string[] = [];
  let session = true;
  const client = createSessionCoordinator(async (path, init) => {
    calls.push(path);
    if (path === refreshPath) {
      if (!session) return response(401);
      session = true;
      return refresh.promise;
    }
    if (path === logoutPath) {
      assert.equal(init?.method, "DELETE");
      assert.equal(init?.body, undefined);
      return logout.promise.then((result) => { session = false; return result; });
    }
    return response(401);
  });
  const read = assert.rejects(client.authenticatedApiFetch(sprints), SessionSupersededError);
  await setImmediate();
  assert.deepEqual(calls, [sprints, refreshPath]);
  const signOut = client.signOut();
  const later = client.authenticatedApiFetch(sprints);
  await setImmediate();
  assert.deepEqual(calls, [sprints, refreshPath]);
  refresh.resolve(response(200));
  await read;
  assert.deepEqual(calls, [sprints, refreshPath, logoutPath]);
  logout.resolve(response(200));
  assert.equal((await signOut).status, 200);
  assert.equal((await later).status, 401);
  assert.deepEqual(calls, [sprints, refreshPath, logoutPath, sprints, refreshPath]);
});

test("sign-out and login/signup share one queue through transport settlement", { timeout: 2000 }, async () => {
  const login = deferred<Response>();
  const logout = deferred<Response>();
  const calls: string[] = [];
  const caller = new AbortController();
  const client = createSessionCoordinator(async (path) => {
    calls.push(path);
    if (path === loginPath) return login.promise;
    if (path === logoutPath) return logout.promise;
    return response(201);
  });
  const oldCredentials = assert.rejects(client.submitCredentials({ mode: "login", ...credentials }, caller.signal), { name: "AbortError" });
  await setImmediate();
  caller.abort();
  await oldCredentials;
  const signOut = client.signOut();
  const nextCredentials = client.submitCredentials({ mode: "signup", ...credentials, name: "Fixture" });
  await setImmediate();
  assert.deepEqual(calls, [loginPath]);
  login.resolve(response(200));
  await setImmediate();
  assert.deepEqual(calls, [loginPath, logoutPath]);
  logout.resolve(response(200));
  assert.equal((await signOut).status, 200);
  assert.equal((await nextCredentials).status, 201);
  assert.deepEqual(calls, [loginPath, logoutPath, signupPath]);
});

test("sign-out deadline aborts the transport and keeps the queue reserved until settlement", { timeout: 2000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logout = deferred<Response>();
  const started = deferred<AbortSignal>();
  const calls: string[] = [];
  const client = createSessionCoordinator(async (path, init) => {
    calls.push(path);
    if (path !== logoutPath) return response(200);
    assert.ok(init?.signal);
    started.resolve(init.signal);
    return logout.promise;
  });
  const signOut = assert.rejects(client.signOut(), { name: "TimeoutError" });
  const signal = await started.promise;
  t.mock.timers.tick(10_000);
  assert.equal(signal.aborted, true);
  const read = client.authenticatedApiFetch(sprints);
  await setImmediate();
  assert.deepEqual(calls, [logoutPath]);
  logout.reject(signal.reason);
  await signOut;
  assert.equal((await read).status, 200);
  assert.deepEqual(calls, [logoutPath, sprints]);
});

for (const first of ["create", "sign-out"] as const) {
  test(`a failed sign-out keeps a pending task create superseded when ${first} settles first`, { timeout: 2000 }, async () => {
    const taskList = "/api/v1/sprints/example/tasks";
    const write = deferred<Response>();
    const logout = deferred<Response>();
    const calls: string[] = [];
    const client = createSessionCoordinator(async (path, init) => {
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (path === logoutPath) return logout.promise;
      assert.equal(path, taskList);
      return init?.method === "POST" ? write.promise : response(200);
    });
    const suppressed = assert.rejects(
      client.authenticatedApiFetch(taskList, { method: "POST", body: "{}" }, { replayOnUnauthorized: false }),
      SessionSupersededError,
    );
    const signOut = client.signOut();
    const reconciliation = client.authenticatedApiFetch(taskList);
    const beforeReconciliation = [`POST ${taskList}`, `DELETE ${logoutPath}`];
    await setImmediate();
    assert.deepEqual(calls, beforeReconciliation);

    if (first === "create") {
      write.resolve(response(201));
      await suppressed;
      assert.deepEqual(calls, beforeReconciliation);
    }
    logout.resolve(response(500));
    assert.equal((await signOut).status, 500);
    if (first === "sign-out") write.resolve(response(201));
    await suppressed;
    assert.equal((await reconciliation).status, 200);
    assert.deepEqual(calls, [...beforeReconciliation, `GET ${taskList}`]);
  });
}

test("raw API transport includes cookies and preserves caller headers", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => response(200));
  const signal = new AbortController().signal;
  await apiFetch("api/v1/sprints", { headers: new Headers({ "X-Example": "test" }), signal });
  const [url, options] = fetch.mock.calls[0].arguments as unknown as [string, RequestInit];
  assert.equal(url, apiUrl(sprints));
  assert.equal(options.credentials, "include");
  assert.equal(options.signal, signal);
  assert.equal(new Headers(options.headers).get("Content-Type"), "application/json");
  assert.equal(new Headers(options.headers).get("X-Example"), "test");
});

test("successful requests, forbidden responses, and explicit bearer requests do not refresh", async () => {
  const statuses = [200, 403, 401];
  const client = createSessionCoordinator(async (path) => {
    assert.equal(path, sprints);
    return response(statuses.shift()!);
  });
  assert.equal((await client.authenticatedApiFetch(sprints)).status, 200);
  assert.equal((await client.authenticatedApiFetch(sprints)).status, 403);
  assert.equal((await client.authenticatedApiFetch(sprints, { headers: { Authorization: "Bearer fixture" } })).status, 401);
  assert.deepEqual(statuses, []);
});

test("auth endpoints and credential errors go directly to the API without automatic refresh", async () => {
  const calls: string[] = [];
  const client = createSessionCoordinator(async (path) => {
    calls.push(path);
    return response(path === signupPath ? 409 : 401);
  });
  assert.equal((await client.submitCredentials({ mode: "login", ...credentials })).status, 401);
  assert.equal((await client.submitCredentials({ mode: "signup", ...credentials, name: "Fixture" })).status, 409);
  for (const path of [loginPath, signupPath, refreshPath, `${loginPath}?example=1`]) {
    assert.equal((await client.authenticatedApiFetch(path)).status, path === signupPath ? 409 : 401);
  }
  assert.deepEqual(calls, [loginPath, signupPath, loginPath, signupPath, refreshPath, `${loginPath}?example=1`]);
});

test("one refresh replays the original method, body, headers and signal exactly once", async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const client = createSessionCoordinator(async (path, init) => {
    calls.push({ path, init });
    return response(path === refreshPath ? 200 : 401);
  });
  const path = "/api/v1/tasks/a-task";
  const headers = new Headers({ "X-Example": "before" });
  const signal = new AbortController().signal;
  const result = client.authenticatedApiFetch(path, { method: "PATCH", body: '{"status":"DONE"}', headers, signal });
  headers.set("X-Example", "after");
  assert.equal((await result).status, 401);
  assert.deepEqual(calls.map(({ path }) => path), [path, refreshPath, path]);
  assert.equal(calls[1].init?.method, "POST");
  assert.equal(calls[1].init?.body, "{}");
  assert.equal(calls[1].init?.cache, "no-store");
  assert.notEqual(calls[1].init?.signal, signal);
  for (const { init } of [calls[0], calls[2]]) {
    assert.equal(init?.method, "PATCH");
    assert.equal(init?.body, '{"status":"DONE"}');
    assert.equal(init?.signal, signal);
    assert.equal(new Headers(init?.headers).get("X-Example"), "before");
  }
  await assert.rejects(client.authenticatedApiFetch(path, { method: "POST", body: new FormData() }), TypeError);
  assert.equal(calls.length, 3);
});

test("opted-out requests wait for credentials and return a 401 without automatic replay", async () => {
  const loginResponse = deferred<Response>();
  const calls: string[] = [];
  const client = createSessionCoordinator(async (path) => {
    calls.push(path);
    return path === loginPath ? loginResponse.promise : response(401);
  });
  const login = client.submitCredentials({ mode: "login", ...credentials });
  const create = client.authenticatedApiFetch(sprints, { method: "POST", body: "{}" }, { replayOnUnauthorized: false });
  await setImmediate();
  assert.deepEqual(calls, [loginPath]);
  loginResponse.resolve(response(200));
  await login;
  assert.equal((await create).status, 401);
  assert.deepEqual(calls, [loginPath, sprints]);
});

test("concurrent and late 401 responses share one refresh", { timeout: 2000 }, async () => {
  const refreshStarted = deferred<void>();
  const refreshResponse = deferred<Response>();
  const late = deferred<Response>();
  const attempts = new Map<string, number>();
  let refreshes = 0;
  const client = createSessionCoordinator(async (path) => {
    if (path === refreshPath) {
      refreshes += 1;
      refreshStarted.resolve();
      return refreshResponse.promise;
    }
    const count = (attempts.get(path) ?? 0) + 1;
    attempts.set(path, count);
    if (count > 1) return response(200);
    return path === "late" ? late.promise : response(401);
  });

  const first = client.authenticatedApiFetch("first");
  const second = client.authenticatedApiFetch("second");
  const last = client.authenticatedApiFetch("late");
  await refreshStarted.promise;
  refreshResponse.resolve(response(200));
  assert.deepEqual((await Promise.all([first, second])).map(({ status }) => status), [200, 200]);
  late.resolve(response(401));
  assert.equal((await last).status, 200);
  assert.equal(refreshes, 1);
  assert.deepEqual([...attempts.values()], [2, 2, 2]);
});

test("refresh 401 returns the original unauthorized response without retrying", async () => {
  const unauthorized = response(401);
  const calls: string[] = [];
  const client = createSessionCoordinator(async (path) => {
    calls.push(path);
    return path === refreshPath ? response(401) : unauthorized;
  });
  assert.equal(await client.authenticatedApiFetch(sprints), unauthorized);
  assert.deepEqual(calls, [sprints, refreshPath]);
});

for (const status of [403, 429, 500]) {
  test(`refresh HTTP ${status} surfaces a recoverable error`, async () => {
    const calls: string[] = [];
    const client = createSessionCoordinator(async (path) => {
      calls.push(path);
      return response(path === refreshPath ? status : 401);
    });
    await assert.rejects(client.authenticatedApiFetch(sprints), (error) =>
      error instanceof SessionRefreshError && error.status === status);
    assert.deepEqual(calls, [sprints, refreshPath]);
  });
}

test("a canceled protected waiter leaves the refresh active for another waiter", { timeout: 2000 }, async () => {
  const refreshStarted = deferred<void>();
  const refreshResponse = deferred<Response>();
  let refreshSignal: AbortSignal | null | undefined;
  const calls: string[] = [];
  const client = createSessionCoordinator(async (path, init) => {
    calls.push(path);
    if (path === refreshPath) {
      refreshSignal = init?.signal;
      refreshStarted.resolve();
      return refreshResponse.promise;
    }
    return response(calls.filter((call) => call === path).length === 1 ? 401 : 200);
  });
  const controller = new AbortController();
  const canceled = assert.rejects(client.authenticatedApiFetch("canceled", { signal: controller.signal }), { name: "AbortError" });
  const remaining = client.authenticatedApiFetch("remaining");
  await refreshStarted.promise;
  controller.abort();
  await canceled;
  assert.equal(refreshSignal?.aborted, false);
  refreshResponse.resolve(response(200));
  assert.equal((await remaining).status, 200);
  assert.deepEqual(calls, ["canceled", "remaining", refreshPath, "remaining"]);
});

for (const mode of ["login", "signup"] as const) {
  test(`${mode} waits for refresh cookies, suppresses stale 401s, and establishes the new session`, { timeout: 2000 }, async () => {
    const refreshStarted = deferred<void>();
    const refreshResponse = deferred<Response>();
    const credentialStarted = deferred<void>();
    const credentialResponse = deferred<Response>();
    const late = deferred<Response>();
    const calls: string[] = [];
    const cookieWrites: string[] = [];
    let session = "old";
    const path = mode === "login" ? loginPath : signupPath;
    const client = createSessionCoordinator(async (url, init) => {
      calls.push(url);
      if (url === "late") return late.promise;
      if (url === refreshPath) {
        refreshStarted.resolve();
        const result = await refreshResponse.promise;
        session = "rotated old";
        cookieWrites.push(session);
        return result;
      }
      if (url === path) {
        assert.equal(session, "rotated old");
        assert.equal(init?.method, "POST");
        assert.equal(init?.cache, "no-store");
        assert.deepEqual(JSON.parse(String(init?.body)), mode === "login" ? credentials : { ...credentials, name: "Fixture" });
        credentialStarted.resolve();
        const result = await credentialResponse.promise;
        session = "new";
        cookieWrites.push(session);
        return result;
      }
      return response(session === "new" ? 200 : 401);
    });

    const original = assert.rejects(client.authenticatedApiFetch(sprints), SessionSupersededError);
    const lateRequest = assert.rejects(client.authenticatedApiFetch("late"), SessionSupersededError);
    await refreshStarted.promise;
    const signingIn = client.submitCredentials(mode === "login" ? { mode, ...credentials } : { mode, ...credentials, name: "Fixture" });
    const nextRequest = client.authenticatedApiFetch(sprints);
    late.resolve(response(401));
    await lateRequest;
    assert.deepEqual(calls, [sprints, "late", refreshPath]);

    refreshResponse.resolve(response(200));
    await original;
    await credentialStarted.promise;
    assert.deepEqual(calls, [sprints, "late", refreshPath, path]);
    assert.deepEqual(cookieWrites, ["rotated old"]);

    const expectedStatus = mode === "signup" ? 201 : 200;
    credentialResponse.resolve(response(expectedStatus));
    assert.equal((await signingIn).status, expectedStatus);
    assert.equal((await nextRequest).status, 200);
    assert.deepEqual(cookieWrites, ["rotated old", "new"]);
    assert.deepEqual(calls, [sprints, "late", refreshPath, path, sprints]);
  });
}

for (const failure of [401, 500, "network", "timeout"] as const) {
  test(`login continues after a pending refresh fails with ${failure}`, { timeout: 2000 }, async () => {
    const refreshStarted = deferred<void>();
    const refreshResponse = deferred<Response>();
    const deadline = new AbortController();
    const calls: string[] = [];
    const client = createSessionCoordinator(async (path, init) => {
      calls.push(path);
      if (path === refreshPath) {
        assert.equal(init?.signal, deadline.signal);
        refreshStarted.resolve();
        return refreshResponse.promise;
      }
      return response(path === loginPath ? 200 : 401);
    }, () => deadline.signal);

    const protectedRequest = assert.rejects(client.authenticatedApiFetch(sprints), SessionSupersededError);
    await refreshStarted.promise;
    const login = client.submitCredentials({ mode: "login", ...credentials });
    if (failure === "timeout") {
      deadline.abort(new DOMException("Refresh timed out", "TimeoutError"));
      // Keep the aborted fetch pending until the test releases its settlement.
      await Promise.resolve();
      assert.deepEqual(calls, [sprints, refreshPath]);
      refreshResponse.reject(deadline.signal.reason);
    } else if (failure === "network") {
      refreshResponse.reject(new TypeError("Network error"));
    } else {
      refreshResponse.resolve(response(failure));
    }
    await protectedRequest;
    assert.equal((await login).status, 200);
    assert.deepEqual(calls, [sprints, refreshPath, loginPath]);
  });
}

test("a refresh network error is recoverable for a protected request", async () => {
  const client = createSessionCoordinator(async (path) => {
    if (path === refreshPath) throw new TypeError("Network error");
    return response(401);
  });
  await assert.rejects(client.authenticatedApiFetch(sprints), SessionRefreshError);
});

test("credential submissions serialize and a canceled queued submission never dispatches", { timeout: 2000 }, async () => {
  const loginStarted = deferred<void>();
  const loginResponse = deferred<Response>();
  const calls: string[] = [];
  const client = createSessionCoordinator(async (path) => {
    calls.push(path);
    if (path === loginPath) {
      loginStarted.resolve();
      return loginResponse.promise;
    }
    return response(path === signupPath ? 201 : 200);
  });
  const login = client.submitCredentials({ mode: "login", ...credentials });
  await loginStarted.promise;
  const controller = new AbortController();
  const canceled = assert.rejects(client.submitCredentials({ mode: "login", ...credentials }, controller.signal), { name: "AbortError" });
  const signup = client.submitCredentials({ mode: "signup", ...credentials, name: "Fixture" });
  const protectedRequest = client.authenticatedApiFetch(sprints);
  controller.abort();
  await canceled;
  assert.deepEqual(calls, [loginPath]);
  loginResponse.resolve(response(200));
  assert.equal((await login).status, 200);
  assert.equal((await signup).status, 201);
  assert.equal((await protectedRequest).status, 200);
  assert.deepEqual(calls, [loginPath, signupPath, sprints]);
});

test("canceling login while it waits does not cancel refresh or send credentials", { timeout: 2000 }, async () => {
  const refreshStarted = deferred<void>();
  const refreshResponse = deferred<Response>();
  const calls: string[] = [];
  let refreshSignal: AbortSignal | null | undefined;
  const client = createSessionCoordinator(async (path, init) => {
    calls.push(path);
    if (path === refreshPath) {
      refreshSignal = init?.signal;
      refreshStarted.resolve();
      return refreshResponse.promise;
    }
    return response(calls.length === 1 ? 401 : 200);
  });

  const original = assert.rejects(client.authenticatedApiFetch(sprints), SessionSupersededError);
  await refreshStarted.promise;
  const controller = new AbortController();
  const login = assert.rejects(client.submitCredentials({ mode: "login", ...credentials }, controller.signal), { name: "AbortError" });
  controller.abort();
  await login;
  assert.equal(refreshSignal?.aborted, false);
  refreshResponse.resolve(response(200));
  await original;
  assert.equal((await client.authenticatedApiFetch(sprints)).status, 200);
  assert.deepEqual(calls, [sprints, refreshPath, sprints]);
});

for (const mode of ["login", "signup"] as const) {
  test(`${mode} deadline aborts the fetch and holds refresh until the transport settles`, { timeout: 2000 }, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const started = deferred<AbortSignal>();
    const network = deferred<Response>();
    const calls: string[] = [];
    const credentialPath = mode === "login" ? loginPath : signupPath;
    let protectedAttempts = 0;
    const client = createSessionCoordinator(async (path, init) => {
      calls.push(path);
      if (path === credentialPath) {
        assert.ok(init?.signal);
        started.resolve(init.signal);
        return network.promise;
      }
      if (path === refreshPath) return response(200);
      assert.equal(path, sprints);
      return response(++protectedAttempts === 1 ? 401 : 200);
    });

    const credential = client.submitCredentials(mode === "login"
      ? { mode, ...credentials }
      : { mode, ...credentials, name: "Fixture" });
    const timedOut = assert.rejects(credential, { name: "TimeoutError" });
    const fetchSignal = await started.promise;
    t.mock.timers.tick(9_999);
    assert.equal(fetchSignal.aborted, false);

    const protectedRequest = client.authenticatedApiFetch(sprints);
    t.mock.timers.tick(1);
    assert.equal(fetchSignal.aborted, true);
    assert.equal(fetchSignal.reason.name, "TimeoutError");
    // Drain queued promise work while the aborted transport is still pending.
    await setImmediate();
    assert.deepEqual(calls, [credentialPath]);

    network.reject(fetchSignal.reason);
    await timedOut;
    assert.equal((await protectedRequest).status, 200);
    assert.deepEqual(calls, [credentialPath, sprints, refreshPath, sprints]);
  });
}

for (const outcome of ["success", "network failure"] as const) {
  test(`credential ${outcome} releases the queue and removes the deadline and caller listener`, { timeout: 2000 }, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const started = deferred<AbortSignal>();
    const network = deferred<Response>();
    const caller = new AbortController();
    const client = createSessionCoordinator(async (path, init) => {
      if (path !== loginPath) return response(200);
      assert.ok(init?.signal);
      started.resolve(init.signal);
      return network.promise;
    });

    const credential = client.submitCredentials({ mode: "login", ...credentials }, caller.signal);
    const fetchSignal = await started.promise;
    const protectedRequest = client.authenticatedApiFetch(sprints);
    if (outcome === "success") {
      network.resolve(response(200));
      assert.equal((await credential).status, 200);
    } else {
      const rejected = assert.rejects(credential, { name: "TypeError" });
      network.reject(new TypeError("Network error"));
      await rejected;
    }
    assert.equal((await protectedRequest).status, 200);

    t.mock.timers.tick(10_000);
    assert.equal(fetchSignal.aborted, false, "The settled request's deadline was cleared");
    caller.abort();
    assert.equal(fetchSignal.aborted, false, "The settled request no longer listens to the caller");
  });
}

test("caller cancellation aborts the credential fetch and holds queued work until settlement", { timeout: 2000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = deferred<AbortSignal>();
  const network = deferred<Response>();
  const calls: string[] = [];
  const caller = new AbortController();
  const client = createSessionCoordinator(async (path, init) => {
    calls.push(path);
    if (path !== loginPath) return response(path === signupPath ? 201 : 200);
    assert.ok(init?.signal);
    started.resolve(init.signal);
    return network.promise;
  });

  const canceled = assert.rejects(client.submitCredentials({ mode: "login", ...credentials }, caller.signal), { name: "AbortError" });
  const fetchSignal = await started.promise;
  const signup = client.submitCredentials({ mode: "signup", ...credentials, name: "Fixture" });
  const protectedRequest = client.authenticatedApiFetch(sprints);
  caller.abort();
  await canceled;
  assert.equal(fetchSignal.reason, caller.signal.reason);
  await setImmediate();
  assert.deepEqual(calls, [loginPath]);

  network.reject(fetchSignal.reason);
  assert.equal((await signup).status, 201);
  assert.equal((await protectedRequest).status, 200);
  t.mock.timers.tick(10_000);
  assert.equal(fetchSignal.reason, caller.signal.reason);
  assert.deepEqual(calls, [loginPath, signupPath, sprints]);
});

for (const abortBy of ["deadline", "caller cancellation"] as const) {
  test(`requests arriving after ${abortBy} wait for credential transport settlement`, { timeout: 2000 }, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const loginStarted = deferred<AbortSignal>();
    const loginNetwork = deferred<Response>();
    const signupStarted = deferred<void>();
    const signupNetwork = deferred<Response>();
    const caller = new AbortController();
    const calls: string[] = [];
    let protectedAttempts = 0;
    const client = createSessionCoordinator(async (path, init) => {
      calls.push(path);
      if (path === loginPath) {
        assert.ok(init?.signal);
        loginStarted.resolve(init.signal);
        return loginNetwork.promise;
      }
      if (path === signupPath) {
        signupStarted.resolve();
        return signupNetwork.promise;
      }
      if (path === refreshPath) return response(200);
      assert.equal(path, sprints);
      return response(++protectedAttempts === 1 ? 401 : 200);
    });

    const reason = abortBy === "deadline" ? "TimeoutError" : "AbortError";
    const login = assert.rejects(client.submitCredentials({ mode: "login", ...credentials }, caller.signal), { name: reason });
    const signal = await loginStarted.promise;
    if (abortBy === "deadline") t.mock.timers.tick(10_000);
    else caller.abort();
    assert.equal(signal.aborted, true);
    assert.equal(signal.reason.name, reason);

    const protectedRequest = client.authenticatedApiFetch(sprints);
    const signup = client.submitCredentials({ mode: "signup", ...credentials, name: "Fixture" });
    await setImmediate();
    assert.deepEqual(calls, [loginPath], "Neither late caller starts before the aborted fetch settles");

    loginNetwork.reject(signal.reason);
    await login;
    await signupStarted.promise;
    assert.deepEqual(calls, [loginPath, signupPath], "Protected work still waits for signup to settle");

    signupNetwork.resolve(response(201));
    assert.equal((await signup).status, 201);
    assert.equal((await protectedRequest).status, 200);
    assert.deepEqual(calls, [loginPath, signupPath, sprints, refreshPath, sprints]);
  });
}
