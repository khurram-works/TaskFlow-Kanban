import type { CookieOptions, Request, Response } from "express";
import { config } from "../config.js";
import { ApiError } from "../middleware/errorHandler.js";
import type { SessionTokens } from "./authTokens.js";

export const accessCookie = "access_token";
export const refreshCookie = "refresh_token";
const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "::ffff:127.0.0.1"]);

export function unauthorizedToken(): ApiError {
  return new ApiError(401, "Unauthorized", "Missing or expired token");
}

export function readBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (header === undefined) return undefined;

  const match = /^Bearer +([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(header);
  if (!match || (req.headersDistinct.authorization?.length ?? 0) > 1) {
    throw unauthorizedToken();
  }
  return match[1];
}

export function readAuthCookie(req: Request, name: string): string | undefined {
  if (!Object.hasOwn(req.cookies ?? {}, name)) return undefined;
  const value: unknown = req.cookies[name];
  return typeof value === "string" ? value : "";
}

export function selectToken(explicit?: string, cookie?: string): string | undefined {
  if (explicit !== undefined && cookie !== undefined && explicit !== cookie) {
    throw unauthorizedToken();
  }
  return explicit ?? cookie;
}

export function assertTrustedOrigin(req: Request): void {
  if (safeMethods.has(req.method)) return;

  const includesAuthCookie =
    readAuthCookie(req, accessCookie) !== undefined || readAuthCookie(req, refreshCookie) !== undefined;
  const origin = req.headers.origin;
  if ((includesAuthCookie || origin !== undefined) && origin !== config.webOrigin) {
    throw new ApiError(403, "Forbidden", "Request origin is not allowed");
  }
}

function cookieOptions(req: Request, path: string): CookieOptions {
  const developmentMode = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
  const webOrigin = new URL(config.webOrigin);
  const loopbackHttp = webOrigin.protocol === "http:" && loopbackHosts.has(webOrigin.hostname)
    && req.protocol === "http" && loopbackHosts.has(req.hostname)
    && loopbackHosts.has(req.socket.localAddress ?? "")
    && loopbackHosts.has(req.socket.remoteAddress ?? "");
  return { path, httpOnly: true, sameSite: "lax", secure: !(developmentMode && loopbackHttp) };
}

export function setSessionCookies(req: Request, res: Response, tokens: SessionTokens): void {
  res.cookie(accessCookie, tokens.accessToken, {
    ...cookieOptions(req, "/api/v1"),
    maxAge: Math.max(0, tokens.accessExpiresAt * 1000 - Date.now()),
  });
  res.cookie(refreshCookie, tokens.refreshToken, {
    ...cookieOptions(req, "/api/v1/auth"),
    maxAge: Math.max(0, tokens.refreshExpiresAt * 1000 - Date.now()),
  });
}

export function clearSessionCookies(req: Request, res: Response): void {
  res.clearCookie(accessCookie, cookieOptions(req, "/api/v1"));
  res.clearCookie(refreshCookie, cookieOptions(req, "/api/v1/auth"));
}

export function safeAuthFailure(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  console.error("Authentication operation failed.");
  return new ApiError(500, "Internal Server Error", "Unexpected failures");
}
