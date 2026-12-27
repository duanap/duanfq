import type { BlogPost } from "../types/content";

export interface PublishedPost {
  id: string;
  title: string;
  date: string;
  revision: number;
  description: string;
  category: BlogPost["category"];
  tags: string[];
  cover: string;
  featured: boolean;
  markdown: string;
}

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const coverPattern = /^[a-z0-9][a-z0-9-]{0,95}$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const categories = new Set(["设计", "开发", "随笔"]);
const withoutControls = /^[^\u0000-\u001f\u007f]*$/;
function stringWithin(
  value: unknown,
  min: number,
  max: number,
): value is string {
  return (
    typeof value === "string" && value.length >= min && value.length <= max
  );
}
function validDate(value: unknown) {
  if (typeof value !== "string" || !datePattern.test(value)) return false;
  const date = new Date(value);
  return (
    value >= "2000-01-01" &&
    value <= "2100-12-31" &&
    Number.isFinite(date.valueOf()) &&
    date.toISOString().startsWith(value + "T")
  );
}
function fail(): never {
  throw new Error("构建使用的博客快照结构不合法");
}

export function publishedManagedIds(snapshot: unknown): Set<string> {
  if (snapshot == null) return new Set();
  if (
    typeof snapshot !== "object" ||
    !("managed" in snapshot) ||
    !Array.isArray(snapshot.managed) ||
    snapshot.managed.length > 300 ||
    !snapshot.managed.every(
      (key) => stringWithin(key, 1, 96) && slugPattern.test(key),
    ) ||
    new Set(snapshot.managed).size !== snapshot.managed.length
  )
    return fail();
  return new Set(snapshot.managed);
}

export function validatedPosts(snapshot: unknown): PublishedPost[] {
  if (snapshot == null) return [];
  if (
    typeof snapshot !== "object" ||
    !("format" in snapshot) ||
    snapshot.format !== 1 ||
    !("posts" in snapshot) ||
    !Array.isArray(snapshot.posts) ||
    snapshot.posts.length > 300
  )
    return fail();
  const seen = new Set<string>();
  return snapshot.posts.map((entry: PublishedPost) => {
    if (
      !entry ||
      !stringWithin(entry.id, 1, 96) ||
      !slugPattern.test(entry.id) ||
      seen.has(entry.id) ||
      !stringWithin(entry.title, 1, 160) ||
      !withoutControls.test(entry.title) ||
      !validDate(entry.date) ||
      !Number.isSafeInteger(entry.revision) ||
      entry.revision < 1 ||
      !stringWithin(entry.description, 0, 450) ||
      !withoutControls.test(entry.description) ||
      !categories.has(entry.category) ||
      !Array.isArray(entry.tags) ||
      entry.tags.length < 1 ||
      entry.tags.length > 16 ||
      new Set(entry.tags).size !== entry.tags.length ||
      !entry.tags.every(
        (tag) => stringWithin(tag, 1, 32) && withoutControls.test(tag),
      ) ||
      !stringWithin(entry.cover, 0, 96) ||
      (entry.cover !== "" && !coverPattern.test(entry.cover)) ||
      typeof entry.featured !== "boolean" ||
      !stringWithin(entry.markdown, 1, 65_536) ||
      !entry.markdown.trim() ||
      entry.markdown.includes("\u0000")
    )
      return fail();
    seen.add(entry.id);
    return {
      id: entry.id,
      title: entry.title,
      date: entry.date,
      revision: entry.revision,
      description: entry.description,
      category: entry.category,
      tags: [...entry.tags],
      cover: entry.cover,
      featured: entry.featured,
      markdown: entry.markdown,
    };
  });
}

export function markdownSections(source: string): [string, string][] {
  const chunks: [string, string[]][] = [];
  let title = "正文";
  let lines: string[] = [];
  let insideCode = false;
  function finish() {
    if (lines.join("\n").trim()) chunks.push([title, lines]);
    lines = [];
  }
  for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^ {0,3}\x60{3}/.test(line)) insideCode = !insideCode;
    const heading = !insideCode && /^## (.+)$/.exec(line);
    if (heading) {
      finish();
      title = heading[1].trim() || "正文";
    } else lines.push(line);
  }
  finish();
  return chunks.map(([name, content]) => [name, content.join("\n").trim()]);
}
export function markdownExcerpt(source: string) {
  const plain = source
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*[-+*][ \t]+/gm, "")
    .replace(/[\x60*_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...plain].slice(0, 180).join("");
}

function htmlEscape(value: string) {
  return value.replace(
    /[&<>"']/g,
    (c: string) =>
      (
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        }) as Record<string, string>
      )[c],
  );
}
function inlineMarkdown(value: string) {
  const token = /(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  return value
    .split(token)
    .map((part) => {
      if (/^\x60[^\x60\n]+\x60$/.test(part))
        return "<code>" + htmlEscape(part.slice(1, -1)) + "</code>";
      if (/^\*\*[^*\n]+\*\*$/.test(part))
        return "<strong>" + htmlEscape(part.slice(2, -2)) + "</strong>";
      if (/^\*[^*\n]+\*$/.test(part))
        return "<em>" + htmlEscape(part.slice(1, -1)) + "</em>";
      return htmlEscape(part);
    })
    .join("");
}

// 这个切片故意只生成固定标签。原生 HTML、Markdown 图片及链接不激活。
export function safeMarkdown(source: string) {
  let paragraph: string[] = [];
  let list: string[] = [];
  let code: string[] | undefined;
  const html: string[] = [];
  const flush = () => {
    if (paragraph.length)
      html.push("<p>" + inlineMarkdown(paragraph.join(" ")) + "</p>");
    if (list.length)
      html.push(
        "<ul>" +
          list.map((item) => "<li>" + inlineMarkdown(item) + "</li>").join("") +
          "</ul>",
      );
    paragraph = [];
    list = [];
  };
  for (const line of source.split("\n")) {
    if (/^ {0,3}\x60{3}/.test(line)) {
      flush();
      if (code) {
        html.push(
          "<pre><code>" + htmlEscape(code.join("\n")) + "</code></pre>",
        );
        code = undefined;
      } else code = [];
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const item = /^\s*[-+*] (.+)$/.exec(line);
    if (item) {
      if (paragraph.length) flush();
      list.push(item[1]);
    } else {
      if (list.length) flush();
      paragraph.push(line.trim());
    }
  }
  if (code)
    html.push("<pre><code>" + htmlEscape(code.join("\n")) + "</code></pre>");
  flush();
  return html.join("");
}
