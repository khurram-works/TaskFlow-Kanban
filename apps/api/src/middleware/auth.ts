import type { NextFunction, Request, Response } from "express";

export type AuthUser = {
  id: string;
  email: string;
  role: string;
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/**
 * Auth stub: accepts a Bearer token or access_token cookie.
 * Real JWT verification will replace the placeholder flag check later.
 */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const bearer =
    typeof header === "string" && header.startsWith("Bearer ")
      ? header.slice("Bearer ".length).trim()
      : undefined;
  const cookieToken =
    typeof req.cookies?.access_token === "string"
      ? req.cookies.access_token
      : undefined;
  const token = bearer || cookieToken;

  if (!token) {
    res.status(401).json({ error: "Unauthorized", message: "Missing or expired token" });
    return;
  }

  // Placeholder: treat any non-empty token as unauthenticated until JWT verify lands.
  const AUTH_STUB_ACCEPT = false;
  if (!AUTH_STUB_ACCEPT) {
    res.status(401).json({ error: "Unauthorized", message: "Missing or expired token" });
    return;
  }

  req.user = { id: "stub", email: "stub@example.com", role: "MEMBER" };
  next();
}
