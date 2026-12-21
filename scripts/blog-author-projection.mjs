import { readFileSync } from "node:fs";

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// 原 Markdown 只在构建器读取，受管旧正文绝不写入客户端注入常量。
export function projectAuthorBlog(directory, snapshot) {
  const order = JSON.parse(
    readFileSync(new URL("blogOrder.json", directory), "utf-8"),
  );
  if (
    !Array.isArray(order) ||
    !order.every((id) => typeof id === "string" && slugPattern.test(id)) ||
    new Set(order).size !== order.length
  )
    throw new Error("原博客顺序不合法");
  if (
    snapshot != null &&
    (!Array.isArray(snapshot.managed) || !Array.isArray(snapshot.posts))
  )
    throw new Error("博客公开快照的受管清单不合法");

  const managed = new Set(snapshot?.managed);
  if (
    snapshot &&
    (managed.size !== snapshot.managed.length ||
      managed.size > 300 ||
      !snapshot.managed.every(
        (id) =>
          typeof id === "string" && id.length <= 96 && slugPattern.test(id),
      ))
  )
    throw new Error("博客公开快照的受管标识重复或不合法");
  const current = new Map(
    (snapshot?.posts ?? []).map((post) => [post.id, post]),
  );
  for (const post of current.values()) {
    if (!managed.has(post.id)) throw new Error("公开快照没有对应受管标识");
  }

  const sources = Object.create(null);
  const publishedIds = [];
  const unchanged = [];
  for (const id of order) {
    const raw = readFileSync(
      new URL("blog/" + id + ".md", directory),
      "utf-8",
    ).replace(/\r\n/g, "\n");
    const match = /^---\n([\s\S]+?)\n---\n([\s\S]*)$/.exec(raw);
    if (!match) throw new Error("原博客元数据不合法：" + id);
    const meta = JSON.parse(match[1]);
    if (meta.slug !== id || typeof meta.draft !== "boolean")
      throw new Error("原博客标识或草稿状态不合法：" + id);
    if (meta.draft) continue;
    publishedIds.push(id);
    if (!managed.has(id)) {
      sources[id] = raw;
      continue;
    }
    // 未修改的公开稿继续沿用旧版渲染行为，但正文只来自数据库公开快照。
    const post = current.get(id);
    if (
      post &&
      post.title === meta.title &&
      post.date === meta.publishedAt &&
      post.category === meta.category &&
      post.cover === meta.cover &&
      post.featured === meta.featured &&
      JSON.stringify(post.tags) === JSON.stringify(meta.tags) &&
      typeof post.markdown === "string" &&
      post.markdown.trim() === match[2].trim()
    )
      unchanged.push(id);
  }
  return { sources, publishedIds, unchanged };
}
