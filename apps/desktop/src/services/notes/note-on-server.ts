import { Effect } from "effect";
import { db } from "../../db";
import { noteServerState } from "../../db/settings-sync/notes";

const TIMINGS = {
  /** How often the local sync state is read while the note is on its way. */
  checkMs: 1000,
  /** The same for a note that cannot reach the server: an edit can fix it. */
  blockedCheckMs: 10_000,
  /** Sync is asked to run at once, then again after this, doubled each time. */
  firstWakeMs: 2000,
  maxWakeMs: 60_000,
};

export interface NoteOnServerOptions {
  /** Starts a sync now, without the delay after an edit. */
  wake: () => void;
  /** Called at each check while the server does not have the note. */
  onBlocked: (blocked: boolean) => void;
  timings?: typeof TIMINGS;
}

/**
 * Ends when the server has the note in this account, for features that need
 * it there first, for example a recording. It also ends when only the server
 * can say more: for a note that is deleted there, or not on this device. It asks sync to upload the note at
 * once, and again with backoff while it waits: offline, a server error, or
 * note sync paused. A note that cannot reach the server costs no network
 * calls; it is checked again from time to time, because an edit can fix it.
 * Interrupt it to stop, for example at sign-out or when the note is deleted.
 */
export function waitForNoteOnServer(
  noteId: string,
  accountId: string,
  { wake, onBlocked, timings = TIMINGS }: NoteOnServerOptions,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    let wakeAfterMs = timings.firstWakeMs;
    let nextWakeAt = 0;
    while (true) {
      const state = noteServerState(db, noteId, accountId);
      if (state === "ready") return;
      onBlocked(state === "blocked");
      if (state === "blocked") {
        yield* Effect.sleep(timings.blockedCheckMs);
        continue;
      }
      const now = Date.now();
      if (now >= nextWakeAt) {
        wake();
        nextWakeAt = now + wakeAfterMs;
        wakeAfterMs = Math.min(wakeAfterMs * 2, timings.maxWakeMs);
      }
      yield* Effect.sleep(timings.checkMs);
    }
  });
}
