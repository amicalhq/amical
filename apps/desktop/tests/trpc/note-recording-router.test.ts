import { app } from "electron";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noteRecordingRouter } from "../../src/trpc/routers/note-recording";

afterEach(() => {
  Reflect.set(app, "isPackaged", false);
});

const makeCaller = () => {
  const service = {
    status: vi.fn(() => ({ recordingId: null, capture: null, recordings: [] })),
    start: vi.fn(() => Effect.void),
    view: vi.fn(() => null),
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(() => Effect.void),
  };
  const caller = noteRecordingRouter.createCaller({
    services: { noteRecordingService: service },
  } as never);
  return { service, caller };
};

describe("noteRecordingRouter", () => {
  it("the recording window controls work in a packaged build; the development panel does not", async () => {
    Reflect.set(app, "isPackaged", true);
    const { service, caller } = makeCaller();

    expect(await caller.view()).toBeNull();
    await caller.pause();
    await caller.resume();
    await caller.stop();
    expect(service.view).toHaveBeenCalledOnce();
    expect(service.pause).toHaveBeenCalledOnce();
    expect(service.resume).toHaveBeenCalledOnce();
    expect(service.stop).toHaveBeenCalledOnce();

    expect(await caller.status()).toBeNull();
    await expect(caller.start()).rejects.toThrow("not available");
    expect(service.start).not.toHaveBeenCalled();
  });

  it("answers without the service (not macOS)", async () => {
    const caller = noteRecordingRouter.createCaller({
      services: { noteRecordingService: null },
    } as never);
    expect(await caller.view()).toBeNull();
    await caller.pause();
    await caller.stop();
  });
});
