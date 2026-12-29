import { app } from "electron";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { noteRecordingRouter } from "../../src/trpc/routers/note-recording";
import type { NoteRecordingFailed } from "../../src/services/note-recording/service";
import NotesService from "../../src/services/notes-service";
import { DESKTOP_NOTES_FLAG } from "../../src/types/remote-config";

const NOTE_ID = "nt_a00000000000000000000000";

afterEach(() => {
  Reflect.set(app, "isPackaged", false);
});

const makeCaller = (localEnabled = true) => {
  const service = {
    status: vi.fn(() => ({ recordingId: null, capture: null, recordings: [] })),
    isLocalEnabled: vi.fn(() => localEnabled),
    start: vi.fn(
      (_noteId: string): Effect.Effect<void, NoteRecordingFailed> =>
        Effect.void,
    ),
    view: vi.fn(() => null),
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(() => Effect.void),
  };
  const caller = noteRecordingRouter.createCaller({
    services: { noteRecordingService: service, remoteConfigService },
  } as never);
  return { service, caller };
};

const configListeners = new Set<() => void>();
const flags = { [DESKTOP_NOTES_FLAG]: false };
const remoteConfigService = {
  getConfig: () => ({ flags }),
  onChange: (listener: () => void) => {
    configListeners.add(listener);
    return () => configListeners.delete(listener);
  },
};
/** What a window hears of the availability, until the end of the test. */
const available = async (
  caller: ReturnType<typeof noteRecordingRouter.createCaller>,
) => {
  const heard: unknown[] = [];
  (await caller.onAvailable()).subscribe({
    next: (value) => heard.push(value),
  });
  return heard;
};

describe("noteRecordingRouter", () => {
  it("tells the windows when the flag changes", async () => {
    Reflect.set(app, "isPackaged", true);
    const { service, caller } = makeCaller(false);
    const heard = await available(caller);
    service.isLocalEnabled.mockReturnValue(true);
    flags[DESKTOP_NOTES_FLAG] = true;
    configListeners.forEach((listener) => listener());
    expect(heard).toEqual([
      { noteWindow: false, recording: false },
      { noteWindow: true, recording: true },
    ]);
  });

  it("the controls and start work in a packaged build; the development panel does not", async () => {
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
    expect(await caller.start({ noteId: NOTE_ID })).toEqual({
      noteId: NOTE_ID,
      failure: null,
    });
    expect(service.start).toHaveBeenCalledWith(NOTE_ID);
  });

  it("refuses to start where local recording is off", async () => {
    const { service, caller } = makeCaller(false);
    expect(await caller.start({ noteId: NOTE_ID })).toEqual({
      noteId: null,
      failure: { reason: "not_available" },
    });
    expect(service.start).not.toHaveBeenCalled();
  });

  it("without a note id, records into a new note", async () => {
    const { service, caller } = makeCaller();
    const { noteId } = await caller.start();
    expect(service.start).toHaveBeenCalledWith(noteId);
    expect(await NotesService.getInstance().getNote(noteId!)).toMatchObject({
      title: "",
    });
  });

  it("answers without the service (not macOS)", async () => {
    const caller = noteRecordingRouter.createCaller({
      services: { noteRecordingService: null, remoteConfigService },
    } as never);
    expect(await available(caller)).toEqual([
      { noteWindow: true, recording: false },
    ]);
    expect(await caller.view()).toBeNull();
    await caller.pause();
    await caller.stop();
  });
});
