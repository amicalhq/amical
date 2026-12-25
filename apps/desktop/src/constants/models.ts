export type LocalSpeechEngine = "whisper" | "parakeet";

/** Lucide icon names for model features, drawn by ModelFeatureIcons. */
export type ModelFeatureIcon =
  | "award"
  | "bolt"
  | "case-sensitive"
  | "cloud"
  | "cpu"
  | "crosshair"
  | "gauge"
  | "languages"
  | "memory-stick"
  | "rabbit"
  | "rocket"
  | "scale"
  | "timer"
  | "zap";

export interface AvailableWhisperModel {
  id: string;
  name: string;
  type: LocalSpeechEngine | "tts" | "other";
  size: number; // Approximate size in bytes (for UI display only)
  sizeFormatted: string; // Human readable size (e.g., "~39 MB")
  description: string;
  downloadUrl: string;
  filename: string; // Expected filename after download
  checksum?: string; // Optional checksum for validation
  features: {
    icon: ModelFeatureIcon;
    tooltip: string;
  }[];
  speed: number;
  accuracy: number;
  setup: "offline" | "cloud";
  provider: string;
  providerIcon: string;
  modelSize: string;
}

// DownloadedModel type is now imported from the database schema

export interface DownloadProgress {
  modelId: string;
  progress: number; // 0-100
  status: "downloading" | "paused" | "cancelling" | "error";
  bytesDownloaded: number;
  totalBytes: number;
  error?: string;
  abortController?: AbortController;
}

export interface ModelManagerState {
  activeDownloads: Map<string, DownloadProgress>;
}

// Available Whisper models manifest
// export const AVAILABLE_MODELS: AvailableWhisperModel[] = [
//   {
//     id: "whisper-tiny",
//     name: "Whisper Tiny",
//     type: "whisper",
//     size: 77.7 * 1024 * 1024, // ~77.7 MB
//     sizeFormatted: "~78 MB",
//     description:
//       "Fastest model with basic accuracy. Good for real-time transcription.",
//     downloadUrl:
//       "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin",
//     filename: "ggml-tiny.bin",
//     checksum: "bd577a113a864445d4c299885e0cb97d4ba92b5f",
//   },
//   {
//     id: "whisper-base",
//     name: "Whisper Base",
//     type: "whisper",
//     size: 148 * 1024 * 1024, // ~148 MB
//     sizeFormatted: "~148 MB",
//     description: "Balanced speed and accuracy. Recommended for most use cases.",
//     downloadUrl:
//       "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
//     filename: "ggml-base.bin",
//     checksum: "465707469ff3a37a2b9b8d8f89f2f99de7299dac",
//   },
//   {
//     id: "whisper-small",
//     name: "Whisper Small",
//     type: "whisper",
//     size: 488 * 1024 * 1024, // ~488 MB
//     sizeFormatted: "~488 MB",
//     description:
//       "Higher accuracy with moderate speed. Good for quality transcription.",
//     downloadUrl:
//       "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
//     filename: "ggml-small.bin",
//     checksum: "55356645c2b361a969dfd0ef2c5a50d530afd8d5",
//   },
//   {
//     id: "whisper-medium",
//     name: "Whisper Medium",
//     type: "whisper",
//     size: 1.53 * 1024 * 1024 * 1024, // ~1.53 GB
//     sizeFormatted: "~1.5 GB",
//     description: "High accuracy model. Slower but more precise transcription.",
//     downloadUrl:
//       "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin",
//     filename: "ggml-medium.bin",
//     checksum: "fd9727b6e1217c2f614f9b698455c4ffd82463b4",
//   },
//   {
//     id: "whisper-large-v3",
//     name: "Whisper Large v3",
//     type: "whisper",
//     size: 3.1 * 1024 * 1024 * 1024, // ~3.1 GB
//     sizeFormatted: "~3.1 GB",
//     description:
//       "Highest accuracy model. Best quality but slowest transcription.",
//     downloadUrl:
//       "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin",
//     filename: "ggml-large-v3.bin",
//     checksum: "ad82bf6a9043ceed055076d0fd39f5f186ff8062",
//   },
//   {
//     id: "whisper-large-v3-turbo",
//     name: "Whisper Large v3 Turbo",
//     type: "whisper",
//     size: 1.5 * 1024 * 1024 * 1024, // ~1.5 GB
//     sizeFormatted: "~1.5 GB",
//     description:
//       "Optimized Large v3 variant with only 4 decoder layers, offering significantly faster transcription with accuracy comparable to Large v2/v3.",
//     downloadUrl:
//       "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
//     filename: "ggml-large-v3-turbo.bin",
//     checksum: "4af2b29d7ec73d781377bfd1758ca957a807e941",
//   },
// ];

export const AVAILABLE_MODELS: AvailableWhisperModel[] = [
  {
    id: "amical-cloud",
    name: "Amical Cloud",
    type: "whisper",
    description: "Fast cloud-based transcription with high accuracy.",
    checksum: "", // No checksum for cloud model
    filename: "", // No file for cloud model
    downloadUrl: "", // No download for cloud model
    size: 0, // No size for cloud model
    sizeFormatted: "Cloud",
    modelSize: "Cloud",
    features: [
      {
        icon: "cloud",
        tooltip: "Cloud-based processing",
      },
      {
        icon: "bolt",
        tooltip: "Fast transcription",
      },
      {
        icon: "languages",
        tooltip: "Multilingual support",
      },
    ],
    speed: 4.5,
    accuracy: 4.5,
    setup: "cloud",
    provider: "Amical Cloud",
    providerIcon: "/assets/icon_logo.svg",
  },
  {
    id: "whisper-tiny",
    name: "Whisper Tiny",
    type: "whisper",
    description: "Very fast, lightweight model ideal for real-time tasks.",
    checksum: "bd577a113a864445d4c299885e0cb97d4ba92b5f",
    filename: "ggml-tiny.bin",
    downloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin",
    size: 77.7 * 1024 * 1024,
    sizeFormatted: "~78 MB",
    modelSize: "~78 MB",
    features: [
      {
        icon: "rabbit",
        tooltip: "Very fast transcription",
      },
      {
        icon: "scale",
        tooltip: "Lightweight, efficient model",
      },
      {
        icon: "languages",
        tooltip: "Multilingual support",
      },
    ],
    speed: 5.0,
    accuracy: 2.5,
    setup: "offline",
    provider: "Local",
    providerIcon: "/icons/models/local.svg",
  },
  {
    id: "whisper-base",
    name: "Whisper Base",
    type: "whisper",
    description: "Balanced speed and accuracy for everyday use.",
    checksum: "465707469ff3a37a2b9b8d8f89f2f99de7299dac",
    filename: "ggml-base.bin",
    downloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
    size: 148 * 1024 * 1024,
    sizeFormatted: "~148 MB",
    modelSize: "~148 MB",
    features: [
      {
        icon: "gauge",
        tooltip: "Good balance of speed & accuracy",
      },
      {
        icon: "scale",
        tooltip: "Efficient model size",
      },
      {
        icon: "languages",
        tooltip: "Multilingual support",
      },
    ],
    speed: 4.0,
    accuracy: 3.0,
    setup: "offline",
    provider: "Local",
    providerIcon: "/icons/models/local.svg",
  },
  {
    id: "whisper-small",
    name: "Whisper Small",
    type: "whisper",
    description:
      "High accuracy with moderate speed, ideal for quality transcription.",
    checksum: "55356645c2b361a969dfd0ef2c5a50d530afd8d5",
    filename: "ggml-small.bin",
    downloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
    size: 488 * 1024 * 1024,
    sizeFormatted: "~488 MB",
    modelSize: "~488 MB",
    features: [
      {
        icon: "crosshair",
        tooltip: "High transcription accuracy",
      },
      {
        icon: "timer",
        tooltip: "Moderate processing speed",
      },
      {
        icon: "languages",
        tooltip: "Multilingual support",
      },
    ],
    speed: 3.0,
    accuracy: 3.8,
    setup: "offline",
    provider: "Local",
    providerIcon: "/icons/models/local.svg",
  },
  {
    id: "whisper-medium",
    name: "Whisper Medium",
    type: "whisper",
    description: "Very high accuracy for professional, precise transcription.",
    checksum: "fd9727b6e1217c2f614f9b698455c4ffd82463b4",
    filename: "ggml-medium.bin",
    downloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin",
    size: 1.53 * 1024 * 1024 * 1024,
    sizeFormatted: "~1.5 GB",
    modelSize: "~1.5 GB",
    features: [
      {
        icon: "crosshair",
        tooltip: "Very high transcription accuracy",
      },
      {
        icon: "languages",
        tooltip: "Advanced multilingual support",
      },
      {
        icon: "gauge",
        tooltip: "Stable performance for large jobs",
      },
    ],
    speed: 2.0,
    accuracy: 4.3,
    setup: "offline",
    provider: "Local",
    providerIcon: "/icons/models/local.svg",
  },
  {
    id: "whisper-large-v3",
    name: "Whisper Large v3",
    type: "whisper",
    description: "Highest accuracy and best robustness for complex audio.",
    checksum: "ad82bf6a9043ceed055076d0fd39f5f186ff8062",
    filename: "ggml-large-v3.bin",
    downloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin",
    size: 3.1 * 1024 * 1024 * 1024,
    sizeFormatted: "~3.1 GB",
    modelSize: "~3.1 GB",
    features: [
      {
        icon: "award",
        tooltip: "Highest transcription accuracy",
      },
      {
        icon: "languages",
        tooltip: "Superior multilingual & accent support",
      },
      {
        icon: "gauge",
        tooltip: "Robust, reliable processing for intensive needs",
      },
    ],
    speed: 1.5,
    accuracy: 4.7,
    setup: "offline",
    provider: "Local",
    providerIcon: "/icons/models/local.svg",
  },
  {
    id: "whisper-large-v3-turbo",
    name: "Whisper Large v3 Turbo",
    type: "whisper",
    description: "Optimized for fastest performance with high accuracy.",
    checksum: "4af2b29d7ec73d781377bfd1758ca957a807e941",
    filename: "ggml-large-v3-turbo.bin",
    downloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
    size: 1.5 * 1024 * 1024 * 1024,
    sizeFormatted: "~1.5 GB",
    modelSize: "~1.5 GB",
    features: [
      {
        icon: "rocket",
        tooltip: "Optimized turbo speed",
      },
      {
        icon: "award",
        tooltip: "High accuracy across conditions",
      },
      {
        icon: "languages",
        tooltip: "Strong multilingual support",
      },
    ],
    speed: 3.5,
    accuracy: 4.2,
    setup: "offline",
    provider: "Local",
    providerIcon: "/icons/models/local.svg",
  },
  {
    id: "parakeet-tdt-0.6b-v3",
    name: "Parakeet v3",
    type: "parakeet",
    description:
      "Very fast and accurate, with punctuation. 25 European languages.",
    checksum: "0271fffe0d96faa791d97348837857c9a0092b33",
    filename: "ggml-parakeet-tdt-0.6b-v3-q8_0.bin",
    downloadUrl:
      "https://huggingface.co/ggml-org/parakeet-GGUF/resolve/35156454d1a39de06863303dd209fd2bed6ee079/ggml-parakeet-tdt-0.6b-v3-q8_0.bin",
    size: 668757119,
    sizeFormatted: "~640 MB",
    modelSize: "~640 MB",
    features: [
      {
        icon: "zap",
        tooltip: "Very fast transcription",
      },
      {
        icon: "languages",
        tooltip:
          "25 European languages (detected automatically): bg, cs, da, de, el, en, es, et, fi, fr, hr, hu, it, lt, lv, mt, nl, pl, pt, ro, ru, sk, sl, sv, uk",
      },
      {
        icon: "case-sensitive",
        tooltip: "Punctuation and capitalization",
      },
    ],
    speed: 4.8,
    accuracy: 4.4,
    setup: "offline",
    provider: "Local",
    providerIcon: "/icons/models/local.svg",
  },
];

/** Prompt format of a local language model (from its GGUF chat template). */
export type LocalChatFormat = "gemma4";

/** A downloadable language model run on this computer with llama.cpp. */
export interface AvailableLanguageModel {
  id: string;
  name: string;
  description: string;
  downloadUrl: string;
  filename: string;
  checksum: string; // SHA-1
  size: number; // bytes
  sizeFormatted: string;
  features: {
    icon: ModelFeatureIcon;
    tooltip: string;
  }[];
  speed: number;
  accuracy: number;
  chatFormat: LocalChatFormat;
}

export const AVAILABLE_LANGUAGE_MODELS: AvailableLanguageModel[] = [
  {
    id: "gemma-4-e2b",
    name: "Gemma 4 E2B",
    description: "Small, fast model for formatting on this computer.",
    downloadUrl:
      "https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/2a8538c2e2d4687953a86c422c7c623cfd022880/gemma-4-E2B-it-Q4_0.gguf",
    filename: "gemma-4-E2B-it-Q4_0.gguf",
    checksum: "affcd6d0a85be392f7501d564ce82e3f9af7a55b",
    size: 2841481184,
    sizeFormatted: "~2.8 GB",
    features: [
      {
        icon: "languages",
        tooltip: "Multilingual",
      },
      {
        icon: "cpu",
        tooltip: "Uses the GPU when available",
      },
      {
        icon: "memory-stick",
        tooltip: "Needs about 3 GB of memory while in use",
      },
    ],
    speed: 4.0,
    accuracy: 3.5,
    chatFormat: "gemma4",
  },
];

/**
 * How long a local language model may stay unused before it is unloaded.
 * 0 = keep it loaded (and load it at startup).
 */
export const LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES = [0, 10, 30, 60] as const;
export type LocalLanguageModelUnloadMinutes =
  (typeof LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES)[number];
export const DEFAULT_LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES: LocalLanguageModelUnloadMinutes = 10;

/** The downloadable local language model with this id, if any. */
export function findAvailableLanguageModel(
  modelId: string,
): AvailableLanguageModel | undefined {
  return AVAILABLE_LANGUAGE_MODELS.find((model) => model.id === modelId);
}

/** Runtime for a local speech model id. Unknown ids and Whisper → whisper. */
export function localSpeechEngine(modelId: string): LocalSpeechEngine {
  return AVAILABLE_MODELS.find((model) => model.id === modelId)?.type ===
    "parakeet"
    ? "parakeet"
    : "whisper";
}

/** Look up an available model's display name by id (e.g. for download UI). */
export function getAvailableModelName(modelId: string): string | undefined {
  return AVAILABLE_MODELS.find((model) => model.id === modelId)?.name;
}

/**
 * The installed on-device speech model, if any. Single home for the "what
 * counts as a local model" rule (every offline registry entry).
 */
export function findInstalledLocalModel<T extends { id?: string }>(
  downloaded: Record<string, T> | undefined,
): T | undefined {
  return Object.values(downloaded ?? {}).find((model) =>
    AVAILABLE_MODELS.some(
      (available) => available.id === model.id && available.setup === "offline",
    ),
  );
}
