import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { test, type TestContext } from "node:test";
import cookieParser from "cookie-parser";
import express, { type Express } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";

const origin = "http://127.0.0.1:3000";
const rocket = "\u{1F680}";
const password = " " + rocket.repeat(14) + "e\u0301 ";
type RequestHeaders = Record<string, string>;
type Session = { access: string; refresh: string };
type Claims = JwtPayload & { sub: string; sid: string; jti: string; iat: number; exp: number };

async function listen(t: TestContext, app: Express) {
  const server = createServer(app);
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return "http://127.0.0.1:" + address.port;
}

function secretFor(use: "access" | "refresh"): string {
  const secret = use === "access" ? process.env.JWT_ACCESS_SECRET : process.env.JWT_REFRESH_SECRET;
  assert.ok(secret);
  return secret;
}

function claimsFor(token: string, use: "access" | "refresh"): Claims {
  const claims = jwt.verify(token, secretFor(use), {
    algorithms: ["HS256"],
    issuer: "taskflow-api",
    audience: "taskflow-api:" + use,
  }) as Claims;
  assert.equal(claims.token_use, use);
  return claims;
}

function expiredToken(token: string, use: "access" | "refresh"): string {
  const claims = claimsFor(token, use);
  const expires = Math.floor(Date.now() / 1000) - 1;
  return jwt.sign({ ...claims, iat: expires - 60, exp: expires, jti: randomUUID() }, secretFor(use), {
    algorithm: "HS256",
  });
}

function alteredToken(token: string): string {
  const [header, payload, signature] = token.split(".");
  return [header, payload, (signature[0] === "A" ? "B" : "A") + signature.slice(1)].join(".");
}

function bearer(token: string): RequestHeaders {
  return { Authorization: "Bearer " + token };
}

function accessCookie(token: string): RequestHeaders {
  return { Cookie: "access_token=" + token };
}

function refreshCookie(token: string): RequestHeaders {
  return { Cookie: "refresh_token=" + token, Origin: origin };
}

function sessionCookies(response: Response, secure: boolean) {
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  return ["access_token", "refresh_token"].map((name, index) => {
    const cookie = cookies.find((line) => line.startsWith(name + "="));
    assert.ok(cookie, "Expected " + name + " cookie");
    const parts = cookie.split("; ");
    assert.ok(parts.includes("HttpOnly"));
    assert.ok(parts.includes("SameSite=Lax"));
    assert.ok(parts.includes(index === 0 ? "Path=/api/v1" : "Path=/api/v1/auth"));
    assert.equal(parts.includes("Secure"), secure);
    assert.ok(parts.every((part) => !part.startsWith("Domain=")));
    return parts;
  });
}

async function readSession(response: Response, status: number, secure = false) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json() as { token: string; user?: { id: string; email: string; name: string; role: string } };
  const [access, refresh] = sessionCookies(response, secure);
  const tokens = {
    access: access[0].slice("access_token=".length),
    refresh: refresh[0].slice("refresh_token=".length),
  };
  assert.ok(tokens.access && tokens.refresh && body.token === tokens.access, "Expected access token in JSON");
  assert.deepEqual(Object.keys(body).sort(), status === 201 || body.user ? ["token", "user"] : ["token"]);
  for (const [parts, limit] of [[access, 900], [refresh, 604800]] as const) {
    const age = parts.find((part) => part.startsWith("Max-Age="));
    const seconds = Number(age?.slice("Max-Age=".length));
    assert.ok(seconds > 0 && seconds <= limit, "Expected a bounded cookie lifetime");
  }
  return { ...tokens, user: body.user };
}

async function expectLogout(response: Response, secure = false) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { message: "Logged out" });
  const cookies = sessionCookies(response, secure);
  assert.deepEqual(cookies.map((parts) => parts[0]), ["access_token=", "refresh_token="]);
  assert.ok(cookies.every((parts) => parts.some((part) => part.startsWith("Expires=") &&
    Date.parse(part.slice("Expires=".length)) < Date.now())));
}

function expectNoCookies(response: Response, status: number) {
  assert.equal(response.status, status);
  assert.equal(response.headers.getSetCookie().length, 0);
}

test("Express JWT auth with a dedicated PostgreSQL database", async (t) => {
  const connection = process.env.TASKFLOW_VERIFY_DATABASE_URL;
  const target = URL.parse(connection ?? "");
  assert.ok(target && ["postgresql:", "postgres:"].includes(target.protocol) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) &&
    /^\/taskflow_migration_verify_\d+$/.test(target.pathname), "A dedicated local verification database URL is required");
  assert.ok(process.env.JWT_ACCESS_SECRET && process.env.JWT_REFRESH_SECRET, "Test signing secrets are required");
  Object.assign(process.env, { DATABASE_URL: connection, NODE_ENV: "test", WEB_ORIGIN: origin });

  const { prisma } = await import("../src/lib/prisma.js");
  const fixtureEmails = ["owner", "minimum", "maximum", "duplicate"].map(
    (label) => "auth-test-" + randomUUID() + "-" + label + "@example.invalid",
  );
  const [ownerEmail, minimumEmail, maximumEmail, duplicateEmail] = fixtureEmails;
  const fixtureWhere = { email: { in: fixtureEmails } };
  let safeToClean = false;
  t.after(async () => {
    try {
      if (safeToClean) {
        const accounts = await prisma.user.findMany({ where: fixtureWhere, select: { id: true } });
        const ids = accounts.map(({ id }) => id);
        const removed = await prisma.user.deleteMany({ where: fixtureWhere });
        assert.equal(removed.count, accounts.length);
        assert.equal(await prisma.user.count({ where: fixtureWhere }), 0);
        assert.equal(await prisma.refreshToken.count({ where: { userId: { in: ids } } }), 0);
      }
    } finally {
      await prisma.$disconnect();
    }
  });
  const [identity] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  assert.equal(identity?.name, target.pathname.slice(1));
  const applied = await prisma.$queryRaw<{ migration_name: string }[]>`
    SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
  `;
  assert.deepEqual(applied, [{ migration_name: "20261201174638_init" }]);
  assert.equal(await prisma.user.count({ where: fixtureWhere }), 0);
  safeToClean = true;

  const { createApp } = await import("../src/app.js");
  const { requireAuth } = await import("../src/middleware/auth.js");
  const { errorHandler } = await import("../src/middleware/errorHandler.js");
  const api = (await listen(t, createApp())) + "/api/v1";
  const identityApp = express();
  identityApp.use(cookieParser());
  identityApp.get("/identity", requireAuth, (req, res) => { res.json(req.user); });
  identityApp.use(errorHandler);
  const identityUrl = (await listen(t, identityApp)) + "/identity";

  function request(path: string, method = "GET", headers: RequestHeaders = {}, body?: Record<string, unknown>) {
    return fetch(api + path, {
      method,
      headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  function signup(email: string, value: string, headers?: RequestHeaders) {
    return request("/auth/signup", "POST", headers, { email, name: "  Test User  ", password: value });
  }
  function login(value = password, headers?: RequestHeaders) {
    return request("/auth/login", "POST", headers, { email: ownerEmail.toUpperCase(), password: value });
  }
  function refresh(token: string) {
    return request("/auth/refresh", "POST", refreshCookie(token));
  }
  function logout(headers?: RequestHeaders) {
    return request("/auth/logout", "DELETE", headers);
  }
  function rowFor(session: Session) {
    return prisma.refreshToken.findUniqueOrThrow({ where: { id: claimsFor(session.refresh, "refresh").sid } });
  }
  async function expectRevoked(session: Session) {
    assert.equal((await request("/sprints", "GET", bearer(session.access))).status, 401);
    assert.equal((await request("/sprints", "GET", accessCookie(session.access))).status, 401);
    assert.equal((await refresh(session.refresh)).status, 401);
    assert.ok((await rowFor(session)).revokedAt);
  }

  const owner = await readSession(await signup(" " + ownerEmail.toUpperCase() + " ", password), 201);
  assert.ok(owner.user);
  const userId = owner.user.id;

  await t.test("HTTP signup and login hash passwords and preserve Unicode text", async () => {
    assert.deepEqual(owner.user, { id: userId, email: ownerEmail, name: "Test User", role: "MEMBER" });
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.ok(/^scrypt-v1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/.test(stored.hashedPassword));
    assert.ok(stored.hashedPassword !== password);
    assert.deepEqual((await readSession(await login(), 200)).user, owner.user);
    assert.equal((await signup(minimumEmail, rocket.repeat(14))).status, 400);
    await readSession(await signup(minimumEmail, rocket.repeat(15)), 201);
    assert.equal((await signup(maximumEmail, rocket.repeat(129))).status, 400);
    assert.equal((await signup(maximumEmail, rocket.repeat(15) + "\uD800")).status, 400);
    await readSession(await signup(maximumEmail, rocket.repeat(128)), 201);
    const unknownLogin = () => request("/auth/login", "POST", {}, { email: randomUUID() + "@example.invalid", password });
    for (const attempt of [() => login(password.trim()), () => login(password.normalize("NFC")), unknownLogin]) {
      const response = await attempt();
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { error: "Unauthorized", message: "Invalid email or password" });
    }
  });

  await t.test("duplicate signup is a conflict, including concurrent requests", async () => {
    const invalid = await request("/auth/signup", "POST", {}, { email: duplicateEmail, name: "Test User", password, role: "ADMIN" });
    assert.equal(invalid.status, 400);
    assert.equal((await signup(ownerEmail.toUpperCase(), password)).status, 409);
    const responses = await Promise.all([signup(duplicateEmail, password), signup(duplicateEmail, password)]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
    const account = await prisma.user.findUniqueOrThrow({
      where: { email: duplicateEmail },
      select: { role: true, _count: { select: { refreshTokens: true } } },
    });
    assert.deepEqual(account, { role: "MEMBER", _count: { refreshTokens: 1 } });
  });

  await t.test("guard validates token type, expiry, explicit headers, and live roles", async () => {
    const access = claimsFor(owner.access, "access");
    const session = claimsFor(owner.refresh, "refresh");
    assert.equal(access.sub, userId);
    assert.equal(access.sid, session.sid);
    assert.equal(access.exp - access.iat, 900);
    assert.equal(session.exp - session.iat, 604800);
    assert.ok(access.jti !== session.jti);
    const row = await rowFor(owner);
    assert.ok(row.tokenHash === createHash("sha256").update(owner.refresh).digest("hex"));
    assert.equal(row.expiresAt.getTime(), session.exp * 1000);
    const sprints = await request("/sprints", "GET", bearer(owner.access));
    assert.equal(sprints.status, 200);
    assert.deepEqual(await sprints.json(), []);
    const missingTask = await request("/tasks/" + randomUUID(), "GET", accessCookie(owner.access));
    assert.equal(missingTask.status, 404);
    assert.deepEqual(await missingTask.json(), { error: "Not Found", message: "Task not found" });
    for (const role of ["MEMBER", "MANAGER", "ADMIN", "MEMBER"]) {
      await prisma.user.update({ where: { id: userId }, data: { role } });
      const response = await fetch(identityUrl, { headers: bearer(owner.access) });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { id: userId, email: ownerEmail, role });
    }
    assert.equal((await request("/sprints")).status, 401);
    for (const token of [expiredToken(owner.access, "access"), owner.refresh, alteredToken(owner.access)]) {
      assert.equal((await request("/sprints", "GET", bearer(token))).status, 401);
      assert.equal((await request("/sprints", "GET", accessCookie(token))).status, 401);
    }
    for (const Authorization of ["", "Basic unusable", "Bearer", "Bearer malformed", "Bearer " + alteredToken(owner.access)]) {
      assert.equal((await request("/sprints", "GET", { ...accessCookie(owner.access), Authorization })).status, 401);
    }
    const other = await readSession(await login(), 200);
    assert.equal((await request("/sprints", "GET", { ...bearer(other.access), ...accessCookie(owner.access) })).status, 401);
    assert.equal((await request("/sprints", "GET", { ...bearer(owner.access), ...accessCookie(owner.access) })).status, 200);
    await prisma.refreshToken.update({
      where: { id: claimsFor(other.refresh, "refresh").sid },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    assert.equal((await request("/sprints", "GET", bearer(other.access))).status, 401);
    expectNoCookies(await refresh(other.refresh), 401);
  });

  await t.test("unsafe requests enforce the exact Origin and cookie rules", async () => {
    const cookie = accessCookie(owner.access);
    const explicit = bearer(owner.access);
    const untrustedOrigins = ["http://127.0.0.1:3001", "null"];
    async function expectSprintValidation(headers: RequestHeaders) {
      const response = await request("/sprints", "POST", headers);
      expectNoCookies(response, 400);
      assert.deepEqual(await response.json(), { error: "Bad Request", message: "Invalid sprint request body" });
    }
    for (const headers of [cookie, { ...cookie, ...explicit }]) {
      expectNoCookies(await request("/sprints", "POST", headers), 403);
      for (const Origin of untrustedOrigins) {
        expectNoCookies(await request("/sprints", "POST", { ...headers, Origin }), 403);
      }
      await expectSprintValidation({ ...headers, Origin: origin });
    }
    await expectSprintValidation(explicit);
    await expectSprintValidation({ ...explicit, Origin: origin });
    assert.equal((await request("/sprints", "GET", cookie)).status, 200);
    for (const Origin of untrustedOrigins) {
      expectNoCookies(await request("/sprints", "POST", { ...explicit, Origin }), 403);
      expectNoCookies(await signup(minimumEmail, password, { Origin }), 403);
      expectNoCookies(await login(password, { Origin }), 403);
      expectNoCookies(await request("/auth/refresh", "POST", { Origin }, { refresh_token: owner.refresh }), 403);
      expectNoCookies(await logout({ ...explicit, Origin }), 403);
    }
    const form = await fetch(api + "/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "email=irrelevant%40example.invalid&password=irrelevant",
    });
    expectNoCookies(form, 400);
    await readSession(await login(password, { Origin: origin }), 200);
    const refreshWithoutOrigin = { Cookie: "refresh_token=" + owner.refresh };
    expectNoCookies(await request("/auth/refresh", "POST", refreshWithoutOrigin), 403);
    expectNoCookies(await logout(refreshWithoutOrigin), 403);
    expectNoCookies(await logout({ ...cookie, ...explicit }), 403);
    expectNoCookies(await logout({ ...refreshCookie(owner.refresh), Origin: "null" }), 403);
    const unchanged = await rowFor(owner);
    assert.equal(unchanged.revokedAt, null);
    assert.ok(unchanged.tokenHash === createHash("sha256").update(owner.refresh).digest("hex"));
  });

  await t.test("Secure is disabled only on development or test loopback HTTP", async () => {
    const body = JSON.stringify({ email: ownerEmail, password });
    const remoteHost = await new Promise<{ status?: number; cookies?: string[] }>((resolve, reject) => {
      const req = httpRequest(api + "/auth/login", {
        method: "POST",
        headers: {
          Host: "api.example.invalid",
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
      }, (res) => {
        res.once("error", reject);
        res.once("end", () => resolve({ status: res.statusCode, cookies: res.headers["set-cookie"] }));
        res.resume();
      });
      req.once("error", reject);
      req.end(body);
    });
    assert.equal(remoteHost.status, 200);
    assert.equal(remoteHost.cookies?.length, 2);
    assert.ok(remoteHost.cookies?.every((cookie) => cookie.split("; ").includes("Secure")));
    const savedMode = process.env.NODE_ENV;
    try {
      for (const mode of ["production", "staging"]) {
        process.env.NODE_ENV = mode;
        const current = await readSession(await login(), 200, true);
        await expectLogout(await logout(bearer(current.access)), true);
      }
      process.env.NODE_ENV = "development";
      await readSession(await login(), 200);
    } finally {
      process.env.NODE_ENV = savedMode;
    }
  });

  await t.test("refresh rotates both transports and preserves the seven-day deadline", async () => {
    for (const token of [owner.access, expiredToken(owner.refresh, "refresh"), alteredToken(owner.refresh)]) {
      expectNoCookies(await request("/auth/refresh", "POST", {}, { refresh_token: token }), 401);
    }
    expectNoCookies(await request("/auth/refresh", "POST", refreshCookie(owner.refresh), { refresh_token: "" }), 401);
    expectNoCookies(await request("/auth/refresh", "POST", refreshCookie(owner.refresh), { refresh_token: 42 }), 400);
    expectNoCookies(await request("/auth/refresh", "POST", {
      ...refreshCookie(owner.refresh), Authorization: "Basic unusable",
    }), 401);

    const starting = claimsFor(owner.refresh, "refresh");
    const byCookie = await readSession(await request("/auth/refresh", "POST", {
      ...refreshCookie(owner.refresh), "Content-Type": "application/json",
    }), 200);
    const byBody = await readSession(await request("/auth/refresh", "POST", {}, { refresh_token: byCookie.refresh }), 200);
    const byBoth = await readSession(await request("/auth/refresh", "POST",
      refreshCookie(byBody.refresh), { refresh_token: byBody.refresh }), 200);
    const current = claimsFor(byBoth.refresh, "refresh");
    assert.equal(current.sid, starting.sid);
    assert.equal(current.exp, starting.exp);
    assert.ok(current.jti !== starting.jti);
    const row = await rowFor(byBoth);
    assert.equal(row.expiresAt.getTime(), starting.exp * 1000);
    assert.ok(row.tokenHash === createHash("sha256").update(byBoth.refresh).digest("hex"));
    expectNoCookies(await refresh(owner.refresh), 401);
    assert.equal((await request("/sprints", "GET", bearer(byBoth.access))).status, 200);
  });

  await t.test("logout covers the credential matrix and revokes only the identified session", async () => {
    const first = await readSession(await login(), 200);
    const second = await readSession(await login(), 200);
    expectNoCookies(await logout({ ...refreshCookie(first.refresh), ...bearer(second.access) }), 401);
    expectNoCookies(await logout({ ...refreshCookie(first.refresh), ...bearer(expiredToken(first.access, "access")) }), 401);
    expectNoCookies(await logout({ ...refreshCookie(alteredToken(first.refresh)), ...bearer(first.access) }), 401);
    for (const Authorization of ["", "Basic unusable", "Bearer", "Bearer malformed"]) {
      expectNoCookies(await logout({ ...refreshCookie(first.refresh), Authorization }), 401);
      expectNoCookies(await logout({ Authorization }), 401);
    }
    await expectLogout(await logout(bearer(expiredToken(first.access, "access"))));
    await expectLogout(await logout(bearer(alteredToken(first.access))));
    await expectLogout(await logout(refreshCookie(expiredToken(first.refresh, "refresh"))));
    await expectLogout(await logout(refreshCookie(alteredToken(first.refresh))));
    await expectLogout(await logout());
    assert.equal((await request("/sprints", "GET", bearer(first.access))).status, 200);
    assert.equal((await request("/sprints", "GET", bearer(second.access))).status, 200);

    await expectLogout(await logout({ ...refreshCookie(first.refresh), ...bearer(first.access) }));
    await expectRevoked(first);
    await expectLogout(await logout(refreshCookie(first.refresh)));
    assert.equal((await request("/sprints", "GET", bearer(second.access))).status, 200);
    await expectLogout(await logout(bearer(second.access)));
    await expectRevoked(second);
  });

  await t.test("two concurrent refreshes have exactly one winner", async () => {
    const current = await readSession(await login(), 200);
    const responses = await Promise.all([refresh(current.refresh), refresh(current.refresh)]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 401]);
    const winner = await readSession(responses.find(({ status }) => status === 200)!, 200);
    expectNoCookies(responses.find(({ status }) => status === 401)!, 401);
    assert.equal((await request("/sprints", "GET", bearer(winner.access))).status, 200);
    assert.equal(claimsFor(winner.refresh, "refresh").exp, claimsFor(current.refresh, "refresh").exp);
  });

  await t.test("logout revokes after rotation, before rotation, and during overlap", async () => {
    const refreshFirst = await readSession(await login(), 200);
    const rotated = await readSession(await refresh(refreshFirst.refresh), 200);
    await expectLogout(await logout(refreshCookie(refreshFirst.refresh)));
    await expectRevoked(rotated);

    const logoutFirst = await readSession(await login(), 200);
    await expectLogout(await logout(refreshCookie(logoutFirst.refresh)));
    await expectRevoked(logoutFirst);

    const overlapping = await readSession(await login(), 200);
    const [refreshResponse, logoutResponse] = await Promise.all([
      refresh(overlapping.refresh),
      logout(refreshCookie(overlapping.refresh)),
    ]);
    await expectLogout(logoutResponse);
    if (refreshResponse.status === 200) {
      await expectRevoked(await readSession(refreshResponse, 200));
    } else {
      expectNoCookies(refreshResponse, 401);
    }
    await expectRevoked(overlapping);
  });
});
