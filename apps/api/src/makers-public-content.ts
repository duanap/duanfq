import type {
  Kind,
  PublicContentSource,
  PublicEntry,
} from "./public-content.ts";

export const publicContentRpc = "portal_public_content_read_v1";

type RpcResult = { data: unknown; error: { code?: string } | null };
type RpcArgs = {
  p_kind: Kind;
  p_slug: string | null;
  p_limit: number;
  p_offset: number;
};

// 官方 SDK 的 RPC 返回形态；允许对实际 SDK 注入回环测试，并可独立升级。
export interface MakersPublicClient {
  rpc(name: string, parameters: RpcArgs): PromiseLike<RpcResult>;
}

function safeInteger(value: unknown): number {
  // 即使 SDK 解码了 JSON 数字也不要把超出 JS 安全范围的 ID 静默取整。
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,15})$/.test(value))
    throw new Error("不兼容的 PostgreSQL 公开数据");
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new Error("不兼容的 PostgreSQL 公开数据");
  return number;
}

function parse(row: unknown, expectedKind: Kind): PublicEntry {
  if (typeof row !== "object" || row === null)
    throw new Error("不兼容的 PostgreSQL 公开数据");
  const {
    id,
    kind,
    slug,
    title,
    markdown,
    revision,
    published_at: time,
  } = row as Record<string, unknown>;
  if (
    kind !== expectedKind ||
    typeof slug !== "string" ||
    typeof title !== "string" ||
    typeof markdown !== "string"
  )
    throw new Error("不兼容的 PostgreSQL 公开数据");
  return {
    kind: expectedKind,
    slug,
    title,
    markdown,
    id: safeInteger(id),
    revision: safeInteger(revision),
    publishedAt: safeInteger(time),
  };
}

export function makersPublicContent(
  client: MakersPublicClient,
): PublicContentSource {
  async function query(
    kind: Kind,
    slug: string | null,
    limit: number,
    offset: number,
  ) {
    const { data, error } = await client.rpc(publicContentRpc, {
      p_kind: kind,
      p_slug: slug,
      p_limit: limit,
      p_offset: offset,
    });
    if (error || !Array.isArray(data) || data.length > limit)
      throw new Error("PostgreSQL 公开读取不可用");
    const rows = data.map((row: unknown) => parse(row, kind));
    if (slug !== null && rows.some((row) => row.slug !== slug))
      throw new Error("不兼容的 PostgreSQL 公开数据");
    return rows;
  }
  return {
    publicList: (kind, limit, offset) => query(kind, null, limit, offset),
    publicDetail: async (kind, slug) => (await query(kind, slug, 1, 0))[0],
  };
}
