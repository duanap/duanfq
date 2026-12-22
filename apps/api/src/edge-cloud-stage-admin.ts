import { boundedHttpJson, HttpBodyTooLarge } from "./bounded-http-json.ts";
import {
  passwordValid,
  sessionToken,
  tokenDigest,
  usernameValid,
  verifyPassword,
} from "./auth.ts";
import { createCloudAdminPublishEntry } from "./edge-cloud-admin-publish.ts";
import {
  createMakersPublishRepository,
  createMakersStageWithdrawRepository,
  createMakersStageNewDraftTransitions,
} from "./makers-publish.ts";
import { createMakersWebSessions } from "./makers-web-session.ts";
import { createWebSessionGate, WebSessionError } from "./web-session.ts";

export const stageLoginName = "portal-stage-synthetic";
const stageActor = 7600001;
export const stageDraftsRpc = "portal_stage_draft_status_v1";
export const stageRestoreRpc = "portal_stage_restore_revision_v1";
export const stageHistoryRpc = "portal_stage_revision_history_v1";
export const stageDraftReadRpc = "portal_stage_draft_read_v1";
export const stageDraftEditRpc = "portal_stage_draft_edit_v1";
export const stageDraftCreateRpc = "portal_stage_draft_create_v1";
export const stageDraftListRpc = "portal_stage_draft_list_v1";
export const stageCommentListRpc = "portal_stage_review_comments_list_v1";
export const stageCommentReviewRpc = "portal_stage_review_comment_v1";
export const stageFriendListRpc = "portal_stage_review_friends_list_v1";
export const stageFriendReviewRpc = "portal_stage_review_friend_v1";
const reviewBase = "/api/v1/admin/interactions";
const reviewComments = reviewBase + "/comments";
const reviewFriends = reviewBase + "/friends";
const friendAction =
  /^\/api\/v1\/admin\/interactions\/friends\/(76200(?:0[1-9]|1[0-9]|20))$/;
const fixtureFriendUrl =
  /^https:\/\/portal-friend-[a-z0-9]{1,24}\.example\.test\/$/;
const reviewAction =
  /^\/api\/v1\/admin\/interactions\/comments\/(7610[01](?:0[1-9]|1[0-9]|20))$/;
const reviewStates = ["pending", "approved", "rejected", "hidden"];
const createdDraftSlug = /^portal-stage-post-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const draftTitle = /^Synthetic [ -~]{1,118}$/;
const draftMarkdown = /^Synthetic [ -~]{1,1014}$/;
const draftCollectionPath = "/api/v1/admin/content";

const drafts = [
  { id: "7600011", kind: "post", slug: "portal-stage-blog-first" },
  { id: "7600012", kind: "moment", slug: "portal-stage-moment-first" },
] as const;

function revisionOf(value: unknown) {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,15}$/.test(value))
    throw new Error("unexpected revision");
  const revision = Number(value);
  if (!Number.isSafeInteger(revision)) throw new Error("unexpected revision");
  return revision;
}

function isFixtureIdentity(id: string, kind: unknown, slug: unknown) {
  const frozen = drafts.find((entry) => entry.id === id);
  if (frozen) return kind === frozen.kind && slug === frozen.slug;
  return (
    /^76001(?:0[1-9]|1[0-9]|20)$/.test(id) &&
    kind === "post" &&
    typeof slug === "string" &&
    slug.length <= 55 &&
    createdDraftSlug.test(slug)
  );
}

function articleOf(input: unknown, withBody: boolean) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).length !== (withBody ? 7 : 6)
  )
    throw new Error("invalid article shape");
  const row = input as Record<string, unknown>;
  if (
    typeof row.id !== "string" ||
    !isFixtureIdentity(row.id, row.kind, row.slug) ||
    typeof row.title !== "string" ||
    !draftTitle.test(row.title) ||
    (withBody &&
      (typeof row.markdown !== "string" || !draftMarkdown.test(row.markdown)))
  )
    throw new Error("invalid synthetic article");
  return {
    id: Number(row.id),
    kind: row.kind,
    slug: row.slug,
    title: row.title,
    ...(withBody ? { markdown: row.markdown } : {}),
    revision: revisionOf(row.revision),
    updatedAt: revisionOf(row.updated_at),
  };
}

function draftStatus(input: unknown) {
  if (!Array.isArray(input) || input.length !== drafts.length)
    throw new Error("incomplete staging draft status");
  return drafts.map(({ id, kind, slug }) => {
    const row = input.find((part) => part?.id === id);
    if (
      !row ||
      typeof row !== "object" ||
      Object.keys(row).length !== 5 ||
      !Object.hasOwn(row, "published_revision") ||
      row.kind !== kind ||
      row.slug !== slug
    )
      throw new Error("unexpected staging draft status");
    const revision = revisionOf(row.revision);
    const publishedRevision =
      row.published_revision === null
        ? null
        : revisionOf(row.published_revision);
    if (publishedRevision !== null && publishedRevision > revision)
      throw new Error("unexpected published revision");
    return { id: Number(id), kind, slug, revision, publishedRevision };
  });
}
const maxBody = 1024;
const ttl = 15 * 60 * 1000;
const stageHost =
  /^https:\/\/(?:duanfq-admin-staging|duanfq-runtime-diagnostic)-[a-z0-9]{6,32}\.edgeone\.run$/;
const stageRestorePath =
  /^\/api\/v1\/admin\/content\/(7600011|7600012)\/restore$/;
const stageDraftPath =
  /^\/api\/v1\/admin\/content\/(7600011|7600012|76001(?:0[1-9]|1[0-9]|20))$/;
const stageHistoryPath =
  /^\/api\/v1\/admin\/content\/(7600011|7600012)\/revisions$/;
const stageNewPublicationPath =
  /^\/api\/v1\/admin\/content\/76001(?:0[1-9]|1[0-9]|20)\/(publish|withdraw|delete)$/;
const stagePublicationPath =
  /^\/api\/v1\/admin\/content\/(7600011|7600012)\/(publish|withdraw)$/;

interface StageOptions {
  readonly enabled?: boolean;
  readonly origin: string;
  readonly passwordHash: string;
  readonly loginUntil: number;
  readonly now?: () => number;
  /** Off for old migrations; may only be opened for the synthetic fixture. */
  readonly enableSyntheticWithdrawal?: boolean;
  readonly enableSyntheticRestore?: boolean;
  readonly enableSyntheticDraft?: boolean;
  readonly enableSyntheticReview?: boolean;
  readonly enableSyntheticFriendReview?: boolean;
  readonly enableSyntheticNewDraftPublication?: boolean;
  // The platform binding supplies the service-only client, never a browser value.
  readonly client: {
    rpc(
      name: string,
      args: Readonly<Record<string, string | number>>,
    ): PromiseLike<unknown>;
  };
}

function result(status: number, value: object, additions?: HeadersInit) {
  const headers = new Headers(additions);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Vary", "Origin, Cookie");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Referrer-Policy", "no-referrer");
  return Response.json(value, { status, headers });
}

const failure = (status: number, message: string, headers?: HeadersInit) =>
  result(status, { error: { code: status, message } }, headers);
const hidden = () => failure(404, "路由不存在");
const offline = () => failure(503, "隔离验收服务暂不可用");

async function credentials(request: Request) {
  try {
    const value = await boundedHttpJson(request, maxBody);
    if (
      !value ||
      typeof value !== "object" ||
      Object.keys(value).length !== 2 ||
      !("username" in value && "password" in value) ||
      typeof value.username !== "string" ||
      typeof value.password !== "string" ||
      !usernameValid(value.username) ||
      !passwordValid(value.password)
    )
      return null;
    return { username: value.username, password: value.password };
  } catch {
    return null;
  }
}

export function createCloudStageAdminEntry(options?: StageOptions) {
  if (
    options?.enabled !== true ||
    !stageHost.test(options.origin) ||
    !/^scrypt-v1:[0-9a-f]{32}:[0-9a-f]{128}$/.test(options.passwordHash) ||
    !Number.isSafeInteger(options.loginUntil)
  ) {
    return async (_request: Request) => hidden();
  }
  const { client, origin, passwordHash, loginUntil, now = Date.now } = options;
  const databaseSessions = createMakersWebSessions({ enabled: true, client });
  const session = {
    origin,
    now,
    sessions: {
      findActive: async (digest: string, at: number) => {
        const active = await databaseSessions.findActive(digest, at);
        return active?.administratorId === stageActor ? active : null;
      },
      revoke: databaseSessions.revoke,
    },
  };
  const gate = createWebSessionGate(session);
  const publish = createCloudAdminPublishEntry({
    enabled: true,
    session,
    publish: createMakersPublishRepository({ enabled: true, client }),
    ...(options.enableSyntheticWithdrawal === true
      ? {
          withdraw: createMakersStageWithdrawRepository({
            enabled: true,
            client,
          }),
        }
      : {}),
  });

  const newDraftTransition = createCloudAdminPublishEntry({
    enabled:
      options.enableSyntheticDraft === true &&
      options.enableSyntheticNewDraftPublication === true,
    session,
    ...createMakersStageNewDraftTransitions({ enabled: true, client }),
  });

  async function booleanRpc(
    name: string,
    args: Readonly<Record<string, string | number>>,
  ) {
    const reply = await client.rpc(name, args);
    if (
      !reply ||
      typeof reply !== "object" ||
      !("error" in reply) ||
      reply.error !== null ||
      !("data" in reply) ||
      !Array.isArray(reply.data) ||
      reply.data.length !== 1 ||
      typeof reply.data[0] !== "boolean"
    )
      throw new Error("隔离会话不可用");
    return reply.data[0];
  }

  async function restore(request: Request, id: string, at: number) {
    if (options?.enableSyntheticRestore !== true) return hidden();
    if (request.method !== "POST")
      return failure(405, "请求方法不支持", { Allow: "POST" });
    try {
      const { administratorId } = await gate.authorizeMutation(request);
      if (
        request.headers
          .get("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase() !== "application/json"
      )
        return failure(415, "恢复请求须使用 JSON");
      let value: unknown;
      try {
        const length = request.headers.get("content-length");
        if (
          length !== null &&
          (!/^\d+$/.test(length) || Number(length) > maxBody)
        )
          return failure(413, "恢复请求过大");
        value = await boundedHttpJson(request, maxBody);
      } catch (error) {
        return error instanceof HttpBodyTooLarge
          ? failure(413, "恢复请求过大")
          : failure(400, "恢复请求无效");
      }
      if (
        !value ||
        typeof value !== "object" ||
        Object.keys(value).length !== 2 ||
        !("revision" in value) ||
        !("from" in value) ||
        typeof value.revision !== "number" ||
        typeof value.from !== "number" ||
        !Number.isSafeInteger(value.revision) ||
        !Number.isSafeInteger(value.from) ||
        value.from < 1 ||
        value.from >= value.revision ||
        value.revision >= Number.MAX_SAFE_INTEGER
      )
        return failure(400, "只能恢复该稿的较早修订");

      const reply = await client.rpc(stageRestoreRpc, {
        p_id: Number(id),
        p_expected_revision: value.revision,
        p_from: value.from,
        p_actor: administratorId,
        p_now: at,
      });
      if (
        !reply ||
        typeof reply !== "object" ||
        !("error" in reply) ||
        !("data" in reply)
      )
        return offline();
      if (
        reply.data === null &&
        reply.error &&
        typeof reply.error === "object" &&
        "code" in reply.error
      ) {
        if (reply.error.code === "P7101")
          return failure(404, "内容或历史修订不存在");
        if (reply.error.code === "P7102")
          return failure(409, "内容已更新，请重新载入");
      }
      if (
        reply.error !== null ||
        !Array.isArray(reply.data) ||
        reply.data.length !== 1
      )
        return offline();
      const item = reply.data[0];
      const fixture = drafts.find((entry) => entry.id === id);
      if (
        !item ||
        typeof item !== "object" ||
        Object.keys(item).length !== 7 ||
        item.id !== id ||
        item.kind !== fixture?.kind ||
        item.slug !== fixture?.slug ||
        typeof item.title !== "string" ||
        typeof item.markdown !== "string" ||
        !item.title.startsWith("Synthetic ") ||
        !item.markdown.startsWith("Synthetic ") ||
        item.title.length > 128 ||
        item.markdown.length > 1024 ||
        revisionOf(item.revision) !== value.revision + 1 ||
        revisionOf(item.updated_at) !== at
      )
        return offline();
      return result(200, {
        data: {
          id: Number(id),
          kind: item.kind,
          slug: item.slug,
          title: item.title,
          markdown: item.markdown,
          revision: value.revision + 1,
          updatedAt: at,
        },
      });
    } catch (error) {
      if (error instanceof WebSessionError)
        return failure(error.status, error.message);
      return offline();
    }
  }

  async function collection(request: Request, url: URL, at: number) {
    if (options?.enableSyntheticDraft !== true) return hidden();
    const editing = request.method === "POST";
    if (request.method !== "GET" && !editing)
      return failure(405, "请求方法不支持", { Allow: "GET, POST" });
    try {
      const { administratorId } = editing
        ? await gate.authorizeMutation(request)
        : await gate.authorizeRead(request);
      if (!editing) {
        if (
          url.search.length > 96 ||
          [...url.searchParams.keys()].some(
            (k) => !["kind", "page", "limit"].includes(k),
          ) ||
          [...url.searchParams.keys()].some(
            (k) => url.searchParams.getAll(k).length !== 1,
          )
        )
          return failure(400, "分页参数不正确");
        const kind = url.searchParams.get("kind");
        const page = url.searchParams.get("page") ?? "1",
          limit = url.searchParams.get("limit") ?? "8";
        if (
          (kind !== "post" && kind !== "moment") ||
          !/^(?:[1-9]|1[0-9]|20)$/.test(page) ||
          !/^(?:[1-9]|10)$/.test(limit)
        )
          return failure(400, "只支持合成博客及朋友圈的有限分页");
        const num = Number(page),
          size = Number(limit);
        const reply = await client.rpc(stageDraftListRpc, {
          p_kind: kind,
          p_offset: (num - 1) * size,
          p_limit: size + 1,
          p_actor: administratorId,
        });
        if (
          !reply ||
          typeof reply !== "object" ||
          !("error" in reply) ||
          reply.error !== null ||
          !("data" in reply) ||
          !Array.isArray(reply.data) ||
          reply.data.length > size + 1
        )
          return offline();
        const items = reply.data.map((row) => articleOf(row, false));
        if (
          items.some((row) => row.kind !== kind) ||
          new Set(items.map((row) => row.id)).size !== items.length ||
          items.some(
            (row, index) =>
              index > 0 &&
              (items[index - 1]!.updatedAt < row.updatedAt ||
                (items[index - 1]!.updatedAt === row.updatedAt &&
                  items[index - 1]!.id <= row.id)),
          )
        )
          return offline();
        return result(200, {
          data: items.slice(0, size),
          pagination: { page: num, limit: size, hasMore: items.length > size },
        });
      }
      if (url.href.includes("?")) return hidden();
      if (
        request.headers
          .get("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase() !== "application/json"
      )
        return failure(415, "草稿请求须使用 JSON");
      let value: unknown;
      try {
        value = await boundedHttpJson(request, 3072);
      } catch (error) {
        return error instanceof HttpBodyTooLarge
          ? failure(413, "草稿请求过大")
          : failure(400, "草稿数据无效");
      }
      if (
        !value ||
        typeof value !== "object" ||
        Object.keys(value).length !== 4 ||
        !("kind" in value) ||
        value.kind !== "post" ||
        !("slug" in value) ||
        typeof value.slug !== "string" ||
        value.slug.length > 55 ||
        !createdDraftSlug.test(value.slug) ||
        !("title" in value) ||
        typeof value.title !== "string" ||
        !draftTitle.test(value.title) ||
        !("markdown" in value) ||
        typeof value.markdown !== "string" ||
        !draftMarkdown.test(value.markdown)
      )
        return failure(400, "只允许新建指定路径的合成博客草稿");
      const reply = await client.rpc(stageDraftCreateRpc, {
        p_actor: administratorId,
        p_kind: value.kind,
        p_slug: value.slug,
        p_title: value.title,
        p_markdown: value.markdown,
        p_now: at,
      });
      if (
        !reply ||
        typeof reply !== "object" ||
        !("error" in reply) ||
        !("data" in reply)
      )
        return offline();
      if (
        reply.data === null &&
        reply.error &&
        typeof reply.error === "object" &&
        "code" in reply.error
      ) {
        if (reply.error.code === "P7102") return failure(409, "草稿地址已存在");
        if (reply.error.code === "P7103")
          return failure(409, "合成隔离草稿数量已达上限");
      }
      if (
        reply.error !== null ||
        !Array.isArray(reply.data) ||
        reply.data.length !== 1
      )
        return offline();
      const row = articleOf(reply.data[0], true);
      if (
        row.slug !== value.slug ||
        row.kind !== value.kind ||
        row.markdown !== value.markdown ||
        row.title !== value.title ||
        row.revision !== 1 ||
        row.updatedAt !== at ||
        row.id < 7600101
      )
        return offline();
      return result(201, { data: row });
    } catch (error) {
      if (error instanceof WebSessionError)
        return failure(error.status, error.message);
      return offline();
    }
  }

  async function draft(request: Request, id: string, at: number) {
    if (options?.enableSyntheticDraft !== true) return hidden();
    if (request.method !== "GET" && request.method !== "PATCH")
      return failure(405, "请求方法不支持", { Allow: "GET, PATCH" });
    try {
      const fixture = drafts.find((entry) => entry.id === id);
      const edit = request.method === "PATCH";
      const { administratorId } = edit
        ? await gate.authorizeMutation(request)
        : await gate.authorizeRead(request);
      const base = { p_actor: administratorId, p_id: Number(id) };
      let expected: number | undefined;
      let args: Readonly<Record<string, string | number>> = base;
      if (edit) {
        if (
          request.headers
            .get("content-type")
            ?.split(";")[0]
            ?.trim()
            .toLowerCase() !== "application/json"
        )
          return failure(415, "草稿请求须使用 JSON");
        let value: unknown;
        try {
          value = await boundedHttpJson(request, 3072);
        } catch (error) {
          return error instanceof HttpBodyTooLarge
            ? failure(413, "草稿请求过大")
            : failure(400, "草稿数据无效");
        }
        if (
          !value ||
          typeof value !== "object" ||
          Object.keys(value).length !== 4 ||
          !("slug" in value) ||
          (fixture
            ? value.slug !== fixture.slug
            : !isFixtureIdentity(id, "post", value.slug)) ||
          !("title" in value) ||
          typeof value.title !== "string" ||
          !/^Synthetic [ -~]{1,118}$/.test(value.title) ||
          !("markdown" in value) ||
          typeof value.markdown !== "string" ||
          !/^Synthetic [ -~]{1,1014}$/.test(value.markdown) ||
          !("revision" in value) ||
          typeof value.revision !== "number" ||
          !Number.isSafeInteger(value.revision) ||
          value.revision < 1 ||
          value.revision >= Number.MAX_SAFE_INTEGER
        )
          return failure(400, "只接受固定合成稿、合成英文内容和当前修订");
        expected = value.revision + 1;
        args = {
          ...base,
          p_expected_revision: value.revision,
          p_expected_slug: String(value.slug),
          p_title: value.title,
          p_markdown: value.markdown,
          p_now: at,
        };
      }
      const reply = await client.rpc(
        edit ? stageDraftEditRpc : stageDraftReadRpc,
        args,
      );
      if (
        !reply ||
        typeof reply !== "object" ||
        !("error" in reply) ||
        !("data" in reply)
      )
        return offline();
      if (
        reply.data === null &&
        reply.error &&
        typeof reply.error === "object" &&
        "code" in reply.error
      ) {
        if (reply.error.code === "P7101") return failure(404, "内容不存在");
        if (reply.error.code === "P7102")
          return failure(409, "内容已更新，请重新载入");
      }
      if (
        reply.error !== null ||
        !Array.isArray(reply.data) ||
        reply.data.length !== 1
      )
        return offline();
      const row = articleOf(reply.data[0], true);
      if (row.id !== Number(id)) return offline();
      if (
        edit &&
        (row.revision !== expected ||
          row.updatedAt !== at ||
          row.slug !== args.p_expected_slug ||
          row.title !== args.p_title ||
          row.markdown !== args.p_markdown)
      )
        return offline();
      return result(200, { data: row });
    } catch (error) {
      if (error instanceof WebSessionError)
        return failure(error.status, error.message);
      return offline();
    }
  }

  async function history(request: Request, id: string) {
    if (options?.enableSyntheticRestore !== true) return hidden();
    try {
      const { administratorId } = await gate.authorizeRead(request);
      const reply = await client.rpc(stageHistoryRpc, {
        p_id: Number(id),
        p_actor: administratorId,
      });
      if (
        !reply ||
        typeof reply !== "object" ||
        !("error" in reply) ||
        !("data" in reply)
      )
        return offline();
      if (
        reply.data === null &&
        reply.error &&
        typeof reply.error === "object" &&
        "code" in reply.error &&
        reply.error.code === "P7101"
      )
        return failure(404, "内容不存在");
      if (
        reply.error !== null ||
        !Array.isArray(reply.data) ||
        reply.data.length > 8
      )
        return offline();
      let before = Number.MAX_SAFE_INTEGER;
      return result(200, {
        data: reply.data.map((row) => {
          if (
            !row ||
            typeof row !== "object" ||
            Object.keys(row).length !== 3 ||
            typeof row.title !== "string" ||
            !/^Synthetic [ -~]{1,118}$/.test(row.title)
          )
            throw new Error("invalid history entry");
          const revision = revisionOf(row.revision);
          const createdAt = revisionOf(row.created_at);
          if (revision >= before) throw new Error("invalid history order");
          before = revision;
          return { revision, title: row.title, createdAt };
        }),
      });
    } catch (error) {
      if (error instanceof WebSessionError)
        return failure(
          error.status,
          error.message,
          error.status === 405 ? { Allow: "GET" } : undefined,
        );
      return offline();
    }
  }

  async function moderate(
    request: Request,
    url: URL,
    id: string | undefined,
    at: number,
  ) {
    if (options?.enableSyntheticReview !== true) return hidden();
    const friends =
      url.pathname === reviewFriends || friendAction.test(url.pathname);
    const friendReview = options.enableSyntheticFriendReview === true;
    if (friends && !friendReview) return hidden();
    const writing = id !== undefined;
    const allowed = writing ? "PUT" : "GET";
    if (request.method !== allowed)
      return failure(405, "请求方法不支持", { Allow: allowed });
    try {
      const { administratorId } = await (writing
        ? gate.authorizeMutation(request)
        : gate.authorizeRead(request));
      if (url.pathname === reviewBase + "/policy")
        return result(200, {
          data: {
            comments: false,
            friends: false,
            stageCommentsOnly: true,
            ...(friendReview ? { stageFriendsReview: true } : {}),
          },
        });
      if (!writing) {
        const filters = url.searchParams;
        const state = filters.get("state") ?? "pending";
        const pageText = filters.get("page") ?? "1";
        if (
          !reviewStates.includes(state) ||
          !(friends ? /^[1-3]$/ : /^[1-5]$/).test(pageText) ||
          url.search.length > 64 ||
          [...filters.keys()].some(
            (key) =>
              !["state", "page"].includes(key) ||
              filters.getAll(key).length !== 1,
          )
        )
          return failure(400, "审核分页参数无效");
        const page = Number(pageText);
        const reply = await client.rpc(
          friends ? stageFriendListRpc : stageCommentListRpc,
          {
            p_actor: administratorId,
            p_state: state,
            p_limit: 11,
            p_offset: (page - 1) * 10,
          },
        );
        if (
          !reply ||
          typeof reply !== "object" ||
          !("data" in reply) ||
          !("error" in reply) ||
          reply.error !== null ||
          !Array.isArray(reply.data) ||
          reply.data.length > 11
        )
          return offline();
        const rows = reply.data.map((row) => {
          if (friends) {
            if (
              !row ||
              typeof row !== "object" ||
              Object.keys(row).length !== 5 ||
              typeof row.id !== "string" ||
              !friendAction.test(reviewFriends + "/" + row.id) ||
              typeof row.name !== "string" ||
              !/^Synthetic [ -~]{1,50}$/.test(row.name) ||
              typeof row.summary !== "string" ||
              !/^Synthetic [ -~]{1,400}$/.test(row.summary) ||
              typeof row.url !== "string" ||
              !fixtureFriendUrl.test(row.url) ||
              row.state !== state
            )
              throw new Error("invalid synthetic friend row");
            return {
              id: Number(row.id),
              name: row.name,
              url: row.url,
              summary: row.summary,
              state,
            };
          }
          if (
            !row ||
            typeof row !== "object" ||
            Object.keys(row).length !== 7 ||
            typeof row.id !== "string" ||
            !reviewAction.test(reviewComments + "/" + row.id) ||
            typeof row.nickname !== "string" ||
            !/^Synthetic [ -~]{1,30}$/.test(row.nickname) ||
            typeof row.text !== "string" ||
            !/^Synthetic [ -~]{1,400}$/.test(row.text) ||
            row.state !== state ||
            (row.pinned !== 0 && row.pinned !== 1) ||
            !drafts.some(
              (draft) => draft.kind === row.kind && draft.slug === row.slug,
            )
          )
            throw new Error("invalid synthetic review row");
          return {
            id: Number(row.id),
            nickname: row.nickname,
            text: row.text,
            state: row.state,
            pinned: row.pinned,
            kind: row.kind,
            slug: row.slug,
          };
        });
        if (new Set(rows.map((row) => row.id)).size !== rows.length)
          return offline();
        return result(200, {
          data: rows.slice(0, 10),
          pagination: { page, limit: 10, hasMore: rows.length > 10 },
        });
      }
      if (
        request.headers.get("content-type")?.split(";")[0]?.trim() !==
        "application/json"
      )
        return failure(415, "审核请求需要 JSON");
      const body = await boundedHttpJson(request, 256);
      if (
        !body ||
        typeof body !== "object" ||
        !("state" in body) ||
        Object.keys(body).length !== (friends ? 1 : 2) ||
        typeof body.state !== "string" ||
        !reviewStates.slice(1).includes(body.state) ||
        (!friends &&
          (!("pinned" in body) ||
            typeof body.pinned !== "boolean" ||
            (body.pinned && body.state !== "approved")))
      )
        return failure(400, "审核操作无效");
      const reply = await client.rpc(
        friends ? stageFriendReviewRpc : stageCommentReviewRpc,
        {
          p_actor: administratorId,
          p_id: Number(id),
          p_state: body.state,
          ...(friends
            ? {}
            : { p_pinned: Number("pinned" in body && body.pinned) }),
          p_now: at,
        },
      );
      if (
        !reply ||
        typeof reply !== "object" ||
        !("error" in reply) ||
        !("data" in reply)
      )
        return offline();
      if (
        reply.error &&
        typeof reply.error === "object" &&
        "code" in reply.error
      ) {
        if (reply.error.code === "P7101") return hidden();
        if (reply.error.code === "P7102")
          return failure(409, "目前状态不能执行此审核操作");
      }
      const outcome =
        Array.isArray(reply.data) && reply.data.length === 1
          ? reply.data[0]
          : null;
      if (reply.error !== null || typeof outcome !== "boolean")
        return offline();
      return new Response(null, {
        status: 204,
        headers: { "Cache-Control": "private, no-store" },
      });
    } catch (error) {
      if (error instanceof WebSessionError)
        return failure(error.status, error.message);
      if (error instanceof HttpBodyTooLarge)
        return failure(413, "审核请求过大");
      if (error instanceof SyntaxError)
        return failure(400, "审核请求需要有效 JSON");
      return offline();
    }
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (
      url.origin !== origin ||
      (url.href.includes("?") &&
        ![draftCollectionPath, reviewComments, reviewFriends].includes(
          url.pathname,
        )) ||
      url.hash
    )
      return hidden();
    const at = now();
    if (
      !Number.isSafeInteger(at) ||
      at < 1 ||
      at >= loginUntil ||
      loginUntil - at > 24 * 60 * 60 * 1000
    )
      return hidden();
    const reviewId = (reviewAction.exec(url.pathname) ??
      friendAction.exec(url.pathname))?.[1];
    if (
      reviewId ||
      url.pathname === reviewComments ||
      url.pathname === reviewFriends ||
      url.pathname === reviewBase + "/policy"
    )
      return moderate(request, url, reviewId, at);
    if (url.pathname === draftCollectionPath)
      return collection(request, url, at);
    if (stagePublicationPath.test(url.pathname)) return publish(request);
    if (stageNewPublicationPath.test(url.pathname))
      return newDraftTransition(request);
    const restorePath = stageRestorePath.exec(url.pathname);
    if (restorePath) return restore(request, restorePath[1]!, at);
    const draftPath = stageDraftPath.exec(url.pathname);
    if (draftPath) return draft(request, draftPath[1]!, at);
    const historyPath = stageHistoryPath.exec(url.pathname);
    if (historyPath) return history(request, historyPath[1]!);
    if (url.pathname === "/api/v1/admin/staging/draft-status") {
      try {
        await gate.authorizeRead(request);
        const reply = await client.rpc(stageDraftsRpc, {});
        if (
          !reply ||
          typeof reply !== "object" ||
          !("error" in reply) ||
          reply.error !== null ||
          !("data" in reply)
        )
          return offline();
        return result(200, { data: draftStatus(reply.data) });
      } catch (error) {
        if (error instanceof WebSessionError)
          return failure(
            error.status,
            error.message,
            error.status === 405 ? { Allow: "GET" } : undefined,
          );
        return offline();
      }
    }
    if (
      url.pathname === "/api/v1/admin/session" ||
      url.pathname === "/api/v1/admin/logout"
    )
      return gate.handle(request);
    if (url.pathname !== "/api/v1/admin/login") return hidden();
    if (request.method !== "POST")
      return failure(405, "请求方法不支持", { Allow: "POST" });
    const site = request.headers.get("sec-fetch-site");
    if (
      request.headers.get("origin") !== origin ||
      (site !== null && site !== "same-origin")
    )
      return failure(403, "请求来源不符");
    if (
      request.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase() !== "application/json"
    )
      return failure(415, "登录请求须使用 JSON");
    const length = request.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBody))
      return failure(413, "登录请求过大");
    const submitted = await credentials(request);
    if (!submitted) return failure(400, "登录请求无效");

    try {
      if (
        !(await booleanRpc("portal_stage_admin_login_admit_v1", { p_now: at }))
      )
        return failure(429, "登录尝试过多，请稍后再试");
      if (
        !(await verifyPassword(
          submitted.password,
          submitted.username === stageLoginName ? passwordHash : undefined,
        ))
      )
        return failure(401, "帐号或密码不正确");
      const raw = sessionToken();
      const csrf = sessionToken();
      if (
        !(await booleanRpc("portal_stage_admin_session_issue_v1", {
          p_digest: tokenDigest(raw),
          p_csrf: csrf,
          p_now: at,
          p_expires_at: at + ttl,
        }))
      )
        return offline();
      return result(
        200,
        { data: { csrf } },
        {
          "Set-Cookie": `__Host-portal_session=${raw}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${ttl / 1000}`,
        },
      );
    } catch {
      return offline();
    }
  };
}
