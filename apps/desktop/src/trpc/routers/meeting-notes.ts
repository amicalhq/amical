import { SyncIdSchema } from "@amical/api-contracts/apps/v1";
import { observable } from "@trpc/server/observable";
import { z } from "zod";
import type { MeetingNoteState } from "@/services/meeting-notes/transcript-store";
import { NOTE_RECORDING_CHANGE_EVENTS } from "@/services/note-recording/service";
import { createRouter, procedure } from "../trpc";

export const meetingNotesRouter = createRouter({
  transcript: createRouter({
    forNote: procedure
      .input(z.object({ noteId: SyncIdSchema }))
      .query(({ ctx, input }) =>
        ctx.services.noteTranscriptStore.forNote(input.noteId),
      ),

    segments: procedure
      .input(
        z.object({
          recordingId: z.string().min(1),
          rev: z.number().int().min(0),
          afterSeq: z.number().int().min(0).default(0),
          limit: z.number().int().min(1).max(500).default(200),
        }),
      )
      .query(({ ctx, input: { recordingId, rev, afterSeq, limit } }) =>
        ctx.services.noteTranscriptStore.segments(recordingId, rev, {
          afterSeq,
          limit,
        }),
      ),

    // "Try again" on a local transcript that failed.
    retry: procedure
      .input(z.object({ recordingId: z.string().min(1) }))
      .mutation(({ ctx, input }) =>
        ctx.services.noteTranscriptionService.retry(input.recordingId),
      ),
  }),

  // The state of one note: now, then after each change.
  onNoteState: procedure
    .input(z.object({ noteId: SyncIdSchema }))
    .subscription(({ ctx, input: { noteId } }) =>
      observable<MeetingNoteState>((emit) => {
        const { noteTranscriptStore, noteRecordingService } = ctx.services;
        // Of the transcripts, and of the recordings themselves.
        const onChange = (change: { noteId: string }) => {
          if (change.noteId !== noteId) return;
          emit.next({
            noteId,
            recordings: noteTranscriptStore.forNote(noteId),
          });
        };
        noteTranscriptStore.on("changed", onChange);
        for (const event of NOTE_RECORDING_CHANGE_EVENTS) {
          noteRecordingService?.on(event, onChange);
        }
        onChange({ noteId });
        return () => {
          noteTranscriptStore.off("changed", onChange);
          for (const event of NOTE_RECORDING_CHANGE_EVENTS) {
            noteRecordingService?.off(event, onChange);
          }
        };
      }),
    ),
});
