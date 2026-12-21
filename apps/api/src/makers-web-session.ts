import type { ActiveWebSession, PersistentWebSessions } from "./web-session.ts";

export const findSessionRpc = "portal_admin_session_find_v1";
export const revokeSessionRpc = "portal_admin_session_revoke_v1";

type Args = { readonly p_digest: string; readonly p_now?: number };

interface MakersSessionClient {
  rpc(name: string, args: Args): PromiseLike<unknown>;
}

interface Options {
  readonly client: MakersSessionClient;
  readonly enabled?: boolean;
}

const digestPattern = /^[0-9a-f]{64}$/;
const csrfPattern = /^[A-Za-z0-9_-]{43}$/;
const integerText = /^(0|[1-9]\d{0,15})$/;

function unavailable(): Error {
  return new Error("Makers 会话存储暂不可用");
}

function rowOf(input: unknown): Record<string, unknown> | null {
  return input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : null;
}

function integer(value: unknown, minimum: number): number {
  if (typeof value !== "string" || !integerText.test(value))
    throw unavailable();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw unavailable();
  return parsed;
}

export function createMakersWebSessions(
  options?: Options,
): PersistentWebSessions {
  async function rpc(name: string, args: Args): Promise<unknown[]> {
    if (options?.enabled !== true || !digestPattern.test(args.p_digest))
      throw unavailable();
    try {
      const reply = rowOf(await options.client.rpc(name, args));
      if (
        !reply ||
        !Object.hasOwn(reply, "error") ||
        !Object.hasOwn(reply, "data") ||
        reply.error !== null ||
        !Array.isArray(reply.data) ||
        reply.data.length > 1
      ) {
        throw unavailable();
      }
      return reply.data;
    } catch {
      throw unavailable();
    }
  }

  return {
    async findActive(digest, now): Promise<ActiveWebSession | null> {
      if (!Number.isSafeInteger(now) || now < 0) throw unavailable();
      const data = await rpc(findSessionRpc, { p_digest: digest, p_now: now });
      if (data.length === 0) return null;
      const row = rowOf(data[0]);
      if (
        !row ||
        Object.keys(row).length !== 3 ||
        !Object.hasOwn(row, "administrator_id") ||
        !Object.hasOwn(row, "expires_at") ||
        !Object.hasOwn(row, "csrf") ||
        typeof row.csrf !== "string" ||
        !csrfPattern.test(row.csrf)
      ) {
        throw unavailable();
      }
      const administratorId = integer(row.administrator_id, 1);
      const expiresAt = integer(row.expires_at, 0);
      return expiresAt <= now
        ? null
        : { administratorId, csrf: row.csrf, expiresAt };
    },

    async revoke(digest) {
      const data = await rpc(revokeSessionRpc, { p_digest: digest });
      // true confirms durable revocation or durable absence; never clear on false.
      if (data.length !== 1 || data[0] !== true) throw unavailable();
    },
  };
}
