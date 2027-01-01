// @vitest-environment jsdom

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import SyncModelsDialog from "../../src/renderer/main/pages/settings/ai-models/components/sync-models-dialog";

const mocks = vi.hoisted(() => ({
  fetchModels: vi.fn(),
  sync: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/trpc/react", () => {
  const synced = [{ id: "a/b", providerType: "openrouter" }];
  const config = { openRouter: { apiKey: "test-key" } };
  const idle = { useQuery: () => ({}) };
  return {
    api: {
      useUtils: () => ({}),
      settings: {
        getModelProvidersConfig: { useQuery: () => ({ data: config }) },
      },
      models: {
        getSyncedProviderModels: { useQuery: () => ({ data: synced }) },
        getDefaultEmbeddingModel: idle,
        fetchOpenRouterModels: { useQuery: mocks.fetchModels },
        fetchOpenAICompatibleModels: idle,
        fetchOllamaModels: idle,
        syncProviderModelsToDatabase: {
          useMutation: () => ({ mutateAsync: mocks.sync }),
        },
        setDefaultEmbeddingModel: { useMutation: () => ({}) },
      },
    },
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("preserves saved selections after a failed fetch and allows sync after recovery", async () => {
  const model = { id: "a/b", name: "AB" };
  const refetch = vi.fn();
  const dialog = React.createElement(SyncModelsDialog, {
    open: true,
    provider: "OpenRouter",
    onOpenChange: vi.fn(),
  });
  mocks.fetchModels.mockReturnValue({
    refetch,
    error: new Error("unavailable"),
    isSuccess: false,
  });
  const view = render(dialog);
  const button = () =>
    screen.getByRole("button", {
      name: "settings.aiModels.syncDialog.syncButton",
    }) as HTMLButtonElement;
  expect(button().disabled).toBe(true);
  fireEvent.click(button());
  expect(mocks.sync).not.toHaveBeenCalled();

  mocks.fetchModels.mockReturnValue({
    refetch,
    data: [model],
    error: new Error("stale"),
    isSuccess: false,
  });
  view.rerender(React.cloneElement(dialog));
  expect(button().disabled).toBe(true);

  mocks.fetchModels.mockReturnValue({
    refetch,
    data: [model],
    isSuccess: true,
  });
  view.rerender(React.cloneElement(dialog));
  expect(button().disabled).toBe(false);
  fireEvent.click(button());
  await waitFor(() =>
    expect(mocks.sync).toHaveBeenCalledWith({
      provider: "OpenRouter",
      models: [model],
    }),
  );
});
