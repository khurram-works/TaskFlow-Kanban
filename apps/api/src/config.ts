import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
dotenv.config();

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const jwtAccessSecret = requireEnv("JWT_ACCESS_SECRET");
const jwtRefreshSecret = requireEnv("JWT_REFRESH_SECRET");
if ([jwtAccessSecret, jwtRefreshSecret].some((secret) => Buffer.byteLength(secret) < 32)
  || jwtAccessSecret === jwtRefreshSecret) {
  throw new Error("JWT signing secrets must be distinct and at least 32 bytes each");
}

const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:3000";
const parsedOrigin = URL.parse(webOrigin);
if (!parsedOrigin || !["http:", "https:"].includes(parsedOrigin.protocol) || parsedOrigin.origin !== webOrigin) {
  throw new Error("WEB_ORIGIN must be an exact HTTP or HTTPS origin");
}

export const config = {
  databaseUrl: requireEnv("DATABASE_URL"),
  jwtAccessSecret,
  jwtRefreshSecret,
  webOrigin,
  apiPort: Number(process.env.API_PORT ?? "4000"),
};
