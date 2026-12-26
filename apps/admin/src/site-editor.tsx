import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  decorAssets,
  parsePortalSettings,
  portalDefaults,
} from "../../../src/lib/site-contract";
import type { PortalSettings } from "../../../src/lib/site-contract";

type Policy = { comments: boolean; friends: boolean; likes: boolean };
type State = {
  revision: number;
  publishedRevision: number | null;
  settings: PortalSettings;
};
type History = { revision: number; updatedAt: number };
type Tab = "site" | "profile" | "home" | "anniversary" | "music";
const labels: Record<Tab, string> = {
  site: "常规与搜索",
  profile: "个人资料",
  home: "首页",
  anniversary: "纪念日",
  music: "播放器",
};

export default function SiteEditor({
  csrf,
  request,
  onUnauthorized,
  onDirty,
}: {
  csrf: string;
  request: <T>(path: string, options?: RequestInit) => Promise<T>;
  onUnauthorized: () => void;
  onDirty: (flag: boolean) => void;
}) {
  const [current, setCurrent] = useState<State | null>(null);
  const [settings, setSettings] = useState<PortalSettings | null>(null);
  const [history, setHistory] = useState<History[]>([]);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [tab, setTab] = useState<Tab>("site");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState({ text: "", error: false });
  const route = "/site-settings";
  const dirty =
    current !== null &&
    settings !== null &&
    JSON.stringify(current.settings) !== JSON.stringify(settings);
  function fail(error: unknown) {
    if (error instanceof Error && "status" in error && error.status === 401)
      onUnauthorized();
    setFeedback({
      text: error instanceof Error ? error.message : "无法加载站点设置",
      error: true,
    });
  }
  async function reload(keepEdits = false) {
    const [state, revisions, controls] = await Promise.all([
      request<{ data: State }>(route),
      request<{ data: History[] }>(route + "/history"),
      request<{ data: Policy }>("/interactions/policy"),
    ]);
    setCurrent(state.data);
    if (!keepEdits) setSettings(state.data.settings);
    setHistory(revisions.data);
    setPolicy(controls.data);
  }
  useEffect(() => {
    void reload().catch(fail);
  }, [request]);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  function send<T>(path: string, method: string, data: unknown) {
    return request<T>(path, {
      method,
      headers: { "Content-Type": "application/json", "x-csrf-token": csrf },
      body: JSON.stringify(data),
    });
  }
  async function apply(action: () => Promise<void>, message: string) {
    if (busy) return;
    setBusy(true);
    setFeedback({ text: "", error: false });
    try {
      await action();
      setFeedback({ text: message, error: false });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }
  if (!current || !settings)
    return (
      <section aria-label="站点设置">
        <h2>站点设置</h2>
        <p role={feedback.error ? "alert" : "status"}>
          {feedback.text || "正在读取设置…"}
        </p>
      </section>
    );
  const core = settings;
  function root<K extends keyof PortalSettings>(
    key: K,
    value: PortalSettings[K],
  ) {
    setSettings((previous) =>
      previous ? { ...previous, [key]: value } : previous,
    );
  }
  function section<
    K extends "profile" | "home" | "anniversary" | "music",
    V extends keyof PortalSettings[K],
  >(group: K, key: V, value: PortalSettings[K][V]) {
    setSettings((previous) =>
      previous
        ? { ...previous, [group]: { ...previous[group], [key]: value } }
        : previous,
    );
  }
  const word = (
    label: string,
    value: string,
    cb: (value: string) => void,
    options: { type?: string; max?: number; required?: boolean } = {},
  ) => (
    <label>
      {label}
      <input
        type={options.type || "text"}
        value={value}
        maxLength={options.max ?? 220}
        required={options.required}
        onChange={(e) => cb(e.currentTarget.value)}
      />
    </label>
  );
  const toggle = (
    label: string,
    value: boolean,
    cb: (value: boolean) => void,
  ) => (
    <label className="site-toggle">
      <input
        type="checkbox"
        checked={value}
        onChange={(e) => cb(e.currentTarget.checked)}
      />
      {label}
    </label>
  );
  function choose<T extends string>(
    label: string,
    value: T,
    choices: readonly T[],
    cb: (value: T) => void,
    human?: Record<T, string>,
  ) {
    return (
      <label>
        {label}
        <select value={value} onChange={(e) => cb(e.currentTarget.value as T)}>
          {choices.map((key) => (
            <option key={key} value={key}>
              {human?.[key] ?? key}
            </option>
          ))}
        </select>
      </label>
    );
  }
  const num = (
    label: string,
    value: number,
    min: number,
    max: number,
    cb: (value: number) => void,
  ) => (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        required
        value={value}
        onChange={(e) => cb(Number(e.currentTarget.value))}
      />
    </label>
  );
  function changeTrack(
    index: number,
    field: Partial<PortalSettings["music"]["tracks"][number]>,
  ) {
    section(
      "music",
      "tracks",
      core.music.tracks.map((item, i) =>
        i === index ? { ...item, ...field } : item,
      ),
    );
  }
  function moveTrack(index: number, direction: number) {
    const next = [...core.music.tracks],
      other = index + direction;
    if (other < 0 || other >= next.length) return;
    [next[index], next[other]] = [next[other], next[index]];
    section("music", "tracks", next);
  }
  const panes: Record<Tab, ReactNode> = {
    site: (
      <>
        {word("网站名称", core.siteName, (value) => root("siteName", value), {
          max: 45,
          required: true,
        })}
        {word("网站简称", core.shortName, (value) => root("shortName", value), {
          max: 35,
          required: true,
        })}
        {word("网站源地址", core.origin, (value) => root("origin", value), {
          type: "url",
          required: true,
          max: 300,
        })}
        {word(
          "SEO 描述",
          core.description,
          (value) => root("description", value),
          { max: 240, required: true },
        )}
        {choose(
          "默认主题",
          core.theme,
          ["system", "light", "dark"],
          (value) => root("theme", value),
          { system: "跟随系统", light: "浅色", dark: "深色" },
        )}
        {choose(
          "浏览器图标",
          core.favicon,
          ["leaf", "favicon-32", "favicon-180", "favicon-512"],
          (value) => root("favicon", value),
        )}
        {choose("默认分享图片", core.shareImage, decorAssets, (value) =>
          root("shareImage", value),
        )}
        {num("版权年份", core.copyrightYear, 2000, 2100, (value) =>
          root("copyrightYear", value),
        )}
        {word("ICP备案号", core.icp, (value) => root("icp", value), {
          max: 44,
        })}
        {word("公安备案号", core.police, (value) => root("police", value), {
          max: 44,
        })}
        {toggle("启用搜索", core.search, (value) => root("search", value))}
        {toggle("启用 RSS", core.rss, (value) => root("rss", value))}
        {toggle("启用 Sitemap", core.sitemap, (value) =>
          root("sitemap", value),
        )}
        {word(
          "维护提示（留空不展示）",
          core.maintenanceNotice,
          (value) => root("maintenanceNotice", value),
          { max: 160 },
        )}
      </>
    ),
    profile: (
      <>
        {word(
          "显示名称",
          core.profile.name,
          (value) => section("profile", "name", value),
          { max: 45, required: true },
        )}
        {word(
          "首页个人简介",
          core.profile.intro,
          (value) => section("profile", "intro", value),
          { max: 160, required: true },
        )}
        <label>
          关于页面正文
          <textarea
            maxLength={6000}
            rows={7}
            value={core.profile.about}
            onChange={(e) => section("profile", "about", e.currentTarget.value)}
          />
        </label>
        {choose("关于页插画", core.profile.illustration, decorAssets, (value) =>
          section("profile", "illustration", value),
        )}
        {word(
          "GitHub 地址",
          core.profile.github,
          (value) => section("profile", "github", value),
          { type: "url", required: true, max: 300 },
        )}
        {toggle("显示已确认的公开联系入口", core.profile.showContact, (value) =>
          section("profile", "showContact", value),
        )}
        {word(
          "已确认的 HTTPS 联系地址",
          core.profile.contactUrl,
          (value) => section("profile", "contactUrl", value),
          { type: "url", max: 300 },
        )}
      </>
    ),
    home: (
      <>
        {core.home.greetings.map((line, i) => (
          <div key={i}>
            {word(
              ["夜间问候", "早晨问候", "下午问候", "晚上问候"][i],
              line,
              (value) => {
                const next = [
                  ...core.home.greetings,
                ] as PortalSettings["home"]["greetings"];
                next[i] = value;
                section("home", "greetings", next);
              },
              { max: 55, required: true },
            )}
          </div>
        ))}
        {choose("桌面主横幅", core.home.desktop, decorAssets, (value) =>
          section("home", "desktop", value),
        )}
        {choose("手机主横幅", core.home.mobile, decorAssets, (value) =>
          section("home", "mobile", value),
        )}
        {choose("备用横幅", core.home.alternate, decorAssets, (value) =>
          section("home", "alternate", value),
        )}
        {toggle("先显示备用横幅", core.home.alternateFirst, (value) =>
          section("home", "alternateFirst", value),
        )}
        {word(
          "精选作品标识（空格分隔）",
          core.home.featuredWorks.join(" "),
          (value) => section("home", "featuredWorks", value.split(/\s+/)),
          { max: 150 },
        )}
        {num("最近博客数量", core.home.recentBlogs, 0, 10, (value) =>
          section("home", "recentBlogs", value),
        )}
        {toggle("显示最新朋友圈", core.home.recentMoments, (value) =>
          section("home", "recentMoments", value),
        )}
        {num("更新日志数量", core.home.updates, 0, 6, (value) =>
          section("home", "updates", value),
        )}
        {word(
          "精选标签（空格分隔）",
          core.home.tags.join(" "),
          (value) => section("home", "tags", value.split(/\s+/)),
          { max: 350 },
        )}
      </>
    ),
    anniversary: (
      <>
        <p>演示日期只在默认本地体验保留，不能当作真实私人纪念日发布。</p>
        {word(
          "纪念日名称",
          core.anniversary.name,
          (value) => section("anniversary", "name", value),
          { max: 45, required: true },
        )}
        {choose(
          "计时方式",
          core.anniversary.mode,
          ["elapsed", "countdown"],
          (value) => section("anniversary", "mode", value),
          { elapsed: "累计天数", countdown: "倒计时" },
        )}
        {word(
          "开始日期",
          core.anniversary.since,
          (value) => section("anniversary", "since", value),
          { type: "date" },
        )}
        {word(
          "目标日期",
          core.anniversary.target,
          (value) => section("anniversary", "target", value),
          { type: "date" },
        )}
        {word(
          "IANA 时区",
          core.anniversary.zone,
          (value) => section("anniversary", "zone", value),
          { max: 45, required: true },
        )}
        {toggle("包含当天", core.anniversary.inclusive, (value) =>
          section("anniversary", "inclusive", value),
        )}
        {toggle("此日期是演示", core.anniversary.demonstration, (value) =>
          section("anniversary", "demonstration", value),
        )}
        {toggle("日期获准公开", core.anniversary.public, (value) =>
          section("anniversary", "public", value),
        )}
        {toggle("首页显示", core.anniversary.showOnHome, (value) =>
          section("anniversary", "showOnHome", value),
        )}
        {choose("纪念日插画", core.anniversary.figure, decorAssets, (value) =>
          section("anniversary", "figure", value),
        )}
      </>
    ),
    music: (
      <>
        <p>
          本地候选仅使用仓库现有三首音频。不允许未经许可上传或接入第三方音乐。
        </p>
        {choose(
          "默认播放方式",
          core.music.mode,
          ["sequential", "shuffle", "loop"],
          (value) => section("music", "mode", value),
          { sequential: "顺序", shuffle: "随机", loop: "单曲循环" },
        )}
        <div className="site-track-list">
          {core.music.tracks.map((track, index) => (
            <fieldset key={track.src}>
              <legend>曲目 {index + 1}</legend>
              {word(
                "曲名",
                track.title,
                (value) => changeTrack(index, { title: value }),
                { max: 80, required: true },
              )}
              {word(
                "作者",
                track.author,
                (value) => changeTrack(index, { author: value }),
                { max: 80, required: true },
              )}
              {choose("封面", track.cover, decorAssets, (value) =>
                changeTrack(index, { cover: value }),
              )}
              {toggle("启用曲目", track.enabled, (value) =>
                changeTrack(index, { enabled: value }),
              )}
              <button
                type="button"
                disabled={index === 0}
                onClick={() => moveTrack(index, -1)}
              >
                上移
              </button>{" "}
              <button
                type="button"
                disabled={index + 1 === core.music.tracks.length}
                onClick={() => moveTrack(index, 1)}
              >
                下移
              </button>
            </fieldset>
          ))}
        </div>
        {!core.music.tracks.length && (
          <button
            type="button"
            onClick={() =>
              section(
                "music",
                "tracks",
                structuredClone(portalDefaults.music.tracks),
              )
            }
          >
            恢复原始曲目选择
          </button>
        )}
      </>
    ),
  };
  return (
    <section className="site-editor" aria-label="站点设置">
      <h2>站点设置</h2>
      <p>
        配置支持草稿。发布后由本机静态重建读取公开快照，不直接改
        DNS、正式站或备份资源。
      </p>
      <div className="actions" aria-label="设置分类">
        {(Object.keys(labels) as Tab[]).map((key) => (
          <button
            key={key}
            type="button"
            disabled={busy}
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
          >
            {labels[key]}
          </button>
        ))}
      </div>
      <p
        role={feedback.error ? "alert" : "status"}
        className={feedback.error ? "error" : "feedback"}
      >
        {feedback.text}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void apply(async () => {
            const copy = structuredClone(core);
            copy.home.featuredWorks = copy.home.featuredWorks.filter(Boolean);
            copy.home.tags = copy.home.tags.filter(Boolean);
            await send(route, "PUT", {
              revision: current.revision,
              settings: parsePortalSettings(copy),
            });
            await reload();
          }, "站点草稿已保存");
        }}
      >
        <fieldset disabled={busy}>
          <legend>{labels[tab]}</legend>
          <div className="site-fields">{panes[tab]}</div>
        </fieldset>
        <div className="actions">
          <button type="submit" disabled={!dirty || busy}>
            保存站点草稿
          </button>
          <button
            type="button"
            disabled={
              dirty || busy || current.revision === current.publishedRevision
            }
            onClick={() =>
              void apply(async () => {
                await send(route + "/publish", "POST", {
                  revision: current.revision,
                });
                await reload();
              }, "已发布站点设置快照；请在概览查看静态站发布状态。")
            }
          >
            发布站点设置
          </button>
        </div>
      </form>
      {policy && (
        <fieldset className="site-policies" disabled={busy}>
          <legend>动态权限（即时应用）</legend>
          {(["comments", "likes", "friends"] as const).map((key) => (
            <div key={key}>
              {toggle(
                {
                  comments: "开放评论",
                  likes: "开启真实点赞",
                  friends: "开放友链申请",
                }[key],
                policy[key],
                (value) =>
                  void apply(async () => {
                    await send("/interactions/policy/" + key, "PUT", {
                      enabled: value,
                    });
                    setPolicy({ ...policy, [key]: value });
                  }, "互动权限已更新"),
              )}
            </div>
          ))}
        </fieldset>
      )}
      <details>
        <summary>修订历史</summary>
        <p>
          当前草稿：{current.revision}；最近发布：
          {current.publishedRevision ?? "未发布"}
        </p>
        <ul>
          {history.map((item) => (
            <li key={item.revision}>
              修订 {item.revision}{" "}
              <button
                type="button"
                disabled={dirty || busy || item.revision === current.revision}
                onClick={() =>
                  void apply(async () => {
                    await send(route + "/restore", "POST", {
                      revision: current.revision,
                      source: item.revision,
                    });
                    await reload();
                  }, "已恢复为新草稿，公开设置未改变")
                }
              >
                恢复为草稿
              </button>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
