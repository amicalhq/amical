import { createEntityId } from "@amical/types";
import { sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  uniqueIndex,
  primaryKey,
  blob,
  check,
} from "drizzle-orm/sqlite-core";
import type { ApiLocalizedErrorMessage } from "@amical/api-contracts/error";
import type { RemoteConfig } from "@/types/remote-config";
import type { HistoryRetentionPeriod } from "../constants/history-retention";
import type { LocalLanguageModelUnloadMinutes } from "../constants/models";
import type { DictationActivity } from "../types/activity";
import type { AskError, StoredAskSource } from "../types/ask";
import type { ModelOverrides } from "../types/model-overrides";
import type { ReceivedPayload, SentPayload } from "./settings-sync/types";
import {
  SETTINGS_SYNC_COLLECTIONS,
  type SyncCollection,
} from "../constants/sync-collections";

// Transcriptions table
export const transcriptions = sqliteTable(
  "transcriptions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // Recording lifecycle custody: the session that produced this row and the
    // sealed outcome stamped at commit ("success" | "empty" | "failure" |
    // "dismissed"; discards delete the row). `disposition` NULL on a
    // session-keyed row means the app died mid-session; startup recovery
    // settles it.
    sessionId: text("session_id"),
    disposition: text("disposition"),
    // Consumed atomically when a successful row is staged in the activity outbox.
    activityPending: integer("activity_pending", { mode: "boolean" })
      .notNull()
      .default(true),
    text: text("text").notNull(),
    timestamp: integer("timestamp", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    language: text("language").default("en"),
    detectedLanguage: text("detected_language"),
    audioFile: text("audio_file"), // Path to the audio file
    confidence: real("confidence"), // AI confidence score (0-1)
    duration: integer("duration"), // Duration in seconds
    audioDurationMs: integer("audio_duration_ms"),
    speechModel: text("speech_model"), // Model used for speech recognition
    formattingModel: text("formatting_model"), // Model used for formatting
    meta: text("meta", { mode: "json" }), // Additional metadata as JSON
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [
    index("transcriptions_session_id_idx").on(table.sessionId),
    index("transcriptions_activity_pending_idx")
      .on(table.createdAt, table.id)
      .where(
        sql`${table.activityPending} = 1 AND ${table.disposition} = 'success'`,
      ),
  ],
);

// Vocabulary table
export const vocabulary = sqliteTable(
  "vocabulary",
  {
    id: text("id")
      .notNull()
      .$defaultFn(() => createEntityId("vocabulary")),
    scopeType: text("scope_type", { enum: ["user", "org"] })
      .notNull()
      .default("user"),
    // Personal data keeps the existing device-local lifecycle and uses an
    // empty scope ID. Organisation data always stores the cloud scope ID.
    scopeId: text("scope_id").notNull().default(""),
    word: text("word").notNull(),
    replacementWord: text("replacement_word"),
    // "auto" rows were learned from a correction on this device; the marker
    // and the heard form stay local (not in the sync payload).
    source: text("source", { enum: ["manual", "auto"] })
      .notNull()
      .default("manual"),
    observedSource: text("observed_source"),
    dateAdded: integer("date_added", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    usageCount: integer("usage_count").default(0), // How many times this word appeared in transcriptions
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [
    primaryKey({ columns: [table.scopeType, table.scopeId, table.id] }),
    uniqueIndex("vocabulary_scope_word_unique").on(
      table.scopeType,
      table.scopeId,
      table.word,
    ),
  ],
);

// Snippets table — short trigger phrases that expand into longer text during dictation
export const snippets = sqliteTable(
  "snippets",
  {
    id: text("id")
      .notNull()
      .$defaultFn(() => createEntityId("snippet")),
    scopeType: text("scope_type", { enum: ["user", "org"] })
      .notNull()
      .default("user"),
    scopeId: text("scope_id").notNull().default(""),
    trigger: text("trigger").notNull(),
    content: text("content").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [
    primaryKey({ columns: [table.scopeType, table.scopeId, table.id] }),
    uniqueIndex("snippets_scope_trigger_unique").on(
      table.scopeType,
      table.scopeId,
      table.trigger,
    ),
  ],
);

export type { SyncCollection };
// The contract can have more collections than this app.
export type SyncPayload = SentPayload<SyncCollection>;
export type {
  NotePayload as NoteSyncPayload,
  SnippetPayload as SnippetSyncPayload,
  SyncScopeType,
  VocabularyPayload as VocabularySyncPayload,
} from "@amical/api-contracts/apps/v1";

// Singleton sequence allocator shared by every synchronized collection.
export const syncClientState = sqliteTable("sync_client_state", {
  id: integer("id").primaryKey(),
  lastOutboxSequence: integer("last_outbox_sequence").notNull().default(0),
});

// The scopes advertised by the latest successful cloud bootstrap. This gives
// local organisation CRUD a transactionally checkable capability boundary.
export const syncScopeState = sqliteTable(
  "sync_scope_state",
  {
    scopeType: text("scope_type", { enum: ["user", "org"] }).notNull(),
    scopeId: text("scope_id").notNull(),
    role: text("role"),
    canWrite: integer("can_write", { mode: "boolean" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.scopeType, table.scopeId] })],
);

export const syncCollectionState = sqliteTable(
  "sync_collection_state",
  {
    scopeType: text("scope_type", { enum: ["user", "org"] }).notNull(),
    scopeId: text("scope_id").notNull(),
    collection: text("collection", {
      enum: SETTINGS_SYNC_COLLECTIONS,
    }).notNull(),
    cursor: integer("cursor").notNull().default(0),
  },
  (table) => [
    primaryKey({
      columns: [table.scopeType, table.scopeId, table.collection],
    }),
  ],
);

// The domain row ID is also its sync ID. Accepted server state remains in a
// scope-specific sidecar so physical deletion can still sync a tombstone.
export const syncItemState = sqliteTable(
  "sync_item_state",
  {
    scopeType: text("scope_type", { enum: ["user", "org"] }).notNull(),
    scopeId: text("scope_id").notNull(),
    collection: text("collection", {
      enum: SETTINGS_SYNC_COLLECTIONS,
    }).notNull(),
    syncId: text("sync_id").notNull(),
    acceptedSyncVersion: integer("accepted_sync_version"),
    // Last remote change; local push acknowledgments do not advance it. Only
    // the note editor reads it.
    noteRemoteVersion: integer("note_remote_version"),
    // Always null for a collection with documents: the local row is enough there.
    acceptedPayload: text("accepted_payload", {
      mode: "json",
    }).$type<ReceivedPayload<SyncCollection>>(),
  },
  (table) => [
    primaryKey({
      columns: [table.scopeType, table.scopeId, table.collection, table.syncId],
    }),
  ],
);

// One generic outbox serves every whole-row CAS collection. `headPresent` is
// separate because a null payload is a deletion, not an absent request head.
export const syncOutbox = sqliteTable(
  "sync_outbox",
  {
    scopeType: text("scope_type", { enum: ["user", "org"] }).notNull(),
    scopeId: text("scope_id").notNull(),
    collection: text("collection", {
      enum: SETTINGS_SYNC_COLLECTIONS,
    }).notNull(),
    syncId: text("sync_id").notNull(),
    desiredPayload: text("desired_payload", {
      mode: "json",
    }).$type<SyncPayload | null>(),
    desiredBaseSyncVersion: integer("desired_base_sync_version"),
    desiredSequence: integer("desired_sequence").notNull(),
    desiredParentHeadSequence: integer("desired_parent_head_sequence"),
    desiredParentSyncVersion: integer("desired_parent_sync_version"),
    headPresent: integer("head_present", { mode: "boolean" })
      .notNull()
      .default(false),
    headPayload: text("head_payload", {
      mode: "json",
    }).$type<SyncPayload | null>(),
    headExpectedSyncVersion: integer("head_expected_sync_version"),
    headSequence: integer("head_sequence"),
    blockedReason: text("blocked_reason"),
    // Not used. Older app versions write it.
    desiredNotBefore: integer("desired_not_before").notNull().default(0),
  },
  (table) => [
    primaryKey({
      columns: [table.scopeType, table.scopeId, table.collection, table.syncId],
    }),
  ],
);

export const activityOutbox = sqliteTable(
  "activity_outbox",
  {
    activityId: text("activity_id").primaryKey(),
    payload: text("payload", { mode: "json" })
      .$type<DictationActivity>()
      .notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [index("activity_outbox_created_idx").on(table.createdAt)],
);

// Historical account-replay marker. Runtime no longer uses it; logout clears it.
export const activityMaterializationState = sqliteTable(
  "activity_materialization_state",
  {
    id: integer("id").primaryKey(),
    accountId: text("account_id"),
  },
  (table) => [
    check(
      "activity_materialization_state_singleton_check",
      sql`${table.id} = 1`,
    ),
  ],
);

// App settings table with typed JSON
export const appSettings = sqliteTable("app_settings", {
  id: integer("id").primaryKey(),
  data: text("data", { mode: "json" }).$type<AppSettingsData>().notNull(),
  version: integer("version").notNull().default(1), // For migrations
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

// Unified models table for all model types (Whisper, Language, Embedding)
export const models = sqliteTable(
  "models",
  {
    // Identity
    id: text("id").notNull(),
    providerType: text("provider_type").notNull(), // "amical", "local-whisper", "openrouter", "ollama", "openai-compatible"
    providerInstanceId: text("provider_instance_id").notNull(), // Stable configured instance ID
    provider: text("provider").notNull(), // Display label

    // Common fields
    name: text("name").notNull(),
    type: text("type").notNull(), // "speech", "language", "embedding"
    size: text("size"), // Model size string (e.g., "7B", "Large", "~78 MB")
    context: text("context"), // Context window (e.g., "32k", "128k")
    description: text("description"),

    // Local model fields (only for downloaded local models)
    localPath: text("local_path"), // Where file is stored on disk
    sizeBytes: integer("size_bytes"), // Actual file size in bytes
    checksum: text("checksum"), // SHA-1 hash for verification
    downloadedAt: integer("downloaded_at", { mode: "timestamp" }),

    // Remote model fields (OpenRouter/Ollama)
    originalModel: text("original_model", { mode: "json" }), // Original API response

    // Model characteristics (for UI display)
    speed: real("speed"), // 1-5 rating
    accuracy: real("accuracy"), // 1-5 rating

    // Timestamps
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [
    // Composite primary key on (provider instance, type, id)
    primaryKey({ columns: [table.providerInstanceId, table.type, table.id] }),
    // Indexes for efficient lookups
    index("models_provider_type_idx").on(table.providerType),
    index("models_provider_instance_idx").on(table.providerInstanceId),
    index("models_type_idx").on(table.type),
  ],
);

// Define the shape of our settings JSON
export interface AppSettingsData {
  formatterConfig?: {
    enabled: boolean;
    modelId?: string; // Selection key "<providerInstanceId>::<type>::<id>" or legacy raw model ID
    fallbackModelId?: string; // Last non-cloud formatting selection key or legacy raw model ID
  };
  /** formatterConfig.modelId is the default language model; a feature with
   * an entry here uses its own. */
  modelOverrides?: ModelOverrides;
  ui?: {
    theme: "light" | "dark" | "system";
    locale?: string;
    notesWindow?: {
      xRatio: number;
      yRatio: number;
      widthRatio: number;
      heightRatio: number;
    };
  };
  transcription?: {
    language: string;
    autoTranscribe: boolean;
    confidenceThreshold: number;
    enablePunctuation: boolean;
    enableTimestamps: boolean;
    preloadSpeechModel?: boolean;
    /** Unload the local language model after this many idle minutes; 0 =
     * keep it loaded and load it at startup. Default 10. */
    localLanguageModelUnloadMinutes?: LocalLanguageModelUnloadMinutes;
  };
  recording?: {
    defaultFormat: "wav" | "mp3" | "flac";
    sampleRate: 16000 | 22050 | 44100 | 48000;
    autoStopSilence: boolean;
    silenceThreshold: number;
    maxRecordingDuration: number;
    /** Ordered microphone fallback chain (index 0 = highest priority). Every
     * entry always has a real deviceId; Amical records with the highest-ranked
     * entry that is currently connected. An empty/absent chain means "use the
     * system default". */
    microphonePriority?: { deviceId: string; name: string }[];
    /** TEMPORARY (v13 heal): an old name-only preference that couldn't be
     * resolved to a deviceId during migration (main process, no device access).
     * A renderer fills it into `microphonePriority` once the device connects,
     * then clears it. Remove with the heal hook once it has aged out. */
    pendingMicrophoneName?: string;
  };
  shortcuts?: {
    pushToTalk?: number[][];
    toggleRecording?: number[][];
    pasteLastTranscript?: number[][];
    newNote?: number[][];
    draftMode?: number[][];
  };

  modelProvidersConfig?: {
    openRouter?: {
      apiKey: string;
    };
    ollama?: {
      url: string;
    };
    openAICompatible?: {
      apiKey: string;
      baseURL: string;
    };
    defaultSpeechModel?: string; // Selection key "<providerInstanceId>::speech::<id>" or legacy speech model ID
    defaultEmbeddingModel?: string; // Selection key "<providerInstanceId>::embedding::<id>" or legacy embedding model ID
  };

  dictation?: {
    autoDetectEnabled: boolean;
    languages: string[]; // Selected dictation languages; empty = auto-detect
    // Languages the tray and widget menus list: the selected ones plus ones
    // switched off from a menu (max 10). Absent = same as `languages`.
    usedLanguages?: string[];
  };
  labs?: {
    selfCorrection?: boolean;
  };
  preferences?: {
    launchAtLogin?: boolean;
    minimizeToTray?: boolean;
    showWidgetWhileInactive?: boolean;
    showInDock?: boolean;
    muteSystemAudio?: boolean;
    muteDictationSounds?: boolean;
    autoDictateOnNewNote?: boolean;
    preserveClipboard?: boolean;
    // Windows only: honor injected keystrokes (LLKHF_INJECTED) when matching
    // shortcuts instead of filtering them out. See the native ShortcutMonitor.
    allowInjectedKeys?: boolean;
  };
  history?: {
    retentionPeriod: HistoryRetentionPeriod;
  };
  telemetry?: {
    enabled?: boolean;
  };
  auth?: {
    isAuthenticated: boolean;
    idToken: string | null;
    refreshToken: string | null;
    accessToken: string | null;
    expiresAt: number | null;
    userInfo?: {
      sub: string;
      email?: string;
      name?: string;
    };
  };
  onboarding?: {
    completedVersion: number;
    completedAt: string; // ISO 8601 timestamp
    lastVisitedScreen?: string; // Last screen user was on (for resume)
    skippedScreens?: string[]; // Screens skipped via feature flags
    featureInterests?: string[]; // Selected features (max 3)
    discoverySource?: string; // How user found Amical
    selectedModelType: "cloud" | "local"; // User's model choice
    modelRecommendation?: {
      suggested: "cloud" | "local"; // System recommendation
      reason: string; // Human-readable explanation
      followed: boolean; // Whether user followed recommendation
    };
  };
  updateChannel?: "stable" | "beta";
  // Stable per-install anonymous id, generated and persisted only as a fallback
  // when the OS machine id is unreadable (e.g. reg.exe blocked by AppLocker/GPO
  // on Windows). Top-level so telemetry opt-in/out (which replaces the telemetry
  // section) can't wipe it.
  installId?: string;
  featureFlags?: {
    flags?: Record<string, string | boolean>;
    payloads?: Record<string, unknown>;
    lastFetchedAt?: string; // ISO 8601
  };
  // Last remote-config envelope fetched from amical-core, persisted for instant
  // + offline render. Re-validated against RemoteConfigSchema on read.
  remoteConfig?: {
    config?: RemoteConfig;
  };
  // How often one-time tips have been shown on this device.
  notices?: {
    bluetoothMicShownCount?: number;
  };
  dataMigrations?: {
    notesLexical?: number;
    dictationDailyStats?: number;
    settingsSyncBounds?: number;
  };
}

// Notes table
export const notes = sqliteTable("notes", {
  id: text("id")
    .primaryKey()
    .notNull()
    .$defaultFn(() => createEntityId("note")),
  accountId: text("account_id"),
  syncError: text("sync_error"),
  title: text("title").notNull(),
  content: text("content").default(""), // Authoritative body when contentFormat is markdown-v1
  contentFormat: text("content_format").notNull().default("legacy"),
  legacyContent: text("legacy_content"), // Retained pre-migration content column
  migrationError: text("migration_error"),
  icon: text("icon"), // Store the icon (emoji) associated with the note
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

/**
 * The Yjs document of a note that syncs as a document. Its title, icon and text
 * are also in `notes`, for the lists and the search.
 */
export const noteDocs = sqliteTable("note_doc", {
  noteId: text("note_id")
    .primaryKey()
    .references(() => notes.id, { onDelete: "cascade" }),
  docId: text("doc_id").notNull(),
  /** The set of blocks that the document uses. */
  format: integer("format").notNull(),
  /** The full Yjs state. Last: SQLite reads it to get a column after it. */
  state: blob("state", { mode: "buffer" }).notNull(),
});

// One row per meeting recording of a note: the index that the recording
// folders cannot give. No foreign key to notes: code marks the rows of a note
// in the transaction that deletes the note.
export const noteRecordings = sqliteTable(
  "note_recordings",
  {
    // The rec_ id, also the name of the recording folder.
    id: text("id").primaryKey().notNull(),
    noteId: text("note_id").notNull(),
    // The owner when the recording started; null = nobody was signed in.
    accountId: text("account_id"),
    // "local" | "cloud"; open text so that a later value can be stored.
    processing: text("processing").notNull(),
    startedAtMs: integer("started_at_ms").notNull(),
    durationMs: integer("duration_ms"),
    tracks: text("tracks", { mode: "json" })
      .$type<("mic" | "system")[]>()
      .notNull(),
    // "capturing" | "on_device" | "sent" | "uploaded" | "deleted" | "removed";
    // open text. removed: the note was deleted, and the audio is to be deleted.
    audioState: text("audio_state").notNull(),
    // When the audio of a local recording is deleted from the device.
    audioDeleteAfterMs: integer("audio_delete_after_ms"),
    // The pauses of the capture, for clock times: atMs = where on the
    // recording timeline, pausedMs = how long. Set when the capture ends.
    pauses: text("pauses", { mode: "json" }).$type<
      { atMs: number; pausedMs: number }[]
    >(),
    // Cloud recording: the audio that got no live text, because it reached the
    // server too late. On the recording timeline.
    textGaps: text("text_gaps", { mode: "json" }).$type<
      { fromMs: number; toMs: number }[]
    >(),
    // Set when a summary run that had this recording in its inputs ended.
    // Null with a final transcript = the note needs a summary run.
    summarizedAtMs: integer("summarized_at_ms"),
  },
  (table) => [index("note_recordings_note_id_idx").on(table.noteId)],
);

// One row per AI text of a note; the summary is the only skill today. The text
// is always a Yjs document, also without an account. No foreign key: code
// deletes the rows with the note, and a view can arrive before its note.
export const noteViews = sqliteTable(
  "note_views",
  {
    // The sync id: "<note id>.<skill id>".
    id: text("id").primaryKey().notNull(),
    // Local. The owner at write time; null = nobody was signed in.
    accountId: text("account_id"),
    noteId: text("note_id").notNull(),
    // BCP 47, or "auto".
    language: text("language").notNull(),
    // The Markdown of the document.
    content: text("content").notNull(),
    // The run of the server that the text came from; an edit keeps it. Null =
    // the text was made on a device.
    generationId: text("generation_id"),
    // Milliseconds, as in the sync payload.
    createdAt: integer("created_at").notNull(),
    // Local. +1 with every new text; see replacesRevision of a run.
    revision: integer("revision").notNull(),
    docId: text("doc_id").notNull(),
    // The set of blocks that the document uses.
    format: integer("doc_format").notNull(),
    // The full Yjs state. Last: SQLite reads it to get a column after it.
    state: blob("doc_state", { mode: "buffer" }).notNull(),
  },
  (table) => [index("note_views_note_id_idx").on(table.noteId)],
);

export interface ProviderErrorMessage {
  provider: string;
  message: string;
}

/** What a summary run reads: the transcripts, each at one rev. */
export interface NoteGenerationInputs {
  transcripts: { recordingId: string; rev: number }[];
}

// One row per AI run: the job state and the result. No foreign key: code
// deletes the rows with the note.
export const noteGenerations = sqliteTable(
  "note_generations",
  {
    id: text("id").primaryKey().notNull(),
    noteId: text("note_id").notNull(),
    viewId: text("view_id").notNull(),
    accountId: text("account_id"),
    // "local" | "cloud"; open text.
    producer: text("producer").notNull(),
    // "auto" | "user"; open text.
    trigger: text("trigger").notNull(),
    // The revision of the edited view that the user agreed to replace.
    replacesRevision: integer("replaces_revision"),
    // Cloud run of the user: the sync version of the view that it replaces.
    replacesSyncVersion: integer("replaces_sync_version"),
    // Requested: BCP 47, or "auto".
    language: text("language").notNull(),
    inputs: text("inputs", { mode: "json" })
      .$type<NoteGenerationInputs>()
      .notNull(),
    // Local run: the selection key of the language model.
    modelId: text("model_id"),
    // Open: "queued" | "waiting_transcript" | "running". Final: "done" |
    // "failed" | "empty" | "cancelled" | "superseded". Open text.
    state: text("state").notNull(),
    // Markdown. Kept for the run that the view shows: other text is an edit.
    resultContent: text("result_content"),
    // The AI title of the note: written while the note has no title.
    suggestedTitle: text("suggested_title"),
    createdAtMs: integer("created_at_ms").notNull(),
    completedAtMs: integer("completed_at_ms"),
    errorCode: text("error_code"),
    // Cloud run: the text of the error for the user, in one language. Local run
    // with a model of a provider: what the provider answered.
    errorText: text("error_text", {
      mode: "json",
    }).$type<ApiLocalizedErrorMessage | ProviderErrorMessage>(),
    // When this device wrote the result into the view.
    appliedAtMs: integer("applied_at_ms"),
  },
  (table) => [index("note_generations_note_id_idx").on(table.noteId)],
);

// One row per transcript of a recording. rev 0 is the live text that comes
// with the upload; later revs are full transcripts. A transcript is never a
// sync item. No foreign key: code deletes the rows with the recording row.
export const noteTranscripts = sqliteTable(
  "note_transcripts",
  {
    recordingId: text("recording_id").notNull(),
    rev: integer("rev").notNull(),
    // "local" | "cloud_live" | "cloud"; open text.
    origin: text("origin").notNull(),
    // "waiting_model" | "running" | "final" | "failed"; open text.
    state: text("state").notNull(),
    // Set when the state is "final".
    outcome: text("outcome"),
    language: text("language"),
    errorCode: text("error_code"),
    // Local transcript: the ids of the speech models that made it, in order.
    engines: text("engines", { mode: "json" }).$type<string[]>(),
    // Local transcript: the audio of each track that is done; a run that
    // stopped continues there.
    processedMs: text("processed_ms", { mode: "json" }).$type<
      Partial<Record<"mic" | "system", number>>
    >(),
    updatedAtMs: integer("updated_at_ms").notNull(),
  },
  (table) => [primaryKey({ columns: [table.recordingId, table.rev] })],
);

export const noteTranscriptSegments = sqliteTable(
  "note_transcript_segments",
  {
    recordingId: text("recording_id").notNull(),
    rev: integer("rev").notNull(),
    seq: integer("seq").notNull(),
    track: text("track").$type<"mic" | "system">().notNull(),
    // On the recording timeline.
    startMs: integer("start_ms").notNull(),
    // Null for live text: it comes with a start only.
    endMs: integer("end_ms"),
    text: text("text").notNull(),
    language: text("language"),
    // Local transcript: the id of the speech model that made this segment.
    engine: text("engine"),
  },
  (table) => [
    primaryKey({ columns: [table.recordingId, table.rev, table.seq] }),
  ],
);

// One row per chat of Ask, for all notes of the user. A new chat gets its row
// with the first question.
export const askChats = sqliteTable("ask_chats", {
  id: text("id").primaryKey().notNull(),
  // The owner at the first question; null = nobody was signed in.
  accountId: text("account_id"),
  title: text("title").notNull(),
  createdAtMs: integer("created_at_ms").notNull(),
  lastQuestionAtMs: integer("last_question_at_ms").notNull(),
});

export const askMessages = sqliteTable(
  "ask_messages",
  {
    id: text("id").primaryKey().notNull(),
    chatId: text("chat_id")
      .notNull()
      .references(() => askChats.id, { onDelete: "cascade" }),
    role: text("role").$type<"user" | "assistant">().notNull(),
    text: text("text").notNull(),
    // Of a question: the notes that it was asked with. The title is for a note
    // that is deleted later.
    notes: text("notes", { mode: "json" })
      .$type<{ id: string; title: string }[]>()
      .notNull(),
    // Of an answer: the notes and web pages that it is from.
    sources: text("sources", { mode: "json" }).$type<StoredAskSource[]>(),
    // Of an answer: questions that the user can ask next.
    suggestions: text("suggestions", { mode: "json" }).$type<string[]>(),
    // A question is always "done".
    state: text("state")
      .$type<"writing" | "done" | "stopped" | "failed">()
      .notNull(),
    error: text("error", { mode: "json" }).$type<AskError>(),
    // The same for a question and its answer.
    createdAtMs: integer("created_at_ms").notNull(),
  },
  (table) => [
    index("ask_messages_chat_idx").on(table.chatId, table.createdAtMs),
  ],
);

// Yjs updates table for persistence
export const yjsUpdates = sqliteTable(
  "yjs_updates",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    noteId: text("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    updateData: blob("update_data", { mode: "buffer" }).notNull(), // Binary data stored as Buffer
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [
    // Index for efficient foreign key lookups
    index("yjs_updates_note_id_idx").on(table.noteId),
  ],
);

// Historical counters are retained unchanged; dictationStats owns live totals.
export const dailyStatsBackup = sqliteTable(
  "daily_stats_backup",
  {
    id: text("id").notNull().primaryKey(),
    date: text("date").notNull(),
    wordCount: integer("word_count").notNull().default(0),
    transcriptionCount: integer("transcription_count").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (table) => [uniqueIndex("daily_stats_date_unique_idx").on(table.date)],
);

export const dictationStats = sqliteTable("dictation_stats", {
  scope: text("scope").notNull().primaryKey(),
  totalWords: integer("total_words").notNull().default(0),
  totalTranscriptions: integer("total_transcriptions").notNull().default(0),
  revision: integer("revision").notNull().default(0),
});

// Skills = personalization rules that the desktop resolves at dictation
// time into the wire-format `Skill` proto message. Each row is one
// preset/custom-prompt configuration the user can apply to dictation
// output. Seeded rows ship with the app and cannot be deleted (v1);
// user-added rows are deletable.
//
// includedApps / includedSites group native apps and website hostnames
// under a skill for the settings picker (e.g. the Email skill lists both
// Apple Mail and mail.google.com). Both are JSON-encoded string arrays.
// These lists drive the picker UI, not preset resolution: the
// foreground-surface → preset defaults live in the app catalog
// (PRESET_APP_DEFAULTS / PRESET_SITE_DEFAULTS), matched by bundle id and by
// longest hostname suffix respectively.
//
// Mode mirrors the proto's `oneof body { preset, custom_prompt }`:
//   mode = "preset"  → preset is set, prompt is null
//   mode = "custom"  → prompt is set, preset is null
// Enforced by a CHECK constraint below in addition to zod validation at
// the API boundary, so direct DB inserts can't create inconsistent rows.
// tone is a nullable knob: when null, the server uses its
// default/inherits-from-preset behavior.
export const skills = sqliteTable(
  "skills",
  {
    id: text("id").notNull().primaryKey(),
    name: text("name").notNull(),
    mode: text("mode", { enum: ["preset", "custom"] })
      .notNull()
      .default("preset"),
    preset: text("preset"),
    prompt: text("prompt"),
    tone: text("tone", {
      enum: ["formal", "casual", "excited", "very_casual"],
    }),
    // Nullable: NULL means "inherit the app catalog's list for this seeded
    // skill's preset" (see catalogList in db/skills.ts). Once the user edits
    // the list (or adds a custom entry), the column goes non-null and future
    // catalog updates no longer propagate. A Reset-to-defaults action
    // writes null back to re-enable inheritance.
    includedApps: text("included_apps", { mode: "json" }).$type<string[]>(),
    includedSites: text("included_sites", { mode: "json" }).$type<string[]>(),
    isDefault: integer("is_default", { mode: "boolean" })
      .notNull()
      .default(false),
    isBuiltIn: integer("is_built_in", { mode: "boolean" })
      .notNull()
      .default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [
    check(
      "skills_mode_consistency",
      sql`(${table.mode} = 'preset' AND ${table.preset} IS NOT NULL AND ${table.prompt} IS NULL)
         OR (${table.mode} = 'custom' AND ${table.prompt} IS NOT NULL AND ${table.preset} IS NULL)`,
    ),
  ],
);

// Export types for TypeScript
export type Transcription = typeof transcriptions.$inferSelect;
export type NewTranscription = typeof transcriptions.$inferInsert;
export type Vocabulary = typeof vocabulary.$inferSelect;
export type NewVocabulary = typeof vocabulary.$inferInsert;
export type Snippet = typeof snippets.$inferSelect;
export type NewSnippet = typeof snippets.$inferInsert;
export type SyncClientState = typeof syncClientState.$inferSelect;
export type SyncScopeState = typeof syncScopeState.$inferSelect;
export type SyncCollectionState = typeof syncCollectionState.$inferSelect;
export type SyncItemState = typeof syncItemState.$inferSelect;
export type SyncOutbox = typeof syncOutbox.$inferSelect;
export type ActivityOutbox = typeof activityOutbox.$inferSelect;
export type ActivityMaterializationState =
  typeof activityMaterializationState.$inferSelect;
export type Model = typeof models.$inferSelect;
export type NewModel = typeof models.$inferInsert;
export type AppSettings = typeof appSettings.$inferSelect;
export type NewAppSettings = typeof appSettings.$inferInsert;
export type Note = typeof notes.$inferSelect;
export type NewNote = typeof notes.$inferInsert;
export type NoteDoc = typeof noteDocs.$inferSelect;
export type NoteRecording = typeof noteRecordings.$inferSelect;
export type NewNoteRecording = typeof noteRecordings.$inferInsert;
export type NoteView = typeof noteViews.$inferSelect;
export type NoteGeneration = typeof noteGenerations.$inferSelect;
export type NewNoteGeneration = typeof noteGenerations.$inferInsert;
export type AskMessageRow = typeof askMessages.$inferSelect;
export type NoteTranscript = typeof noteTranscripts.$inferSelect;
export type NoteTranscriptSegment = typeof noteTranscriptSegments.$inferSelect;
export type YjsUpdate = typeof yjsUpdates.$inferSelect;
export type NewYjsUpdate = typeof yjsUpdates.$inferInsert;
export type Skill = typeof skills.$inferSelect;
export type NewSkill = typeof skills.$inferInsert;
