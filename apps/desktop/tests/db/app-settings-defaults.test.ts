import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
} from "vite-plus/test";
import { app } from "electron";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";
import {
  getAppSettings,
  updateSettingsSection,
} from "../../src/db/app-settings";

/**
 * First-run seeding of dictation defaults: concrete languages (the OS
 * languages) with auto-detect off, so first dictations carry a language
 * constraint. Existing installs are untouched — this only runs when no
 * settings row exists.
 */
describe("default settings seed", () => {
  let testDb: TestDatabase;

  beforeEach(async () => {
    testDb = await createTestDatabase();
    setTestDatabase(testDb.db);
  });

  afterEach(async () => {
    await testDb.close();
  });

  it("seeds the OS languages in their order with auto-detect off", async () => {
    vi.mocked(app.getPreferredSystemLanguages).mockReturnValue([
      "hi-IN",
      "en-IN",
    ]);

    const settings = await getAppSettings();

    expect(settings.dictation).toEqual({
      autoDetectEnabled: false,
      languages: ["hi", "en"],
    });
    expect(settings.labs).toEqual({
      selfCorrection: false,
    });
  });

  it("does not add English when the OS does not list it", async () => {
    vi.mocked(app.getPreferredSystemLanguages).mockReturnValue(["de-DE"]);

    const settings = await getAppSettings();

    expect(settings.dictation).toEqual({
      autoDetectEnabled: false,
      languages: ["de"],
    });
  });

  it("keeps the first of two locales of one language, and skips unsupported ones", async () => {
    vi.mocked(app.getPreferredSystemLanguages).mockReturnValue([
      "en-US",
      "en-GB",
      "eo-001",
      "fr-FR",
    ]);

    const settings = await getAppSettings();

    expect(settings.dictation?.languages).toEqual(["en", "fr"]);
  });

  it("uses the English variant of a regional OS locale", async () => {
    vi.mocked(app.getPreferredSystemLanguages).mockReturnValue(["en-AU"]);

    const settings = await getAppSettings();

    expect(settings.dictation).toEqual({
      autoDetectEnabled: false,
      languages: ["en-GB"],
    });
  });

  it("falls back to English only for unsupported OS languages", async () => {
    vi.mocked(app.getPreferredSystemLanguages).mockReturnValue(["eo-001"]);

    const settings = await getAppSettings();

    expect(settings.dictation).toEqual({
      autoDetectEnabled: false,
      languages: ["en"],
    });
  });

  it("persists the seeded defaults", async () => {
    vi.mocked(app.getPreferredSystemLanguages).mockReturnValue(["fr-FR"]);

    await getAppSettings();
    // Change the reported locale; the stored row must win on re-read.
    vi.mocked(app.getPreferredSystemLanguages).mockReturnValue(["ja-JP"]);
    const settings = await getAppSettings();

    expect(settings.dictation?.languages).toEqual(["fr"]);
  });

  it("seeds each default shortcut as one binding", async () => {
    const settings = await getAppSettings();

    expect(settings.shortcuts).toBeDefined();
    for (const bindings of Object.values(settings.shortcuts ?? {})) {
      expect(bindings).toHaveLength(1);
      expect(bindings?.[0]?.length).toBeGreaterThan(0);
    }
  });

  it("preserves concurrent updates to different sections", async () => {
    await getAppSettings();
    const auth = {
      isAuthenticated: true,
      idToken: "id-token",
      refreshToken: "refresh-token",
      accessToken: "access-token",
      expiresAt: Date.now() + 60_000,
      userInfo: { sub: "user-1" },
    };

    await Promise.all([
      updateSettingsSection("auth", auth),
      updateSettingsSection("ui", { theme: "dark" }),
    ]);

    const settings = await getAppSettings();
    expect(settings.auth).toEqual(auth);
    expect(settings.ui).toEqual({ theme: "dark" });
  });
});
