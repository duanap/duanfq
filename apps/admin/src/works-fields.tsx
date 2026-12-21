import type { ReactNode } from "react";

export type WorksKind = "project" | "project-changelog";
export const isWorksKind = (kind: string): kind is WorksKind =>
  kind === "project" || kind === "project-changelog";

type ValueMap = Record<string, unknown>;
type Parameter = { label: string; values: string[] };

const commonAssets = "例如 polytour、board、cards；使用已有资源键，不粘贴 URL";
const workDefaults = {
  name: "",
  translatedName: "",
  summary: "",
  description: "",
  category: "游戏开发",
  group: "game",
  catalog: true,
  featuredOrder: null,
  listLabel: "",
  sort: 1,
  visible: true,
  gallery: [],
  specs: [],
  techStack: [],
  parameters: [],
  status: null,
  version: null,
  github: null,
  online: null,
  download: null,
  publishedAt: null,
  updatedAt: null,
  seoTitle: null,
  seoDescription: null,
  icon: "",
  homepageArt: "",
};
const logDefaults = {
  project: "",
  version: null,
  date: null,
  description: "",
  markdown: "",
  type: "更新",
  homeOrder: null,
  formal: false,
  releaseUrl: null,
  sort: 1,
  legacyNumber: null,
};

function parse(raw: string, kind: WorksKind): ValueMap | null {
  const defaults = kind === "project" ? workDefaults : logDefaults;
  if (!raw.trim()) return { ...defaults };
  try {
    const candidate: unknown = JSON.parse(raw);
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
      return null;
    const row = candidate as ValueMap;
    if (Object.keys(row).some((key) => !Object.hasOwn(defaults, key)))
      return null;
    return { ...defaults, ...row };
  } catch {
    return null;
  }
}
const valueOf = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";
const linesOf = (value: unknown) =>
  Array.isArray(value) ? value.map(valueOf) : [];
const clean = (data: unknown) =>
  linesOf(data)
    .map((x) => x.trim())
    .filter(Boolean);
const parameterOf = (value: unknown): Parameter[] =>
  Array.isArray(value)
    ? value.map((entry) => {
        const p = entry && typeof entry === "object" ? (entry as ValueMap) : {};
        return { label: valueOf(p.label), values: linesOf(p.values) };
      })
    : [];

export function preparedWorksMarkdown(
  kind: WorksKind,
  title: string,
  raw: string,
) {
  const data = parse(raw, kind);
  if (!data) throw new Error("修复作品结构化字段后再保存");
  if (kind === "project") {
    data.translatedName = title.trim();
    for (const key of ["gallery", "specs", "techStack"])
      data[key] = clean(data[key]);
    data.parameters = parameterOf(data.parameters).map((p) => ({
      label: p.label.trim(),
      values: clean(p.values),
    }));
    if (
      !valueOf(data.name).trim() ||
      !valueOf(data.summary).trim() ||
      !linesOf(data.gallery).length ||
      !linesOf(data.specs).length ||
      parameterOf(data.parameters).some((p) => !p.label || !p.values.length)
    ) {
      throw new Error(
        "作品名称、简介、画廊及正文概述必填；自定义参数必须同时填写名称和值",
      );
    }
    const first = linesOf(data.gallery)[0];
    data.icon = valueOf(data.icon).trim() || first;
    data.homepageArt = valueOf(data.homepageArt).trim() || first;
    data.listLabel =
      valueOf(data.listLabel).trim() || valueOf(data.summary).trim();
  } else if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(valueOf(data.project)) ||
    !valueOf(data.description).trim()
  ) {
    throw new Error("请填写有效作品链接标识与日志摘要");
  }
  return JSON.stringify(data, null, 2);
}

export default function WorksFields({
  kind,
  raw,
  onChange,
}: {
  kind: WorksKind;
  raw: string;
  onChange: (next: string) => void;
}) {
  const data = parse(raw, kind);
  if (!data) {
    return (
      <label>
        修复结构化 JSON
        <textarea
          rows={12}
          maxLength={65536}
          required
          value={raw}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
      </label>
    );
  }
  const set = (key: string, value: unknown) =>
    onChange(JSON.stringify({ ...data, [key]: value }, null, 2));
  const field = (
    key: string,
    label: string,
    limit: number,
    options: {
      optional?: boolean;
      required?: boolean;
      type?: string;
      placeholder?: string;
      pattern?: string;
      readOnly?: boolean;
    } = {},
  ) => (
    <label>
      {label}
      <input
        type={options.type ?? "text"}
        value={valueOf(data[key])}
        maxLength={limit}
        required={options.required}
        placeholder={options.placeholder}
        pattern={options.pattern}
        readOnly={options.readOnly}
        onChange={(e) =>
          set(
            key,
            options.optional && !e.currentTarget.value
              ? null
              : e.currentTarget.value,
          )
        }
      />
    </label>
  );
  const memo = (
    key: string,
    label: string,
    limit: number,
    rows: number,
    required = false,
  ) => (
    <label>
      {label}
      <textarea
        value={valueOf(data[key])}
        maxLength={limit}
        rows={rows}
        required={required}
        onChange={(e) => set(key, e.currentTarget.value)}
      />
    </label>
  );
  const select = (key: string, label: string, options: [string, string][]) => (
    <label>
      {label}
      <select
        value={valueOf(data[key])}
        onChange={(e) => set(key, e.currentTarget.value)}
      >
        {options.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  const toggle = (key: string, label: string) => (
    <label>
      <input
        type="checkbox"
        checked={data[key] === true}
        onChange={(e) => set(key, e.currentTarget.checked)}
      />{" "}
      {label}
    </label>
  );
  const order = (key: string, label: string, optional = false) => (
    <label>
      {label}
      <input
        type="number"
        min={1}
        max={50000}
        value={valueOf(data[key])}
        required={!optional}
        onChange={(e) =>
          set(
            key,
            e.currentTarget.value
              ? Number(e.currentTarget.value)
              : optional
                ? null
                : 1,
          )
        }
      />
    </label>
  );
  const series = (key: string, label: string, required = false) => (
    <label>
      {label}
      <textarea
        rows={4}
        maxLength={2400}
        value={linesOf(data[key]).join("\n")}
        required={required}
        onChange={(e) => set(key, e.currentTarget.value.split(/\r?\n/))}
      />
    </label>
  );
  const date = (key: string, label: string) =>
    field(key, label, 10, { type: "date", optional: true });
  const url = (key: string, label: string) =>
    field(key, label, 600, {
      type: "url",
      optional: true,
      pattern: "https://.+",
    });
  const legacy = typeof data.legacyNumber === "number";
  const wrap = (summary: string, children: ReactNode) => (
    <details>
      <summary>{summary}</summary>
      {children}
    </details>
  );
  if (kind === "project-changelog")
    return (
      <fieldset>
        <legend>更新日志字段</legend>
        {field("project", "所属作品链接标识", 96, {
          required: true,
          pattern: "[a-z0-9]+(?:-[a-z0-9]+)*",
          readOnly: legacy,
        })}
        {field("version", "更新版本", 80, { optional: true })}
        {date("date", "更新日期")}
        {select("type", "更新类型", [
          ["更新", "更新"],
          ["发布", "发布"],
          ["修复", "修复"],
          ["改进", "改进"],
        ])}
        {memo("description", "更新摘要", 520, 3, true)}
        {memo("markdown", "更新 Markdown 详情", 20000, 7)}
        {order("sort", "日志排序")}
        {order("homeOrder", "首页展示顺序（留空不展示）", true)}
        {toggle("formal", "正式发布")}
        {url("releaseUrl", "关联 Release 地址")}
        {legacy && (
          <small>此记录保留原数字定位：{valueOf(data.legacyNumber)}</small>
        )}
      </fieldset>
    );

  const parameters = parameterOf(data.parameters);
  const changeParameter = (i: number, update: Partial<Parameter>) =>
    set(
      "parameters",
      parameters.map((row, j) => (j === i ? { ...row, ...update } : row)),
    );
  return (
    <fieldset>
      <legend>作品字段</legend>
      {field("name", "作品名称", 80, { required: true })}
      {field("summary", "一句话简介", 220, { required: true })}
      {select("category", "作品分类", [
        ["游戏开发", "游戏开发"],
        ["工具", "工具"],
        ["前端", "前端"],
      ])}
      {select("group", "列表分类", [
        ["game", "游戏"],
        ["windows", "Windows 工具"],
        ["other", "其他"],
      ])}
      {field("listLabel", "列表副标题（留空使用简介）", 160)}
      {order("sort", "作品排序")}
      {order("featuredOrder", "首页精选顺序（留空不展示）", true)}
      {toggle("visible", "公开展示")}
      {toggle("catalog", "在作品目录显示")}
      <p>
        <small>{commonAssets}</small>
      </p>
      {series("gallery", "画廊资源键（每行一个）", true)}
      {series(
        "specs",
        "原版详情与参数文本（每行一个，第一行为详情概述）",
        true,
      )}
      {wrap(
        "自定义参数、简介与技术栈",
        <>
          {memo("description", "详细 Markdown 介绍", 20000, 7)}
          {series("techStack", "技术栈（每行一个）")}
          {parameters.map((p, i) => (
            <fieldset key={i}>
              <legend>自定义参数 {i + 1}</legend>
              <label>
                参数名称
                <input
                  maxLength={60}
                  required
                  value={p.label}
                  onChange={(e) =>
                    changeParameter(i, { label: e.currentTarget.value })
                  }
                />
              </label>
              <label>
                参数值（每行一个）
                <textarea
                  maxLength={2400}
                  required
                  value={p.values.join("\n")}
                  rows={3}
                  onChange={(e) =>
                    changeParameter(i, {
                      values: e.currentTarget.value.split(/\r?\n/),
                    })
                  }
                />
              </label>
              <button
                type="button"
                onClick={() =>
                  set(
                    "parameters",
                    parameters.filter((_, index) => index !== i),
                  )
                }
              >
                移除参数
              </button>
            </fieldset>
          ))}
          <button
            type="button"
            disabled={parameters.length >= 20}
            onClick={() =>
              set("parameters", [...parameters, { label: "", values: [] }])
            }
          >
            新增自定义参数
          </button>
        </>,
      )}
      {wrap(
        "图标、外链与 SEO",
        <>
          {field("icon", "图标资源键（留空使用首张）", 96, {
            placeholder: commonAssets,
          })}
          {field("homepageArt", "首页资源键（留空使用首张）", 96)}
          {url("github", "GitHub 地址")}
          {url("online", "在线体验地址")}
          {url("download", "下载地址")}
          {field("status", "项目状态", 60, { optional: true })}
          {field("version", "当前版本", 80, { optional: true })}
          {date("publishedAt", "发布日期")}
          {date("updatedAt", "最后更新日期")}
          {field("seoTitle", "SEO 标题", 120, { optional: true })}
          {field("seoDescription", "SEO 描述", 240, { optional: true })}
        </>,
      )}
    </fieldset>
  );
}
