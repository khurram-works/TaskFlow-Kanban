const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const AUTH_PATH = "/api/v1/auth";
const REFRESH_TIMEOUT_MS = 10_000;
const CREDENTIAL_TIMEOUT_MS = 10_000;

type ApiTransport = (path: string, init?: RequestInit) => Promise<Response>;
type Credentials =
  | { mode: "login"; email: string; password: string }
  | { mode: "signup"; email: string; name: string; password: string };
type RefreshResult =
  | { status: "refreshed" | "invalid" }
  | { status: "failed"; error: SessionRefreshError };

export class SessionRefreshError extends Error {
  constructor(readonly status?: number) {
    super("Could not refresh the session. Please try again.");
    this.name = "SessionRefreshError";
  }
}

export class SessionSupersededError extends Error {
  constructor() {
    super("An authentication operation superseded this request.");
    this.name = "SessionSupersededError";
  }
}

export function apiUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE_URL}${normalized}`;
}

export async function apiFetch(
  path: string,
  init?: RequestInit
): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return fetch(apiUrl(path), {
    ...init,
    headers,
    credentials: "include",
  });
}

function waitFor<T>(operation: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return operation;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    operation.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

export function createSessionCoordinator(
  transport: ApiTransport = apiFetch,
  refreshSignal = () => AbortSignal.timeout(REFRESH_TIMEOUT_MS),
) {
  let generation = 0;
  let credentialQueue: Promise<void> | undefined;
  let activeRefresh: Promise<RefreshResult> | undefined;
  let completedRefresh: RefreshResult | undefined;

  async function refresh(): Promise<RefreshResult> {
    try {
      const response = await transport(`${AUTH_PATH}/refresh`, {
        method: "POST",
        cache: "no-store",
        body: "{}",
        signal: refreshSignal(),
      });
      if (response.status === 200) return { status: "refreshed" };
      if (response.status === 401) return { status: "invalid" };
      return { status: "failed", error: new SessionRefreshError(response.status) };
    } catch {
      return { status: "failed", error: new SessionRefreshError() };
    }
  }

  function startRefresh(requestGeneration: number) {
    activeRefresh = refresh().then((result) => {
      if (generation === requestGeneration) completedRefresh = result;
      activeRefresh = undefined;
      return result;
    });
    return activeRefresh;
  }

  function queueAuthRequest(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    if (signal?.aborted) return Promise.reject(signal.reason);

    generation += 1;
    completedRefresh = undefined;
    // Wait for earlier Set-Cookie responses before issuing or clearing cookies.
    const ready = credentialQueue ?? activeRefresh ?? Promise.resolve();
    const submission = ready.then(async () => {
      signal?.throwIfAborted();
      const controller = new AbortController();
      const deadline = setTimeout(() => {
        controller.abort(new DOMException("Authentication request timed out", "TimeoutError"));
      }, CREDENTIAL_TIMEOUT_MS);
      const cancel = () => {
        clearTimeout(deadline);
        controller.abort(signal?.reason);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const response = await transport(`${AUTH_PATH}/${path}`, {
          ...init, cache: "no-store", signal: controller.signal,
        });
        controller.signal.throwIfAborted();
        return response;
      } finally {
        clearTimeout(deadline);
        signal?.removeEventListener("abort", cancel);
      }
    });
    const release = () => {
      if (credentialQueue === settled) credentialQueue = undefined;
    };
    const settled = submission.then(release, release);
    credentialQueue = settled;
    return waitFor(submission, signal);
  }

  function submitCredentials({ mode, ...fields }: Credentials, signal?: AbortSignal) {
    return queueAuthRequest(mode, { method: "POST", body: JSON.stringify(fields) }, signal);
  }

  function signOut() {
    return queueAuthRequest("logout", { method: "DELETE" });
  }

  async function authenticatedApiFetch(
    path: string,
    init?: RequestInit,
    options?: { replayOnUnauthorized?: boolean; onPatchDispatch?: () => void },
  ): Promise<Response> {
    const pathname = new URL(apiUrl(path), "http://localhost").pathname;
    const headers = new Headers(init?.headers);
    if (/^\/api\/v1\/auth(?:\/|$)/i.test(pathname) || headers.has("Authorization")) {
      return transport(path, init);
    }
    if (init?.body != null && typeof init.body !== "string") {
      throw new TypeError("Authenticated requests must use a JSON string body or omit it.");
    }

    const request = { ...init, headers };
    const { signal } = request;
    while (credentialQueue) await waitFor(credentialQueue, signal);
    const requestGeneration = generation;
    const refreshAtDispatch = completedRefresh;
    const assertCurrent = () => {
      signal?.throwIfAborted();
      if (generation !== requestGeneration) throw new SessionSupersededError();
    };

    assertCurrent();
    try {
      if (request.method === "PATCH") options?.onPatchDispatch?.();
      const response = await transport(path, request);
      assertCurrent();
      if (response.status !== 401 || options?.replayOnUnauthorized === false) return response;

      // A peer may already have refreshed while this request was in flight.
      const newerResult = completedRefresh !== refreshAtDispatch ? completedRefresh : undefined;
      const refreshOperation = activeRefresh ?? (newerResult ? Promise.resolve(newerResult) : startRefresh(requestGeneration));
      const outcome = await waitFor(refreshOperation, signal);
      assertCurrent();
      if (outcome.status === "invalid") return response;
      if (outcome.status === "failed") throw outcome.error;

      if (request.method === "PATCH") options?.onPatchDispatch?.();
      return await transport(path, request);
    } finally {
      assertCurrent();
    }
  }

  return { authenticatedApiFetch, submitCredentials, signOut };
}

export const { authenticatedApiFetch, submitCredentials, signOut } = createSessionCoordinator();
