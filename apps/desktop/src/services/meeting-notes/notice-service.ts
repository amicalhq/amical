import { EventEmitter } from "node:events";
import { Effect, Layer, Scope } from "effect";
import {
  isOpenGeneration,
  listNoteGenerations,
  runOfText,
} from "../../db/note-generations";
import { getNoteView, summaryViewId } from "../../db/note-views";
import { getNoteById } from "../../db/notes";
import { up } from "../../main/runtime/layer-helpers";
import {
  AppScopeTag,
  MeetingNoticeServiceTag,
  NoteGenerationServiceTag,
  NoteRecordingServiceTag,
} from "../../main/runtime/tags";
import { noteDisplayTitle } from "../../notes/title";
import type { MeetingNotice } from "../../types/meeting-notice";
import {
  NOTE_RECORDING_CHANGE_EVENTS,
  type NoteRecordingRef,
  type NoteRecordingService,
} from "../note-recording/service";

type SummaryNotice = Extract<MeetingNotice, { noteTitle: string }>;

/**
 * What the user is to know of a meeting while another app is in front. The
 * widget shows it. The note page has the same messages, so a note that the
 * note window shows needs none here.
 */
export class MeetingNoticeService extends EventEmitter<{ changed: [] }> {
  /** The recording that runs, or else the last one. */
  private recording: NoteRecordingRef | null = null;
  /** The notices of that recording that the user closed or saw in the note. */
  private readonly closed = new Set<string>();
  /** The notes whose recording ended in this run of the app, and when. */
  private readonly awaitsSummary = new Map<string, number>();
  private summaries: SummaryNotice[] = [];
  /** The note that the note window shows. */
  private shownNoteId: string | null = null;

  constructor(
    private readonly recordings: Pick<
      NoteRecordingService,
      "noteState" | "closeCard"
    >,
  ) {
    super();
  }

  static readonly Live: Layer.Layer<
    MeetingNoticeServiceTag,
    never,
    NoteRecordingServiceTag | NoteGenerationServiceTag | AppScopeTag
  > = Layer.effect(
    MeetingNoticeServiceTag,
    Effect.gen(function* () {
      const recordingService = yield* NoteRecordingServiceTag;
      const generationService = yield* NoteGenerationServiceTag;
      const appScope = yield* AppScopeTag;
      if (!recordingService) return null;

      const service = new MeetingNoticeService(recordingService);
      const onStarted = (recording: NoteRecordingRef) =>
        service.recordingStarted(recording);
      const onEnded = ({ noteId }: NoteRecordingRef) =>
        service.recordingEnded(noteId);
      const onChanged = () => service.update();
      const onSummaryChanged = ({ noteId }: { noteId: string }) =>
        void service.summaryChanged(noteId);
      recordingService.on("recording-started", onStarted);
      recordingService.on("capture-ended", onEnded);
      for (const event of NOTE_RECORDING_CHANGE_EVENTS)
        recordingService.on(event, onChanged);
      generationService.on("changed", onSummaryChanged);
      yield* Scope.addFinalizer(
        appScope,
        Effect.sync(() => {
          recordingService.off("recording-started", onStarted);
          recordingService.off("capture-ended", onEnded);
          for (const event of NOTE_RECORDING_CHANGE_EVENTS)
            recordingService.off(event, onChanged);
          generationService.off("changed", onSummaryChanged);
        }),
      );
      up("meetingNoticeService");
      return service;
    }),
  );

  notices(): MeetingNotice[] {
    return this.all().filter(({ id }) => !this.closed.has(id));
  }

  /** Also those that the user closed or saw. */
  private all(): MeetingNotice[] {
    return [...this.ofRecording(), ...this.summaries];
  }

  /** The user closed it, or its time is over. */
  close(id: string): void {
    const notice = this.ofRecording().find((shown) => shown.id === id);
    if (notice) this.recordings.closeCard(notice.kind);
    this.closed.add(id);
    this.update();
  }

  /** The note window shows this note now; its notices count as seen. */
  noteShown(noteId: string): void {
    this.shownNoteId = noteId;
    this.update();
  }

  noteHidden(noteId: string): void {
    // The window can show the next note before it leaves this one.
    if (this.shownNoteId === noteId) this.shownNoteId = null;
  }

  recordingStarted(recording: NoteRecordingRef): void {
    this.recording = recording;
    this.awaitsSummary.delete(recording.noteId);
    this.summaries = this.summaries.filter(
      ({ id, noteId }) => noteId !== recording.noteId && !this.closed.has(id),
    );
    this.closed.clear();
  }

  recordingEnded(noteId: string): void {
    this.awaitsSummary.set(noteId, Date.now());
  }

  /** The automatic summary after a recording is there, or it failed. */
  async summaryChanged(noteId: string): Promise<void> {
    const endedAtMs = this.awaitsSummary.get(noteId);
    const hasCard = this.summaries.some((card) => card.noteId === noteId);
    if (endedAtMs === undefined && !hasCard) return;
    const run = listNoteGenerations(noteId).at(-1);
    // After "Try again" the card is old. A deleted note has no run.
    if (hasCard) {
      this.summaries = this.summaries.filter(
        (card) => card.noteId !== noteId || card.id === run?.id,
      );
      this.update();
    }
    if (endedAtMs === undefined || !run) return;
    if (run.createdAtMs < endedAtMs || isOpenGeneration(run)) return;
    const written = run.state === "done";
    if (written) {
      // The text can still come with the next sync. The note can also keep its
      // earlier summary, for example an edited one: then it never comes.
      const view = getNoteView(summaryViewId(noteId));
      if (!view || runOfText(view.id, view.generationId)?.id !== run.id) return;
    }
    this.awaitsSummary.delete(noteId);
    // The user who asked for a summary is at the note.
    if (run.trigger !== "auto") return;
    if (!written && run.state !== "failed") return;
    const note = await getNoteById(noteId);
    if (!note) return;
    this.summaries.push({
      id: run.id,
      noteId,
      kind: written ? "summary_ready" : "summary_failed",
      noteTitle: noteDisplayTitle(note),
    });
    this.update();
  }

  /** Tells the widget. What the user sees in the note window is closed. */
  update(): void {
    const all = this.all();
    // A problem that ended and comes back is a new one.
    const ids = all.map(({ id }) => id);
    for (const id of this.closed) if (!ids.includes(id)) this.closed.delete(id);
    for (const { id, noteId } of all)
      if (noteId === this.shownNoteId) this.closed.add(id);
    this.emit("changed");
  }

  private ofRecording(): Exclude<MeetingNotice, SummaryNotice>[] {
    if (!this.recording) return [];
    const { recordingId, noteId } = this.recording;
    return this.recordings.noteState(noteId).notices.flatMap((notice) =>
      // A macOS version that can never record other apps gets no card.
      notice.kind === "no_system_audio" && !notice.supported
        ? []
        : [{ ...notice, id: `${recordingId}:${notice.kind}`, noteId }],
    );
  }
}
