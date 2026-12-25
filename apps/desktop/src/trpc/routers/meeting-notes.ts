import { SyncIdSchema } from "@amical/api-contracts/apps/v1";
import { observable } from "@trpc/server/observable";
import type { MeetingNotice } from "@/types/meeting-notice";
import { z } from "zod";
import type { MeetingNoteState } from "@/services/meeting-notes/transcript-store";
import { NOTE_RECORDING_CHANGE_EVENTS } from "@/services/note-recording/service";
import { createRouter, procedure } from "../trpc";

const noteInput = z.object({ noteId: SyncIdSchema });
const generationInput = z.object({ generationId: z.string().uuid() });
// The edited summary that the user saw, and agreed to replace.
const revisionInput = z.number().int().positive().optional();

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

  // A summary that the user asks for: the first one, again, or in a language.
  requestGeneration: procedure
    .input(
      z.object({
        noteId: SyncIdSchema,
        language: z.string().min(1).max(35),
        replacesRevision: revisionInput,
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.services.noteGenerationService.requestGeneration(input),
    ),

  cancel: procedure
    .input(generationInput)
    .mutation(({ ctx, input }) =>
      ctx.services.noteGenerationService.cancel(input.generationId),
    ),

  // "Try again" on a summary run that failed.
  retry: procedure
    .input(generationInput.extend({ replacesRevision: revisionInput }))
    .mutation(({ ctx, input }) =>
      ctx.services.noteGenerationService.retry(
        input.generationId,
        input.replacesRevision,
      ),
    ),

  // "Delete summary".
  deleteView: procedure
    .input(noteInput)
    .mutation(({ ctx, input }) =>
      ctx.services.noteGenerationService.deleteView(input.noteId),
    ),

  // The state of one note: now, then after each change.
  onNoteState: procedure
    .input(noteInput)
    .subscription(({ ctx, input: { noteId } }) =>
      observable<MeetingNoteState>((emit) => {
        const {
          noteTranscriptStore,
          noteRecordingService,
          noteGenerationService,
        } = ctx.services;
        // Of the transcripts, of the recordings themselves, and of the
        // summary and its runs.
        let summary = noteGenerationService.stateForNote(noteId);
        const onChange = (change: { noteId: string; kind?: string }) => {
          if (change.noteId !== noteId) return;
          // More text of a transcript does not change the summary state.
          if (change.kind !== "segments") {
            summary = noteGenerationService.stateForNote(noteId);
          }
          emit.next({
            noteId,
            recordings: noteTranscriptStore.forNote(noteId),
            recording: noteRecordingService?.noteState(noteId) ?? {
              notices: [],
              uploads: {},
            },
            summary,
          });
        };
        noteTranscriptStore.on("changed", onChange);
        noteGenerationService.on("changed", onChange);
        for (const event of NOTE_RECORDING_CHANGE_EVENTS) {
          noteRecordingService?.on(event, onChange);
        }
        onChange({ noteId });
        // An open page is a moment to start work that an event missed.
        void noteGenerationService.reconcile(noteId);
        return () => {
          noteTranscriptStore.off("changed", onChange);
          noteGenerationService.off("changed", onChange);
          for (const event of NOTE_RECORDING_CHANGE_EVENTS) {
            noteRecordingService?.off(event, onChange);
          }
        };
      }),
    ),

  // The notices of the widget: now, then after each change.
  onNotices: procedure.subscription(({ ctx }) =>
    observable<MeetingNotice[]>((emit) => {
      const service = ctx.services.meetingNoticeService;
      if (!service) return;
      const onChange = () => emit.next(service.notices());
      service.on("changed", onChange);
      onChange();
      return () => {
        service.off("changed", onChange);
      };
    }),
  ),
  closeNotice: procedure
    .input(z.object({ id: z.string() }))
    .mutation(({ ctx, input }) =>
      ctx.services.meetingNoticeService?.close(input.id),
    ),
  // Runs while the note window shows this note. It gives no data.
  shownInNoteWindow: procedure
    .input(noteInput)
    .subscription(({ ctx, input: { noteId } }) =>
      observable<never>(() => {
        const service = ctx.services.meetingNoticeService;
        service?.noteShown(noteId);
        return () => service?.noteHidden(noteId);
      }),
    ),
});
