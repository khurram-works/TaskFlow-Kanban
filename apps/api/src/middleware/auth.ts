import type { NextFunction, Request, Response } from "express";
import {
  accessCookie,
  assertTrustedOrigin,
  readAuthCookie,
  readBearerToken,
  safeAuthFailure,
  selectToken,
  unauthorizedToken,
} from "../lib/authHttp.js";
import { verifyToken } from "../lib/authTokens.js";
import { prisma } from "../lib/prisma.js";

export type AuthUser = {
  id: string;
  email: string;
  role: "ADMIN" | "MANAGER" | "MEMBER";
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const bearer = readBearerToken(req);
    assertTrustedOrigin(req);
    const token = selectToken(bearer, readAuthCookie(req, accessCookie));
    const now = new Date();
    const claims = verifyToken(token, "access", now);
    if (!claims) throw unauthorizedToken();

    const session = await prisma.refreshToken.findFirst({
      where: { id: claims.sid, userId: claims.sub, revokedAt: null, expiresAt: { gt: now } },
      select: { user: { select: { id: true, email: true, role: true } } },
    });
    if (!session) throw unauthorizedToken();

    const { id, email, role } = session.user;
    if (role !== "ADMIN" && role !== "MANAGER" && role !== "MEMBER") throw unauthorizedToken();
    req.user = { id, email, role };
    next();
  } catch (error) {
    next(safeAuthFailure(error));
  }
}
