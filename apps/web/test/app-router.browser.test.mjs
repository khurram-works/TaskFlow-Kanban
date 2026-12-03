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
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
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

test("production App Router authentication regressions", { timeout: 60_000 }, async (t) => {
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
  assert.ifError(interceptionError);
});
