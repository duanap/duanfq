/**
 * 在 Vite define 移交前挑选原作者记录。绝不要将被快照接管的旧稿
 * 作为浏览器可见的回退数据；活动旧日志与作品可分别管理。
 */
export function worksAuthorProjection(authors, snapshot) {
  const checked = (items, label) => {
    if (
      !Array.isArray(items) ||
      !items.every((entry) => typeof entry === "string")
    ) {
      throw new Error("作品快照缺少有效的公开历史：" + label);
    }
    return new Set(items);
  };
  const managedWorks =
    snapshot == null ? new Set() : checked(snapshot.managedProjects, "作品");
  const managedLogs =
    snapshot == null
      ? new Set()
      : checked(snapshot.managedChangelogs, "更新日志");
  if (snapshot != null && !Array.isArray(snapshot.projects)) {
    throw new Error("作品快照缺少公开作品列表");
  }
  const visible = new Set(
    (snapshot?.projects ?? [])
      .filter((entry) => entry && entry.visible === true)
      .map((entry) => entry.slug),
  );
  const projects = [],
    changelogs = [];
  for (const [position, authored] of authors.entries()) {
    const { changelog, ...work } = authored;
    const managed = managedWorks.has(work.slug);
    if (!managed) projects.push({ ...work, sort: position + 1 });
    if (managed && !visible.has(work.slug)) continue;
    for (const [position, log] of changelog.entries()) {
      const legacyNumber = position + 1;
      const id = work.slug + "-update-" + legacyNumber;
      if (!managedLogs.has(id)) {
        changelogs.push({ ...log, id, project: work.slug, legacyNumber });
      }
    }
  }
  return { projects, changelogs };
}
