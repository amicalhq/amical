import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type {
  AskHistoryMessage,
  AskSource,
} from "@amical/api-contracts/apps/v1";
import { app } from "electron";
import { Effect, Layer, Scope } from "effect";
import {
  addAskQuestion,
  deleteAskChat,
  endAskAnswer,
  getAskChat,
  listAskChats,
  noteTitles,
  renameAskChat,
  restartAskAnswer,
  stopUnfinishedAskAnswers,
} from "../../db/ask-chats";
import { logger } from "../../main/logger";
import { up } from "../../main/runtime/layer-helpers";
import {
  AppScopeTag,
  AskServiceTag,
  AuthServiceTag,
  ModelServiceTag,
  NoteTranscriptStoreTag,
  RemoteConfigServiceTag,
  SettingsServiceTag,
  TranscriptionServiceTag,
} from "../../main/runtime/tags";
import type {
  AskChat,
  AskChatEvent,
  AskChatSummary,
  AskError,
  AskMessage,
  AskStatus,
  StoredAskSource,
} from "../../types/ask";
import { DESKTOP_ASK_FLAG } from "../../types/remote-config";
import type { NoteTranscriptStore } from "../meeting-notes/transcript-store";
import { isWebAddress } from "../../utils/web-address";
import { focusNotes, noteTools } from "./answer-notes";
import { AskModelError, type AskAnswerEvent, type AskModel } from "./ask-model";
import { resolveAskModel } from "./resolve-ask-model";

/** The text of an answer goes to the window at most once in this time. */
const TEXT_EVENT_MS = 50;

export interface AskServiceOptions {
  isEnabled: () => boolean;
  /** The model that can answer now; null = none. */
  model: () => Promise<AskModel | null>;
  transcripts: Pick<NoteTranscriptStore, "forNote" | "segments">;
}

interface AskServiceEvents {
  "status-changed": [];
  "chats-changed": [];
  chat: [chatId: string, event: AskChatEvent];
}

/** An answer that is being written. */
interface Run {
  answerId: string;
  text: string;
  /** The app that Amical Cloud reads now. */
  activity?: string;
  abort: AbortController;
  textTimer: NodeJS.Timeout | null;
}

/**
 * Owns the chats about the notes of the user, and writes the answers. An
 * answer goes on when no window shows its chat.
 */
export class AskService extends EventEmitter<AskServiceEvents> {
  /** By chat: a chat has one answer at a time. */
  private readonly runs = new Map<string, Run>();

  constructor(private readonly options: AskServiceOptions) {
    super();
  }

  static readonly Live: Layer.Layer<
    AskServiceTag,
    never,
    | AuthServiceTag
    | SettingsServiceTag
    | ModelServiceTag
    | RemoteConfigServiceTag
    | TranscriptionServiceTag
    | NoteTranscriptStoreTag
    | AppScopeTag
  > = Layer.effect(
    AskServiceTag,
    Effect.gen(function* () {
      const authService = yield* AuthServiceTag;
      const settingsService = yield* SettingsServiceTag;
      const modelService = yield* ModelServiceTag;
      const remoteConfigService = yield* RemoteConfigServiceTag;
      const transcriptionService = yield* TranscriptionServiceTag;
      const transcripts = yield* NoteTranscriptStoreTag;
      const appScope = yield* AppScopeTag;

      stopUnfinishedAskAnswers();
      const service = new AskService({
        isEnabled: () =>
          !app.isPackaged ||
          remoteConfigService.getConfig().flags[DESKTOP_ASK_FLAG] === true,
        model: () =>
          resolveAskModel({
            authService,
            settingsService,
            modelService,
            transcriptionService,
          }),
        transcripts,
      });
      const statusChanged = () => void service.emit("status-changed");
      authService.on("authenticated", statusChanged);
      authService.on("logged-out", statusChanged);
      settingsService.on("formatter-config-changed", statusChanged);
      modelService.on("selection-changed", statusChanged);
      const stopConfig = remoteConfigService.onChange(statusChanged);
      yield* Scope.addFinalizer(
        appScope,
        Effect.sync(() => {
          authService.off("authenticated", statusChanged);
          authService.off("logged-out", statusChanged);
          settingsService.off("formatter-config-changed", statusChanged);
          modelService.off("selection-changed", statusChanged);
          stopConfig();
          service.close();
        }),
      );
      logger.main.info("Ask service initialized");
      up("askService");
      return service;
    }),
  );

  async status(): Promise<AskStatus> {
    const enabled = this.options.isEnabled();
    return {
      enabled,
      ready: enabled && (await this.options.model()) !== null,
    };
  }

  listChats(): AskChatSummary[] {
    return listAskChats();
  }

  getChat(chatId: string): AskChat | null {
    const chat = getAskChat(chatId);
    const run = this.runs.get(chatId);
    const answer = chat?.messages.at(-1);
    // The row gets the text when the answer ends.
    if (run && answer?.id === run.answerId) {
      answer.text = run.text;
      answer.activity = run.activity;
    }
    return chat;
  }

  /** Adds a question and starts its answer. Without a chat, in a new one. */
  send({
    chatId,
    text,
    noteIds,
  }: {
    chatId: string | null;
    text: string;
    noteIds: string[];
  }): { chatId: string } {
    if (chatId && this.runs.has(chatId)) {
      throw new Error("The chat has an answer that is not finished");
    }
    const titles = noteTitles(noteIds);
    const added = addAskQuestion(
      chatId,
      text,
      [...new Set(noteIds)].flatMap((id) => {
        const title = titles.get(id);
        return title === undefined ? [] : [{ id, title }];
      }),
    );
    this.start(added.chatId, added.answerId);
    this.emit("chats-changed");
    return { chatId: added.chatId };
  }

  /** Ends the answer that is being written; its text so far stays. */
  stop(chatId: string): void {
    const run = this.runs.get(chatId);
    if (run) this.end(chatId, run, { state: "stopped", text: run.text });
  }

  /** Writes the last answer again. */
  regenerate(chatId: string): void {
    if (!getAskChat(chatId)) return;
    const answerId = restartAskAnswer(chatId);
    if (answerId) this.start(chatId, answerId);
  }

  rename(chatId: string, title: string): void {
    renameAskChat(chatId, title);
    this.chatChanged(chatId);
    this.emit("chats-changed");
  }

  delete(chatId: string): void {
    const run = this.runs.get(chatId);
    if (run) this.release(chatId, run);
    deleteAskChat(chatId);
    this.emit("chat", chatId, { kind: "deleted" });
    this.emit("chats-changed");
  }

  close(): void {
    for (const chatId of this.runs.keys()) this.stop(chatId);
  }

  private start(chatId: string, answerId: string): void {
    const run: Run = {
      answerId,
      text: "",
      abort: new AbortController(),
      textTimer: null,
    };
    this.runs.set(chatId, run);
    this.chatChanged(chatId);
    void this.write(chatId, run);
  }

  private async write(chatId: string, run: Run): Promise<void> {
    const startedAt = Date.now();
    const fail = (error: AskError) =>
      this.end(chatId, run, { state: "failed", text: run.text, error });
    try {
      const chat = this.getChat(chatId);
      const model = await this.options.model();
      if (!chat || !model) return fail({ code: "no_model" });
      const { transcripts } = this.options;
      const question = chat.messages.at(-2)!;
      const events = model(
        {
          chatId,
          // The row of the answer keeps its id when it is written again.
          answerId: randomUUID(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          history: historyOf(chat.messages.slice(0, -2)),
          question: question.text,
          notes: await focusNotes(
            transcripts,
            question.notes.map(({ id }) => id),
          ),
        },
        { runTool: noteTools(transcripts), signal: run.abort.signal },
      );
      let end: Extract<AskAnswerEvent, { type: "done" }> | undefined;
      for await (const event of events) {
        if (event.type === "done") {
          end = event;
          continue;
        }
        run.activity = event.type === "activity" ? event.name : undefined;
        if (event.type === "text") run.text += event.text;
        run.textTimer ??= setTimeout(() => {
          run.textTimer = null;
          const { answerId: id, text, activity } = run;
          this.emit("chat", chatId, { kind: "answer", id, text, activity });
        }, TEXT_EVENT_MS);
      }
      if (!run.text) return fail({ code: "no_answer" });
      const sources = storedSources(end?.sources ?? []);
      const { text } = run;
      const { suggestions } = end ?? {};
      this.end(chatId, run, { state: "done", text, sources, suggestions });
      logger.main.info("Ask answer written", {
        chatId,
        sources: sources.length,
        ms: Date.now() - startedAt,
      });
    } catch (error) {
      // The user stopped the answer, or deleted the chat.
      if (run.abort.signal.aborted) return;
      logger.main.error("Ask answer failed", { chatId, error });
      fail(error instanceof AskModelError ? error.error : { code: "failed" });
    }
  }

  /** The last write of an answer. Nothing when the run already ended. */
  private end(
    chatId: string,
    run: Run,
    answer: Parameters<typeof endAskAnswer>[1],
  ): void {
    if (!this.release(chatId, run)) return;
    endAskAnswer(run.answerId, answer);
    this.chatChanged(chatId);
  }

  private release(chatId: string, run: Run): boolean {
    if (this.runs.get(chatId) !== run) return false;
    this.runs.delete(chatId);
    run.abort.abort();
    if (run.textTimer) clearTimeout(run.textTimer);
    return true;
  }

  private chatChanged(chatId: string): void {
    const chat = this.getChat(chatId);
    if (chat) this.emit("chat", chatId, { kind: "chat", chat });
  }
}

/** The chat before a question. */
const historyOf = (messages: AskMessage[]): AskHistoryMessage[] =>
  messages.map(({ role, text, sources }) => ({
    role,
    text,
    sources: sources.map((source) =>
      "url" in source ? source : { noteId: source.id },
    ),
  }));

/** The notes that this user has, and web pages. A model can write a wrong id. */
function storedSources(sources: AskSource[]): StoredAskSource[] {
  const titles = noteTitles(sources.flatMap(({ noteId }) => noteId ?? []));
  return sources.flatMap(({ noteId, url, title }): StoredAskSource[] => {
    if (url && isWebAddress(url)) return [{ url, title: title || url }];
    if (!noteId) return [];
    const noteTitle = titles.get(noteId);
    return noteTitle === undefined ? [] : [{ id: noteId, title: noteTitle }];
  });
}
