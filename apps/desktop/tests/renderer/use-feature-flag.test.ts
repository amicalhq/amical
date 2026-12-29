// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

type FlagsState = {
  flags: Record<string, string | boolean>;
  payloads: Record<string, unknown>;
};

const mocks = vi.hoisted(() => ({
  setData: vi.fn(),
  getData: vi.fn(),
  onData: undefined as ((state: FlagsState) => void) | undefined,
}));

vi.mock("@/trpc/react", () => ({
  api: {
    useUtils: () => ({
      featureFlags: {
        getFlag: { setData: mocks.setData, getData: mocks.getData },
      },
    }),
    featureFlags: {
      getFlag: {
        useQuery: () => ({ data: { value: true, payload: undefined } }),
      },
      onChange: {
        useSubscription: (
          _input: undefined,
          options: { onData: (state: FlagsState) => void },
        ) => {
          mocks.onData = options.onData;
        },
      },
    },
  },
}));

import { useFeatureFlag } from "@/hooks/useFeatureFlag";

describe("useFeatureFlag", () => {
  it("takes its flag's new value from each push of the main process", () => {
    renderHook(() => useFeatureFlag("note-window"));

    mocks.onData!({
      flags: { "note-window": "test", other: true },
      payloads: { "note-window": { text: "hi" } },
    });

    expect(mocks.setData).toHaveBeenCalledExactlyOnceWith(
      { key: "note-window" },
      { value: "test", payload: { text: "hi" } },
    );
  });

  it("leaves a key the main process has not cached to the query's first read", () => {
    mocks.setData.mockClear();
    mocks.getData.mockReturnValue(undefined);
    renderHook(() => useFeatureFlag("new-flag"));

    mocks.onData!({ flags: { "note-window": true }, payloads: {} });

    expect(mocks.setData).not.toHaveBeenCalled();
  });
});
