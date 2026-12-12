import { useState } from "react";
import { Mic } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { api } from "@/trpc/react";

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
    onSuccess: (started) => {
      if (noteId) return;
      void utils.notes.getNotes.invalidate();
      navigate({
        to: "/notes/$noteId",
        params: { noteId: started.noteId },
        search: {},
      });
    },
    onError: (error) => {
      toast.error(
        t("settings.notes.meeting.recordFailed", { message: error.message }),
      );
    },
  });

  if (!availability?.available) return null;
  return (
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
  );
}
