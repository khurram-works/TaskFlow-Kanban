import { createHash, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "../config.js";

export const accessLifetime = 15 * 60;
export const refreshLifetime = 7 * 24 * 60 * 60;

const issuer = "taskflow-api";
const tokenSettings = {
  access: { secret: config.jwtAccessSecret, lifetime: accessLifetime },
  refresh: { secret: config.jwtRefreshSecret, lifetime: refreshLifetime },
};
type TokenUse = keyof typeof tokenSettings;

const claimsSchema = z.object({
  sub: z.string().uuid(),
  sid: z.string().uuid(),
  jti: z.string().uuid(),
  token_use: z.enum(["access", "refresh"]),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
});

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
}

function signToken(
  use: TokenUse,
  userId: string,
  sessionId: string,
  issuedAt: number,
  expiresAt: number,
): string {
  return jwt.sign({ sid: sessionId, token_use: use, iat: issuedAt, exp: expiresAt }, tokenSettings[use].secret, {
    algorithm: "HS256",
    issuer,
    audience: issuer + ":" + use,
    subject: userId,
    jwtid: randomUUID(),
  });
}

export function issueSessionTokens(
  userId: string,
  sessionId: string,
  now: Date,
  refreshExpiresAt = Math.floor(now.getTime() / 1000) + refreshLifetime,
): SessionTokens {
  const issuedAt = Math.floor(now.getTime() / 1000);
  const accessExpiresAt = issuedAt + accessLifetime;
  return {
    accessToken: signToken("access", userId, sessionId, issuedAt, accessExpiresAt),
    refreshToken: signToken("refresh", userId, sessionId, issuedAt, refreshExpiresAt),
    accessExpiresAt,
    refreshExpiresAt,
  };
}

export function verifyToken(token: string | undefined, use: TokenUse, now: Date) {
  if (!token) return null;

  const clockTimestamp = Math.floor(now.getTime() / 1000);
  const { secret, lifetime } = tokenSettings[use];
  try {
    const payload = jwt.verify(token, secret, {
      algorithms: ["HS256"],
      issuer,
      audience: issuer + ":" + use,
      clockTimestamp,
    });
    const claims = claimsSchema.safeParse(payload);
    if (!claims.success) return null;

    const { iat, exp, token_use } = claims.data;
    if (token_use !== use || iat > clockTimestamp || exp <= iat || exp - iat > lifetime) {
      return null;
    }

    return claims.data;
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) return null;
    throw error;
  }
}

export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
