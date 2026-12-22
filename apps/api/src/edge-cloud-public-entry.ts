import { createMakersPublicCommentsEntry } from "./makers-public-comments.ts";
import type { AnonymousMakersCommentsReader } from "./makers-public-comments.ts";
import { createMakersPublicFriendsEntry } from "./makers-public-friends.ts";
import type { AnonymousMakersFriendsReader } from "./makers-public-friends.ts";
import { makeEdgePublicContent } from "./edge-public-content.ts";
import { makersPublicContent } from "./makers-public-content.ts";
import type { MakersPublicClient } from "./makers-public-content.ts";

type EdgeContext = {
  request: Request;
  env?: {
    DUANFQ_PG_URL?: unknown;
    DUANFQ_PG_SECRET_KEY?: unknown;
  };
};

type GetClient = (endpoint: string, secret: string) => MakersPublicClient;

function readBinding(env: EdgeContext["env"]) {
  const endpoint = env?.DUANFQ_PG_URL;
  const secret = env?.DUANFQ_PG_SECRET_KEY;
  if (
    typeof endpoint !== "string" ||
    typeof secret !== "string" ||
    !secret ||
    /\s/.test(secret)
  )
    return null;
  try {
    const url = new URL(endpoint);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !url.hostname
    )
      return null;
    return { endpoint: url.href, secret };
  } catch {
    return null;
  }
}

// Cloud Functions 原生上下文合同；仅保留阶段性子集，不是已部署的入口。
export function createCloudPublicEntry(
  getClient: GetClient,
  requestId: () => string = () => crypto.randomUUID(),
  options?: {
    readonly anonymousComments?: AnonymousMakersCommentsReader;
    readonly anonymousFriends?: AnonymousMakersFriendsReader;
  },
) {
  const comments = options?.anonymousComments
    ? createMakersPublicCommentsEntry(options.anonymousComments, requestId)
    : undefined;
  const friends = options?.anonymousFriends
    ? createMakersPublicFriendsEntry(options.anonymousFriends, requestId)
    : undefined;
  function unavailable() {
    return Response.json(
      { error: { code: 503, message: "服务暂不可用", requestId: requestId() } },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        },
      },
    );
  }

  return async ({ request, env }: EdgeContext): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const commentRoute =
      path === "/api/v1/comments" || path.startsWith("/api/v1/comments/");
    const friendRoute =
      path === "/api/v1/friends" ||
      path.startsWith("/api/v1/friends/") ||
      path === "/api/v1/friend-applications" ||
      path.startsWith("/api/v1/friend-applications/");
    if (commentRoute || friendRoute) {
      if (commentRoute && comments) return comments(request);
      if (friendRoute && friends) return friends(request);
      return Response.json(
        { error: { code: 404, message: "路径不存在", requestId: requestId() } },
        {
          status: 404,
          headers: {
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        },
      );
    }
    const binding = readBinding(env);
    if (!binding) return unavailable();
    try {
      const client = getClient(binding.endpoint, binding.secret);
      return await makeEdgePublicContent(
        makersPublicContent(client),
        requestId,
      )(request);
    } catch {
      return unavailable();
    }
  };
}
