import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const settings = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const saltBytes = 16;
const keyBytes = 32;
const storedHash = /^scrypt-v1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/;

export const passwordSchema = z.string().refine((value) => {
  if (value.length > 256 || /[\uD800-\uDFFF]/u.test(value)) return false;
  const length = Array.from(value).length;
  return length >= 15 && length <= 128;
});

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyBytes, settings, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(saltBytes);
  const key = await deriveKey(password, salt);
  return ["scrypt-v1", salt.toString("base64url"), key.toString("base64url")].join("$");
}

export async function verifyPassword(password: string, hash?: string): Promise<boolean> {
  const match = storedHash.exec(hash ?? "");
  const salt = match ? Buffer.from(match[1], "base64url") : Buffer.alloc(saltBytes);
  const expected = match ? Buffer.from(match[2], "base64url") : Buffer.alloc(keyBytes);
  const key = await deriveKey(password, salt);
  const matches = timingSafeEqual(key, expected);
  return match !== null && matches;
}
