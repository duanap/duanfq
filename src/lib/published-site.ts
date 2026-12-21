import {
  parsePortalSettings,
  portalDefaults,
  publicSettings,
} from "./site-contract.ts";
import type { PortalSettings } from "./site-contract.ts";

declare const __PORTAL_SITE_SNAPSHOT__: unknown;

function read(
  raw: unknown,
): { revision: number; settings: PortalSettings } | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw))
    throw new Error("站点快照无效");
  const value = raw as {
    format?: unknown;
    revision?: unknown;
    settings?: unknown;
  };
  if (
    Object.keys(value).sort().join(" ") !== "format revision settings" ||
    value.format !== 1 ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision <= 0
  )
    throw new Error("站点快照版本无效");
  const input = parsePortalSettings(value.settings);
  const checked = publicSettings(input);
  if (JSON.stringify(input) !== JSON.stringify(checked))
    throw new Error("站点快照含有不应公开的字段");
  return { revision: value.revision, settings: checked };
}

export const publishedSite = read(
  typeof __PORTAL_SITE_SNAPSHOT__ !== "undefined"
    ? __PORTAL_SITE_SNAPSHOT__
    : null,
);
export const managedSite = publishedSite?.settings ?? portalDefaults;
export const hasManagedSite = publishedSite !== null;
export const siteTitle = managedSite.shortName + " · " + managedSite.siteName;
