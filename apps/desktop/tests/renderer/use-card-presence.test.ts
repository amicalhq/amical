// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  CARD_EXIT_MS,
  useCardPresence,
} from "@/renderer/widget/hooks/useCardPresence";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const setup = () =>
  renderHook(({ card }: { card: string | null }) => useCardPresence(card), {
    initialProps: { card: null as string | null },
  });

describe("useCardPresence", () => {
  it("keeps the last card through its exit, then drops it", () => {
    const hook = setup();
    expect(hook.result.current).toEqual({ card: null, closing: false });

    hook.rerender({ card: "a" });
    expect(hook.result.current).toEqual({ card: "a", closing: false });

    hook.rerender({ card: null });
    expect(hook.result.current).toEqual({ card: "a", closing: true });
    act(() => vi.advanceTimersByTime(CARD_EXIT_MS - 1));
    expect(hook.result.current.card).toBe("a");
    act(() => vi.advanceTimersByTime(1));
    expect(hook.result.current).toEqual({ card: null, closing: false });
  });

  it("shows a card that opens during the exit at once", () => {
    const hook = setup();
    hook.rerender({ card: "a" });
    hook.rerender({ card: null });

    hook.rerender({ card: "b" });
    expect(hook.result.current).toEqual({ card: "b", closing: false });
    act(() => vi.advanceTimersByTime(CARD_EXIT_MS));
    expect(hook.result.current).toEqual({ card: "b", closing: false });
  });
});
