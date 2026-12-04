// Run after the web production build with Node 22+ and Chrome or Chromium.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const webDirectory = fileURLToPath(new URL("../", import.meta.url));
const blockedApi = "*://*/api/v1/*";
const blockedScripts = "*://*/_next/static/*.js*";
const afterPaint = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))";
const fixtureCredentials = { email: "fixture@example.invalid", password: "fixture-only form password" };
const incorrectPassword = "fixture-only incorrect password";
const registeredEmail = "registered@example.invalid";

async function waitFor(check, description) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(25);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

async function chromePath() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const locations = [
    join(process.env.ProgramFiles ?? "C:/Program Files", "Google/Chrome/Application/chrome.exe"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  for (const executable of locations) {
    if (await access(executable).then(() => true, () => false)) return executable;
  }
  assert.fail("Chrome or Chromium is required. Set CHROME_BIN to its executable path.");
}

async function connectDebugger(url, onEvent, signal) {
  const socket = new WebSocket(url);
  await once(socket, "open", { signal });
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.id === undefined) {
      onEvent(message);
      return;
    }
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  socket.addEventListener("close", () => {
    for (const request of pending.values()) request.reject(new Error("Chrome closed"));
    pending.clear();
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  return { send, evaluate, close: () => socket.close() };
}

async function stop(child) {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit", { signal: AbortSignal.timeout(3_000) });
    child.kill();
    await exited;
  }
}

test("production App Router authentication and sprint state", { timeout: 90_000 }, async (t) => {
  const executable = await chromePath();
  const web = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: webDirectory, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  t.after(() => stop(web));
  let output = "";
  for (const stream of [web.stdout, web.stderr]) stream.on("data", (chunk) => { output += chunk.toString(); });
  const origin = await waitFor(() => {
    assert.equal(web.exitCode, null, output);
    return /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
  }, "the production Next.js server (run the web build first)");

  const profile = await mkdtemp(join(tmpdir(), "taskflow-browser-"));
  const chrome = spawn(executable, [
    "--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-proxy-server", "--disable-background-networking", "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  let browser;
  t.after(async () => {
    if (browser) {
      await browser.send("Browser.close").catch(() => {});
      browser.close();
    }
    await stop(chrome);
    if (dirname(profile) === tmpdir() && basename(profile).startsWith("taskflow-browser-")) {
      await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  });
  const port = await waitFor(async () => {
    assert.equal(chrome.exitCode, null, "Chrome exited before starting its debugger");
    return readFile(join(profile, "DevToolsActivePort"), "utf8").then((body) => body.split(/\r?\n/)[0], () => undefined);
  }, "Chrome's debugger");
  const debuggerOrigin = `http://127.0.0.1:${port}`;
  const version = await (await fetch(`${debuggerOrigin}/json/version`, { signal: t.signal })).json();
  browser = await connectDebugger(version.webSocketDebuggerUrl, () => {}, t.signal);
  const targets = await (await fetch(`${debuggerOrigin}/json/list`, { signal: t.signal })).json();
  const formPosts = [];
  const nativePosts = [];
  const apiPosts = [];
  let interceptionError;
  const page = await connectDebugger(targets.find(({ type }) => type === "page").webSocketDebuggerUrl, (event) => {
    if (event.method === "Network.requestWillBeSent" && event.params.request.method === "POST") {
      formPosts.push(new URL(event.params.request.url).pathname);
    }
    if (event.method === "Fetch.requestPaused") {
      void respondToRequest(event.params).catch((error) => { interceptionError = error; });
    }
  }, t.signal);
  t.after(() => page.close());
  const { send, evaluate } = page;
  async function respondToRequest({ requestId, request }) {
    const url = new URL(request.url);
    if (url.origin === origin && url.pathname.startsWith("/auth/")) {
      if (request.method !== "POST") return send("Fetch.continueRequest", { requestId });
      nativePosts.push({ path: url.pathname, body: request.postData ?? "" });
      return send("Fetch.fulfillRequest", { requestId, responseCode: 204 });
    }
    const responseHeaders = [
      { name: "Access-Control-Allow-Origin", value: origin },
      { name: "Access-Control-Allow-Credentials", value: "true" },
      { name: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
      { name: "Access-Control-Allow-Headers", value: "content-type" },
      { name: "Content-Type", value: "application/json" },
    ];
    let responseCode = request.method === "OPTIONS" ? 204 : 404;
    let body = "{}";
    if (request.method === "POST" && /^\/api\/v1\/auth\/(login|signup)$/.test(url.pathname)) {
      const contentType = Object.entries(request.headers).find(([key]) => key.toLowerCase() === "content-type")?.[1];
      const credentials = JSON.parse(request.postData);
      apiPosts.push({ path: url.pathname, method: request.method, contentType, body: credentials });
      if (url.pathname.endsWith("/signup")) responseCode = credentials.email === registeredEmail ? 409 : 201;
      else responseCode = credentials.password === incorrectPassword ? 401 : 200;
    } else if (request.method === "GET" && url.pathname === "/api/v1/sprints") {
      responseCode = 200;
      body = "[]";
    }
    return send("Fetch.fulfillRequest", {
      requestId, responseCode, responseHeaders,
      body: responseCode === 204 ? undefined : Buffer.from(body).toString("base64"),
    });
  }

  await send("Page.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Fetch.enable", { patterns: [{ urlPattern: `${origin}/auth/*` }, { urlPattern: blockedApi }] });
  const go = async (path, ready) => {
    const loaded = send("Page.navigate", { url: origin + path });
    assert.equal((await loaded).errorText, undefined);
    await waitFor(() => evaluate(`location.pathname === ${JSON.stringify(path)} && (${ready})`), `${path} to render`);
  };
  const submitCredentials = (values) => evaluate(`(() => {
    const form = document.querySelector('form');
    for (const [name, value] of Object.entries(${JSON.stringify(values)})) form.elements.namedItem(name).value = value;
    form.requestSubmit();
  })()`);

  const installProbe = async (context, source) => {
    const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source });
    context.after(() => send("Page.removeScriptToEvaluateOnNewDocument", { identifier }));
  };

  const sprintForm = "document.querySelector('form[aria-labelledby=create-sprint-label]')";
  const sprintPath = "/api/v1/sprints";
  const sprintInput = { name: "Created sprint", start_date: "2028-02-28", end_date: "2028-03-03" };
  const existingSprint = {
    id: "fecabac6-7706-4321-9f54-2df5b755d9df", name: "Existing sprint",
    start_date: "2028-02-01T00:00:00.000Z", end_date: "2028-02-07T00:00:00.000Z",
  };
  const createdSprint = {
    id: "1fd89a1e-c7ba-46bb-90a3-e7060ee13e41", name: sprintInput.name,
    start_date: `${sprintInput.start_date}T00:00:00.000Z`, end_date: `${sprintInput.end_date}T00:00:00.000Z`,
  };
  const listOf = (...sprints) => sprints.map((sprint) => ({ sprint }));
  const listed = (name) => `Array.from(document.querySelectorAll('[aria-label="Sprint list"] li')).some(row => row.textContent.includes(${JSON.stringify(name)}))`;
  const clickButton = (label) => evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.getClientRects().length && button.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const createDisabled = () => evaluate(`(${sprintForm}).querySelector('button').disabled || (${sprintForm}).querySelector('button').matches(':disabled')`);
  const submitSprint = (values = sprintInput) => evaluate(`(() => {
    const form = ${sprintForm};
    for (const [key, value] of Object.entries(${JSON.stringify(values)})) form.elements.namedItem(key).value = value;
    form.requestSubmit();
  })()`);
  const requests = () => evaluate("window.sprintProbe.calls");
  const settleSprint = (index, status, body) => evaluate(`window.sprintProbe.pending[${index}].resolve(${status}, ${JSON.stringify(body)})`);
  const observedGet = { method: "GET", path: sprintPath };
  const observedPost = { method: "POST", path: sprintPath, body: sprintInput };

  const installSprintProbe = (context, steps) => installProbe(context, `(() => {
    const nativeFetch = window.fetch.bind(window);
    const probe = window.sprintProbe = { calls: [], pending: {} };
    const steps = ${JSON.stringify(steps)};
    const json = (status, body) => Response.json(body, { status });
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path !== '/api/v1/sprints' && path !== '/api/v1/auth/refresh') return nativeFetch(input, init);
      const method = init.method ?? 'GET';
      const index = probe.calls.push({ method, path, ...(method === 'POST' ? { body: JSON.parse(init.body) } : {}) }) - 1;
      const step = steps[index];
      if (step === 'deferred') {
        return new Promise((resolve, reject) => {
          probe.pending[index] = {
            signal: init.signal,
            resolve: (status, body) => resolve(json(status, body)),
            reject: () => reject(new TypeError('Fixture network failure')),
          };
        });
      }
      return Promise.resolve(json(step?.[0] ?? 500, step?.[1] ?? {}));
    };
  })()`);

  // Observe removal or hiding synchronously inside React's DOM mutation. A
  // passive cleanup can run before a browser command sees the destination page.
  const observeDeparture = (selector, probeName) => evaluate(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    const probe = window[${JSON.stringify(probeName)}];
    if (!target || !probe.signal) throw new Error('Missing route departure target or request signal');
    const styles = new Set();
    for (let element = target; element && element !== document.body; element = element.parentElement) styles.add(element.style);
    const removeChild = Node.prototype.removeChild;
    const setProperty = CSSStyleDeclaration.prototype.setProperty;
    const record = (kind) => {
      probe.departure = { kind, aborted: probe.signal.aborted };
      Node.prototype.removeChild = removeChild;
      CSSStyleDeclaration.prototype.setProperty = setProperty;
    };
    Node.prototype.removeChild = function (node) {
      if (node.contains(target)) record('removed');
      return removeChild.call(this, node);
    };
    CSSStyleDeclaration.prototype.setProperty = function (name, value, priority) {
      if (name === 'display' && value === 'none' && styles.has(this)) record('hidden');
      return setProperty.call(this, name, value, priority);
    };
  })()`);

  for (const route of ["/auth/login", "/auth/signup"]) {
    await t.test(`${route} cannot submit before hydration`, async () => {
      await send("Network.setBlockedURLs", { urls: [blockedApi, blockedScripts] });
      await go(route, "Boolean(document.querySelector('form button'))");
      const before = formPosts.length;
      const button = await evaluate(`(() => {
        const form = document.querySelector('form');
        form.addEventListener('submit', () => { window.attemptedSubmit = true; });
        for (const input of form.querySelectorAll('input')) {
          input.value = input.type === 'email' ? 'fixture@example.invalid' : 'fixture-only text';
        }
        const submit = form.querySelector('button');
        submit.scrollIntoView();
        const rect = submit.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      })()`);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...button });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...button });
      await evaluate("document.querySelector('input[type=password]').focus()");
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await evaluate(afterPaint);
      assert.equal(formPosts.length, before, "No credential POST reached the network");
      assert.equal(await evaluate("Boolean(window.attemptedSubmit)"), false, "The form did not submit");
      assert.equal(await evaluate("document.querySelector('form button').matches(':disabled')"), true);
      assert.equal(await evaluate("document.querySelector('form [role=status]')?.textContent"), "JavaScript is required to submit this form.");
      assert.deepEqual(await evaluate("[...new FormData(document.querySelector('form')).keys()]"), []);

      const nextBefore = nativePosts.length;
      const apiBefore = apiPosts.length;
      await evaluate("HTMLFormElement.prototype.submit.call(document.querySelector('form'))");
      await waitFor(() => nativePosts.length > nextBefore || interceptionError, `the programmatic POST from ${route}`);
      assert.ifError(interceptionError);
      assert.deepEqual(nativePosts.slice(nextBefore), [{ path: route, body: "" }]);
      assert.deepEqual(formPosts.slice(before), [route], "Only the empty same-page native POST was attempted");
      assert.equal(apiPosts.length, apiBefore, "No credentials were submitted to the API stub");

      await send("Network.setBlockedURLs", { urls: [] });
      await go(route, "Boolean(document.querySelector('form button:enabled'))");
      const signup = route.endsWith("/signup");
      const values = signup ? { ...fixtureCredentials, name: "Fixture Name" } : fixtureCredentials;
      const rejected = signup ? { ...values, email: registeredEmail } : { ...values, password: incorrectPassword };
      const errorMessage = signup ? "This email is already registered." : "Invalid email or password.";
      await submitCredentials(rejected);
      await waitFor(() => evaluate(`document.querySelector('[role=alert]')?.textContent === ${JSON.stringify(errorMessage)}`), "the hydrated form to show the API error");
      assert.equal(await evaluate("document.querySelector('form button').matches(':enabled')"), true);
      await submitCredentials(values);
      await waitFor(() => apiPosts.length > apiBefore || interceptionError, `the hydrated API POST from ${route}`);
      assert.ifError(interceptionError);
      await waitFor(() => evaluate("location.pathname === '/sprints' && document.querySelector('h1')?.textContent === 'Sprints'"), `successful ${route} to navigate to sprints`);
      const expected = { path: `/api/v1${route}`, method: "POST", contentType: "application/json" };
      assert.deepEqual(apiPosts.slice(apiBefore), [{ ...expected, body: rejected }, { ...expected, body: values }]);
      assert.deepEqual(formPosts.slice(before), [route, expected.path, expected.path]);
      assert.equal(nativePosts.length, nextBefore + 1, "The hydrated form did not POST to Next.js");
    });
  }

  for (const route of ["/auth/login", "/auth/signup"]) {
    await t.test(`${route} is usable with no password after browser Back from sprints`, async () => {
      await go(route, "Boolean(document.querySelector('form button:enabled') && history.state?.__NA)");
      await evaluate(`(() => {
        window.originalAuthForm = document.querySelector('form');
        // Preserve an auth entry for Back because successful auth replaces the current entry.
        history.pushState(history.state, '', location.href);
      })()`);
      const apiBefore = apiPosts.length;
      const signup = route.endsWith("/signup");
      const first = signup ? { ...fixtureCredentials, name: "Fixture Name" } : fixtureCredentials;
      const second = { ...first, email: "returning@example.invalid", password: "different fixture password" };
      const expected = { path: `/api/v1${route}`, method: "POST", contentType: "application/json" };
      const onSprints = "location.pathname === '/sprints' && document.querySelector('h1')?.textContent === 'Sprints'";

      await submitCredentials(first);
      await waitFor(() => evaluate(onSprints), `the first ${route} success to navigate to sprints`);
      assert.deepEqual(apiPosts.slice(apiBefore), [{ ...expected, body: first }]);

      await evaluate("history.back()");
      await waitFor(() => evaluate(`location.pathname === ${JSON.stringify(route)} && Boolean(window.originalAuthForm?.getClientRects().length)`), `browser Back to restore the same ${route} form`);
      const restored = await evaluate(`(() => {
        const form = window.originalAuthForm;
        return {
          busy: form.getAttribute('aria-busy'),
          disabledControls: form.querySelectorAll('input:disabled, button:disabled').length,
          emptyPassword: form.elements.namedItem('password').value === '',
        };
      })()`);
      assert.deepEqual(restored, { busy: "false", disabledControls: 0, emptyPassword: true });

      await submitCredentials(second);
      await waitFor(() => evaluate(onSprints), `the second ${route} success to navigate to sprints`);
      assert.deepEqual(apiPosts.slice(apiBefore), [{ ...expected, body: first }, { ...expected, body: second }]);
    });
  }

  await t.test("an old sprint 401 after navigation cannot redirect or update the new route", async (t) => {
    await installProbe(t, `(() => {
      const nativeFetch = window.fetch.bind(window);
      const probe = window.sprintCheck = { calls: [], redirects: [], aborted: false };
      const replaceState = history.replaceState.bind(history);
      history.replaceState = (state, unused, url) => {
        if (url != null && new URL(url, location.href).pathname === '/auth/login') probe.redirects.push(url);
        return replaceState(state, unused, url);
      };
      window.fetch = (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        if (!path.startsWith('/api/v1/')) return nativeFetch(input, init);
        probe.calls.push(path);
        if (path !== '/api/v1/sprints') return Promise.resolve(new Response(null, { status: 401 }));
        probe.signal = init.signal;
        init.signal.addEventListener('abort', () => { probe.aborted = true; }, { once: true });
        // Deliberately let the old response settle even if cancellation has already fired.
        return new Promise(resolve => { probe.finish = () => resolve(new Response(null, { status: 401 })); });
      };
    })()`);
    await go("/", "document.querySelector('h1')?.textContent === 'TaskFlow' && Boolean(window.next?.router && history.state?.__NA)");
    await evaluate("window.next.router.push('/sprints')");
    await waitFor(() => evaluate("location.pathname === '/sprints' && Boolean(window.sprintCheck.finish)"), "the first sprint check to start");
    await observeDeparture("[role=status]", "sprintCheck");

    await evaluate("window.next.router.replace('/')");
    await waitFor(() => evaluate("location.pathname === '/' && document.querySelector('h1')?.textContent === 'TaskFlow' && Boolean(window.sprintCheck.finish)"), "the client navigation back to commit");
    const departure = await evaluate("window.sprintCheck.departure");
    assert.ok(departure, "The old sprint status was observed leaving during the DOM commit");
    assert.equal(departure.aborted, true, `The old sprint signal was aborted when the DOM was ${departure.kind}`);
    assert.equal(await evaluate("window.sprintCheck.aborted"), true, "Route commit invalidated the previous check");
    await evaluate("window.sprintCheck.finish()");
    await evaluate(afterPaint);
    assert.deepEqual(await evaluate("window.sprintCheck.calls"), ["/api/v1/sprints"], "The old 401 did not start a refresh");
    assert.deepEqual(await evaluate("window.sprintCheck.redirects"), []);
    assert.equal(await evaluate("location.pathname"), "/");
    assert.equal(await evaluate("document.querySelector('h1')?.textContent"), "TaskFlow");
    assert.equal(await evaluate("document.body.textContent.includes('Could not verify your session')"), false);
  });

  await t.test("a successful credential response from an obsolete form cannot navigate to sprints", async (t) => {
    await installProbe(t, `(() => {
      const nativeFetch = window.fetch.bind(window);
      const probe = window.authSubmission = { calls: [] };
      window.fetch = (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        if (!path.startsWith('/api/v1/')) return nativeFetch(input, init);
        probe.calls.push(path);
        if (path !== '/api/v1/auth/login') return Promise.resolve(new Response('[]', { status: 200 }));
        probe.signal = init.signal;
        return new Promise(resolve => { probe.finish = () => resolve(new Response(null, { status: 200 })); });
      };
    })()`);
    await go("/auth/login", "Boolean(document.querySelector('form button:enabled') && window.next?.router)");
    await submitCredentials(fixtureCredentials);
    await waitFor(() => evaluate("Boolean(window.authSubmission.finish)"), "the login fetch to start");
    await observeDeparture("form", "authSubmission");

    await evaluate("window.next.router.replace('/')");
    await waitFor(() => evaluate("location.pathname === '/' && document.querySelector('h1')?.textContent === 'TaskFlow'"), "navigation away from login to commit");
    const departure = await evaluate("window.authSubmission.departure");
    assert.ok(departure, "The obsolete form was observed leaving during the DOM commit");
    assert.equal(departure.aborted, true, `The login fetch was already aborted when the form was ${departure.kind}`);

    await evaluate("window.authSubmission.finish()");
    await evaluate(afterPaint);
    assert.deepEqual(await evaluate("window.authSubmission.calls"), ["/api/v1/auth/login"]);
    assert.equal(await evaluate("location.pathname"), "/");
    assert.equal(await evaluate("document.querySelector('h1')?.textContent"), "TaskFlow");
  });

  await t.test("a new form waits for the canceled credential transport to settle", async (t) => {
    await installProbe(t, `(() => {
      const nativeFetch = window.fetch.bind(window);
      const probe = window.credentialOverlap = { calls: [] };
      window.fetch = (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        if (path !== '/api/v1/auth/login' && path !== '/api/v1/auth/signup') return nativeFetch(input, init);
        probe.calls.push({ path, body: JSON.parse(init.body) });
        if (path === '/api/v1/auth/login') {
          probe.loginSignal = init.signal;
          return new Promise(resolve => { probe.finishLogin = () => resolve(new Response(null, { status: 200 })); });
        }
        return new Promise(resolve => { probe.finishSignup = () => resolve(new Response(null, { status: 201 })); });
      };
    })()`);
    await go("/auth/login", "Boolean(document.querySelector('form button:enabled') && window.next?.router)");
    await submitCredentials(fixtureCredentials);
    await waitFor(() => evaluate("Boolean(window.credentialOverlap.finishLogin)"), "the first credential fetch to start");
    await evaluate("document.querySelector('form').requestSubmit()");
    await evaluate(afterPaint);
    const login = { path: "/api/v1/auth/login", body: fixtureCredentials };
    assert.deepEqual(await evaluate("window.credentialOverlap.calls"), [login]);

    await evaluate("window.next.router.push('/auth/signup')");
    const signupForm = "[...document.forms].find(form => form.getClientRects().length && form.elements.namedItem('name'))";
    await waitFor(() => evaluate(`location.pathname === '/auth/signup' && Boolean((${signupForm})?.querySelector('button:enabled'))`), "the signup form to be usable");
    assert.equal(await evaluate("window.credentialOverlap.loginSignal.aborted"), true);
    const values = { ...fixtureCredentials, name: "Fixture Name" };
    await evaluate(`(() => {
      const form = ${signupForm};
      for (const [name, value] of Object.entries(${JSON.stringify(values)})) form.elements.namedItem(name).value = value;
      form.requestSubmit();
    })()`);
    await waitFor(() => evaluate(`(${signupForm}).getAttribute('aria-busy') === 'true'`), "signup to reserve its submission slot");
    await evaluate(afterPaint);
    assert.deepEqual(await evaluate("window.credentialOverlap.calls"), [login], "The canceled login fetch still holds the queue");

    await evaluate("window.credentialOverlap.finishLogin()");
    await waitFor(() => evaluate("Boolean(window.credentialOverlap.finishSignup)"), "signup to dispatch after login settles");
    assert.equal(await evaluate("location.pathname"), "/auth/signup", "The obsolete login did not navigate");
    const signup = { path: "/api/v1/auth/signup", body: values };
    assert.deepEqual(await evaluate("window.credentialOverlap.calls"), [login, signup]);
    await evaluate("window.credentialOverlap.finishSignup()");
    await waitFor(() => evaluate("location.pathname === '/sprints' && document.querySelector('h1')?.textContent === 'Sprints'"), "the current signup to navigate");
    assert.deepEqual(await evaluate("window.credentialOverlap.calls"), [login, signup]);
  });

  await t.test("Retry cleans up the failed sprint check without aborting its replacement", async (t) => {
    await installProbe(t, `(() => {
      const nativeFetch = window.fetch.bind(window);
      const probe = window.sprintRetry = { signals: [] };
      window.fetch = (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        if (path !== '/api/v1/sprints') return nativeFetch(input, init);
        probe.signals.push(init.signal);
        if (probe.signals.length === 1) return Promise.resolve(new Response(null, { status: 503 }));
        return new Promise(resolve => { probe.finish = () => resolve(new Response('[]', { status: 200 })); });
      };
    })()`);
    await go("/sprints", "document.querySelector('[role=alert]')?.textContent === 'Could not verify your session. Please try again.'");
    assert.equal(await evaluate("window.sprintRetry.signals.length"), 1);
    assert.equal(await evaluate("document.querySelector('button')?.textContent.trim()"), "Retry");
    await evaluate("document.querySelector('button').click()");
    await waitFor(() => evaluate("Boolean(window.sprintRetry.finish)"), "the retry fetch to start");

    assert.deepEqual(await evaluate("window.sprintRetry.signals.map(signal => signal.aborted)"), [true, false]);
    assert.equal(await evaluate("document.querySelector('[role=status]')?.textContent"), "Checking your session…");
    await evaluate("window.sprintRetry.finish()");
    await waitFor(() => evaluate("document.querySelector('h1')?.textContent === 'Sprints'"), "the retried sprint check to succeed");
    assert.deepEqual(await evaluate("window.sprintRetry.signals.map(signal => signal.aborted)"), [true, false]);
    assert.equal(await evaluate("Boolean(document.querySelector('[role=alert]'))"), false);
  });

  for (const event of ["focus", "online"]) {
    await t.test(`the seeded sprint list makes one initial GET and revalidates on ${event}`, async (t) => {
      await installSprintProbe(t, [[200, listOf(existingSprint)], [200, listOf(createdSprint)]]);
      await go("/sprints", listed(existingSprint.name));
      await evaluate(afterPaint);
      assert.deepEqual(await requests(), [observedGet]);
      await evaluate(`(() => {
        // Advance past SWR's focus throttle without waiting for wall-clock time.
        const now = Date.now;
        Date.now = () => now() + 6000;
        window.dispatchEvent(new Event(${JSON.stringify(event)}));
      })()`);
      await waitFor(() => evaluate(listed(createdSprint.name)), `sprint list revalidation on ${event}`);
      assert.deepEqual(await requests(), [observedGet, observedGet]);
      assert.equal(await evaluate(listed(existingSprint.name)), false);
    });
  }

  await t.test("a list permission rejection hides the seeded rows", async (t) => {
    await installSprintProbe(t, [[200, listOf(existingSprint)], [403, {}]]);
    await go("/sprints", listed(existingSprint.name));
    await evaluate("window.dispatchEvent(new Event('online'))");
    await waitFor(() => evaluate("document.body.textContent.includes('You do not have access to these sprints.')"), "access rejection to close the cache scope");
    assert.equal(await evaluate(listed(existingSprint.name)), false);
    assert.deepEqual(await requests(), [observedGet, observedGet]);
  });

  await t.test("Back waits for a fresh guard GET before mounting a new sprint cache", async (t) => {
    await installSprintProbe(t, [[200, listOf(existingSprint)], "deferred"]);
    await go("/sprints", listed(existingSprint.name));
    await evaluate("window.next.router.push('/')");
    await waitFor(() => evaluate("location.pathname === '/' && document.querySelector('h1')?.textContent === 'TaskFlow'"), "navigation away from the sprint list");
    await evaluate("history.back()");
    await waitFor(() => evaluate("location.pathname === '/sprints' && Boolean(window.sprintProbe.pending[1])"), "a new guard request on Back");
    assert.equal(await evaluate(listed(existingSprint.name)), false);
    await settleSprint(1, 200, listOf(createdSprint));
    await waitFor(() => evaluate(listed(createdSprint.name)), "the restored route to seed its own cache");
    assert.equal(await evaluate(listed(existingSprint.name)), false);
    assert.deepEqual(await requests(), [observedGet, observedGet]);
  });

  await t.test("sprint creation keeps seeded rows and keeps a confirmed create when revalidation fails", async (t) => {
    await installSprintProbe(t, [[200, listOf(existingSprint)], "deferred", [500, {}], [200, listOf(existingSprint, createdSprint)]]);
    await go("/sprints", listed(existingSprint.name));
    await submitSprint({ ...sprintInput, end_date: sprintInput.start_date });
    await waitFor(() => evaluate("document.body.textContent.includes('End date must be after start date.')"), "inline date validation");
    assert.deepEqual(await requests(), [observedGet]);
    await submitSprint();
    await waitFor(() => evaluate(`Boolean(window.sprintProbe.pending[1]) && ${listed(createdSprint.name)}`), "the optimistic sprint row");
    assert.equal(await evaluate(listed(existingSprint.name)), true, "The optimistic mutation reads the seeded cache entry");
    assert.equal(await evaluate(`Boolean(document.querySelector('a[href="/sprints/${createdSprint.id}"]'))`), false);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('[role=status]')).some(node => node.textContent === 'Creating sprint…' && getComputedStyle(node).pointerEvents === 'none')"), true);
    assert.equal(await createDisabled(), true);
    await evaluate(`(${sprintForm}).requestSubmit()`);
    assert.deepEqual(await requests(), [observedGet, observedPost]);

    await settleSprint(1, 201, { sprint: createdSprint });
    await waitFor(() => evaluate("document.body.textContent.includes('Could not refresh the sprint list.')"), "a failed post-create GET");
    assert.deepEqual(await requests(), [observedGet, observedPost, observedGet]);
    assert.equal(await evaluate(`Boolean(document.querySelector('a[href="/sprints/${createdSprint.id}"]'))`), true);
    assert.equal(await evaluate("document.body.textContent.includes('Sprint created.') && !document.body.textContent.includes('Creating sprint…')"), true);
    assert.equal(await createDisabled(), false);
    await clickButton("Retry");
    await waitFor(() => evaluate("!document.body.textContent.includes('Could not refresh the sprint list.')"), "list Retry to succeed");
    assert.deepEqual(await requests(), [observedGet, observedPost, observedGet, observedGet]);
  });

  await t.test("a confirmed create rejection rolls back and preserves the form", async (t) => {
    await installSprintProbe(t, [[200, listOf(existingSprint)], "deferred"]);
    await go("/sprints", listed(existingSprint.name));
    await submitSprint();
    await waitFor(() => evaluate(listed(createdSprint.name)), "the pending sprint");
    await settleSprint(1, 400, { message: "Ignored server message" });
    await waitFor(() => evaluate("document.body.textContent.includes('Check the sprint name and dates, then try again.')"), "the safe rejection notice");
    assert.equal(await evaluate(listed(createdSprint.name)), false);
    assert.equal(await evaluate(listed(existingSprint.name)), true);
    assert.equal(await createDisabled(), false);
    assert.equal(await evaluate(`(${sprintForm}).elements.namedItem('name').value`), sprintInput.name);
    assert.equal(await evaluate("document.body.textContent.includes('Ignored server message')"), false);
    assert.deepEqual(await requests(), [observedGet, observedPost]);
  });

  await t.test("an initial sprint POST 401 goes to login without refreshing or replaying", async (t) => {
    await installSprintProbe(t, [[200, []], [401, {}]]);
    await go("/sprints", "document.body.textContent.includes('No sprints yet.')");
    await submitSprint();
    await waitFor(() => evaluate("location.pathname === '/auth/login'"), "redirect after rejected sprint creation");
    assert.deepEqual(await requests(), [observedGet, observedPost]);
  });

  await t.test("an uncertain create blocks new writes until a fresh recheck and explicit confirmation", async (t) => {
    await installSprintProbe(t, [[200, listOf(existingSprint)], "deferred", [500, {}], [200, listOf(existingSprint)],
      [201, { sprint: createdSprint }], [200, listOf(existingSprint, createdSprint)]]);
    await go("/sprints", listed(existingSprint.name));
    await submitSprint();
    await waitFor(() => evaluate("Boolean(window.sprintProbe.pending[1])"), "the outgoing sprint request");
    await evaluate("window.sprintProbe.pending[1].reject()");
    await waitFor(() => evaluate("document.body.textContent.includes('Creation could not be confirmed.')"), "the uncertain write state");
    assert.equal(await evaluate(listed(createdSprint.name)), false);
    assert.equal(await createDisabled(), true);
    assert.equal(await evaluate(`(${sprintForm}).elements.namedItem('name').value`), sprintInput.name);
    await evaluate(`(${sprintForm}).requestSubmit()`);
    assert.deepEqual(await requests(), [observedGet, observedPost]);

    await clickButton("Recheck sprint list");
    await waitFor(() => evaluate("document.body.textContent.includes('Could not recheck the sprint list.')"), "the failed recheck");
    assert.equal(await createDisabled(), true);
    await clickButton("Recheck sprint list");
    await waitFor(() => evaluate("document.body.textContent.includes('A missing sprint does not prove the earlier request failed.')"), "the successful recheck warning");
    assert.equal(await createDisabled(), true);
    assert.deepEqual(await requests(), [observedGet, observedPost, observedGet, observedGet]);
    await clickButton("Continue to a new attempt");
    assert.equal(await createDisabled(), false);
    assert.equal(await evaluate(`(${sprintForm}).elements.namedItem('name').value`), sprintInput.name);
    assert.deepEqual(await requests(), [observedGet, observedPost, observedGet, observedGet]);
    await submitSprint();
    await waitFor(() => evaluate("window.sprintProbe.calls.length === 6 && document.body.textContent.includes('Sprint created.')"), "the explicit new create to succeed");
    assert.deepEqual(await requests(), [observedGet, observedPost, observedGet, observedGet, observedPost, observedGet]);
  });

  await t.test("route cancellation clears loading and leaves an unsettled create locked across account activation", async (t) => {
    const fresh = { ...existingSprint, name: "Other account sprint" };
    await installSprintProbe(t, [[200, listOf(existingSprint)], "deferred", "deferred", [200, listOf(fresh)]]);
    await go("/sprints", listed(existingSprint.name));
    await submitSprint();
    await waitFor(() => evaluate("Boolean(window.sprintProbe.pending[1]) && document.body.textContent.includes('Creating sprint…')"), "the in-flight create");
    await evaluate("document.querySelector('nav[aria-label=Main] a[href=\"/\"]').click()");
    await waitFor(() => evaluate("location.pathname === '/' && !document.body.textContent.includes('Creating sprint…')"), "navigation to clear the overlay");
    assert.equal(await evaluate("window.sprintProbe.pending[1].signal.aborted"), true);

    await evaluate("window.next.router.push('/auth/login')");
    await waitFor(() => evaluate("location.pathname === '/auth/login' && Boolean(document.querySelector('form button:enabled'))"), "login after leaving sprints");
    await submitCredentials({ ...fixtureCredentials, email: "other@example.invalid" });
    await waitFor(() => evaluate("location.pathname === '/sprints' && Boolean(window.sprintProbe.pending[2])"), "new session guard to start");
    assert.equal(await evaluate(listed(existingSprint.name)), false);
    assert.equal(await evaluate("document.body.textContent.includes('Checking your session…')"), true);
    await settleSprint(2, 200, listOf(fresh));
    await waitFor(() => evaluate(listed(fresh.name)), "the fresh cache for the new activation");
    assert.equal(await evaluate(listed(existingSprint.name)), false);
    assert.equal(await createDisabled(), true);
    assert.equal(await evaluate(`(${sprintForm}).elements.namedItem('name').value`), "");
    assert.deepEqual(await requests(), [observedGet, observedPost, observedGet]);

    await settleSprint(1, 201, { sprint: createdSprint });
    await waitFor(() => evaluate("document.body.textContent.includes('Creation could not be confirmed.')"), "the canceled write to require reconciliation after settlement");
    assert.equal(await evaluate(listed(createdSprint.name)), false);
    assert.equal(await evaluate("document.body.textContent.includes('Sprint created.') || document.body.textContent.includes('Creating sprint…')"), false);
    await clickButton("Recheck sprint list");
    await waitFor(() => evaluate("document.body.textContent.includes('A missing sprint does not prove the earlier request failed.')"), "explicit recheck of the new scope");
    assert.deepEqual(await requests(), [observedGet, observedPost, observedGet, observedGet]);
    assert.equal(await createDisabled(), true);
    await clickButton("Continue to a new attempt");
    assert.equal(await createDisabled(), false);
  });

  const secondSprint = { ...createdSprint, name: "Second sprint" };
  const boardPath = `/sprints/${existingSprint.id}`;
  const otherBoard = `/sprints/${secondSprint.id}`;
  const taskList = `/api/v1${boardPath}/tasks`;
  const assigneeId = "aef136cb-5b3a-42e4-925e-26023942def0";
  const todo = {
    id: "504744c7-4aa3-4af5-960b-3f7873d8e4d5", sprint_id: existingSprint.id,
    title: "Prepare release", description: "Confirm the release checks", status: "TODO", priority: "HIGH",
    assignee_id: assigneeId,
  };
  const working = { ...todo, id: "d04cad45-9eb6-4c95-be31-8b46b986aa49", title: "Write release notes", status: "IN_PROGRESS" };
  const done = { ...todo, id: "fa58cc55-94da-4887-b2ad-4e0d437bf625", title: "Review scope", status: "DONE" };
  const item = { id: "41b70a48-a853-44c4-badb-2385603a9499", task_id: todo.id, content: "Verify build", is_complete: false };
  const detailPath = `/api/v1/tasks/${todo.id}`;
  const checklistPath = `${detailPath}/checklist/${item.id}`;
  const taskCreatePage = `${boardPath}/tasks/create`;
  const taskEditPage = `${boardPath}/tasks/${todo.id}/edit`;
  const taskForm = "form[aria-labelledby=task-form-heading]";
  const taskFilters = "form[aria-label='Task filters']";
  const toRows = (...tasks) => tasks.map((task) => ({ task }));
  const detail = { task: todo, checklist: [item] };
  const initialSprints = [200, listOf(existingSprint, secondSprint)];
  const boardCalls = () => evaluate("window.boardProbe.calls");
  const waitForBody = (value) => waitFor(() => evaluate(`document.body?.textContent.includes(${JSON.stringify(value)})`), value);
  const waitForTaskBoard = async (path, ready, description) => {
    try {
      await waitFor(() => evaluate(`location.pathname === ${JSON.stringify(path)} && (${ready})`), description);
    } catch (error) {
      const calls = await evaluate("({ count: window.boardProbe.calls.length, recent: window.boardProbe.calls.slice(-10) })");
      throw new Error(`${description}: current path ${await evaluate("location.pathname")}, API requests ${JSON.stringify(calls)}`, { cause: error });
    }
  };

  const installBoardProbe = (context, steps, automaticGuard = false) => installProbe(context, `(() => {
    const nativeFetch = window.fetch.bind(window);
    const steps = ${JSON.stringify(steps)};
    const automaticGuard = ${automaticGuard};
    let nextStep = 0;
    let signedOut = false;
    const probe = window.boardProbe = { calls: [], pending: {} };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (!url.pathname.startsWith('/api/v1/')) return nativeFetch(input, init);
      const path = url.pathname + url.search;
      const method = init?.method ?? 'GET';
      const index = probe.calls.push({ method, path, ...(init?.body ? { body: JSON.parse(init.body) } : {}) }) - 1;
      if (index >= 12) return Promise.resolve(Response.json({}, { status: 429 }));
      if (automaticGuard && method === 'GET' && path === ${JSON.stringify(sprintPath)}) {
        return Promise.resolve(signedOut
          ? Response.json({}, { status: 401 })
          : Response.json(${JSON.stringify(initialSprints[1])}));
      }
      const step = steps[nextStep++];
      if (step === 'deferred') return new Promise((resolve, reject) => {
        probe.pending[index] = {
          signal: init.signal,
          resolve: (status, body) => resolve(Response.json(body, { status })),
          reject: () => reject(new TypeError('Fixture network failure')),
        };
      });
      if (method === 'DELETE' && path === '/api/v1/auth/logout' && step?.[0] === 200) signedOut = true;
      return Promise.resolve(Response.json(step?.[1] ?? {}, { status: step?.[0] ?? 500 }));
    };
  })()`);

  const changeFields = async (selector, fields) => {
    for (const [name, value] of Object.entries(fields)) {
      await evaluate(`(() => {
        const field = document.querySelector(${JSON.stringify(selector)}).elements.namedItem(${JSON.stringify(name)});
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSON.stringify(value)});
        field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      })()`);
    }
  };
  const submitForm = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).requestSubmit()`);
  const fieldValue = (name) => evaluate(`document.querySelector(${JSON.stringify(taskForm)}).elements.namedItem(${JSON.stringify(name)}).value`);
  const settleBoard = (index, status, body) => evaluate(`window.boardProbe.pending[${index}].resolve(${status}, ${JSON.stringify(body)})`);
  const waitForBoardRequest = (index) => waitFor(() => evaluate(`Boolean(window.boardProbe.pending[${index}])`), `request ${index} to start`);
  const switchSprint = (id) => evaluate(`(() => {
    const select = Array.from(document.querySelectorAll('header select'))[0];
    select.value = ${JSON.stringify(id)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);

  await t.test("board groups all tasks, validates the three filters and switches to a fresh sprint", async (t) => {
    await installBoardProbe(t, [[200, toRows(todo, working, done)], [200, []], [200, []]], true);
    await go(boardPath, `document.body?.textContent.includes(${JSON.stringify(done.title)})`);
    for (const task of [todo, working, done]) {
      assert.equal(await evaluate(`document.querySelector('[aria-labelledby="column-${task.status}"]').textContent.includes(${JSON.stringify(task.title)})`), true);
    }
    assert.deepEqual(await boardCalls(), [observedGet, { method: "GET", path: taskList }]);
    await changeFields(taskFilters, { assignee: "wrong" });
    await submitForm(taskFilters);
    await waitForBody("Enter a valid assignee UUID.");
    assert.equal((await boardCalls()).length, 2);
    await changeFields(taskFilters, { status: "DONE", priority: "HIGH", assignee: assigneeId });
    await submitForm(taskFilters);
    await waitForBody("No matching tasks.");
    assert.deepEqual((await boardCalls())[2], {
      method: "GET", path: `${taskList}?status=DONE&priority=HIGH&assignee=${assigneeId}`,
    });
    await switchSprint(secondSprint.id);
    await waitForTaskBoard(otherBoard, "document.body?.textContent.includes('No matching tasks.')", "second sprint board");
    assert.equal(await evaluate(`document.body.textContent.includes(${JSON.stringify(todo.title)})`), false);
    const switched = (await boardCalls()).slice(3);
    assert.ok(switched.length >= 2);
    assert.deepEqual(switched.filter(({ path }) => path !== sprintPath), [{ method: "GET", path: `/api/v1${otherBoard}/tasks` }]);
  });

  await t.test("task dialog loads lazily, confirms checklist writes and restores keyboard focus", async (t) => {
    await installBoardProbe(t, [initialSprints, [200, toRows(todo)], [200, detail], "deferred", [403, { message: "secret detail" }]]);
    await go(boardPath, `document.body?.textContent.includes(${JSON.stringify(todo.title)})`);
    assert.equal((await boardCalls()).length, 2);
    await evaluate(`document.querySelector('button[aria-haspopup=dialog]').focus()`);
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await send("Input.dispatchKeyEvent", { type: "char", text: "\r", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await waitForTaskBoard(boardPath, `document.querySelector('dialog')?.textContent.includes(${JSON.stringify(item.content)})`, "open checklist dialog");
    assert.equal(await evaluate(`document.querySelector('dialog').matches(':modal') && document.activeElement.textContent === 'Close'`), true);
    assert.equal(await evaluate(`document.querySelector('dialog').textContent.includes(${JSON.stringify(todo.description)})`), true);
    assert.deepEqual((await boardCalls())[2], { method: "GET", path: detailPath });
    await evaluate(`document.querySelector('dialog input[type=checkbox]').click()`);
    await waitForBoardRequest(3);
    assert.equal(await evaluate(`(() => { const box = document.querySelector('dialog input[type=checkbox]'); return box.disabled && !box.checked; })()`), true);
    assert.deepEqual((await boardCalls())[3], { method: "PATCH", path: checklistPath, body: { is_complete: true } });
    await settleBoard(3, 200, { item: { ...item, is_complete: true } });
    await waitFor(() => evaluate(`document.querySelector('dialog input[type=checkbox]').checked`), "completed checkbox");
    await evaluate(`document.querySelector('dialog input[type=checkbox]').click()`);
    await waitForBody("You do not have permission to make this change.");
    assert.deepEqual((await boardCalls())[4], { method: "PATCH", path: checklistPath, body: { is_complete: false } });
    assert.equal(await evaluate(`document.querySelector('dialog input[type=checkbox]').checked && !document.body.textContent.includes('secret detail')`), true);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitFor(() => evaluate(`!document.querySelector('dialog') && document.activeElement.matches('button[aria-haspopup=dialog]')`), "dialog to close and restore focus");
  });

  await t.test("create validates input, preserves fields on rejection, and sends a single valid POST", async (t) => {
    await installBoardProbe(t, [[409, { message: "secret detail" }], "deferred", [200, toRows(todo)]], true);
    await go(taskCreatePage, `Boolean(document.querySelector(${JSON.stringify(taskForm)}))`);
    await changeFields(taskForm, { title: "  Prepare release  ", description: todo.description, priority: "HIGH", assignee_id: "invalid" });
    await submitForm(taskForm);
    await waitForBody("Enter a valid assignee UUID.");
    assert.deepEqual(await boardCalls(), [observedGet]);

    await changeFields(taskForm, { assignee_id: assigneeId });
    await submitForm(taskForm);
    await waitForBody("Task titles must be unique within a sprint.");
    assert.equal(await fieldValue("title"), "  Prepare release  ");
    assert.equal(await fieldValue("description"), todo.description);
    assert.equal(await fieldValue("assignee_id"), assigneeId);
    assert.equal(await evaluate("document.body.textContent.includes('secret detail')"), false);
    await submitForm(taskForm);
    await waitForBoardRequest(2);
    await submitForm(taskForm);
    const request = {
      method: "POST", path: taskList, body: { title: todo.title, description: todo.description, priority: "HIGH", assignee_id: assigneeId },
    };
    assert.deepEqual(await boardCalls(), [observedGet, request, request]);
    await settleBoard(2, 201, { task: todo });
    await waitForTaskBoard(boardPath, `document.body?.textContent.includes(${JSON.stringify(todo.title)})`, "board after creation");
  });

  await t.test("edit sends only changed fields and preserves edits when Express denies the mutation", async (t) => {
    const updated = { ...todo, status: "DONE", assignee_id: null };
    await installBoardProbe(t, [[200, detail], [403, {}], [200, { task: updated }], [200, toRows(updated)]], true);
    await go(taskEditPage, `Boolean(document.querySelector(${JSON.stringify(taskForm)}))`);
    assert.equal(await fieldValue("title"), todo.title);
    await submitForm(taskForm);
    await waitForBody("Change at least one field before saving.");
    assert.equal((await boardCalls()).length, 2);
    await changeFields(taskForm, { status: "DONE", assignee_id: "" });
    await submitForm(taskForm);
    await waitForBody("You do not have permission to make this change.");
    assert.equal(await fieldValue("status"), "DONE");
    assert.equal(await fieldValue("assignee_id"), "");
    await submitForm(taskForm);
    await waitForTaskBoard(boardPath, `document.querySelector('[aria-labelledby=column-DONE]')?.textContent.includes(${JSON.stringify(todo.title)})`, "board after the confirmed edit");
    const patch = { method: "PATCH", path: detailPath, body: { status: "DONE", assignee_id: null } };
    assert.deepEqual((await boardCalls()).slice(2, 4), [patch, patch]);
  });

  await t.test("a status-only edit preserves a stored empty description", async (t) => {
    const original = { ...todo, description: "" };
    const updated = { ...original, status: "DONE" };
    await installBoardProbe(t, [[200, { ...detail, task: original }], [200, { task: updated }], [200, toRows(updated)]], true);
    await go(taskEditPage, `Boolean(document.querySelector(${JSON.stringify(taskForm)}))`);
    assert.equal(await fieldValue("description"), "");
    await submitForm(taskForm);
    await waitForBody("Change at least one field before saving.");
    assert.deepEqual(await boardCalls(), [observedGet, { method: "GET", path: detailPath }]);

    await changeFields(taskForm, { status: "DONE" });
    await submitForm(taskForm);
    await waitForTaskBoard(boardPath, `document.querySelector('[aria-labelledby=column-DONE]')?.textContent.includes(${JSON.stringify(todo.title)})`, "board after the status-only edit");
    assert.deepEqual((await boardCalls()).filter(({ method }) => method === "PATCH"), [
      { method: "PATCH", path: detailPath, body: { status: "DONE" } },
    ]);
  });

  await t.test("an uncertain task create requires a read-only recheck and a later explicit submission", async (t) => {
    await installBoardProbe(t, [initialSprints, "deferred", [200, []], [401, {}]]);
    await go(taskCreatePage, `Boolean(document.querySelector(${JSON.stringify(taskForm)}))`);
    await changeFields(taskForm, { title: todo.title });
    await submitForm(taskForm);
    await waitForBoardRequest(1);
    await evaluate("window.boardProbe.pending[1].reject()");
    await waitForBody("Could not confirm creation.");
    await submitForm(taskForm);
    assert.equal((await boardCalls()).length, 2);
    await clickButton("Recheck board");
    await waitForBody("The earlier request could still have succeeded.");
    assert.deepEqual((await boardCalls())[2], { method: "GET", path: taskList });
    await clickButton("Review complete. Enable form");
    assert.equal(await fieldValue("title"), todo.title);
    assert.equal((await boardCalls()).length, 3);
    await submitForm(taskForm);
    await waitForBody("Sign in again before retrying.");
    assert.deepEqual((await boardCalls()).map(({ method, path }) => ({ method, path })), [
      observedGet, { method: "POST", path: taskList }, { method: "GET", path: taskList }, { method: "POST", path: taskList },
    ]);
  });

  await t.test("resource failures stay on the board and Retry recovers", async (t) => {
    await installBoardProbe(t, [initialSprints, [403, {}], [404, {}], [500, {}], [200, toRows(todo)]]);
    await go(boardPath, "document.body?.textContent.includes('You do not have access to this sprint.')");
    await clickButton("Retry");
    await waitForBody("This sprint was not found.");
    await clickButton("Retry");
    await waitForBody("Could not load this sprint.");
    await clickButton("Retry");
    await waitForBody(todo.title);
    assert.equal(await evaluate("location.pathname"), boardPath);
  });

  await t.test("leaving a pending task create aborts its view and suppresses a late result", async (t) => {
    await installBoardProbe(t, [initialSprints, "deferred"]);
    await go(taskCreatePage, `Boolean(document.querySelector(${JSON.stringify(taskForm)}))`);
    await changeFields(taskForm, { title: todo.title });
    await submitForm(taskForm);
    await waitForBoardRequest(1);
    await evaluate(`document.querySelector('nav[aria-label=Main] a[href="/"]').click()`);
    await waitFor(() => evaluate("location.pathname === '/' && !document.body.textContent.includes('Saving task…')"), "home after canceling the task view");
    assert.equal(await evaluate("window.boardProbe.pending[1].signal.aborted"), true);
    await settleBoard(1, 201, { task: todo });
    await evaluate(afterPaint);
    assert.equal(await evaluate("location.pathname"), "/");
    assert.equal(await evaluate(`document.body.textContent.includes(${JSON.stringify(todo.title)}) || document.body.textContent.includes('Saving task…')`), false);
    assert.equal((await boardCalls()).length, 2);
  });

  const taskCreateSignOutRequests = [
    observedGet,
    { method: "POST", path: taskList, body: { title: todo.title, description: todo.description, priority: "MEDIUM", assignee_id: null } },
    { method: "DELETE", path: "/api/v1/auth/logout" },
  ];
  const recheckTasks = { method: "GET", path: taskList };
  const createIsLocked = () => evaluate(`document.querySelector(${JSON.stringify(taskForm)}).querySelector('fieldset').disabled`);

  const startSignOutDuringTaskCreate = async () => {
    await go(taskCreatePage, `Boolean(document.querySelector(${JSON.stringify(taskForm)}))`);
    await changeFields(taskForm, { title: todo.title, description: todo.description });
    await submitForm(taskForm);
    await waitForBoardRequest(1);
    await evaluate("document.querySelector('header details summary').click()");
    await clickButton("Sign out");
    await waitForBoardRequest(2);
    assert.deepEqual(await boardCalls(), taskCreateSignOutRequests);
  };

  await t.test("failed sign-out requires reconciliation and a matching task permanently locks that form", async (t) => {
    await installBoardProbe(t, [initialSprints, "deferred", "deferred", [500, {}], [200, toRows(todo)], [200, detail]]);
    await startSignOutDuringTaskCreate();
    await settleBoard(2, 500, {});
    await waitForBody("Could not confirm sign-out.");
    await settleBoard(1, 201, { task: todo });
    await waitForBody("Could not confirm creation.");
    assert.equal(await fieldValue("title"), todo.title);
    assert.equal(await fieldValue("description"), todo.description);
    assert.equal(await createIsLocked(), true);
    await submitForm(taskForm);
    assert.deepEqual(await boardCalls(), taskCreateSignOutRequests);

    await clickButton("Recheck board");
    await waitForBody("Could not load this sprint.");
    assert.equal(await createIsLocked(), true);
    await submitForm(taskForm);
    assert.deepEqual(await boardCalls(), [...taskCreateSignOutRequests, recheckTasks]);

    await clickButton("Recheck board");
    await waitForBody("Task creation confirmed.");
    assert.equal(await createIsLocked(), true);
    assert.equal(await evaluate("document.body.textContent.includes('Review complete. Enable form')"), false);
    await submitForm(taskForm);
    assert.deepEqual(await boardCalls(), [...taskCreateSignOutRequests, recheckTasks, recheckTasks]);
    await clickButton(todo.title);
    await waitForTaskBoard(taskCreatePage, `document.querySelector('dialog')?.textContent.includes(${JSON.stringify(item.content)})`, "the matched task's details");
    assert.deepEqual(await boardCalls(), [...taskCreateSignOutRequests, recheckTasks, recheckTasks, { method: "GET", path: detailPath }]);
  });

  await t.test("a create that settles before failed sign-out stays locked after a recheck finds no task", async (t) => {
    await installBoardProbe(t, [initialSprints, "deferred", "deferred", [200, toRows(working)], [401, {}]]);
    await startSignOutDuringTaskCreate();
    await settleBoard(1, 201, { task: todo });
    await waitForBody("Could not confirm creation.");
    await submitForm(taskForm);
    await clickButton("Recheck board");
    assert.deepEqual(await boardCalls(), taskCreateSignOutRequests);

    await settleBoard(2, 500, {});
    await waitForBody("Could not confirm sign-out.");
    await waitForBody("The earlier request could still have succeeded.");
    assert.equal(await createIsLocked(), true);
    await submitForm(taskForm);
    assert.deepEqual(await boardCalls(), [...taskCreateSignOutRequests, recheckTasks]);

    await clickButton("Review complete. Enable form");
    assert.equal(await createIsLocked(), false);
    assert.equal(await fieldValue("title"), todo.title);
    assert.equal(await fieldValue("description"), todo.description);
    assert.deepEqual(await boardCalls(), [...taskCreateSignOutRequests, recheckTasks]);
    await submitForm(taskForm);
    await waitForBody("Sign in again before retrying.");
    assert.deepEqual(await boardCalls(), [...taskCreateSignOutRequests, recheckTasks, taskCreateSignOutRequests[1]]);
  });

  for (const first of ["create", "sign-out"]) {
    await t.test(`successful sign-out invalidates the task form when ${first} settles first`, async (t) => {
      await installBoardProbe(t, [initialSprints, "deferred", "deferred"]);
      await startSignOutDuringTaskCreate();
      if (first === "create") {
        await settleBoard(1, 201, { task: todo });
        await waitForBody("Could not confirm creation.");
        assert.equal(await createIsLocked(), true);
        await submitForm(taskForm);
        await clickButton("Recheck board");
        assert.deepEqual(await boardCalls(), taskCreateSignOutRequests);
      }

      await settleBoard(2, 200, { message: "Logged out" });
      await waitFor(() => evaluate("location.pathname === '/auth/login'"), "sign-out redirect from the task form");
      assert.equal(await evaluate("window.boardProbe.pending[1].signal.aborted"), true);
      if (first === "sign-out") await settleBoard(1, 201, { task: todo });
      await evaluate(afterPaint);
      assert.equal(await evaluate("location.pathname"), "/auth/login");
      assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(taskForm)}))`), false);
      for (const stale of [todo.title, "Saving task…", "Could not confirm creation.", "Task creation confirmed.", "Could not confirm sign-out."]) {
        assert.equal(await evaluate(`document.body.textContent.includes(${JSON.stringify(stale)})`), false);
      }
      assert.deepEqual(await boardCalls(), taskCreateSignOutRequests);
    });
  }

  await t.test("sign-out waits for a pending refresh, suppresses replay and protects browser Back", async (t) => {
    const refreshPath = "/api/v1/auth/refresh";
    const logoutPath = "/api/v1/auth/logout";
    await installBoardProbe(t, [[401, {}], "deferred", [200, { message: "Logged out" }], [401, {}]], true);
    await go("/sprints", listed(existingSprint.name));
    await switchSprint(existingSprint.id);
    const pendingRefresh = await waitFor(async () => {
      const index = (await boardCalls()).findIndex(({ path }) => path === refreshPath);
      return index >= 0 ? { index } : undefined;
    }, "the board's refresh");
    await waitForTaskBoard(boardPath, "Boolean(document.querySelector('header details summary'))", "board with the account menu");
    await evaluate("document.querySelector('header details summary').click()");
    await clickButton("Sign out");
    await waitForBody("Signing out…");
    assert.deepEqual((await boardCalls()).map(({ path }) => path).filter((path) => path !== sprintPath), [taskList, refreshPath]);
    await settleBoard(pendingRefresh.index, 200, {});
    await waitFor(() => evaluate("location.pathname === '/auth/login'"), "sign-out redirect");
    const afterLogout = await boardCalls();
    assert.deepEqual(afterLogout.at(-1), { method: "DELETE", path: logoutPath });
    await evaluate("history.back()");
    await waitFor(() => evaluate(`window.boardProbe.calls.slice(${afterLogout.length}).some(({ path }) => path === ${JSON.stringify(refreshPath)}) && location.pathname === '/auth/login'`), "the previous protected route to reject the signed-out session");
    assert.deepEqual((await boardCalls()).slice(afterLogout.length).map(({ path }) => path), [sprintPath, refreshPath]);
    assert.equal(await evaluate(listed(existingSprint.name)), false);
  });

  const moveHandle = (task = todo) => `[data-drag-task="${task.id}"]`;
  const inColumn = (task, status) => `Boolean(document.querySelector('[aria-labelledby="column-${status}"] ${moveHandle(task)}'))`;
  const handleLocked = (task = todo) => evaluate(`document.querySelector('${moveHandle(task)}')?.getAttribute('aria-disabled') === 'true'`);
  const moveRequests = async () => (await boardCalls()).filter(({ method }) => method === "PATCH");
  const statusPatch = (task, status) => ({ method: "PATCH", path: `/api/v1/tasks/${task.id}`, body: { status } });
  const keyPress = async (code, modifiers = 0) => {
    const key = code === "Space" ? " " : code;
    const windowsVirtualKeyCode = { Space: 32, Enter: 13, Escape: 27, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[code];
    const params = { code, key, modifiers, windowsVirtualKeyCode };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
  };
  const focusHandle = (task = todo) => evaluate(`document.querySelector('${moveHandle(task)}').focus()`);
  const keyboardPick = async (task = todo, key = "Space") => {
    await focusHandle(task);
    await keyPress(key);
    await waitForBody(`Picked up ${task.title}.`);
    await evaluate(afterPaint);
  };
  const keyboardMove = async (task = todo, direction = "ArrowRight") => {
    await keyboardPick(task);
    await keyPress(direction);
    await keyPress("Space");
  };
  const setBoardViewport = async (t, width, height) => {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    t.after(() => send("Emulation.clearDeviceMetricsOverride"));
  };
  const center = (selector) => evaluate(`(() => {
    const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  const mouse = (type, position, buttons = 0) => send("Input.dispatchMouseEvent", {
    type, ...position, button: type === "mouseMoved" ? "none" : "left", buttons, clickCount: 1,
  });
  const pointerDrag = async (task, destination) => {
    const source = await center(moveHandle(task));
    await mouse("mousePressed", source, 1);
    await mouse("mouseMoved", { x: source.x + 12, y: source.y }, 1);
    await waitForBody(`Picked up ${task.title}.`);
    await mouse("mouseMoved", destination, 1);
    await evaluate(afterPaint);
    await mouse("mouseReleased", destination);
  };
  const boardReady = (task = todo) => go(boardPath, `Boolean(document.querySelector('${moveHandle(task)}'))`);

  await t.test("pointer drop into an empty column is optimistic, locks peers and ignores an older GET", async (t) => {
    await setBoardViewport(t, 1100, 850);
    const previous = toRows(todo, done);
    const saved = { ...todo, status: "IN_PROGRESS" };
    await installBoardProbe(t, [initialSprints, [200, previous], "deferred", "deferred", [200, toRows(saved, done)]]);
    await boardReady();
    await evaluate("window.dispatchEvent(new Event('online'))");
    await waitForBoardRequest(2);
    await pointerDrag(todo, await center('[aria-labelledby="column-IN_PROGRESS"]'));
    await waitForBoardRequest(3);
    assert.equal(await evaluate(inColumn(todo, "IN_PROGRESS")), true);
    assert.equal(await handleLocked(done), true);
    assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
    await focusHandle(done);
    await keyPress("Space");
    await keyPress("ArrowLeft");
    await keyPress("Space");
    await settleBoard(2, 200, previous);
    await evaluate(afterPaint);
    assert.equal(await evaluate(inColumn(todo, "IN_PROGRESS")), true);
    assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
    await settleBoard(3, 200, { task: saved });
    await waitForBody("Move saved. Current status: In Progress.");
    assert.equal(await handleLocked(done), false);
    assert.deepEqual((await boardCalls()).at(-1), { method: "GET", path: taskList });
  });

  for (const [layout, width, direction, dropKey] of [["horizontal", 1100, "ArrowRight", "Enter"], ["stacked", 480, "ArrowDown", "Space"]]) {
    await t.test(`${layout} keyboard drag preserves Tab navigation and restores focus`, async (t) => {
      await setBoardViewport(t, width, 900);
      const saved = { ...todo, status: "IN_PROGRESS" };
      await installBoardProbe(t, [initialSprints, [200, toRows(todo, done)], [200, { task: saved }], [200, toRows(saved, done)]]);
      await boardReady();
      await keyboardPick(todo, dropKey);
      await keyPress("Tab");
      assert.equal(await evaluate(`document.activeElement.matches('${moveHandle()}')`), false);
      await keyPress("ArrowLeft");
      assert.deepEqual(await moveRequests(), []);
      await keyPress("Tab", 8);
      assert.equal(await evaluate(`document.activeElement.matches('${moveHandle()}')`), true);
      await keyPress(direction);
      await waitForBody("Destination: In Progress.");
      await keyPress(dropKey);
      await waitForBody("Move saved. Current status: In Progress.");
      assert.equal(await evaluate(inColumn(todo, "IN_PROGRESS")), true);
      assert.equal(await evaluate(`document.activeElement.matches('${moveHandle()}')`), true);
      assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
    });
  }

  await t.test("same-column, outside and Escape-canceled drops send no PATCH", async (t) => {
    await setBoardViewport(t, 1100, 850);
    await installBoardProbe(t, [initialSprints, [200, toRows(todo)]]);
    await boardReady();
    await keyboardPick();
    await keyPress("ArrowLeft");
    await keyPress("Space");
    await waitForBody("No status change.");
    await keyboardPick();
    await keyPress("ArrowRight");
    await waitForBody("Destination: In Progress.");
    await keyPress("Escape");
    await waitForBody("Move canceled.");
    await pointerDrag(todo, { x: 5, y: 30 });
    await waitForBody("No status change.");
    assert.deepEqual(await moveRequests(), []);
    assert.equal(await evaluate(inColumn(todo, "TODO")), true);
  });

  await t.test("Escape cancels a keyboard drag after Tab or Shift+Tab changes focus", async (t) => {
    await installBoardProbe(t, [initialSprints, [200, toRows(todo, done)]]);
    await boardReady();
    const applyFilters = `document.querySelector(${JSON.stringify(`${taskFilters} button[type=submit]`)})`;
    for (const modifiers of [0, 8]) {
      await keyboardPick();
      await keyPress("ArrowRight");
      await waitForBody("Destination: In Progress.");
      await keyPress("Tab", modifiers);
      const movedFocus = await evaluate("document.activeElement.outerHTML");
      assert.equal(await evaluate(`document.activeElement.matches('${moveHandle()}')`), false);
      assert.equal(await evaluate(`${applyFilters}.disabled`), true, "Tab leaves the drag active");
      await keyPress("Escape");
      await evaluate(afterPaint);
      assert.equal(await evaluate(`${applyFilters}.disabled`), false, "Escape unlocks filters after focus leaves the handle");
      await waitForBody("Move canceled.");
      assert.equal(await evaluate("document.activeElement.outerHTML"), movedFocus);
      assert.deepEqual(await moveRequests(), []);
    }
  });

  await t.test("recovering the board after its drag surface disappears restores filtering", async (t) => {
    await installBoardProbe(t, [[200, toRows(todo, done)], "deferred", [200, toRows(todo, done)], [200, toRows(done)]], true);
    await boardReady();
    // Let the initial task-list GET leave SWR's 2-second deduplication window.
    await delay(2200);
    await evaluate("window.dispatchEvent(new Event('online'))");
    const readIndex = await waitFor(() => evaluate(`window.boardProbe.calls.findIndex((call, index) =>
      call.path === ${JSON.stringify(taskList)} && window.boardProbe.pending[index]) + 1`), "pending task-list revalidation") - 1;
    await keyboardPick();
    await settleBoard(readIndex, 403, {});
    await waitForBody("You do not have access to this sprint.");
    assert.equal(await evaluate(inColumn(todo, "TODO")), false);
    await clickButton("Retry");
    await waitFor(() => evaluate(inColumn(todo, "TODO")), "the recovered board");
    await changeFields(taskFilters, { status: "DONE" });
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(`${taskFilters} button[type=submit]`)}).disabled`), false);
    await clickButton("Apply filters");
    await waitFor(() => evaluate(inColumn(done, "DONE")), "the filtered Done task");
    assert.equal(await evaluate(inColumn(todo, "TODO")), false);
    assert.deepEqual((await boardCalls()).at(-1), { method: "GET", path: `${taskList}?status=DONE` });
    assert.deepEqual(await moveRequests(), []);
  });

  await t.test("a filtered keyboard drop focuses the heading and leaves the saved card visible after clearing filters", async (t) => {
    await setBoardViewport(t, 1100, 850);
    const saved = { ...todo, status: "IN_PROGRESS" };
    await installBoardProbe(t, [initialSprints, [200, toRows(todo, done)], [200, toRows(todo)], "deferred", [200, toRows(saved, done)], [200, toRows(saved, done)]]);
    await boardReady();
    await changeFields(taskFilters, { status: "TODO" });
    await submitForm(taskFilters);
    await waitFor(() => evaluate(`!document.querySelector('${moveHandle(done)}')`), "filtered-out task");
    await keyboardMove();
    await waitForBoardRequest(3);
    await waitForBody("The destination is hidden by the active filter.");
    await waitFor(() => evaluate("document.activeElement.tagName === 'H1'"), "board heading to receive focus");
    assert.equal(await evaluate(inColumn(todo, "TODO")), false);
    assert.equal(await evaluate("document.querySelector('button:disabled').textContent === 'Apply filters'"), true);
    await settleBoard(3, 200, { task: saved });
    await waitForBody("Move saved. Current status: In Progress.");
    await clickButton("Clear filters");
    await waitFor(() => evaluate(inColumn(todo, "IN_PROGRESS")), "saved card after clearing the filter");
    assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
  });

  await t.test("touch scrolls outside the handle and can move a task into an empty column", async (t) => {
    await setBoardViewport(t, 1100, 540);
    await send("Emulation.setTouchEmulationEnabled", { enabled: true });
    t.after(() => send("Emulation.setTouchEmulationEnabled", { enabled: false }));
    const saved = { ...todo, status: "IN_PROGRESS" };
    const backlog = Array.from({ length: 6 }, (_, index) => ({
      ...todo, id: `00000000-0000-4000-8000-00000000000${index}`, title: `Backlog ${index}`,
    }));
    await installBoardProbe(t, [initialSprints, [200, toRows(todo, ...backlog)], [200, { task: saved }], [200, toRows(saved, ...backlog)]]);
    await boardReady();
    const touch = (type, position) => send("Input.dispatchTouchEvent", { type, touchPoints: position ? [position] : [] });
    const source = await center(moveHandle());
    const destination = await center('[aria-labelledby="column-IN_PROGRESS"] h2');
    let touching = false;
    try {
      await touch("touchStart", source);
      touching = true;
      await touch("touchMove", { x: source.x + 25, y: source.y });
      await waitForBody(`Picked up ${todo.title}.`);
      await touch("touchMove", destination);
      await waitForBody("Destination: In Progress.");
      await touch("touchEnd");
      touching = false;
    } finally {
      if (touching) await touch("touchCancel");
    }
    await waitForBody("Move saved. Current status: In Progress.");
    assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
    await touch("touchStart", { x: 40, y: 460 });
    await touch("touchMove", { x: 40, y: 350 });
    await touch("touchMove", { x: 40, y: 250 });
    await touch("touchEnd");
    await waitFor(() => evaluate("scrollY > 0"), "page scroll outside the drag handle");
  });

  await t.test("a forbidden move rolls back, refreshes visibility, and does not replay", async (t) => {
    await installBoardProbe(t, [initialSprints, [200, toRows(todo)], "deferred", [200, toRows(todo)]]);
    await boardReady();
    await keyboardMove();
    await waitForBoardRequest(2);
    assert.equal(await evaluate(inColumn(todo, "IN_PROGRESS")), true);
    await settleBoard(2, 403, {});
    await waitForBody("You do not have permission to move this task.");
    await waitFor(() => evaluate(inColumn(todo, "TODO")), "rolled back task");
    await waitFor(async () => !await handleLocked(), "definitive rejection to release the task");
    assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
  });

  await t.test("a move rejected with 401 goes through the route guard without replay", async (t) => {
    await installBoardProbe(t, [initialSprints, [200, toRows(todo)], [401, {}]]);
    await boardReady();
    await keyboardMove();
    await waitFor(() => evaluate("location.pathname === '/auth/login'"), "sign-in redirect after the move rejection");
    assert.deepEqual(await boardCalls(), [
      observedGet, { method: "GET", path: taskList }, statusPatch(todo, "IN_PROGRESS"),
    ]);
  });

  await t.test("the PATCH deadline does not release the sprint lock before transport settlement", async (t) => {
    await installBoardProbe(t, [initialSprints, [200, toRows(todo, working)], "deferred", [200, toRows(todo, working)]]);
    await boardReady();
    await evaluate(`(() => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const deadline = window.boardProbe.deadline = new AbortController();
      AbortSignal.timeout = (ms) => {
        AbortSignal.timeout = timeout;
        return deadline.signal;
      };
    })()`);
    await keyboardMove();
    await waitForBoardRequest(2);
    await evaluate("window.boardProbe.deadline.abort(new DOMException('Fixture timeout', 'TimeoutError'))");
    assert.equal(await evaluate("window.boardProbe.pending[2].signal.aborted"), true);
    assert.equal(await handleLocked(working), true);
    assert.equal((await boardCalls()).length, 3);
    await evaluate("window.boardProbe.pending[2].reject()");
    await waitForBody("Move outcome is uncertain. Current status: Todo.");
    assert.equal(await handleLocked(todo), true);
    assert.equal(await handleLocked(working), false);
    assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
  });

  await t.test("a denied move reconciliation stays hidden through failed retries until fresh rows arrive", async (t) => {
    await installBoardProbe(t, [
      initialSprints, [200, toRows(todo, done)], [500, {}], [403, {}], "deferred", "deferred", "deferred", "deferred",
    ]);
    await boardReady();
    await keyboardMove();
    const accessError = "You do not have access to this sprint.";
    const assertHidden = async () => {
      assert.equal(await evaluate(`Boolean(document.querySelector('${moveHandle(todo)}, ${moveHandle(done)}'))`), false,
        "previously cached cards stay hidden");
    };
    await waitForBody(accessError);
    await assertHidden();
    let lastError = accessError;
    for (const [index, status, body] of [[4, 403, {}], [5, 500, {}], [6, 200, {}], [7, 200, toRows(working)]]) {
      await clickButton("Retry");
      await waitForBoardRequest(index);
      await evaluate(afterPaint);
      await assertHidden();
      assert.equal(await evaluate(`document.querySelector('[role=alert]')?.textContent.includes(${JSON.stringify(lastError)})`), true);
      await settleBoard(index, status, body);
      if (index < 7) {
        await waitFor(() => evaluate("Array.from(document.querySelectorAll('button')).some(b => !b.disabled && b.textContent.trim() === 'Retry')"), "Retry to be available after the failed read");
        lastError = status === 403 ? accessError : "Could not load this sprint.";
        await waitForBody(lastError);
        await assertHidden();
      }
    }
    await waitFor(() => evaluate(inColumn(working, "IN_PROGRESS")), "fresh authorized task rows");
    await assertHidden();
    assert.equal(await handleLocked(working), false);
    assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
  });

  for (const [observed, message] of [
    ["IN_PROGRESS", "Current status: In Progress."],
    ["TODO", "Current status: Todo."],
    ["DONE", "Current status: Done."],
    [null, "The task is no longer visible."],
  ]) {
    await t.test(`uncertain PATCH reconciliation preserves the task lock when the read shows ${observed ?? "absence"}`, async (t) => {
      const found = observed ? { ...todo, status: observed } : undefined;
      const rows = found ? toRows(found, working) : toRows(working);
      const failRead = observed === "TODO";
      const peerMoved = { ...working, status: "DONE" };
      await installBoardProbe(t, [
        initialSprints, [200, toRows(todo, working)], "deferred",
        ...(failRead ? [[500, {}]] : []), [200, rows], [200, { task: peerMoved }],
        [200, found ? toRows(found, peerMoved) : toRows(peerMoved)],
      ]);
      await boardReady();
      await keyboardMove();
      await waitForBoardRequest(2);
      if (observed === "IN_PROGRESS") await evaluate("window.boardProbe.pending[2].reject()");
      else if (observed === "DONE") await settleBoard(2, 200, { task: { ...todo, status: "TODO" } });
      else await settleBoard(2, 500, {});
      if (failRead) {
        await waitForBody("Could not load this sprint.");
        assert.equal(await handleLocked(working), true);
        await clickButton("Retry");
      }
      await waitForBody(message);
      assert.equal(await handleLocked(working), false);
      if (observed) {
        assert.equal(await evaluate(inColumn(todo, observed)), true);
        assert.equal(await handleLocked(todo), true);
        await focusHandle(todo);
        await keyPress("Space");
        await keyPress("ArrowRight");
        await keyPress("Space");
      } else assert.equal(await evaluate(`Boolean(document.querySelector('${moveHandle()}'))`), false);
      assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
      await keyboardMove(working);
      await waitForBody("Move saved. Current status: Done.");
      assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS"), statusPatch(working, "DONE")]);
      if (observed) assert.equal(await handleLocked(todo), true);
    });
  }

  for (const returnBefore of [true, false]) {
    await t.test(`the move lock survives navigation when returning ${returnBefore ? "before" : "after"} transport settlement`, async (t) => {
      await installBoardProbe(t, [[200, toRows(todo, done)], "deferred", [200, toRows(todo, done)]], true);
      await boardReady();
      await keyboardMove();
      await waitForBoardRequest(2);
      await evaluate("document.querySelector('nav[aria-label=Main] a[href=\"/\"]').click()");
      await waitFor(() => evaluate("location.pathname === '/'"), "navigation away from pending move");
      assert.equal(await evaluate("window.boardProbe.pending[2].signal.aborted"), true);
      const back = () => evaluate("history.back()");
      if (returnBefore) {
        await back();
        await waitForTaskBoard(boardPath, "document.body.textContent.includes('Saving task move…')", "remounted board with a pending move");
        assert.equal((await boardCalls()).filter(({ path, method }) => path === taskList && method === "GET").length, 1);
        assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
      }
      await settleBoard(2, 200, { task: { ...todo, status: "IN_PROGRESS" } });
      if (!returnBefore) {
        await evaluate(afterPaint);
        assert.equal(await evaluate("location.pathname"), "/");
        assert.equal(await evaluate("document.body.textContent.includes('Move saved.')"), false);
        assert.equal((await boardCalls()).filter(({ path, method }) => path === taskList && method === "GET").length, 1);
        await back();
      }
      await waitForTaskBoard(boardPath, "document.body.textContent.includes('Move outcome is uncertain. Current status: Todo.')", "fresh reconciliation on the current activation");
      assert.equal(await evaluate(inColumn(todo, "TODO")), true);
      assert.equal(await handleLocked(todo), true);
      assert.equal(await handleLocked(done), false);
      assert.equal(await evaluate("document.activeElement.tagName === 'BODY'"), true);
      assert.deepEqual(await moveRequests(), [statusPatch(todo, "IN_PROGRESS")]);
      assert.equal((await boardCalls()).filter(({ path, method }) => path === taskList && method === "GET").length, 2);
    });
  }

  assert.ifError(interceptionError);
});
