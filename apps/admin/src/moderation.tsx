import { useEffect, useState } from "react";

type Category = "comments" | "friends";
type State = "pending" | "approved" | "rejected" | "hidden" | "deleted";
type Item = {
  id: number;
  state: State;
  contact?: string | null;
  nickname?: string;
  text?: string;
  name?: string;
  url?: string;
  summary?: string;
  slug?: string;
  kind?: "post" | "moment";
  pinned?: number;
};
const labels: Record<State, string> = {
  pending: "待审核",
  approved: "已通过",
  rejected: "已拒绝",
  hidden: "已隐藏",
  deleted: "已删除",
};

export default function Moderation({
  csrf,
  request,
  onUnauthorized,
}: {
  csrf: string;
  request: <T>(url: string, request?: RequestInit) => Promise<T>;
  onUnauthorized: () => void;
}) {
  const [kind, setKind] = useState<Category>("comments");
  const [filter, setFilter] = useState<State>("pending");
  const [rows, setRows] = useState<Item[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [version, refresh] = useState(0);
  const [policy, setPolicy] = useState<{
    comments: boolean;
    friends: boolean;
    stageCommentsOnly?: boolean;
    stageFriendsReview?: boolean;
  } | null>(null);
  const [response, setResponse] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<{ id: number; text: string } | null>(null);
  const [confirmation, setConfirmation] = useState<number | null>(null);
  function problem(value: unknown) {
    if (value instanceof Error && "status" in value && value.status === 401)
      onUnauthorized();
    setError(true);
    setResponse(value instanceof Error ? value.message : "暂时无法完成操作");
  }
  useEffect(() => {
    let present = true;
    Promise.all([
      request<{
        data: {
          comments: boolean;
          friends: boolean;
          stageCommentsOnly?: boolean;
          stageFriendsReview?: boolean;
        };
      }>("/interactions/policy"),
      request<{ data: Item[]; pagination: { hasMore: boolean } }>(
        `/interactions/${kind}?state=${filter}&page=${page}`,
      ),
    ])
      .then(([cfg, list]) => {
        if (present) {
          setPolicy(cfg.data);
          setRows(list.data);
          setMore(list.pagination.hasMore);
        }
      })
      .catch((e) => {
        if (present) problem(e);
      });
    return () => {
      present = false;
    };
  }, [kind, filter, page, version, request]);

  async function send(
    path: string,
    method: "PUT" | "POST",
    body: unknown,
    message: string,
  ) {
    setBusy(true);
    setError(false);
    setResponse("");
    try {
      await request(path, {
        method,
        headers: { "Content-Type": "application/json", "x-csrf-token": csrf },
        body: JSON.stringify(body),
      });
      setResponse(message);
      setConfirmation(null);
      setReply(null);
      refresh(version + 1);
    } catch (e) {
      problem(e);
    } finally {
      setBusy(false);
    }
  }
  function review(id: number, state: State, pinned = false) {
    const message =
      state === "approved" && pinned ? "评论已置顶" : labels[state];
    return send(
      `/interactions/${kind}/${id}`,
      "PUT",
      { state, ...(kind === "comments" ? { pinned } : {}) },
      message,
    );
  }
  return (
    <section className="moderation" aria-label="访客互动审核">
      <h2>访客互动审核</h2>
      <p>访客联系方式只在本后台用于审核，不对外显示，也不自动发送通知。</p>
      {policy && !policy.stageCommentsOnly && (
        <div className="actions">
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={policy.comments}
              onChange={(event) =>
                void send(
                  "/interactions/policy/comments",
                  "PUT",
                  { enabled: event.currentTarget.checked },
                  "评论开关已保存",
                )
              }
            />
            全站接收评论
          </label>
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={policy.friends}
              onChange={(event) =>
                void send(
                  "/interactions/policy/friends",
                  "PUT",
                  { enabled: event.currentTarget.checked },
                  "友链申请开关已保存",
                )
              }
            />
            接受友链申请
          </label>
        </div>
      )}
      <div className="actions">
        <button
          disabled={busy}
          aria-pressed={kind === "comments"}
          onClick={() => {
            setKind("comments");
            setPage(1);
            setConfirmation(null);
            setReply(null);
          }}
        >
          评论审核
        </button>
        {policy && (!policy.stageCommentsOnly || policy.stageFriendsReview) && (
          <button
            disabled={busy}
            aria-pressed={kind === "friends"}
            onClick={() => {
              setKind("friends");
              setPage(1);
              setConfirmation(null);
              setReply(null);
            }}
          >
            友链审核
          </button>
        )}
        <label>
          状态{" "}
          <select
            value={filter}
            disabled={busy}
            onChange={(event) => {
              setFilter(event.currentTarget.value as State);
              setPage(1);
              setConfirmation(null);
              setReply(null);
            }}
          >
            {Object.entries(labels)
              .filter(
                ([value]) => !policy?.stageCommentsOnly || value !== "deleted",
              )
              .map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
          </select>
        </label>
      </div>
      <p
        className={error ? "error" : "feedback"}
        role={error ? "alert" : "status"}
      >
        {response}
      </p>
      {!rows.length ? (
        <p>此状态暂无记录</p>
      ) : (
        <ul aria-label="审核列表">
          {rows.map((item) => (
            <li key={item.id}>
              <h3>{item.nickname || item.name || "已删除记录"}</h3>
              {item.slug && <small>{item.slug}</small>}
              {item.url && <p>{item.url}</p>}
              {(item.text || item.summary) && (
                <p>{item.text || item.summary}</p>
              )}
              {item.contact && (
                <p>
                  <small>联系方式（仅管理员可见）：{item.contact}</small>
                </p>
              )}
              {item.state !== "deleted" && (
                <div className="actions">
                  {item.state !== "approved" && (
                    <button
                      disabled={busy}
                      onClick={() => void review(item.id, "approved")}
                    >
                      通过
                    </button>
                  )}
                  {item.state !== "rejected" && (
                    <button
                      disabled={busy}
                      onClick={() => void review(item.id, "rejected")}
                    >
                      拒绝
                    </button>
                  )}
                  {item.state === "approved" && (
                    <button
                      disabled={busy}
                      onClick={() => void review(item.id, "hidden")}
                    >
                      隐藏
                    </button>
                  )}
                  {kind === "comments" && item.state === "approved" && (
                    <>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void review(item.id, "approved", !item.pinned)
                        }
                      >
                        {item.pinned ? "取消置顶" : "置顶"}
                      </button>
                      {!policy?.stageCommentsOnly && (
                        <button
                          disabled={busy}
                          onClick={() => setReply({ id: item.id, text: "" })}
                        >
                          管理员回复
                        </button>
                      )}
                    </>
                  )}
                  {!policy?.stageCommentsOnly &&
                    (confirmation === item.id ? (
                      <>
                        <button
                          disabled={busy}
                          onClick={() => void review(item.id, "deleted")}
                        >
                          确认删除并清除联系方式
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => setConfirmation(null)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        disabled={busy}
                        onClick={() => setConfirmation(item.id)}
                      >
                        删除
                      </button>
                    ))}
                </div>
              )}
              {reply?.id === item.id && item.kind && item.slug && (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void send(
                      `/interactions/reply/${item.kind}/${item.slug}`,
                      "POST",
                      { parent: item.id, text: reply.text },
                      "管理员回复已发表",
                    );
                  }}
                >
                  <label>
                    回复
                    <textarea
                      value={reply.text}
                      rows={3}
                      maxLength={2000}
                      required
                      disabled={busy}
                      onChange={(event) =>
                        setReply({
                          id: item.id,
                          text: event.currentTarget.value,
                        })
                      }
                    />
                  </label>
                  <div className="actions">
                    <button disabled={busy} type="submit">
                      发表评论
                    </button>
                    <button
                      disabled={busy}
                      type="button"
                      onClick={() => setReply(null)}
                    >
                      取消
                    </button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        <button disabled={busy || page === 1} onClick={() => setPage(page - 1)}>
          上一页
        </button>
        <span>第 {page} 页</span>
        <button disabled={busy || !more} onClick={() => setPage(page + 1)}>
          下一页
        </button>
      </div>
    </section>
  );
}
