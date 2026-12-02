import type { TestDatabase } from "./test-db";
import * as schema from "@db/schema";
import type {
  NewTranscription,
  NewVocabulary,
  NewModel,
  NewNote,
  AppSettingsData,
} from "@db/schema";
import { isMacOS } from "../../src/utils/platform";
import type { SystemInfo } from "../../src/services/posthog-client";
import { getKeycodeFromKeyName } from "../../src/utils/keycode-map";
import { CURRENT_SETTINGS_VERSION } from "../../src/db/settings-migrations";

const defaultShortcutNames = isMacOS()
  ? {
      pushToTalk: ["Fn"],
      toggleRecording: ["Fn", "Space"],
      pasteLastTranscript: ["Cmd", "Ctrl", "V"],
      newNote: ["Cmd", "Ctrl", "N"],
    }
  : {
      pushToTalk: ["Ctrl", "Win"],
      toggleRecording: ["Ctrl", "Win", "Space"],
      pasteLastTranscript: ["Alt", "Shift", "Z"],
      newNote: ["Alt", "Shift", "N"],
    };

const toKeycodes = (keys: string[]): number[] =>
  keys
    .map((key) => getKeycodeFromKeyName(key))
    .filter((keycode): keycode is number => keycode !== undefined);

const defaultShortcuts = {
  pushToTalk: toKeycodes(defaultShortcutNames.pushToTalk),
  toggleRecording: toKeycodes(defaultShortcutNames.toggleRecording),
  pasteLastTranscript: toKeycodes(defaultShortcutNames.pasteLastTranscript),
  newNote: toKeycodes(defaultShortcutNames.newNote),
};

/**
 * Default app settings for testing
 */
export const defaultAppSettings: AppSettingsData = {
  formatterConfig: {
    modelId: "gpt-4o-mini",
    enabled: false,
  },
  ui: {
    theme: "system",
  },
  transcription: {
    language: "en",
    autoTranscribe: true,
    confidenceThreshold: 0.7,
    enablePunctuation: true,
    enableTimestamps: false,
    preloadWhisperModel: false,
  },
  recording: {
    defaultFormat: "wav",
    sampleRate: 16000,
    autoStopSilence: true,
    silenceThreshold: -45,
    maxRecordingDuration: 600,
  },
  shortcuts: {
    pushToTalk: [defaultShortcuts.pushToTalk],
    toggleRecording: [defaultShortcuts.toggleRecording],
    pasteLastTranscript: [defaultShortcuts.pasteLastTranscript],
    newNote: [defaultShortcuts.newNote],
  },
  modelProvidersConfig: {
    defaultSpeechModel: "local-whisper:ggml-base.en",
  },
  dictation: {
    autoDetectEnabled: true,
    languages: ["en"],
  },
  preferences: {
    launchAtLogin: false,
    minimizeToTray: true,
    showWidgetWhileInactive: true,
    muteSystemAudio: true,
  },
  history: {
    retentionPeriod: "never",
  },
  telemetry: {
    enabled: false,
  },
  auth: {
    isAuthenticated: false,
    idToken: null,
    refreshToken: null,
    accessToken: null,
    expiresAt: null,
  },
};

/**
 * Sample transcriptions for testing
 */
export const sampleTranscriptions: NewTranscription[] = [
  {
    disposition: "success",
    text: "This is a test transcription",
    language: "en",
    confidence: 0.95,
    duration: 5,
    speechModel: "whisper-base",
    formattingModel: null,
  },
  {
    disposition: "success",
    text: "Another test transcription with more content",
    language: "en",
    confidence: 0.88,
    duration: 8,
    speechModel: "whisper-base",
    formattingModel: "gpt-4o-mini",
  },
  {
    disposition: "success",
    text: "A third transcription for comprehensive testing",
    language: "en",
    confidence: 0.92,
    duration: 6,
    speechModel: "whisper-large",
    formattingModel: null,
  },
];

/**
 * Sample vocabulary items for testing
 */
export const sampleVocabulary: NewVocabulary[] = [
  {
    word: "Amical",
    replacementWord: null,
    usageCount: 5,
  },
  {
    word: "API",
    replacementWord: null,
    usageCount: 3,
  },
  {
    word: "teh",
    replacementWord: "the",
    usageCount: 2,
  },
];

/**
 * Sample models for testing
 */
export const sampleModels: NewModel[] = [
  {
    id: "ggml-base.en",
    provider: "local-whisper",
    providerType: "local-whisper",
    providerInstanceId: "system-local-whisper",
    name: "Whisper Base English",
    type: "speech",
    size: "~147 MB",
    description: "Optimized for English transcription",
    localPath: "/test/models/ggml-base.en.bin",
    sizeBytes: 147964211,
    checksum: "test-checksum-base",
    downloadedAt: new Date(),
    speed: 4,
    accuracy: 3,
  },
  {
    id: "gpt-4o-mini",
    provider: "openrouter",
    providerType: "openrouter",
    providerInstanceId: "system-openrouter",
    name: "GPT-4o Mini",
    type: "language",
    context: "128k",
    description: "Fast and efficient language model",
    speed: 5,
    accuracy: 4,
  },
];

/**
 * Sample notes for testing
 */
export const sampleNotes: NewNote[] = [
  {
    title: "Test Note 1",
    content: "This is the first test note",
    icon: "📝",
  },
  {
    title: "Test Note 2",
    content: "This is the second test note with more content",
    icon: "📄",
  },
];

/**
 * Fixture presets
 */
export const fixtures = {
  /**
   * Empty database with only default settings
   */
  empty: async (testDb: TestDatabase) => {
    // Clear existing settings first
    await testDb.db.delete(schema.appSettings);
    // Insert default settings
    await testDb.db.insert(schema.appSettings).values({
      id: 1,
      data: defaultAppSettings,
      version: CURRENT_SETTINGS_VERSION,
    });
  },

  /**
   * Database with existing transcriptions
   */
  withTranscriptions: async (testDb: TestDatabase) => {
    await fixtures.empty(testDb);
    await testDb.db.insert(schema.transcriptions).values(sampleTranscriptions);
  },

  /**
   * Database with vocabulary items
   */
  withVocabulary: async (testDb: TestDatabase) => {
    await fixtures.empty(testDb);
    await testDb.db.insert(schema.vocabulary).values(sampleVocabulary);
  },

  /**
   * Database with downloaded models
   */
  withModels: async (testDb: TestDatabase) => {
    await fixtures.empty(testDb);
    await testDb.db.insert(schema.models).values(sampleModels);
  },

  /**
   * Database with notes
   */
  withNotes: async (testDb: TestDatabase) => {
    await fixtures.empty(testDb);
    await testDb.db.insert(schema.notes).values(sampleNotes);
  },

  /**
   * Full database with all types of data
   */
  full: async (testDb: TestDatabase) => {
    await fixtures.empty(testDb);
    await testDb.db.insert(schema.transcriptions).values(sampleTranscriptions);
    await testDb.db.insert(schema.vocabulary).values(sampleVocabulary);
    await testDb.db.insert(schema.models).values(sampleModels);
    await testDb.db.insert(schema.notes).values(sampleNotes);
  },

  /**
   * Database with custom settings
   */
  withCustomSettings: async (
    testDb: TestDatabase,
    settings: Partial<AppSettingsData>,
  ) => {
    // Clear existing settings first
    await testDb.db.delete(schema.appSettings);
    // Insert custom settings
    await testDb.db.insert(schema.appSettings).values({
      id: 1,
      data: { ...defaultAppSettings, ...settings },
      version: CURRENT_SETTINGS_VERSION,
    });
  },

  /**
   * Database with authenticated user
   */
  withAuth: async (testDb: TestDatabase) => {
    await fixtures.withCustomSettings(testDb, {
      auth: {
        isAuthenticated: true,
        idToken: "test-id-token",
        refreshToken: "test-refresh-token",
        accessToken: "test-access-token",
        expiresAt: Date.now() + 3600000, // 1 hour from now
        userInfo: {
          sub: "test-user-123",
          email: "test@example.com",
          name: "Test User",
        },
      },
    });
  },
};

/**
 * Helper to seed specific data
 */
export async function seedDatabase(
  testDb: TestDatabase,
  fixture:
    | Exclude<keyof typeof fixtures, "withCustomSettings">
    | ((testDb: TestDatabase) => Promise<void>),
): Promise<void> {
  if (typeof fixture === "function") {
    await fixture(testDb);
  } else {
    await fixtures[fixture](testDb);
  }
}

export const SYSTEM_INFO: SystemInfo = {
  cpu_model: "Test CPU",
  cpu_cores: 4,
  cpu_threads: 8,
  cpu_speed_ghz: 2.5,
  memory_total_gb: 16,
  os_platform: "darwin",
  os_distro: "macOS",
  os_release: "14.0",
  os_arch: "arm64",
  gpu_model: "Test GPU",
  gpu_vendor: "Test Vendor",
  manufacturer: "Test Manufacturer",
  model: "Test Model",
};
