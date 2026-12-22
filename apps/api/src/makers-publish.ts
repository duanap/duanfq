import type {
  CloudPublishRepository,
  CloudDeleteDraftRepository,
  CloudWithdrawRepository,
} from "./edge-cloud-admin-publish.ts";

/** A future, separately authorized public-schema name; no SQL is exposed here. */
export const makersPublishRpc = "portal_publish_document_v1";
export const makersStageWithdrawRpc = "portal_stage_withdraw_document_v1";

export const makersStageNewDraftTransitionRpc =
  "portal_stage_new_draft_transition_v1";

type ParametersForTransition = Parameters<CloudPublishRepository>[0];
type RpcParameters = {
  readonly p_id: number;
  readonly p_expected_revision: number;
  readonly p_actor: number;
  readonly p_now: number;
  readonly p_action?: "publish" | "withdraw" | "delete";
};

export interface MakersPublishClient {
  rpc(name: string, parameters: RpcParameters): PromiseLike<unknown>;
}

interface Options {
  /** An already authenticated, server-only client; never supply it to the browser. */
  readonly client: MakersPublishClient;
  readonly enabled?: boolean;
}

function unavailable(): Error {
  return new Error("Makers 发布暂不可用");
}

export function createMakersPublishRepository(
  options?: Options,
): CloudPublishRepository {
  return createTransition(makersPublishRpc, "published", options);
}

export function createMakersStageWithdrawRepository(
  options?: Options,
): CloudWithdrawRepository {
  return createTransition(makersStageWithdrawRpc, "withdrawn", options);
}

export function createMakersStageNewDraftTransitions(options?: Options): {
  publish: CloudPublishRepository;
  withdraw: CloudWithdrawRepository;
  deleteDraft: CloudDeleteDraftRepository;
} {
  return {
    publish: createTransition(
      makersStageNewDraftTransitionRpc,
      "published",
      options,
    ),
    withdraw: createTransition(
      makersStageNewDraftTransitionRpc,
      "withdrawn",
      options,
    ),
    deleteDraft: createTransition(
      makersStageNewDraftTransitionRpc,
      "deleted",
      options,
    ),
  };
}

function createTransition<T extends "published" | "withdrawn" | "deleted">(
  rpc: string,
  success: T,
  options?: Options,
) {
  if (options?.enabled !== true) {
    return async () => {
      throw unavailable();
    };
  }
  const { client } = options;

  return async ({
    id,
    revision,
    administratorId,
    now,
  }: ParametersForTransition): Promise<
    T | "unchanged" | "not_found" | "conflict"
  > => {
    if (
      [id, revision, administratorId].some(
        (integer) => !Number.isSafeInteger(integer) || integer < 1,
      ) ||
      !Number.isSafeInteger(now) ||
      now < 0
    ) {
      throw unavailable();
    }
    let result: unknown;
    try {
      result = await client.rpc(rpc, {
        p_id: id,
        p_expected_revision: revision,
        p_actor: administratorId,
        p_now: now,
        ...(rpc === makersStageNewDraftTransitionRpc
          ? {
              p_action:
                success === "published"
                  ? "publish"
                  : success === "withdrawn"
                    ? "withdraw"
                    : "delete",
            }
          : {}),
      });
    } catch {
      throw unavailable();
    }
    if (
      !result ||
      typeof result !== "object" ||
      !Object.hasOwn(result, "data") ||
      !Object.hasOwn(result, "error")
    ) {
      throw unavailable();
    }
    const { data, error } = result as { data: unknown; error: unknown };
    if (error !== null) {
      if (data === null && typeof error === "object" && error !== null) {
        const code = Object.hasOwn(error, "code")
          ? (error as { code: unknown }).code
          : null;
        if (code === "P7101") return "not_found";
        if (code === "P7102") return "conflict";
      }
      throw unavailable();
    }
    // @edgeone/makers-pg 0.0.2 wraps every non-null scalar in a one-element array.
    if (!Array.isArray(data) || data.length !== 1) throw unavailable();
    if (data[0] === true) return success;
    if (data[0] === false) return "unchanged";
    throw unavailable();
  };
}
