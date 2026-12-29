// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ setPassThroughReason: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/renderer/widget/pass-through", () => ({
  setPassThroughReason: mocks.setPassThroughReason,
}));

import { WidgetToast } from "@/renderer/widget/components/WidgetToast";

const toast = (props: { traceId?: string; onCopy?: () => void } = {}) =>
  render(
    React.createElement(WidgetToast, {
      title: "No speech detected",
      onActionClick: vi.fn(),
      onCopy: vi.fn(),
      onDismiss: vi.fn(),
      ...props,
    }),
  );

afterEach(() => {
  cleanup();
  mocks.setPassThroughReason.mockClear();
});

describe("WidgetToast", () => {
  it("makes the window clickable only while the pointer is on the toast", () => {
    const { container, unmount } = toast();
    expect(mocks.setPassThroughReason).not.toHaveBeenCalled();

    const card = container.firstElementChild!;
    fireEvent.mouseEnter(card);
    expect(mocks.setPassThroughReason).toHaveBeenLastCalledWith("toast", true);
    fireEvent.mouseLeave(card);
    expect(mocks.setPassThroughReason).toHaveBeenLastCalledWith("toast", false);

    // Closing under the pointer gives the clicks back.
    fireEvent.mouseEnter(card);
    unmount();
    expect(mocks.setPassThroughReason).toHaveBeenLastCalledWith("toast", false);
  });

  it("leaves the window alone when it closes without the pointer on it", () => {
    const { unmount } = toast();
    unmount();
    expect(mocks.setPassThroughReason).not.toHaveBeenCalled();
  });

  it("copies the error ID through onCopy", () => {
    const onCopy = vi.fn();
    const { getByText } = toast({ traceId: "trace-1", onCopy });
    fireEvent.click(getByText("widget.notifications.copyErrorId"));
    expect(onCopy).toHaveBeenCalledWith("trace-1");
  });
});
