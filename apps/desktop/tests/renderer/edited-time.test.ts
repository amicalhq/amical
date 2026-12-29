// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EditedTime } from "@/renderer/main/pages/notes/components/edited-time";

vi.mock("react-i18next", () => {
  const translation = {
    t: (_key: string, { date }: { date: string }) => date,
    i18n: { language: "en" },
  };
  return { useTranslation: () => translation };
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("moves on while the note stays open", () => {
  const { container } = render(
    createElement(EditedTime, { lastEditDate: new Date(), isSyncing: false }),
  );
  expect(container.textContent).toBe("now");
  act(() => vi.advanceTimersByTime(5 * 60_000));
  expect(container.textContent).toBe("5 minutes ago");
});
