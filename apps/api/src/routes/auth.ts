import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import {
  assertTrustedOrigin,
  clearSessionCookies,
  readAuthCookie,
  readBearerToken,
  refreshCookie,
  safeAuthFailure,
  selectToken,
  setSessionCookies,
  unauthorizedToken,
} from "../lib/authHttp.js";
import { hashRefreshToken, issueSessionTokens, verifyToken, type SessionTokens } from "../lib/authTokens.js";
import { hashPassword, passwordSchema, verifyPassword } from "../lib/password.js";
import { prisma } from "../lib/prisma.js";
import { ApiError } from "../middleware/errorHandler.js";

const router = Router();
const publicUser = { id: true, email: true, name: true, role: true } as const;
const email = z.string().trim().email().transform((value) => value.toLowerCase());
const signupBody = z.object({ email, name: z.string().trim().min(1), password: passwordSchema }).strict();
const loginBody = z.object({ email, password: passwordSchema }).strict();
const refreshBody = z.object({ refresh_token: z.string().optional() }).strict();

function authRoute(
  handler: (req: Request, res: Response, bearer: string | undefined) => Promise<void>,
): RequestHandler {
  return async (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const bearer = readBearerToken(req);
      assertTrustedOrigin(req);
      await handler(req, res, bearer);
    } catch (error) {
      next(safeAuthFailure(error));
    }
  };
}

function parseBody<Schema extends z.ZodTypeAny>(schema: Schema, body: unknown): z.output<Schema> {
  const result = schema.safeParse(body);
  if (!result.success) throw new ApiError(400, "Bad Request", "Invalid authentication request body");
  return result.data;
}

function requireJson(req: Request): void {
  if (!req.is("application/json")) {
    throw new ApiError(400, "Bad Request", "Expected an application/json request body");
  }
}

function createSession(userId: string) {
  const id = randomUUID();
  const tokens = issueSessionTokens(userId, id, new Date());
  return {
    tokens,
    record: {
      id,
      userId,
      tokenHash: hashRefreshToken(tokens.refreshToken),
      expiresAt: new Date(tokens.refreshExpiresAt * 1000),
    },
  };
}

function sendSession(
  req: Request,
  res: Response,
  status: number,
  tokens: SessionTokens,
  user?: { id: string; email: string; name: string; role: string },
): void {
  setSessionCookies(req, res, tokens);
  res.status(status).json({ token: tokens.accessToken, user });
}

router.post("/signup", authRoute(async (req, res) => {
  requireJson(req);
  const input = parseBody(signupBody, req.body);
  const hashedPassword = await hashPassword(input.password);

  const session = await prisma.$transaction(async (tx) => {
    let user;
    try {
      user = await tx.user.create({
        data: { email: input.email, name: input.name, hashedPassword, role: "MEMBER" },
        select: publicUser,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ApiError(409, "Conflict", "Email is already registered");
      }
      throw error;
    }
    const { record, tokens } = createSession(user.id);
    await tx.refreshToken.create({ data: record });
    return { user, tokens };
  });
  sendSession(req, res, 201, session.tokens, session.user);
}));

router.post("/login", authRoute(async (req, res) => {
  requireJson(req);
  const input = parseBody(loginBody, req.body);
  const account = await prisma.user.findUnique({
    where: { email: input.email },
    select: { ...publicUser, hashedPassword: true },
  });
  const passwordMatches = await verifyPassword(input.password, account?.hashedPassword);
  if (!account || !passwordMatches) {
    throw new ApiError(401, "Unauthorized", "Invalid email or password");
  }

  const { id, email, name, role } = account;
  const { record, tokens } = createSession(id);
  await prisma.refreshToken.create({ data: record });
  sendSession(req, res, 200, tokens, { id, email, name, role });
}));

router.post("/refresh", authRoute(async (req, res) => {
  const contentType = req.get("content-type");
  if (contentType && !/^application\/json(?:\s*;|$)/i.test(contentType)) {
    throw new ApiError(400, "Bad Request", "Expected an application/json request body");
  }
  const input = parseBody(refreshBody, req.body ?? {});
  const token = selectToken(input.refresh_token, readAuthCookie(req, refreshCookie));
  const now = new Date();
  const claims = verifyToken(token, "refresh", now);
  if (!token || !claims) throw unauthorizedToken();

  const tokens = issueSessionTokens(claims.sub, claims.sid, now, claims.exp);
  const result = await prisma.refreshToken.updateMany({
    where: {
      id: claims.sid,
      userId: claims.sub,
      tokenHash: hashRefreshToken(token),
      revokedAt: null,
      expiresAt: { gt: now },
    },
    data: { tokenHash: hashRefreshToken(tokens.refreshToken) },
  });
  if (result.count !== 1) throw unauthorizedToken();

  sendSession(req, res, 200, tokens);
}));

router.delete("/logout", authRoute(async (req, res, bearer) => {
  const cookie = readAuthCookie(req, refreshCookie);
  const now = new Date();
  const cookieClaims = verifyToken(cookie, "refresh", now);
  const bearerClaims = verifyToken(bearer, "access", now);
  if (cookie !== undefined && bearer !== undefined &&
    (!cookieClaims || !bearerClaims ||
      cookieClaims.sid !== bearerClaims.sid || cookieClaims.sub !== bearerClaims.sub)) {
    throw unauthorizedToken();
  }

  const claims = cookieClaims ?? bearerClaims;
  if (claims) {
    // A previously rotated refresh token can identify the stable session on logout.
    await prisma.refreshToken.updateMany({
      where: { id: claims.sid, userId: claims.sub, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  clearSessionCookies(req, res);
  res.status(200).json({ message: "Logged out" });
}));

export default router;
