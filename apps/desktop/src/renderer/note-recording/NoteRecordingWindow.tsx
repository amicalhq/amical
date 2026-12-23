import { useEffect, useState } from "react";
import { VIEW_POLL_MS } from "@/services/note-recording/recording-view";
import { api } from "@/trpc/react";
import { NoteRecordingPanel } from "./NoteRecordingPanel";

// A new stream opens in less time than this, so the notice does not flicker.
const LIVE_TEXT_GRACE_MS = 3000;

export function NoteRecordingWindow() {
  const { data: view } = api.noteRecording.view.useQuery(undefined, {
    refetchInterval: VIEW_POLL_MS,
  });
  const pause = api.noteRecording.pause.useMutation();
  const resume = api.noteRecording.resume.useMutation();
  const stop = api.noteRecording.stop.useMutation();
  const navigateMainWindow = api.widget.navigateMainWindow.useMutation();

  // Only a cloud recording has live text that can stop.
  const live = view?.processing !== "cloud" || view.live;
  const [liveTextStopped, setLiveTextStopped] = useState(false);
  useEffect(() => {
    if (live) {
      setLiveTextStopped(false);
      return;
    }
    const timer = setTimeout(
      () => setLiveTextStopped(true),
      LIVE_TEXT_GRACE_MS,
    );
    return () => clearTimeout(timer);
  }, [live]);

  if (!view) return null;
  return (
    <NoteRecordingPanel
      view={view}
      liveTextStopped={liveTextStopped}
      busy={stop.isPending}
      onPause={() => pause.mutate()}
      onResume={() => resume.mutate()}
      onStop={() => stop.mutate()}
      onOpenNote={() =>
        navigateMainWindow.mutate({ route: `/notes/${view.noteId}` })
      }
    />
  );
}
