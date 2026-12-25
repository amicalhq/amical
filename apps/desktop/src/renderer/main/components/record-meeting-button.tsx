import { useState } from "react";
import { Mic } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import type { StartFailure } from "@/services/note-recording/service";
import { api } from "@/trpc/react";
import { RecordingStartNotice } from "./recording-start-notice";

type RecordMeetingButtonProps = {
  /** Records into this note; without it, into a new note that then opens. */
  noteId?: string;
};

/** Not shown where recording is not available; off while a recording runs. */
export function RecordMeetingButton({ noteId }: RecordMeetingButtonProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const utils = api.useUtils();
  const { data: availability } = api.noteRecording.availability.useQuery();
  const [recording, setRecording] = useState(false);
  api.noteRecording.onChange.useSubscription(undefined, {
    onData: (current) => setRecording(current !== null),
  });
  const start = api.noteRecording.start.useMutation({
    onSuccess: (started, input) => {
      if (started.failure || input) return;
      void utils.notes.getNotes.invalidate();
      navigate({
        to: "/notes/$noteId",
        params: { noteId: started.noteId },
        search: {},
      });
    },
  });
  // Why the last click did not start a recording; shown at the button.
  const failure: StartFailure | null = start.isError
    ? { reason: "capture_failed" }
    : (start.data?.failure ?? null);

  if (!availability?.available) return null;
  return (
    <Popover
      open={failure !== null}
      onOpenChange={(open) => !open && start.reset()}
    >
      <PopoverAnchor asChild>
        <Button
          variant={noteId ? "ghost" : "outline"}
          size="sm"
          disabled={recording || start.isPending}
          onClick={() => start.mutate(noteId ? { noteId } : undefined)}
        >
          <Mic className="h-4 w-4" />
          {t(
            noteId
              ? "settings.notes.meeting.record"
              : "settings.notes.meeting.recordMeeting",
          )}
        </Button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        collisionPadding={16}
        className="w-[min(30rem,calc(100vw-2rem))] rounded-lg border-0 p-0"
      >
        {failure && (
          <RecordingStartNotice
            failure={failure}
            onRecordInNewNote={() => start.mutate(undefined)}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
