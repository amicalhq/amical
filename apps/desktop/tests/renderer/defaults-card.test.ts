// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import DefaultsCard from "../../src/renderer/main/pages/settings/ai-models/components/defaults-card";
import type { ComboboxOption } from "../../src/components/ui/combobox";

const local = {
  value: "local::language::gemma",
  label: "Gemma (Local)",
  name: "Gemma",
  runsOn: { kind: "local", label: "On this computer" },
};
const remote = {
  value: "router::language::gpt",
  label: "GPT (OpenRouter)",
  name: "GPT",
  runsOn: { kind: "provider", label: "OpenRouter" },
};
const cloud = {
  value: "cloud",
  label: "Amical Cloud",
  name: "Amical Cloud",
  runsOn: { kind: "cloud", label: "Amical Cloud" },
};

const mocks = vi.hoisted(() => ({
  hook: {} as Record<string, unknown>,
  overrides: {} as { draft?: string },
  setModelOverride: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { model?: string }) =>
      values?.model ? `${key}:${values.model}` : key,
  }),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/hooks/useDefaultLanguageModel", () => ({
  useDefaultLanguageModel: () => mocks.hook,
}));

// One button per option, and one for picking the selected entry again.
vi.mock("@/components/ui/combobox", () => ({
  Combobox: (props: {
    options: ComboboxOption[];
    value: string;
    disabled?: boolean;
    onChange: (value: string) => void;
  }) =>
    React.createElement(
      "div",
      {
        "data-testid": "combobox",
        "data-value": props.value,
        "data-disabled": String(props.disabled ?? false),
      },
      [...props.options, { value: "", label: "again" }].map((option) =>
        React.createElement(
          "button",
          { key: option.value, onClick: () => props.onChange(option.value) },
          option.label,
        ),
      ),
    ),
}));

vi.mock("@/trpc/react", () => ({
  api: {
    useUtils: () => ({}),
    models: {
      getSelectedModel: { useQuery: () => ({ data: "speech-model" }) },
      getAvailableModels: {
        useQuery: () => ({ data: [{ id: "speech-model", name: "Speech 1" }] }),
      },
      getModelOverrides: {
        useQuery: () => ({ data: mocks.overrides, isSuccess: true }),
      },
      setModelOverride: {
        useMutation: () => ({ mutate: mocks.setModelOverride }),
      },
    },
  },
}));

function renderCard(hook: Record<string, unknown>, draft?: string) {
  mocks.hook = {
    modelOptions: [cloud, local, remote],
    defaultModelId: local.value,
    defaultModel: local,
    isLoaded: true,
    isCloudSpeechSelected: false,
    hasLanguageModels: true,
    hasModelOptions: true,
    ...hook,
  };
  mocks.overrides = { draft };
  render(React.createElement(DefaultsCard));
  const draftRow = screen.getAllByTestId("combobox")[1]!;
  return {
    draftRow,
    options: Array.from(
      draftRow.querySelectorAll("button"),
      (button) => button.textContent,
    ),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Draft row of the Defaults card", () => {
  it("offers the default model first, and no Amical Cloud, with local speech", () => {
    const { draftRow, options } = renderCard({});

    expect(options).toEqual([
      "settings.aiModels.defaults.draft.useDefault:Gemma",
      local.label,
      remote.label,
      "again",
    ]);
    expect(draftRow.dataset.disabled).toBe("false");
  });

  it("names the model before Amical Cloud when the default is Amical Cloud", () => {
    const { options } = renderCard({
      defaultModel: cloud,
      cloudFallbackModel: remote,
    });

    expect(options[0]).toBe("settings.aiModels.defaults.draft.useDefault:GPT");
  });

  it("offers Amical Cloud first with Amical Cloud speech", () => {
    const { options } = renderCard({ isCloudSpeechSelected: true });

    expect(options[0]).toBe("settings.dictation.formatting.cloudOptionLabel");
  });

  it("saves a model, clears it with the first entry, and ignores a repeated pick", () => {
    const { draftRow } = renderCard({}, remote.value);
    const [first, localOption, , again] = draftRow.querySelectorAll("button");
    expect(draftRow.dataset.value).toBe(remote.value);

    fireEvent.click(again!);
    expect(mocks.setModelOverride).not.toHaveBeenCalled();

    fireEvent.click(localOption!);
    expect(mocks.setModelOverride).toHaveBeenLastCalledWith({
      useCase: "draft",
      modelId: local.value,
    });

    fireEvent.click(first!);
    expect(mocks.setModelOverride).toHaveBeenLastCalledWith({
      useCase: "draft",
      modelId: null,
    });
  });

  it("asks for a model when no default is set but models exist", () => {
    const { draftRow } = renderCard({
      defaultModelId: "",
      defaultModel: undefined,
    });

    expect(draftRow.dataset.disabled).toBe("false");
    expect(
      screen.getByText("settings.aiModels.defaults.draft.noModel"),
    ).toBeTruthy();

    cleanup();
    renderCard({ defaultModelId: "", defaultModel: undefined }, remote.value);
    expect(
      screen.queryByText("settings.aiModels.defaults.draft.noModel"),
    ).toBeNull();
  });

  it("is disabled with a hint when local speech has no language model", () => {
    const hook = {
      modelOptions: [cloud],
      defaultModelId: "",
      defaultModel: undefined,
      hasLanguageModels: false,
      hasModelOptions: false,
    };
    const { draftRow, options } = renderCard(hook);

    expect(draftRow.dataset.disabled).toBe("true");
    expect(options[0]).toBe(
      "settings.aiModels.defaults.draft.useDefault:settings.aiModels.defaults.none",
    );
    expect(
      screen.getByText("settings.aiModels.defaults.draft.noLanguageModels"),
    ).toBeTruthy();

    cleanup();
    renderCard({ ...hook, isCloudSpeechSelected: true });
    expect(
      screen.queryByText("settings.aiModels.defaults.draft.noLanguageModels"),
    ).toBeNull();
  });
});
