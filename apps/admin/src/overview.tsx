import { useEffect, useState } from "react";
import type {
  AdminOverview,
  AdminReleaseStatus,
  OverviewKind,
} from "../../../src/lib/admin-overview-contract";

const labels: Record<OverviewKind, string> = {
  post: "博客",
  moment: "朋友圈",
  project: "作品",
  "project-changelog": "更新日志",
};
const date = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Shanghai",
});

function releaseSummary(release: AdminReleaseStatus): string {
  if (release.state === "disabled")
    return "静态重建未启用；当前仅提供 API。";
  if (release.state === "idle")
    return release.queued
      ? "静态站重建已排队。"
      : "尚未执行静态重建。";
  if (release.state === "running")
    return release.queued
      ? "正在重建静态站；完成后会按最新数据再重建一次。"
      : "正在重建静态站…";
  if (release.state === "ready")
    return `最近重建成功：${release.releaseId ?? "未知版本"}。`;
  if (release.queued) return `构建暂时失败，已安排自动重试：${release.error ?? "等待恢复"}。`;
  return `最近重建失败：${release.error ?? "未知错误"}；线上保留上一版本。`;
}

type State =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      data: AdminOverview;
    };
interface Props {
  request: <T>(url: string, options?: RequestInit) => Promise<T>;
  csrf: string | null;
  onUnauthorized: (value: null) => void;
}
export default function Overview({ request, csrf, onUnauthorized }: Props) {
  const [view, setView] = useState<State>({ status: "loading" });
  const [refresh, setRefresh] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    request<{ data: AdminOverview }>("/overview", { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setView({ status: "ready", data });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (
          typeof error === "object" &&
          error &&
          "status" in error &&
          error.status === 401
        ) {
          onUnauthorized(null);
        } else {
          setView({ status: "error" });
        }
      });
    return () => controller.abort();
  }, [request, onUnauthorized, refresh]);

  const watchRelease = view.status === "ready" && view.data.release.enabled;
  useEffect(() => {
    if (!watchRelease || retrying) return;
    const controller = new AbortController();
    let pending = false;
    const timer = window.setInterval(async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const { data } = await request<{ data: AdminReleaseStatus }>("/release", {
          signal: controller.signal,
        });
        if (!controller.signal.aborted)
          setView((old) => old.status === "ready"
            ? { ...old, data: { ...old.data, release: data } } : old);
      } catch (error) {
        if (!controller.signal.aborted && error instanceof Object &&
            "status" in error && error.status === 401) onUnauthorized(null);
      } finally {
        pending = false;
      }
    }, 5000);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [watchRelease, retrying, request, onUnauthorized]);

  async function retryRelease() {
    if (view.status !== "ready" || retrying || !csrf) return;
    setRetrying(true);
    setRetryError("");
    try {
      const { data } = await request<{ data: AdminReleaseStatus }>(
        "/release/retry",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-csrf-token": csrf,
          },
          body: "{}",
        },
      );
      setView({
        status: "ready",
        data: { ...view.data, release: data },
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error &&
        "status" in error &&
        error.status === 401
      ) {
        onUnauthorized(null);
      } else {
        setRetryError(
          error instanceof Error ? error.message : "无法请求重新构建",
        );
      }
    } finally {
      setRetrying(false);
    }
  }

  return (
    <section className="moderation" aria-labelledby="overview-heading">
      <header>
        <h2 id="overview-heading">工作台</h2>
        <button
          type="button"
          disabled={view.status === "loading"}
          onClick={() => {
            setView({ status: "loading" });
            setRefresh((previous) => previous + 1);
          }}
        >
          刷新工作台
        </button>
      </header>
      {view.status === "loading" ? (
        <p role="status">正在读取后台数据…</p>
      ) : view.status === "error" ? (
        <p role="alert" className="error">
          暂时无法读取工作台，没有显示旧数据。
        </p>
      ) : (
        <>
          <h3>静态发布</h3>
          <section aria-label="静态发布状态">
            <p role="status">{releaseSummary(view.data.release)}</p>
            {view.data.release.cnb && <p>
              CNB {view.data.release.cnb.month} · 项目计入及预留 {(view.data.release.cnb.spent / 3600).toFixed(2)} / 20 核时
              · 组织上次查询可用 {(view.data.release.cnb.left / 3600).toFixed(2)} 核时
              · 构建 {view.data.release.cnb.sn || "等待编号"}
            </p>}
            {(view.data.release.releaseId ||
              view.data.release.builtAt ||
              view.data.release.finishedAt) && (
              <ul aria-label="静态发布详情">
                {view.data.release.releaseId && (
                  <li>
                    发布版本：{view.data.release.releaseId}
                    {view.data.release.previousReleaseId
                      ? `（上一版 ${view.data.release.previousReleaseId}）`
                      : ""}
                  </li>
                )}
                {view.data.release.sourceCommit && (
                  <li>源码提交：{view.data.release.sourceCommit}</li>
                )}
                {view.data.release.builtAt && (
                  <li>
                    构建时间：{date.format(new Date(view.data.release.builtAt))}
                  </li>
                )}
                {view.data.release.finishedAt && (
                  <li>
                    最近尝试：
                    {date.format(new Date(view.data.release.finishedAt))}
                  </li>
                )}
              </ul>
            )}
            {view.data.release.enabled && (
              <button
                type="button"
                disabled={!csrf || retrying}
                onClick={() => void retryRelease()}
              >
                {view.data.release.state === "running"
                  ? "排队再次重建"
                  : "重新构建静态站"}
              </button>
            )}
            {retryError && (
              <p role="alert" className="error">
                {retryError}
              </p>
            )}
          </section>
          <h3>内容状态</h3>
          <table className="overview-table" aria-label="内容状态">
            <thead>
              <tr>
                <th scope="col">类型</th>
                <th scope="col">已公开</th>
                <th scope="col">有草稿</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(labels) as OverviewKind[]).map((kind) => (
                <tr key={kind}>
                  <th scope="row">{labels[kind]}</th>
                  <td>{view.data.content[kind].published}</td>
                  <td>{view.data.content[kind].drafts}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            <small>
              已公开内容仍可有尚未发布的修改，因此同一条内容可能同时计入两列。
            </small>
          </p>
          <h3>待处理</h3>
          <ul aria-label="待处理数量">
            <li>待审核评论：{view.data.pending.comments}</li>
            <li>待审核友链：{view.data.pending.friends}</li>
            <li>待执行定时发布：{view.data.pending.schedules}</li>
          </ul>
          <h3>即将执行的定时发布</h3>
          {view.data.scheduled.length ? (
            <ul aria-label="最近定时发布">
              {view.data.scheduled.map((job) => (
                <li key={job.id}>
                  {job.title} · {date.format(job.runAt)}
                </li>
              ))}
            </ul>
          ) : (
            <p>暂无待执行的定时发布。</p>
          )}
          <h3>最近编辑</h3>
          {view.data.recent.length ? (
            <ul aria-label="最近编辑">
              {view.data.recent.map((item) => (
                <li key={item.id}>
                  {labels[item.kind]} · {item.title} ·{" "}
                  {date.format(item.updatedAt)}
                </li>
              ))}
            </ul>
          ) : (
            <p>暂无编辑记录。</p>
          )}
          <p>
            <small>
              以上时间为北京时间。静态发布状态来自静态重建记录；备份状态未接入工作台，不显示推测状态。
            </small>
          </p>
        </>
      )}
    </section>
  );
}
