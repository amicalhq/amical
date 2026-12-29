// @generated from apps/desktop/proto/amical/recordings/v1/recordings.proto by protobufjs. Do not edit manually.

import { Enum, Root, Service, Type } from "protobufjs";

const descriptor = {
  nested: {
    amical: {
      nested: {
        recordings: {
          nested: {
            v1: {
              nested: {
                RecordingService: {
                  methods: {
                    StreamRecording: {
                      requestType: "StreamRecordingRequest",
                      requestStream: true,
                      responseType: "StreamRecordingEvent",
                      responseStream: true,
                    },
                    GetRecordingStatus: {
                      requestType: "GetRecordingStatusRequest",
                      responseType: "GetRecordingStatusResponse",
                    },
                  },
                },
                Track: {
                  values: {
                    TRACK_UNSPECIFIED: 0,
                    TRACK_MIC: 1,
                    TRACK_SYSTEM: 2,
                  },
                },
                ErrorReason: {
                  values: {
                    ERROR_REASON_UNSPECIFIED: 0,
                    ERROR_REASON_RECORDING_ACCESS_DENIED: 1,
                    ERROR_REASON_RECORDING_DELETED: 2,
                    ERROR_REASON_INVALID_REQUEST: 3,
                    ERROR_REASON_PARENT_NOTE_DELETED: 4,
                    ERROR_REASON_NOTE_NOT_FOUND: 5,
                    ERROR_REASON_NOTE_RECORDING_DURATION_REACHED: 6,
                  },
                },
                StreamRecordingRequest: {
                  oneofs: {
                    payload: {
                      oneof: ["open", "audio", "end"],
                    },
                  },
                  fields: {
                    open: {
                      type: "StreamOpen",
                      id: 1,
                    },
                    audio: {
                      type: "RecordingAudioBatch",
                      id: 2,
                    },
                    end: {
                      type: "CaptureEnd",
                      id: 3,
                    },
                  },
                },
                StreamOpen: {
                  oneofs: {
                    _requestedWindowMs: {
                      oneof: ["requestedWindowMs"],
                    },
                  },
                  fields: {
                    spec: {
                      type: "RecordingSpec",
                      id: 1,
                    },
                    encodings: {
                      rule: "repeated",
                      type: "amical.dictation.v1.AudioEncoding",
                      id: 2,
                    },
                    requestedWindowMs: {
                      type: "uint32",
                      id: 3,
                      options: {
                        proto3_optional: true,
                      },
                    },
                    lastTranscriptSeq: {
                      type: "uint64",
                      id: 4,
                    },
                  },
                },
                RecordingSpec: {
                  fields: {
                    recordingId: {
                      type: "string",
                      id: 1,
                    },
                    noteId: {
                      type: "string",
                      id: 2,
                    },
                    startedAtUnixMs: {
                      type: "int64",
                      id: 3,
                    },
                    tracks: {
                      rule: "repeated",
                      type: "Track",
                      id: 4,
                    },
                    language: {
                      type: "amical.dictation.v1.StreamLanguageConfig",
                      id: 5,
                    },
                    vocabulary: {
                      rule: "repeated",
                      type: "string",
                      id: 6,
                    },
                  },
                },
                RecordingAudioBatch: {
                  fields: {
                    track: {
                      type: "Track",
                      id: 1,
                    },
                    firstSeq: {
                      type: "uint64",
                      id: 2,
                    },
                    chunks: {
                      rule: "repeated",
                      type: "bytes",
                      id: 3,
                    },
                    backfill: {
                      type: "bool",
                      id: 4,
                    },
                  },
                },
                CaptureEnd: {
                  fields: {
                    endSeq: {
                      type: "uint64",
                      id: 1,
                    },
                  },
                },
                StreamRecordingEvent: {
                  oneofs: {
                    payload: {
                      oneof: [
                        "opened",
                        "progress",
                        "windowStored",
                        "partial",
                        "segment",
                        "ended",
                        "goAway",
                      ],
                    },
                  },
                  fields: {
                    opened: {
                      type: "StreamOpened",
                      id: 1,
                    },
                    progress: {
                      type: "StreamProgress",
                      id: 2,
                    },
                    windowStored: {
                      type: "WindowStored",
                      id: 3,
                    },
                    partial: {
                      type: "TranscriptPartial",
                      id: 4,
                    },
                    segment: {
                      type: "TranscriptSegment",
                      id: 5,
                    },
                    ended: {
                      type: "CaptureEndAck",
                      id: 6,
                    },
                    goAway: {
                      type: "GoAway",
                      id: 7,
                    },
                  },
                },
                StreamOpened: {
                  fields: {
                    status: {
                      type: "RecordingStatus",
                      id: 1,
                    },
                    liveCatchupMs: {
                      type: "uint32",
                      id: 2,
                    },
                    maxEndSeq: {
                      type: "uint64",
                      id: 3,
                    },
                  },
                },
                StreamProgress: {
                  fields: {
                    live: {
                      rule: "repeated",
                      type: "LivePosition",
                      id: 1,
                    },
                    backfillReceivedBytes: {
                      type: "uint64",
                      id: 2,
                    },
                  },
                },
                LivePosition: {
                  fields: {
                    track: {
                      type: "Track",
                      id: 1,
                    },
                    receivedUntilSeq: {
                      type: "uint64",
                      id: 2,
                    },
                  },
                },
                WindowStored: {
                  fields: {
                    track: {
                      type: "Track",
                      id: 1,
                    },
                    windowIndex: {
                      type: "uint32",
                      id: 2,
                    },
                  },
                },
                TranscriptPartial: {
                  fields: {
                    track: {
                      type: "Track",
                      id: 1,
                    },
                    startMs: {
                      type: "uint64",
                      id: 2,
                    },
                    text: {
                      type: "string",
                      id: 3,
                    },
                  },
                },
                TranscriptSegment: {
                  oneofs: {
                    _language: {
                      oneof: ["language"],
                    },
                  },
                  fields: {
                    transcriptSeq: {
                      type: "uint64",
                      id: 1,
                    },
                    track: {
                      type: "Track",
                      id: 2,
                    },
                    startMs: {
                      type: "uint64",
                      id: 3,
                    },
                    endMs: {
                      type: "uint64",
                      id: 4,
                    },
                    text: {
                      type: "string",
                      id: 5,
                    },
                    language: {
                      type: "string",
                      id: 6,
                      options: {
                        proto3_optional: true,
                      },
                    },
                  },
                },
                CaptureEndAck: {
                  fields: {},
                },
                GoAway: {
                  fields: {},
                },
                GetRecordingStatusRequest: {
                  fields: {
                    recordingId: {
                      type: "string",
                      id: 1,
                    },
                  },
                },
                GetRecordingStatusResponse: {
                  fields: {
                    status: {
                      type: "RecordingStatus",
                      id: 1,
                    },
                  },
                },
                RecordingStatus: {
                  oneofs: {
                    _endSeq: {
                      oneof: ["endSeq"],
                    },
                  },
                  fields: {
                    audio: {
                      type: "amical.dictation.v1.AudioConfig",
                      id: 1,
                    },
                    windowPackets: {
                      type: "uint32",
                      id: 2,
                    },
                    tracks: {
                      rule: "repeated",
                      type: "TrackStatus",
                      id: 3,
                    },
                    endSeq: {
                      type: "uint64",
                      id: 4,
                      options: {
                        proto3_optional: true,
                      },
                    },
                    allAudioStored: {
                      type: "bool",
                      id: 5,
                    },
                  },
                },
                TrackStatus: {
                  fields: {
                    track: {
                      type: "Track",
                      id: 1,
                    },
                    storedWindows: {
                      rule: "repeated",
                      type: "WindowRange",
                      id: 2,
                    },
                    transcribedUntilSeq: {
                      type: "uint64",
                      id: 3,
                    },
                  },
                },
                WindowRange: {
                  fields: {
                    firstIndex: {
                      type: "uint32",
                      id: 1,
                    },
                    count: {
                      type: "uint32",
                      id: 2,
                    },
                  },
                },
              },
            },
          },
        },
        dictation: {
          nested: {
            v1: {
              nested: {
                AudioEncoding: {
                  values: {
                    AUDIO_ENCODING_UNSPECIFIED: 0,
                    AUDIO_ENCODING_PCM_S16LE: 1,
                    AUDIO_ENCODING_OPUS: 2,
                  },
                },
                AudioConfig: {
                  fields: {
                    encoding: {
                      type: "AudioEncoding",
                      id: 1,
                    },
                    packetDurationMs: {
                      type: "uint32",
                      id: 2,
                    },
                  },
                },
                AutoLanguage: {
                  fields: {},
                },
                Language: {
                  values: {
                    LANGUAGE_UNSPECIFIED: 0,
                    LANGUAGE_EN: 1,
                    LANGUAGE_ZH: 2,
                    LANGUAGE_ES: 3,
                    LANGUAGE_AF: 4,
                    LANGUAGE_SQ: 5,
                    LANGUAGE_AM: 6,
                    LANGUAGE_AR: 7,
                    LANGUAGE_HY: 8,
                    LANGUAGE_AS: 9,
                    LANGUAGE_AZ: 10,
                    LANGUAGE_BA: 11,
                    LANGUAGE_EU: 12,
                    LANGUAGE_BE: 13,
                    LANGUAGE_BN: 14,
                    LANGUAGE_BS: 15,
                    LANGUAGE_BR: 16,
                    LANGUAGE_BG: 17,
                    LANGUAGE_CA: 18,
                    LANGUAGE_HR: 19,
                    LANGUAGE_CS: 20,
                    LANGUAGE_DA: 21,
                    LANGUAGE_NL: 22,
                    LANGUAGE_ET: 23,
                    LANGUAGE_FO: 24,
                    LANGUAGE_FI: 25,
                    LANGUAGE_FR: 26,
                    LANGUAGE_GL: 27,
                    LANGUAGE_KA: 28,
                    LANGUAGE_DE: 29,
                    LANGUAGE_EL: 30,
                    LANGUAGE_GU: 31,
                    LANGUAGE_HT: 32,
                    LANGUAGE_HA: 33,
                    LANGUAGE_HAW: 34,
                    LANGUAGE_HE: 35,
                    LANGUAGE_HI: 36,
                    LANGUAGE_HU: 37,
                    LANGUAGE_IS: 38,
                    LANGUAGE_ID: 39,
                    LANGUAGE_IT: 40,
                    LANGUAGE_JA: 41,
                    LANGUAGE_JW: 42,
                    LANGUAGE_KN: 43,
                    LANGUAGE_KK: 44,
                    LANGUAGE_KM: 45,
                    LANGUAGE_KO: 46,
                    LANGUAGE_LO: 47,
                    LANGUAGE_LA: 48,
                    LANGUAGE_LV: 49,
                    LANGUAGE_LN: 50,
                    LANGUAGE_LT: 51,
                    LANGUAGE_LB: 52,
                    LANGUAGE_MK: 53,
                    LANGUAGE_MG: 54,
                    LANGUAGE_MS: 55,
                    LANGUAGE_ML: 56,
                    LANGUAGE_MT: 57,
                    LANGUAGE_MI: 58,
                    LANGUAGE_MR: 59,
                    LANGUAGE_MN: 60,
                    LANGUAGE_MY: 61,
                    LANGUAGE_NE: 62,
                    LANGUAGE_NO: 63,
                    LANGUAGE_NN: 64,
                    LANGUAGE_OC: 65,
                    LANGUAGE_PS: 66,
                    LANGUAGE_FA: 67,
                    LANGUAGE_PL: 68,
                    LANGUAGE_PT: 69,
                    LANGUAGE_PA: 70,
                    LANGUAGE_RO: 71,
                    LANGUAGE_RU: 72,
                    LANGUAGE_SA: 73,
                    LANGUAGE_SR: 74,
                    LANGUAGE_SN: 75,
                    LANGUAGE_SD: 76,
                    LANGUAGE_SI: 77,
                    LANGUAGE_SK: 78,
                    LANGUAGE_SL: 79,
                    LANGUAGE_SO: 80,
                    LANGUAGE_SU: 81,
                    LANGUAGE_SW: 82,
                    LANGUAGE_SV: 83,
                    LANGUAGE_TL: 84,
                    LANGUAGE_TG: 85,
                    LANGUAGE_TA: 86,
                    LANGUAGE_TT: 87,
                    LANGUAGE_TE: 88,
                    LANGUAGE_TH: 89,
                    LANGUAGE_BO: 90,
                    LANGUAGE_TR: 91,
                    LANGUAGE_TK: 92,
                    LANGUAGE_UK: 93,
                    LANGUAGE_UR: 94,
                    LANGUAGE_UZ: 95,
                    LANGUAGE_VI: 96,
                    LANGUAGE_CY: 97,
                    LANGUAGE_YI: 98,
                    LANGUAGE_YO: 99,
                    LANGUAGE_EN_GB: 100,
                    LANGUAGE_DE_CH: 101,
                    LANGUAGE_ZH_HANS: 102,
                    LANGUAGE_EN_CA: 103,
                    LANGUAGE_YUE: 104,
                  },
                },
                LanguageList: {
                  fields: {
                    items: {
                      rule: "repeated",
                      type: "Language",
                      id: 1,
                    },
                  },
                },
                StreamLanguageConfig: {
                  oneofs: {
                    mode: {
                      oneof: ["auto", "languages"],
                    },
                  },
                  fields: {
                    auto: {
                      type: "AutoLanguage",
                      id: 1,
                    },
                    languages: {
                      type: "LanguageList",
                      id: 2,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
} as unknown as Parameters<typeof Root.fromJSON>[0];

const root = Root.fromJSON(descriptor);

const lookupType = (name: string): Type => root.lookupType(name);
const lookupEnum = (name: string): Enum => root.lookupEnum(name);
const lookupService = (name: string): Service => root.lookupService(name);

export const StreamRecordingRequest = lookupType(
  "amical.recordings.v1.StreamRecordingRequest",
);
export const StreamRecordingEvent = lookupType("amical.recordings.v1.StreamRecordingEvent");
export const GetRecordingStatusRequest = lookupType(
  "amical.recordings.v1.GetRecordingStatusRequest",
);
export const GetRecordingStatusResponse = lookupType(
  "amical.recordings.v1.GetRecordingStatusResponse",
);

export const AudioEncoding = lookupEnum("amical.dictation.v1.AudioEncoding");
export const Track = lookupEnum("amical.recordings.v1.Track");
export const ErrorReason = lookupEnum("amical.recordings.v1.ErrorReason");

export const RecordingService = lookupService("amical.recordings.v1.RecordingService");

const methodPath = (method: string): string =>
  "/" +
  RecordingService.fullName.replace(/^\./, "") +
  "/" +
  RecordingService.lookup(method)!.name;

export const STREAM_RECORDING_PATH = methodPath("StreamRecording");
export const GET_RECORDING_STATUS_PATH = methodPath("GetRecordingStatus");
