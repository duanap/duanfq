import { useEffect, useRef, useState, type ComponentProps } from "react";
import DraftImageUpload from "./draft-image-upload";

export const momentPhotoKeys = [
  "article",
  "autohidecn",
  "board",
  "cards",
  "desk",
  "flowers",
  "hearts",
  "leaves",
  "mouseside",
  "ocean",
  "pair",
  "pet-narrow",
  "pet-wide",
  "polytour",
  "quicksharecn",
  "scene0",
  "scene1",
  "scene2",
  "scene3",
  "scene4",
  "scene5",
] as const;

const photoAllowlist = new Set<string>(momentPhotoKeys);
const localImage = /^server-image-[0-9a-f]{64}$/;
const allowedMeta = new Set(["date", "tags", "photos", "cover"]);
const header = /^---\n([\s\S]+?)\n---\n/;
const metadataControls = /[\u0000-\u001f\u007f]/;
const bodyControls = /[\u0000-\u0008\u000b-\u001f\u007f]/;

export type MomentFieldsValue = {
  date: string;
  tags: string[];
  photos: string[];
  cover: string;
  body: string;
};
export type MomentFieldsProps = {
  value: string;
  onChange: (markdown: string) => void;
  disabled?: boolean;
  dateFallback?: string;
  onValidityChange?: (ready: boolean) => void;
  upload?: Omit<ComponentProps<typeof DraftImageUpload>, "onAttach">;
};

export function todayMomentDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const at = (kind: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === kind)?.value;
  return [at("year"), at("month"), at("day")].join("-");
}
function isDate(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value < "2000-01-01" ||
    value > "2100-12-31"
  )
    return false;
  const day = new Date(value);
  return (
    Number.isFinite(day.valueOf()) && day.toISOString().startsWith(value + "T")
  );
}

function emptyMoment(date: string): MomentFieldsValue {
  return { date, tags: ["生活"], photos: [], cover: "", body: "" };
}

function checkMeta(value: MomentFieldsValue) {
  if (!isDate(value.date)) return "请填写有效日期（2000–2100 年）。";
  const tags = value.tags.map((tag) => tag.trim());
  if (
    tags.length < 1 ||
    tags.length > 16 ||
    tags.some(
      (tag) => !tag || [...tag].length > 32 || metadataControls.test(tag),
    )
  )
    return "请填写 1–16 个标签，每个 1–32 个字符。";
  if (new Set(tags).size !== tags.length) return "标签请勿重复。";
  if (
    value.photos.length > 9 ||
    value.photos.some((key) => !photoAllowlist.has(key) && !localImage.test(key))
  )
    return "照片可上传到本站或使用内置素材，最多 9 张。";
  if (value.cover && !value.photos.includes(value.cover))
    return "封面必须是本条动态已选的照片。";
  return null;
}

export function validateMomentFields(value: MomentFieldsValue): string | null {
  const issue = checkMeta(value);
  if (issue) return issue;
  const body = value.body.replace(/\r\n?/g, "\n").trim();
  if (!body || [...body].length > 4000 || bodyControls.test(body))
    return "正文需要 1–4000 个字符，且不能包含控制字符。";
  return null;
}

// JSON.parse 本身会默默保留最后一个重名键；不能把这种原文转换成结构字段。
function uniqueJsonKeys(raw: string): boolean {
  const keys = new Set<string>();
  for (let index = 0; index < raw.length; index++) {
    if (raw[index] !== '"') continue;
    const start = index;
    index++;
    while (index < raw.length && raw[index] !== '"') {
      if (raw[index] === "\\") index++;
      index++;
    }
    if (/^\s*:/.test(raw.slice(index + 1))) {
      const key: string = JSON.parse(raw.slice(start, index + 1));
      if (keys.has(key)) return false;
      keys.add(key);
    }
  }
  return true;
}

export function parseMomentFields(
  source: string,
  dateFallback = todayMomentDate(),
): MomentFieldsValue | null {
  if (!isDate(dateFallback) || [...source].length > 16_384) return null;
  const normalized = source.replace(/\r\n?/g, "\n");
  const base = emptyMoment(dateFallback);
  if (!normalized.startsWith("---\n")) return { ...base, body: normalized };
  const match = header.exec(normalized);
  if (!match) return null;
  let meta: unknown;
  try {
    meta = JSON.parse(match[1]);
    if (!uniqueJsonKeys(match[1])) return null;
  } catch {
    return null;
  }
  if (
    meta == null ||
    typeof meta !== "object" ||
    Array.isArray(meta) ||
    Object.keys(meta).some((name) => !allowedMeta.has(name))
  )
    return null;
  const fields = meta as Record<string, unknown>;
  const date = "date" in fields ? fields.date : base.date;
  const tags = "tags" in fields ? fields.tags : base.tags;
  const photos = "photos" in fields ? fields.photos : base.photos;
  const cover = "cover" in fields ? fields.cover : base.cover;
  if (
    !isDate(date) ||
    !Array.isArray(tags) ||
    !tags.every((tag) => typeof tag === "string") ||
    !Array.isArray(photos) ||
    !photos.every((photo) => typeof photo === "string") ||
    typeof cover !== "string"
  )
    return null;
  const value = {
    date,
    tags: [...tags],
    photos: [...photos],
    cover,
    body: normalized.slice(match[0].length).replace(/^\n/, ""),
  };
  return checkMeta(value) ? null : value;
}

export function encodeMomentFields(value: MomentFieldsValue): string {
  const issue = validateMomentFields(value);
  if (issue) throw new Error(issue);
  const meta = {
    date: value.date,
    tags: value.tags.map((tag) => tag.trim()),
    photos: [...value.photos],
    ...(value.cover ? { cover: value.cover } : {}),
  };
  return (
    "---\n" +
    JSON.stringify(meta, null, 2) +
    "\n---\n\n" +
    value.body.replace(/\r\n?/g, "\n").trim() +
    "\n"
  );
}

export default function MomentsFields({
  value,
  onChange,
  disabled = false,
  dateFallback,
  onValidityChange,
  upload,
}: MomentFieldsProps) {
  const fallback = dateFallback ?? todayMomentDate();
  const [draft, setDraft] = useState(() => parseMomentFields(value, fallback));
  const [rawMode, setRawMode] = useState(() => draft === null);
  const [source, setSource] = useState(value);
  const external = useRef(value);
  const validityCallback = useRef(onValidityChange);
  const dateInput = useRef<HTMLInputElement>(null);
  validityCallback.current = onValidityChange;

  useEffect(() => {
    if (value === external.current) return;
    external.current = value;
    const parsed = parseMomentFields(value, fallback);
    setSource(value);
    setDraft(parsed);
    setRawMode(parsed === null);
  }, [value, fallback]);

  const parsed = rawMode ? parseMomentFields(source, fallback) : draft;
  const issue = parsed
    ? validateMomentFields(parsed)
    : "原 Markdown 元数据不符合结构化格式，原文保留。";
  useEffect(() => {
    validityCallback.current?.(!issue);
    dateInput.current?.setCustomValidity(!rawMode && issue ? issue : "");
  }, [issue, rawMode]);

  function emit(markdown: string) {
    external.current = markdown;
    setSource(markdown);
    onChange(markdown);
  }
  function change(patch: Partial<MomentFieldsValue>) {
    if (!draft) return;
    const next = { ...draft, ...patch };
    setDraft(next);
    if (!validateMomentFields(next)) emit(encodeMomentFields(next));
  }
  function rotate(index: number, step: number) {
    if (!draft || index + step < 0 || index + step >= draft.photos.length)
      return;
    const next = [...draft.photos];
    [next[index], next[index + step]] = [next[index + step], next[index]];
    change({ photos: next });
  }

  return (
    <fieldset disabled={disabled} aria-label="朋友圈编辑器">
      <legend>朋友圈内容</legend>
      <div className="actions">
        <button
          type="button"
          aria-pressed={!rawMode}
          disabled={!parsed}
          onClick={() => {
            if (parsed) {
              setDraft(parsed);
              setRawMode(false);
            }
          }}
        >
          结构化编辑
        </button>
        <button
          type="button"
          aria-pressed={rawMode}
          onClick={() => setRawMode(true)}
        >
          原 Markdown
        </button>
      </div>
      {rawMode ? (
        <label>
          原 Markdown 内容
          <textarea
            aria-label="原 Markdown 内容"
            rows={13}
            value={source}
            onChange={(event) => emit(event.currentTarget.value)}
          />
        </label>
      ) : (
        draft && (
          <>
            <label>
              动态日期
              <input
                ref={dateInput}
                type="date"
                min="2000-01-01"
                max="2100-12-31"
                required
                value={draft.date}
                onChange={(event) =>
                  change({ date: event.currentTarget.value })
                }
              />
            </label>
            <fieldset>
              <legend>标签</legend>
              {draft.tags.map((tag, index) => (
                <div className="actions" key={index}>
                  <label>
                    {String(index + 1)} 号标签
                    <input
                      value={tag}
                      maxLength={32}
                      required
                      onChange={(event) =>
                        change({
                          tags: draft.tags.map((name, i) =>
                            i === index ? event.currentTarget.value : name,
                          ),
                        })
                      }
                    />
                  </label>
                  <button
                    type="button"
                    disabled={draft.tags.length <= 1}
                    aria-label={"删除标签 " + (index + 1)}
                    onClick={() =>
                      change({ tags: draft.tags.filter((_, i) => i !== index) })
                    }
                  >
                    删除
                  </button>
                </div>
              ))}
              <button
                type="button"
                disabled={draft.tags.length >= 16}
                onClick={() => change({ tags: [...draft.tags, ""] })}
              >
                添加标签
              </button>
            </fieldset>
            <fieldset>
              <legend>照片与封面</legend>
              {draft.photos.length ? (
                <ol aria-label="照片顺序">
                  {draft.photos.map((photo, index) => (
                    <li key={photo + ":" + index}>
                      <span>{localImage.test(photo) ? "本站照片 " + (index + 1) : photo}</span>{" "}
                      <button
                        type="button"
                        disabled={index === 0}
                        aria-label={"上移照片 " + (index + 1)}
                        onClick={() => rotate(index, -1)}
                      >
                        上移
                      </button>{" "}
                      <button
                        type="button"
                        disabled={index + 1 === draft.photos.length}
                        aria-label={"下移照片 " + (index + 1)}
                        onClick={() => rotate(index, 1)}
                      >
                        下移
                      </button>{" "}
                      <button
                        type="button"
                        aria-label={"删除照片 " + (index + 1)}
                        onClick={() => {
                          const photos = draft.photos.filter(
                            (_, i) => i !== index,
                          );
                          change({
                            photos,
                            cover: photos.includes(draft.cover)
                              ? draft.cover
                              : "",
                          });
                        }}
                      >
                        删除
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p>没有照片。</p>
              )}
              <label>
                新增照片
                <select
                  value=""
                  disabled={draft.photos.length >= 9}
                  onChange={(event) => {
                    const key = event.currentTarget.value;
                    if (photoAllowlist.has(key))
                      change({ photos: [...draft.photos, key] });
                  }}
                >
                  <option value="">选择现有公开素材</option>
                  {momentPhotoKeys
                    .filter((key) => !draft.photos.includes(key))
                    .map((key) => (
                      <option key={key} value={key}>
                        {key}
                      </option>
                    ))}
                </select>
              </label>
              {upload && draft.photos.length < 9 && (
                <DraftImageUpload {...upload} onAttach={(reference) => {
                  if (draft.photos.length >= 9) return false;
                  if (!draft.photos.includes(reference)) change({ photos: [...draft.photos, reference] });
                  return true;
                }} />
              )}
              {draft.photos.length > 0 && (
                <label>
                  动态封面
                  <select
                    value={draft.cover}
                    onChange={(event) =>
                      change({ cover: event.currentTarget.value })
                    }
                  >
                    <option value="">默认首张：{localImage.test(draft.photos[0]) ? "本站照片" : draft.photos[0]}</option>
                    {[...new Set(draft.photos)].map((key, index) => (
                      <option key={key} value={key}>
                        {localImage.test(key) ? "本站照片 " + (index + 1) : key}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </fieldset>
            <label>
              动态正文
              <textarea
                required
                rows={8}
                value={draft.body}
                onChange={(event) =>
                  change({ body: event.currentTarget.value })
                }
              />
            </label>
          </>
        )
      )}
      {issue && (
        <p className="error" role="alert">
          {issue}
        </p>
      )}
    </fieldset>
  );
}
