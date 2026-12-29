import { useRef, useState } from "react";
import { Mic } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { useCanRecordNotes } from "@/hooks/use-note-recording";
import { api } from "@/trpc/react";
import { RecordingStartNotice } from "./recording-start-notice";
import { startFailureOf } from "./start-failure";

type RecordMeetingButtonProps = {
  /** Records into this note; without it, into a new note that then opens. */
  noteId?: string;
};

/** Not shown where recording is not available; off while a recording runs. */
export function RecordMeetingButton({ noteId }: RecordMeetingButtonProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const utils = api.useUtils();
  const canRecord = useCanRecordNotes();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [recording, setRecording] = useState(false);
  api.noteRecording.onChange.useSubscription(undefined, {
    onData: (current) => setRecording(current?.capturing ?? false),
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
  const failure = startFailureOf(start);

  if (!canRecord) return null;
  return (
    <Popover
      open={failure !== null}
      onOpenChange={(open) => !open && start.reset()}
    >
      <Button
        ref={buttonRef}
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
      <PopoverContent
        anchor={buttonRef}
        align="start"
        collisionPadding={16}
        className="w-[min(30rem,calc(100vw-2rem))]"
        variant="bare"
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
