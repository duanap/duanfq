import MomentsFields from "./moments-fields";
import SiteEditor from "./site-editor";
import PublishTime from "./publish-time";
import MediaLibrary from "./media-library";
import DraftImageUpload from "./draft-image-upload";
import Moderation from "./moderation";
import Overview from "./overview";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { createRoot } from "react-dom/client";
import ReactMarkdown from "react-markdown";
import WorksFields, {
  isWorksKind,
  preparedWorksMarkdown,
} from "./works-fields";
import "./style.css";

const kinds = [
  ["post", "博客"],
  ["moment", "朋友圈"],
  ["project", "作品"],
  ["project-changelog", "更新日志"],
  ["tag", "标签"],
  ["category", "分类"],
  ["link", "好站链接"],
  ["link-category", "好站分类"],
  ["media", "媒体资料"],
  ["music", "音乐"],
  ["anniversary", "纪念日"],
  ["home", "首页"],
  ["profile", "个人简介"],
  ["site", "站点配置"],
] as const;
type Kind = (typeof kinds)[number][0];
interface Article {
  id: number;
  kind: Kind;
  slug: string;
  title: string;
  markdown: string;
  revision: number;
  updatedAt: number;
}
interface Revision {
  revision: number;
  slug: string;
  title: string;
  markdown: string;
  createdAt: number;
}
interface Form {
  title: string;
  slug: string;
  markdown: string;
}
interface List<T> {
  data: T[];
  pagination: { page: number; hasMore: boolean; limit: number };
}
class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const base = "/api/v1/admin";
const empty = (): Form => ({ title: "", slug: "", markdown: "" });
async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(base + url, {
    ...options,
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json", ...options.headers },
  });
  if (response.status === 204) return undefined as T;
  const payload = (await response.json()) as
    T | { error?: { message?: string } };
  if (!response.ok)
    throw new ApiError(
      response.status,
      (payload as { error?: { message?: string } }).error?.message ??
        "暂时无法请求后台",
    );
  return payload as T;
}
function App() {
  const [csrf, setCsrf] = useState<string | null | undefined>(undefined);
  const [tab, setTab] = useState<Kind>("post");
  const [overview, setOverview] = useState(false);
  const [moderation, setModeration] = useState(false);
  const [media, setMedia] = useState(false);
  const [siteSettings, setSiteSettings] = useState(false);
  const [siteDirty, setSiteDirty] = useState(false);
  const [data, setData] = useState<Article[]>([]);
  const [entry, setEntry] = useState<Article | null>(null);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [form, setForm] = useState<Form>(empty);
  const [history, setHistory] = useState<Revision[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState({ message: "", error: false });
  const [confirm, setConfirm] = useState<
    "publish" | "withdraw" | "delete" | null
  >(null);
  const [preview, setPreview] = useState(false);
  const [momentReady, setMomentReady] = useState(false);
  const publishingBlocked = tab === "moment" && !momentReady;
  const [workFilters, setWorkFilters] = useState({
    project: "",
    version: "",
    order: "",
  });
  const query = new URLSearchParams({ kind: tab, page: String(page) });
  if (tab === "project-changelog")
    for (const [k, v] of Object.entries(workFilters)) if (v) query.set(k, v);
  const listQuery = "/content?" + query.toString();
  const changed = entry
    ? form.title !== entry.title ||
      form.slug !== entry.slug ||
      form.markdown !== entry.markdown
    : Boolean(form.title || form.slug || form.markdown);
  function status(message: string, error = false) {
    setInfo({ message, error });
  }
  function handle(error: unknown) {
    if (error instanceof ApiError && error.status === 401) setCsrf(null);
    status(error instanceof Error ? error.message : "暂时无法请求后台", true);
  }
  useEffect(() => {
    let active = true;
    request<{ data: { csrf: string } }>("/session")
      .then(({ data }) => {
        if (active) setCsrf(data.csrf);
      })
      .catch((error) => {
        if (!active) return;
        setCsrf(null);
        if (!(error instanceof ApiError && error.status === 401)) handle(error);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!csrf || overview || moderation || media || siteSettings) return;
    let active = true;
    request<List<Article>>(listQuery)
      .then((result) => {
        if (active) {
          setData(result.data);
          setMore(result.pagination.hasMore);
        }
      })
      .catch((error) => {
        if (active) handle(error);
      });
    return () => {
      active = false;
    };
  }, [listQuery, csrf, overview, moderation, media, siteSettings]);

  function reset(state?: Article) {
    setEntry(state ?? null);
    setForm(
      state
        ? { title: state.title, slug: state.slug, markdown: state.markdown }
        : empty(),
    );
    setHistory(null);
    setPreview(false);
    setConfirm(null);
  }
  function permitChange() {
    return (!changed && !siteDirty) || window.confirm("放弃未保存的修改？");
  }
  async function write<T>(
    suffix: string,
    method: string,
    body?: unknown,
  ): Promise<T> {
    return request<T>(suffix, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(csrf ? { "x-csrf-token": csrf } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }
  async function action(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    status("");
    try {
      await fn();
    } catch (error) {
      handle(error);
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    const result = await request<List<Article>>(listQuery);
    setData(result.data);
    setMore(result.pagination.hasMore);
  }
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const dom = event.currentTarget,
      values = new FormData(dom);
    await action(async () => {
      try {
        const { data } = await write<{ data: { csrf: string } }>(
          "/login",
          "POST",
          {
            username: values.get("username"),
            password: values.get("password"),
          },
        );
        setCsrf(data.csrf);
      } finally {
        dom.reset();
      }
    });
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await action(async () => {
      const draft = isWorksKind(tab)
        ? {
            ...form,
            markdown: preparedWorksMarkdown(tab, form.title, form.markdown),
          }
        : form;
      const result = entry
        ? await write<{ data: Article }>(`/content/${entry.id}`, "PATCH", {
            ...draft,
            revision: entry.revision,
          })
        : await write<{ data: Article }>("/content", "POST", {
            ...draft,
            kind: tab,
          });
      reset(result.data);
      await refresh();
      status("草稿已保存");
    });
  }
  async function loadHistory() {
    if (!entry) return;
    const { data } = await request<{ data: Revision[] }>(
      `/content/${entry.id}/revisions`,
    );
    setHistory(data);
  }
  async function publish(task: "publish" | "withdraw" | "delete") {
    if (!entry || changed || (task === "publish" && publishingBlocked)) return;
    await action(async () => {
      await write(`/content/${entry.id}/${task}`, "POST", {
        revision: entry.revision,
      });
      if (task === "delete") reset();
      setConfirm(null);
      await refresh();
      status(
        task === "publish"
          ? "已更新 API 发布快照。静态候选需通过联合发布构建。"
          : task === "withdraw"
            ? "已撤下发布快照"
            : "已删除草稿",
      );
    });
  }
  const message = (
    <p
      role={info.error ? "alert" : "status"}
      className={info.error ? "error" : "feedback"}
    >
      {info.message}
    </p>
  );
  if (csrf === undefined)
    return (
      <main className="signin">
        <h1>门户内容管理</h1>
        <p role="status">正在读取会话…</p>
      </main>
    );
  if (!csrf)
    return (
      <main className="signin">
        <h1>门户内容管理</h1>
        <form onSubmit={login}>
          <label>
            用户名
            <input
              name="username"
              required
              maxLength={32}
              autoComplete="username"
            />
          </label>
          <label>
            口令
            <input
              name="password"
              required
              maxLength={256}
              type="password"
              autoComplete="current-password"
            />
          </label>
          <button disabled={busy} type="submit">
            登录
          </button>
        </form>
        {message}
      </main>
    );

  return (
    <main className="admin">
      <header>
        <h1>门户内容管理</h1>
        <button
          disabled={busy}
          onClick={() => {
            if (permitChange())
              void action(async () => {
                await write("/logout", "POST");
                reset();
                setData([]);
                setCsrf(null);
              });
          }}
        >
          退出登录
        </button>
      </header>
      <nav aria-label="内容类型">
        <button
          disabled={busy}
          aria-pressed={overview}
          onClick={() => {
            if (!overview && permitChange()) {
              reset();
              setOverview(true);
              setModeration(false);
              setSiteSettings(false);
              setMedia(false);
              status("");
            }
          }}
        >
          工作台
        </button>
        {kinds.map(([kind, name]) => (
          <button
            key={kind}
            disabled={busy}
            aria-pressed={
              !overview &&
              !moderation &&
              !media &&
              !siteSettings &&
              tab === kind
            }
            onClick={() => {
              if (
                (overview ||
                  moderation ||
                  media ||
                  siteSettings ||
                  tab !== kind) &&
                permitChange()
              ) {
                setModeration(false);
                setSiteSettings(false);
                setMedia(false);
                setOverview(false);
                setTab(kind);
                setData([]);
                setMore(false);
                setPage(1);
                reset();
                status("");
              }
            }}
          >
            {name}
          </button>
        ))}
        <button
          disabled={busy}
          aria-pressed={moderation}
          onClick={() => {
            if (!moderation && permitChange()) {
              reset();
              setOverview(false);
              setModeration(true);
              setSiteSettings(false);
              setMedia(false);
              status("");
            }
          }}
        >
          访客互动
        </button>
        <button
          disabled={busy}
          aria-pressed={media}
          onClick={() => {
            if (!media && permitChange()) {
              reset();
              setModeration(false);
              setOverview(false);
              setMedia(true);
              setSiteSettings(false);
              status("");
            }
          }}
        >
          媒体库
        </button>
        <button
          disabled={busy}
          aria-pressed={siteSettings}
          onClick={() => {
            if (!siteSettings && permitChange()) {
              reset();
              setMedia(false);
              setModeration(false);
              setOverview(false);
              setSiteSettings(true);
              status("");
            }
          }}
        >
          站点设置
        </button>
      </nav>
      {message}
      {overview ? (
        <Overview request={request} onUnauthorized={setCsrf} />
      ) : siteSettings ? (
        <SiteEditor
          csrf={csrf}
          request={request}
          onUnauthorized={() => setCsrf(null)}
          onDirty={setSiteDirty}
        />
      ) : media ? (
        <MediaLibrary
          csrf={csrf}
          request={request}
          onUnauthorized={() => setCsrf(null)}
        />
      ) : moderation ? (
        <Moderation
          csrf={csrf}
          request={request}
          onUnauthorized={() => setCsrf(null)}
        />
      ) : (
        <div className="workspace">
          <section className="entries" aria-label="草稿列表">
            {tab === "project-changelog" && (
              <form
                aria-label="作品日志筛选"
                onSubmit={(event) => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  setPage(1);
                  setWorkFilters({
                    project: String(fields.get("project") ?? "").trim(),
                    version: String(fields.get("version") ?? "").trim(),
                    order: String(fields.get("order") ?? ""),
                  });
                }}
              >
                <label>
                  按所属作品筛选
                  <input
                    name="project"
                    maxLength={96}
                    pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                  />
                </label>
                <label>
                  按更新版本筛选
                  <input name="version" maxLength={80} />
                </label>
                <label>
                  日志排序方式
                  <select name="order">
                    <option value="">按最近编辑</option>
                    <option value="date">按发布日期</option>
                  </select>
                </label>
                <button type="submit">筛选日志</button>
                <button
                  type="reset"
                  onClick={() => {
                    setPage(1);
                    setWorkFilters({ project: "", version: "", order: "" });
                  }}
                >
                  清除筛选
                </button>
              </form>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (permitChange()) {
                  reset();
                  status("");
                }
              }}
            >
              新建草稿
            </button>
            <ul>
              {data.map((row) => (
                <li key={row.id}>
                  <button
                    className="row"
                    disabled={busy}
                    aria-pressed={entry?.id === row.id}
                    onClick={() => {
                      if (entry?.id !== row.id && permitChange())
                        void action(async () => {
                          const result = await request<{ data: Article }>(
                            `/content/${row.id}`,
                          );
                          reset(result.data);
                        });
                    }}
                  >
                    <span>{row.title}</span>
                    <small>{row.slug}</small>
                  </button>
                </li>
              ))}
            </ul>
            {!data.length && <p>这一页没有草稿</p>}
            <div className="actions">
              <button
                disabled={busy || page === 1}
                onClick={() => setPage(page - 1)}
              >
                上一页
              </button>
              <span>第 {page} 页</span>
              <button
                disabled={busy || !more}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </button>
            </div>
          </section>
          <section aria-label="内容编辑">
            <h2>{entry ? "编辑草稿" : "新建草稿"}</h2>
            {entry && (
              <p>
                <small>当前修订 {entry.revision}</small>
              </p>
            )}
            <form onSubmit={save}>
              <fieldset disabled={busy}>
                <label>
                  标题
                  <input
                    required
                    maxLength={160}
                    value={form.title}
                    onChange={(event) =>
                      setForm({ ...form, title: event.currentTarget.value })
                    }
                  />
                </label>
                <label>
                  链接标识
                  <input
                    required
                    pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                    maxLength={96}
                    readOnly={Boolean(entry && isWorksKind(tab))}
                    value={form.slug}
                    onChange={(event) =>
                      setForm({ ...form, slug: event.currentTarget.value })
                    }
                  />
                </label>
                {tab === "moment" ? (
                  <>
                    <MomentsFields
                      key={entry?.id ?? "new-moment"}
                      value={form.markdown}
                      onChange={(markdown) => setForm({ ...form, markdown })}
                      disabled={busy}
                      onValidityChange={setMomentReady}
                    />
                    <DraftImageUpload
                      key={`moment-media-${entry?.id ?? "new"}`}
                      csrf={csrf}
                      request={request}
                      onUnauthorized={() => setCsrf(null)}
                    />
                  </>
                ) : isWorksKind(tab) ? (
                  <WorksFields
                    key={tab}
                    kind={tab}
                    raw={form.markdown}
                    onChange={(markdown) => setForm({ ...form, markdown })}
                  />
                ) : (
                  <>
                    <div className="actions">
                      <button
                        type="button"
                        aria-pressed={!preview}
                        onClick={() => setPreview(false)}
                      >
                        编辑 Markdown
                      </button>
                      <button
                        type="button"
                        aria-pressed={preview}
                        onClick={() => setPreview(true)}
                      >
                        预览
                      </button>
                    </div>
                    {preview ? (
                      <article className="preview">
                        <ReactMarkdown skipHtml disallowedElements={["img"]}>
                          {form.markdown}
                        </ReactMarkdown>
                      </article>
                    ) : (
                      <label>
                        Markdown 内容
                        <textarea
                          maxLength={65536}
                          rows={13}
                          value={form.markdown}
                          onChange={(event) =>
                            setForm({
                              ...form,
                              markdown: event.currentTarget.value,
                            })
                          }
                        />
                      </label>
                    )}
                  </>
                )}
                <div className="actions">
                  <button
                    className="primary"
                    disabled={busy || Boolean(entry && !changed)}
                    type="submit"
                  >
                    保存草稿
                  </button>
                  {entry && (
                    <>
                      <button
                        disabled={busy || changed || publishingBlocked}
                        type="button"
                        onClick={() => setConfirm("publish")}
                      >
                        发布快照
                      </button>
                      <button
                        disabled={busy || changed}
                        type="button"
                        onClick={() => setConfirm("withdraw")}
                      >
                        下架
                      </button>
                      <button
                        disabled={busy}
                        type="button"
                        onClick={() => void action(loadHistory)}
                      >
                        修订历史
                      </button>
                      <button
                        disabled={busy || changed}
                        type="button"
                        onClick={() => setConfirm("delete")}
                      >
                        删除
                      </button>
                    </>
                  )}
                </div>
              </fieldset>
            </form>
            {entry && (
              <PublishTime
                key={entry.id}
                id={entry.id}
                revision={entry.revision}
                dirty={changed || publishingBlocked}
                csrf={csrf}
                request={request}
                onUnauthorized={() => setCsrf(null)}
              />
            )}
            {confirm && (
              <section className="confirmation" aria-label="确认操作">
                <p>
                  {confirm === "publish"
                    ? "确认发布当前已保存的草稿版本？"
                    : confirm === "withdraw"
                      ? "确认下架已发布内容？编辑中的草稿会保留。"
                      : "确认删除这份草稿并撤回已发布内容？"}
                </p>
                <button
                  disabled={busy}
                  type="button"
                  onClick={() => void publish(confirm)}
                >
                  确认
                </button>
                <button
                  disabled={busy}
                  type="button"
                  onClick={() => setConfirm(null)}
                >
                  取消
                </button>
              </section>
            )}
            {history && (
              <section aria-label="修订历史">
                <h3>修订历史</h3>
                <ul>
                  {history.map((row) => (
                    <li key={row.revision}>
                      <span>
                        {row.revision} · {row.title}
                      </span>{" "}
                      <button
                        disabled={
                          busy || changed || entry?.revision === row.revision
                        }
                        onClick={() =>
                          void action(async () => {
                            if (!entry) return;
                            const result = await write<{ data: Article }>(
                              `/content/${entry.id}/restore`,
                              "POST",
                              { revision: entry.revision, from: row.revision },
                            );
                            reset(result.data);
                            await refresh();
                            status("已恢复为新的草稿版本");
                          })
                        }
                      >
                        恢复为草稿
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
const target = document.getElementById("app");
if (target) createRoot(target).render(<App />);
