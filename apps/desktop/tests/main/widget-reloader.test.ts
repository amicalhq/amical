import { describe, expect, it, vi } from "vite-plus/test";
import { createWidgetReloader } from "../../src/main/core/widget-reloader";
import type { PublicState } from "../../src/main/lifecycle/projection";

function setup(initial: PublicState) {
  let state = initial;
  let listener = (): void => {};
  const reload = vi.fn();
  const requestReload = createWidgetReloader(
    { getWidgetWindow: () => ({ webContents: { reload } }) } as never,
    {
      getSnapshot: () => ({ projection: { publicState: state } }),
      onSnapshot: (next: () => void) => {
        listener = next;
      },
    } as never,
  );
  const setState = (next: PublicState): void => {
    state = next;
    listener();
  };
  return { reload, requestReload, setState };
}

describe("widget reloader", () => {
  it("reloads at once when no dictation is active", () => {
    const { reload, requestReload } = setup("idle");
    requestReload();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("waits for the dictation to end, then reloads once", () => {
    const { reload, requestReload, setState } = setup("starting");
    requestReload();
    requestReload();
    setState("recording");
    setState("stopping");
    expect(reload).not.toHaveBeenCalled();

    setState("idle");
    expect(reload).toHaveBeenCalledOnce();

    setState("recording");
    setState("idle");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not reload a widget that still gets input", () => {
    const { reload, setState } = setup("recording");
    setState("idle");
    expect(reload).not.toHaveBeenCalled();
  });
});
