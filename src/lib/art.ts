export function artPath(n: string, dark = false) {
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
