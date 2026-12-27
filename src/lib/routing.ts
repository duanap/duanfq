const prefix = /^#\/?/;
const knownShape =
  /^(?:(?:works|blog)\/[a-z0-9-]+|activity\/(?:moments|blog)(?:\/[a-z0-9-]+)?|works|links|about)?$/;

export function toRoutePath(route: string): string {
  const question = route.indexOf("?");
  const path = question < 0 ? route : route.slice(0, question);
  return (
    "/" + (path ? path + "/" : "") + (question < 0 ? "" : route.slice(question))
  );
}

export function fromRouteLocation(
  location: Pick<Location, "pathname" | "search" | "hash">,
): string {
  if (location.hash.startsWith("#/")) return location.hash.replace(prefix, "");
  return location.pathname.replace(/^\/+|\/+$/g, "") + location.search;
}

export function resolveLegacyLocation(
  location: Pick<Location, "pathname" | "search" | "hash">,
): string | null {
  if (!location.hash.startsWith("#/")) return null;
  const route = fromRouteLocation(location);
  if (!knownShape.test(route.split("?")[0])) return null;
  return toRoutePath(route);
}

export function safePage(
  raw: string | null,
  total: number,
  size: number,
): number {
  return Math.min(
    Math.ceil(total / size) || 1,
    Math.max(1, Number.parseInt(raw ?? "", 10) || 1),
  );
}

export function calendarMonth(input: string | null, fallback: string): string {
  return input && /^\d{4}-(0[1-9]|1[0-2])$/.test(input) ? input : fallback;
}
