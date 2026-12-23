const alias = /^server-image-([0-9a-f]{64})$/;

export function contentImageIds(kind: string, source: string): string[] {
  if (kind !== "moment" && kind !== "post") return [];
  const header = /^---\n([\s\S]+?)\n---\n/.exec(source.replace(/\r\n?/g, "\n"));
  if (!header) return [];
  try {
    const keys = new Set<string>();
    for (const match of header[1].matchAll(/"(?:[^"\\]|\\[\s\S])*"/g)) {
      if (!/^\s*:/.test(header[1].slice(match.index + match[0].length))) continue;
      const key: string = JSON.parse(match[0]);
      if (keys.has(key)) return [];
      keys.add(key);
    }
    const meta: unknown = JSON.parse(header[1]);
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return [];
    const values: unknown[] =
      kind === "moment"
        ? "photos" in meta && Array.isArray(meta.photos) && meta.photos.length <= 9
          ? meta.photos
          : []
        : ["cover" in meta ? meta.cover : null];
    return [...new Set(values.flatMap((value) => {
      const id = typeof value === "string" ? alias.exec(value)?.[1] : undefined;
      return id ? [id] : [];
    }))];
  } catch {
    return [];
  }
}
