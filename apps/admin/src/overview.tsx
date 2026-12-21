import { useEffect, useState } from "react";
import type {
  AdminOverview,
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

type State =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      data: AdminOverview;
    };
interface Props {
  request: <T>(url: string, options?: RequestInit) => Promise<T>;
  onUnauthorized: (value: null) => void;
}
export default function Overview({ request, onUnauthorized }: Props) {
  const [view, setView] = useState<State>({ status: "loading" });
  const [refresh, setRefresh] = useState(0);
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
              以上时间为北京时间。图床连通性与备份状态未接入工作台，不显示推测状态。
            </small>
          </p>
        </>
      )}
    </section>
  );
}
