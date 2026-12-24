import type { ApiErrorDetails } from "@amical/api-contracts/error";

/** What an answer is from, as it is saved: a note, or a web page. */
export type StoredAskSource =
  | { id: string; title: string }
  | { url: string; title: string };

/** A note that a question was asked with, or that an answer used. */
export interface AskNoteRef {
  id: string;
  title: string;
  /** False when the note is deleted: the title stays, and nothing opens. */
  exists: boolean;
}

export type AskSourceRef = AskNoteRef | { url: string; title: string };

/** Why the app got no answer. */
export type AskErrorCode =
  /** No connection, or the server or the provider does not answer. */
  | "network"
  /** Too many requests, or no credit at the provider. */
  | "limit"
  /** The provider refuses the user, or its key. */
  | "not_allowed"
  /** There is no model that can answer now; see AskStatus. */
  | "no_model"
  /** The model cannot search notes: it has no tool calls. */
  | "no_tools"
  /** The text for the model does not fit its context. */
  | "too_long"
  /** The context, or the output limit of the model, was full in the answer. */
  | "cut_short"
  /** The model ended with no text. */
  | "no_answer"
  | "failed";

/**
 * Why an answer failed: an AskErrorCode, or the code of Amical Cloud with its
 * text for the user. The app does not know every code of the server.
 */
export type AskError = Pick<ApiErrorDetails, "code" | "localizedMessage">;

export interface AskMessage {
  id: string;
  role: "user" | "assistant";
  /** Markdown for an answer, plain text for a question. */
  text: string;
  /** Of a question: the notes that it was asked with. */
  notes: AskNoteRef[];
  /** Of an answer. */
  sources: AskSourceRef[];
  /** Of an answer: questions that the user can ask next. */
  suggestions: string[];
  /** Of an answer that is being written: the app that is read now. */
  activity?: string;
  /** A question is always "done". */
  state: "writing" | "done" | "stopped" | "failed";
  error: AskError | null;
}

export interface AskChatSummary {
  id: string;
  title: string;
  lastQuestionAtMs: number;
  /** The notes of its questions, each one once, in the order of first use. */
  notes: AskNoteRef[];
}

export interface AskChat extends Omit<AskChatSummary, "notes"> {
  /** Oldest first. */
  messages: AskMessage[];
}

/** What the subscription of one chat sends. */
export type AskChatEvent =
  /** The full chat: first, and after each change that is not only text. */
  | { kind: "chat"; chat: AskChat }
  /** The answer that is being written, so far. */
  | { kind: "answer"; id: string; text: string; activity?: string }
  /** The chat is deleted, or the user signed out. */
  | { kind: "deleted" };

export interface AskStatus {
  /** False: the app shows no part of Ask. */
  enabled: boolean;
  /**
   * Whether a question can be answered now. False when the language model that
   * the user chose cannot answer, or none is chosen.
   */
  ready: boolean;
}
