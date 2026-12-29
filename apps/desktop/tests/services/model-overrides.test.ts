import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";
import { REMOTE_PROVIDERS } from "../../src/constants/remote-providers";
import { ModelService } from "../../src/services/model-service";
import { SettingsService } from "../../src/services/settings-service";

const key = (id: string) => `system-openrouter::language::${id}`;
const fetched = (id: string) => ({
  id,
  name: id,
  provider: "OpenRouter",
  providerType: "openrouter",
  providerInstanceId: "system-openrouter",
});

describe("model overrides", () => {
  let testDb: TestDatabase;
  let settings: SettingsService;
  let models: ModelService;
  const selectionChanged = vi.fn();

  const sync = (...ids: string[]) =>
    models.syncProviderModelsToDatabase(
      REMOTE_PROVIDERS.openRouter,
      ids.map(fetched),
    );

  beforeEach(async () => {
    testDb = await createTestDatabase();
    setTestDatabase(testDb.db);
    settings = SettingsService.createForTests();
    // The constructor is private: the app builds it only through Live.
    models = Reflect.construct(ModelService, [settings, {}]);
    await sync("default", "draft");
    await models.setModelOverride("draft", key("draft"));
    selectionChanged.mockClear();
    models.on("selection-changed", selectionChanged);
  });

  afterEach(async () => {
    await testDb.close();
  });

  it("keeps the Draft model apart from the default", async () => {
    await expect(settings.getModelOverrides()).resolves.toEqual({
      draft: key("draft"),
    });
    expect((await settings.getFormatterConfig())?.modelId).toBe(key("default"));

    await models.setModelOverride("draft", null);
    await expect(settings.getModelOverrides()).resolves.toEqual({});
  });

  it("refuses a key that is not a language model here", async () => {
    for (const selection of [
      key("unknown"),
      "system-amical::speech::amical-cloud",
    ]) {
      await expect(
        models.setModelOverride("draft", selection),
      ).rejects.toThrow();
    }
    await expect(settings.getModelOverrides()).resolves.toEqual({
      draft: key("draft"),
    });
  });

  it.each([
    ["removed", () => models.removeProviderModel(key("draft"))],
    ["dropped in a new sync", () => sync("default")],
    [
      "removed with its provider",
      () => models.removeProviderModels(REMOTE_PROVIDERS.openRouter),
    ],
  ])("clears the Draft model when it is %s", async (_how, remove) => {
    await remove();

    await expect(settings.getModelOverrides()).resolves.toEqual({});
    expect(selectionChanged).toHaveBeenCalledWith(
      key("draft"),
      null,
      "auto-after-deletion",
      "language",
    );
  });

  it("keeps the Draft model when another model is removed", async () => {
    await models.removeProviderModel(key("default"));

    await expect(settings.getModelOverrides()).resolves.toEqual({
      draft: key("draft"),
    });
  });
});
