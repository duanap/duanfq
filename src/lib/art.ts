export function artPath(n: string, dark = false) {
  const local = /^server-image-([0-9a-f]{64})$/.exec(n);
  if (local) return "/api/v1/content-image/" + local[1];
  if (n.startsWith("scene") || ["board", "cards", "ocean"].includes(n))
    return "/assets/art/" + n + ".webp";
  return (
    "/assets/art/" +
    (dark ? "dark" : "light") +
    "/" +
    n +
    (n === "leaf" ? ".svg" : ".webp")
  );
}
