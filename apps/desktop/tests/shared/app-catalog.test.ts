import { describe, expect, it } from "vite-plus/test";
import {
  APP_CATALOG,
  PRESET_APP_DEFAULTS,
  PRESET_SITE_DEFAULTS,
  SITE_CATALOG,
} from "@/shared/app-catalog";

const duplicates = (values: string[]) =>
  [...new Set(values.filter((v, i) => values.indexOf(v) !== i))].sort();

// The preset lookups are built into maps, so a duplicate entry would silently
// resolve to whichever group comes last.
describe("app catalog", () => {
  it("puts each app and website in at most one preset group", () => {
    expect(duplicates(Object.values(PRESET_APP_DEFAULTS).flat())).toEqual([]);
    expect(duplicates(Object.values(PRESET_SITE_DEFAULTS).flat())).toEqual([]);
  });

  it("lists only catalog entries in the preset groups", () => {
    const apps = new Set(APP_CATALOG.map((a) => a.id));
    const sites = new Set(SITE_CATALOG.map((s) => s.id));
    expect(
      Object.values(PRESET_APP_DEFAULTS)
        .flat()
        .filter((id) => !apps.has(id)),
    ).toEqual([]);
    expect(
      Object.values(PRESET_SITE_DEFAULTS)
        .flat()
        .filter((id) => !sites.has(id)),
    ).toEqual([]);
  });

  it("gives each id and platform identifier to one entry", () => {
    expect(duplicates(APP_CATALOG.map((a) => a.id))).toEqual([]);
    expect(duplicates(SITE_CATALOG.map((s) => s.id))).toEqual([]);
    expect(
      duplicates(
        APP_CATALOG.flatMap((a) =>
          [...(a.bundleIds ?? []), ...(a.processName ?? [])].map((id) =>
            id.trim().toLowerCase(),
          ),
        ),
      ),
    ).toEqual([]);
  });
});
