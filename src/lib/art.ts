declare const __PORTAL_PREVIEW_IMGBED_ORIGIN__: string | null;
const origin =
  typeof __PORTAL_PREVIEW_IMGBED_ORIGIN__ === "undefined"
    ? null
    : __PORTAL_PREVIEW_IMGBED_ORIGIN__;
const permanent = /^\/i\/20\d{2}\/(0[1-9]|1[0-2])\/p_[a-f0-9]{32}\.png$/;
function previewPng(
  url: unknown,
): url is `https://imgbed-fixture.example.invalid/i/${string}.png` {
  return (
    origin === "https://imgbed-fixture.example.invalid" &&
    typeof url === "string" &&
    url.startsWith(origin + "/") &&
    permanent.test(url.slice(origin.length)) &&
    !/[\u0000-\u0020]/.test(url)
  );
}
export function verifiedPreviewImage(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 2 ||
    !("kind" in value) ||
    value.kind !== "imgbed_main" ||
    !("url" in value) ||
    !previewPng(value.url)
  )
    return null;
  return value.url;
}

export function artPath(n: string, dark = false) {
  if (previewPng(n)) return n;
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
