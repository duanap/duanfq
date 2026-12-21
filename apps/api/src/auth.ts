import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const LENGTH = 64;
const DUMMY_SALT = Buffer.alloc(16);
const DUMMY_KEY = Buffer.alloc(LENGTH);
export const sessionToken = () => randomBytes(32).toString("base64url");
export const tokenDigest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export const usernameValid = (input: string) =>
  /^[a-z0-9][a-z0-9_.-]{2,31}$/.test(input);
export const passwordValid = (input: string) =>
  input.length >= 14 && Buffer.byteLength(input, "utf8") <= 256;

export async function hashPassword(password: string) {
  if (!passwordValid(password))
    throw new Error("口令至少 14 个字符，不超过 256 字节");
  const salt = randomBytes(16);
  const hash = (await derive(password, salt, LENGTH)) as Buffer;
  return `scrypt-v1:${salt.toString("hex")}:${hash.toString("hex")}`;
}
export async function verifyPassword(
  password: string,
  stored: string | undefined,
) {
  if (!passwordValid(password)) return false;
  const parts = /^scrypt-v1:([0-9a-f]{32}):([0-9a-f]{128})$/.exec(stored ?? "");
  const salt = parts ? Buffer.from(parts[1], "hex") : DUMMY_SALT;
  const expected = parts ? Buffer.from(parts[2], "hex") : DUMMY_KEY;
  const candidate = (await derive(password, salt, LENGTH)) as Buffer;
  return timingSafeEqual(candidate, expected) && Boolean(parts);
}
export function sameToken(left: string | undefined, right: string) {
  return (
    typeof left === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(left) &&
    timingSafeEqual(Buffer.from(left), Buffer.from(right))
  );
}
