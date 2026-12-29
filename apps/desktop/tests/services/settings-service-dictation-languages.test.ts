import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const store = vi.hoisted(() => ({ dictation: undefined as unknown }));

vi.mock("../../src/db/app-settings", () => ({
  getSettingsSection: vi.fn(async () => store.dictation),
  updateSettingsSection: vi.fn(async (_section: string, data: unknown) => {
    store.dictation = data;
  }),
  getAppSettings: vi.fn().mockResolvedValue({}),
  updateAppSettings: vi.fn().mockResolvedValue({}),
}));

import { SettingsService } from "../../src/services/settings-service";

type Dictation = {
  autoDetectEnabled: boolean;
  languages: string[];
  usedLanguages?: string[];
};

function stored(): Dictation {
  return store.dictation as Dictation;
}

describe("SettingsService dictation languages", () => {
  beforeEach(() => {
    store.dictation = undefined;
  });

  it("keeps a language switched off from a menu listed", async () => {
    store.dictation = { autoDetectEnabled: false, languages: ["en", "hi"] };
    const service = SettingsService.createForTests();

    await service.toggleDictationLanguage("hi");
    expect(stored()).toEqual({
      autoDetectEnabled: false,
      languages: ["en"],
      usedLanguages: ["hi", "en"],
    });

    await service.toggleDictationLanguage("hi");
    expect(stored().languages).toEqual(["en", "hi"]);
  });

  it("turns auto-detect on instead of switching off the last language", async () => {
    store.dictation = { autoDetectEnabled: false, languages: ["en"] };
    const service = SettingsService.createForTests();

    await service.toggleDictationLanguage("en");

    expect(stored()).toMatchObject({
      autoDetectEnabled: true,
      languages: ["en"],
    });
  });

  it("forgets a language removed in Settings but keeps menu-only ones", async () => {
    store.dictation = {
      autoDetectEnabled: false,
      languages: ["en", "de"],
      usedLanguages: ["fr", "en", "de"],
    };
    const service = SettingsService.createForTests();

    await service.setDictationSettings({
      autoDetectEnabled: false,
      languages: ["en"],
    });

    expect(stored().usedLanguages).toEqual(["fr", "en"]);
  });

  it("replaces a language with its regional variant", async () => {
    store.dictation = {
      autoDetectEnabled: false,
      languages: ["de"],
      usedLanguages: ["en", "de"],
    };
    const service = SettingsService.createForTests();

    await service.toggleDictationLanguage("en-GB");

    expect(stored()).toEqual({
      autoDetectEnabled: false,
      languages: ["de", "en-GB"],
      usedLanguages: ["de", "en-GB"],
    });
  });

  it("drops the oldest switched-off languages over the cap of 10", async () => {
    const off = ["fr", "it", "pt", "nl", "sv", "pl", "tr", "ja", "ko", "zh"];
    store.dictation = {
      autoDetectEnabled: false,
      languages: ["en"],
      usedLanguages: [...off, "en"],
    };
    const service = SettingsService.createForTests();

    await service.toggleDictationLanguage("de");

    expect(stored().usedLanguages).toEqual([...off.slice(2), "en", "de"]);
  });

  it("keeps the list when auto-detect changes", async () => {
    store.dictation = {
      autoDetectEnabled: false,
      languages: ["en"],
      usedLanguages: ["hi", "en"],
    };
    const service = SettingsService.createForTests();

    await service.setDictationAutoDetect(true);

    expect(stored()).toEqual({
      autoDetectEnabled: true,
      languages: ["en"],
      usedLanguages: ["hi", "en"],
    });
  });
});
