import { useEffect, useState } from "react";
import {
  VIEW_POLL_MS,
  type NoteRecordingView,
} from "@/services/note-recording/recording-view";
import type { ShownNoteRecording } from "@/services/note-recording/service";
import { api } from "@/trpc/react";

/** Without what changes many times a second: see LevelBars and useLiveText. */
export type RunningNoteRecording = Omit<
  NoteRecordingView,
  "tracks" | "segments" | "partials"
>;

const wholeSeconds = (ms: number) => Math.floor(ms / 1000) * 1000;

const stateOf = (
  view: NoteRecordingView | null,
): RunningNoteRecording | null => {
  if (!view) return null;
  const {
    tracks: _tracks,
    segments: _segments,
    partials: _partials,
    ...state
  } = view;
  return {
    ...state,
    elapsedMs: wholeSeconds(view.elapsedMs),
    timeLeftMs: view.timeLeftMs === null ? null : wholeSeconds(view.timeLeftMs),
  };
};

/**
 * The note recording that runs, or that is being sent; with a note id, only
 * that of this note. It changes at most once a second while nothing happens.
 */
export function useNoteRecording(noteId?: string): RunningNoteRecording | null {
  const utils = api.useUtils();
  const [shown, setShown] = useState<ShownNoteRecording | null>(null);
  api.noteRecording.onChange.useSubscription(undefined, {
    onData: (recording) => {
      setShown(recording);
      void utils.noteRecording.view.invalidate();
    },
  });
  const isWanted = shown !== null && (!noteId || shown.noteId === noteId);
  const { data: state } = api.noteRecording.view.useQuery(undefined, {
    enabled: isWanted,
    // Null: all of it is sent. The next change asks again.
    refetchInterval: ({ state }) =>
      state.data === null ? false : VIEW_POLL_MS,
    select: stateOf,
  });
  // A query that is off still gives its last answer.
  return isWanted && state?.recordingId === shown.recordingId ? state : null;
}

// A new stream opens in less time than this, so the message does not flicker.
const LIVE_TEXT_GRACE_MS = 3000;

/** What to say when the live text of a recording is away; null if it is not. */
export function useLiveTextProblem(
  recording: RunningNoteRecording | null,
): "noteCannotSync" | "noLiveText" | null {
  // Only a cloud recording has live text.
  const away =
    recording?.processing === "cloud" &&
    recording.phase === "recording" &&
    !recording.live;
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (!away) return;
    const timer = setTimeout(() => setLost(true), LIVE_TEXT_GRACE_MS);
    return () => {
      clearTimeout(timer);
      setLost(false);
    };
  }, [away]);
  if (!recording || !lost) return null;
  return recording.noteCannotSync ? "noteCannotSync" : "noLiveText";
}

function useNotesAvailable() {
  const [available, setAvailable] = useState({
    noteWindow: false,
    recording: false,
  });
  api.noteRecording.onAvailable.useSubscription(undefined, {
    onData: setAvailable,
  });
  return available;
}

/** False where the flag is off, and on computers that cannot record. */
export const useCanRecordNotes = () => useNotesAvailable().recording;

/** False where the flag is off. */
export const useNoteWindowEnabled = () => useNotesAvailable().noteWindow;
