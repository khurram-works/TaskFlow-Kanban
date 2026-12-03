import type { NextFunction, Request, Response } from "express";

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function notImplemented(_req: Request, res: Response) {
  res.status(501).json({ error: "Not Implemented", message: "Endpoint stub — not yet implemented" });
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
) {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: err.code, message: err.message });
    return;
  }

  if (
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    err.status === 400 &&
    "type" in err &&
    err.type === "entity.parse.failed"
  ) {
    res.status(400).json({ error: "Bad Request", message: "Malformed JSON body" });
    return;
  }

  // Express sets both status fields when route-parameter decoding fails.
  if (
    err instanceof URIError &&
    "status" in err && err.status === 400 &&
    "statusCode" in err && err.statusCode === 400
  ) {
    res.status(400).json({ error: "Bad Request", message: "Malformed route parameter" });
    return;
  }

  console.error(err);
  res.status(500).json({
    error: "Internal Server Error",
    message: "Unexpected failures",
  });
}
