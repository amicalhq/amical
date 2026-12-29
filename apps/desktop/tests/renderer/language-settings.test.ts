// @vitest-environment jsdom

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { LanguageSettings } from "../../src/renderer/main/pages/settings/dictation/components/LanguageSettings";
import { ChangeModal } from "../../src/renderer/onboarding/components/shared/ChangeModal";

const mocks = vi.hoisted(() => ({
  settings: { autoDetectEnabled: false, languages: ["en"] },
  mutateAsync: vi.fn().mockResolvedValue(true),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/trpc/react", () => ({
  api: {
    useUtils: () => ({
      settings: {
        getDictationSettings: { invalidate: vi.fn() },
      },
    }),
    settings: {
      getDictationSettings: {
        useQuery: () => ({
          data: mocks.settings,
          isLoading: false,
        }),
      },
      setDictationSettings: {
        useMutation: () => ({
          mutateAsync: mocks.mutateAsync,
          isPending: false,
        }),
      },
    },
  },
}));

describe("LanguageSettings", () => {
  afterEach(() => {
    cleanup();
    mocks.mutateAsync.mockClear();
  });

  it("allows replacing English after removing it, inside a dialog", async () => {
    const onOpenChange = vi.fn();
    render(
      React.createElement(ChangeModal, {
        open: true,
        onOpenChange,
        title: "Change languages",
        children: React.createElement(LanguageSettings),
      }),
    );

    const englishChip = screen.getByText("🇺🇸 English").parentElement;
    const removeButton = englishChip?.querySelector("button");
    expect(removeButton).not.toBeNull();

    fireEvent.click(removeButton!);
    fireEvent.mouseDown(screen.getByRole("combobox"));
    const germanOption = await screen.findByText("🇩🇪 German");

    // The list is outside the dialog in the DOM: a press on it must not count as
    // a press outside the dialog.
    fireEvent.pointerDown(germanOption);
    fireEvent.mouseDown(germanOption);
    fireEvent.click(germanOption);

    await waitFor(() => {
      // Clearing the last chip persists the (valid) empty selection, then
      // picking German persists the replacement.
      expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
      expect(mocks.mutateAsync).toHaveBeenNthCalledWith(1, {
        autoDetectEnabled: false,
        languages: [],
      });
      expect(mocks.mutateAsync).toHaveBeenLastCalledWith({
        autoDetectEnabled: false,
        languages: ["de"],
      });
    });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("keeps the languages on Escape in the closed field, and lets the dialog close", () => {
    const onOpenChange = vi.fn();
    render(
      React.createElement(ChangeModal, {
        open: true,
        onOpenChange,
        title: "Change languages",
        children: React.createElement(LanguageSettings),
      }),
    );

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });

    expect(mocks.mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByText("🇺🇸 English")).toBeTruthy();
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange.mock.calls[0][0]).toBe(false);
  });
});
