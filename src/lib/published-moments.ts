import type { Moment } from "../types/content";

const keyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const assetPattern = /^[a-z0-9][a-z0-9-]{0,95}$/;
const controls = /[\u0000-\u001f\u007f]/;
const textControls = /[\u0000-\u0008\u000b-\u001f\u007f]/;

function validKey(key: unknown): key is string {
  return typeof key === "string" && key.length <= 96 && keyPattern.test(key);
}
function validDate(day: unknown) {
  if (
    typeof day !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    day < "2000-01-01" ||
    day > "2100-12-31"
  )
    return false;
  const date = new Date(day);
  return (
    Number.isFinite(date.valueOf()) && date.toISOString().startsWith(day + "T")
  );
}
function validText(
  value: unknown,
  max: number,
  allowNewlines = false,
): value is string {
  return (
    typeof value === "string" &&
    [...value].length <= max &&
    value.trim().length > 0 &&
    !(allowNewlines ? textControls : controls).test(value)
  );
}
function refuse(): never {
  throw new Error("朋友圈公开快照结构不合法");
}

export function selectPublishedMoments(
  snapshot: unknown,
  authors: Moment[],
  authorOrder = authors.map((entry) => entry.id),
  resolvePermanent: (value: unknown) => string | null = () => null,
): Moment[] {
  if (snapshot == null) return authors;
  if (
    typeof snapshot !== "object" ||
    !("format" in snapshot) ||
    snapshot.format !== 1 ||
    !("managed" in snapshot) ||
    !Array.isArray(snapshot.managed) ||
    snapshot.managed.length > 300 ||
    !snapshot.managed.every(validKey) ||
    new Set(snapshot.managed).size !== snapshot.managed.length ||
    !("moments" in snapshot) ||
    !Array.isArray(snapshot.moments) ||
    snapshot.moments.length > 300
  )
    return refuse();
  const managed = new Set<string>(snapshot.managed);
  const current = new Map<string, Moment>();
  const resolveAsset = (value: unknown) =>
    typeof value === "string" && assetPattern.test(value)
      ? value
      : resolvePermanent(value);
  for (const note of snapshot.moments) {
    if (
      !note ||
      !validKey(note.id) ||
      !managed.has(note.id) ||
      current.has(note.id) ||
      !Number.isSafeInteger(note.revision) ||
      note.revision <= 0 ||
      !validText(note.title, 160) ||
      !validText(note.text, 4000, true) ||
      !validDate(note.date) ||
      !Array.isArray(note.tags) ||
      note.tags.length < 1 ||
      note.tags.length > 16 ||
      !note.tags.every((tag: unknown) => validText(tag, 32)) ||
      new Set(note.tags).size !== note.tags.length ||
      !Array.isArray(note.photos) ||
      note.photos.length > 9
    )
      return refuse();
    const photos: (string | null)[] = note.photos.map(resolveAsset);
    const cover = note.cover === "" ? "" : resolveAsset(note.cover);
    if (
      !photos.every((photo): photo is string => typeof photo === "string") ||
      cover === null ||
      (cover && !photos.includes(cover))
    )
      return refuse();
    current.set(note.id, {
      id: note.id,
      title: note.title,
      text: note.text,
      date: note.date,
      tags: [...note.tags],
      photos,
      cover,
      likes: 0,
    });
  }
  const legacy: Moment[] = [];
  const fallback = new Map(authors.map((entry) => [entry.id, entry]));
  for (const key of authorOrder) {
    if (!managed.has(key)) {
      // 快照模式剥离原型演示点赞，即使旧动态尚未受数据库管理。
      const author = fallback.get(key);
      if (author) legacy.push({ ...author, likes: 0 });
      continue;
    }
    const published = current.get(key);
    if (published) {
      legacy.push(published);
      current.delete(key);
    }
  }
  // 新动态按日期插入，不颠倒任何作者文件中已经冻结的相对顺序。
  const recent = [...current.values()].sort((a, b) =>
    b.date.localeCompare(a.date),
  );
  const result: Moment[] = [];
  let index = 0;
  for (const record of legacy) {
    while (index < recent.length && recent[index].date > record.date)
      result.push(recent[index++]);
    result.push(record);
  }
  return result.concat(recent.slice(index));
}
