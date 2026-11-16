import { observable } from "@trpc/server/observable";
import { clipboard, powerMonitor } from "electron";
import { createRouter, procedure } from "../trpc";
import { v4 as uuid } from "uuid";
import { z } from "zod";
import type { RecordingMode, RecordingState } from "../../types/recording";
import type {
  WidgetNotification,
  WidgetNotificationAction,
  WidgetNotificationConfig,
  LocalizedText,
} from "../../types/widget-notification";
import {
  WIDGET_NOTIFICATION_CONFIG,
  WIDGET_NOTIFICATION_TIMEOUT,
  ERROR_CODE_CONFIG,
  buildNotificationDescription,
} from "../../types/widget-notification";
import { ErrorCodes } from "../../types/error";
import type {
  LifecycleNotification,
  RecordingLifecycle,
} from "../../main/lifecycle/runtime";
import type { LifecycleSessionMeta } from "../../main/lifecycle/metadata";
import type { LifecycleSnapshot } from "../../main/lifecycle/shell";
import {
  CaptureTimingsSchema,
  type CaptureTimingsBatch,
} from "../../types/capture-timings";
import {
  recordAudioContextTelemetry,
  recordCaptureErrorName,
  recordCapturePhases,
  settleObligation,
} from "../../main/telemetry/dictation-trace";
import { vocabularyLearningNotifications } from "../../services/vocabulary-learning/notifications";
import { bluetoothMicNotices } from "../../services/bluetooth-mic-notice";

function recordCaptureTimings(
  sessionId: string,
  timings?: CaptureTimingsBatch,
): void {
  if (timings) {
    recordCapturePhases(sessionId, timings.phases);
    if (timings.audioContext) {
      recordAudioContextTelemetry(sessionId, timings.audioContext);
    }
  }
}

interface RecordingStateUpdate {
  sessionId: string | null;
  state: RecordingState;
  mode: RecordingMode;
  isDraft: boolean;
  /** Dismiss-vs-finalize while stopping (D7): dismissals render no
   * processing indicator — nothing is being transcribed. */
  stopKind: "none" | "dismiss" | "finalize";
  stopOrigin: "none" | "user" | "auto";
}

function requireLifecycle(ctx: {
  services: { recordingLifecycle?: RecordingLifecycle | null };
}): RecordingLifecycle {
  const lifecycle = ctx.services.recordingLifecycle;
  if (!lifecycle) {
    throw new Error("Recording lifecycle not available");
  }
  return lifecycle;
}

/** Shown again after a reload of the widget page (see `createWidgetReloader`),
 * which often comes just after a dictation ends with a message. */
let lastNotification: WidgetNotification | null = null;

const PREVIEW_MAX_CHARS = 160;

/** The start of the transcript on one line. Counts code points, so the cut
 * never splits a surrogate pair. */
function transcriptPreview(transcript: string): string {
  const chars = Array.from(transcript.replace(/\s+/g, " ").trim());
  return chars.length > PREVIEW_MAX_CHARS
    ? `${chars.slice(0, PREVIEW_MAX_CHARS).join("").trimEnd()}…`
    : chars.join("");
}

function toStateUpdate(
  snapshot: LifecycleSnapshot<LifecycleSessionMeta>,
): RecordingStateUpdate {
  return {
    sessionId: snapshot.sessionId,
    state: snapshot.projection.publicState,
    mode: snapshot.metadata?.mode ?? "ptt",
    isDraft: snapshot.metadata?.isDraft ?? false,
    stopKind: snapshot.projection.stopKind,
    stopOrigin: snapshot.projection.stopOrigin,
  };
}

export const recordingRouter = createRouter({
  signalStart: procedure.mutation(async ({ ctx }) => {
    await requireLifecycle(ctx).startDictation();
  }),

  signalStop: procedure.mutation(async ({ ctx }) => {
    await requireLifecycle(ctx).stopDictation();
  }),

  confirmDraft: procedure.mutation(async ({ ctx }) => {
    await requireLifecycle(ctx).confirmDraft();
  }),

  dismissDraft: procedure.mutation(({ ctx }) => {
    requireLifecycle(ctx).dismissDraft();
  }),

  // Copy runs here, not in the widget: the widget window is never focused
  // (focusable: false), so navigator.clipboard rejects there.
  copyText: procedure.input(z.string()).mutation(({ input }) => {
    clipboard.writeText(input);
  }),

  dismiss: procedure.mutation(async ({ ctx }) => {
    await requireLifecycle(ctx).dismiss();
  }),

  captureStarted: procedure
    .input(
      z.object({
        sessionId: z.string(),
        microphoneName: z.string().optional(),
        captureSource: z.enum(["preferred", "default"]).optional(),
        timings: CaptureTimingsSchema.optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      // Main registers the timing-report obligation when capture is dispatched.
      recordCaptureTimings(input.sessionId, input.timings);
      requireLifecycle(ctx).captureStarted(input.sessionId, {
        name: input.microphoneName,
      });
    }),

  captureFailed: procedure
    .input(
      z.object({
        sessionId: z.string(),
        name: z.string().optional(),
        message: z.string(),
        timings: CaptureTimingsSchema.optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      recordCaptureTimings(input.sessionId, input.timings);
      if (input.name) recordCaptureErrorName(input.sessionId, input.name);
      requireLifecycle(ctx).captureFailed(input.sessionId, input);
    }),

  captureTimings: procedure
    .input(
      z.object({
        sessionId: z.string(),
        timings: CaptureTimingsSchema,
        complete: z.boolean(),
      }),
    )
    .mutation(({ input }) => {
      recordCaptureTimings(input.sessionId, input.timings);
      if (input.complete) settleObligation(input.sessionId, "capture.timings");
    }),

  // Using Observable instead of async generator due to Symbol.asyncDispose conflict
  // Modern Node.js (20+) adds Symbol.asyncDispose to async generators natively,
  // which conflicts with electron-trpc's attempt to add the same symbol.
  // While Observables are deprecated in tRPC, they work without this conflict.
  // TODO: Remove this workaround when electron-trpc is updated to handle native Symbol.asyncDispose
  // eslint-disable-next-line deprecation/deprecation
  stateUpdates: procedure.subscription(({ ctx }) => {
    return observable<RecordingStateUpdate>((emit) => {
      const lifecycle = requireLifecycle(ctx);
      emit.next(toStateUpdate(lifecycle.getSnapshot()));
      // Snapshots publish on every material change (state, mode upgrade,
      // draft latch), so one subscription covers what took three v1 events.
      return lifecycle.onSnapshot((snapshot) => {
        emit.next(toStateUpdate(snapshot));
      });
    });
  }),

  systemResume: procedure.subscription(() => {
    return observable<null>((emit) => {
      const onResume = () => emit.next(null);
      powerMonitor.on("resume", onResume);
      return () => {
        powerMonitor.off("resume", onResume);
      };
    });
  }),

  // Widget notification subscription
  widgetNotifications: procedure.subscription(({ ctx }) => {
    return observable<WidgetNotification>((emit) => {
      const lifecycle = requireLifecycle(ctx);
      const show = (notification: WidgetNotification) => {
        lastNotification = notification;
        emit.next(notification);
      };
      if (
        lastNotification &&
        Date.now() - lastNotification.timestamp < WIDGET_NOTIFICATION_TIMEOUT
      ) {
        emit.next(lastNotification);
      }

      const handleNotification = (data: LifecycleNotification) => {
        let config: WidgetNotificationConfig;

        if (data.type === "transcription_failed" && data.errorCode) {
          // Causes are opaque strings; unknown codes fall back to UNKNOWN.
          config =
            ERROR_CODE_CONFIG[data.errorCode] ??
            ERROR_CODE_CONFIG[ErrorCodes.UNKNOWN];
        } else {
          config = WIDGET_NOTIFICATION_CONFIG[data.type];
        }

        const injectParams = (text: LocalizedText): LocalizedText => {
          if (!data.params || typeof text === "string") return text;
          return { ...text, params: { ...text.params, ...data.params } };
        };

        const description = buildNotificationDescription(
          data.type,
          config,
          data,
        );
        // Members can't change the plan, so their cap toast has no Upgrade.
        const memberAtCap =
          config === ERROR_CODE_CONFIG[ErrorCodes.QUOTA_EXCEEDED] &&
          ctx.services.usageService.get()?.billing.canManage === false;
        // A missed paste shows the start of the transcript and gets Copy
        // with the full text.
        const preview =
          data.transcript === undefined
            ? undefined
            : transcriptPreview(data.transcript);
        const copyAction: WidgetNotificationAction | undefined =
          data.transcript === undefined
            ? undefined
            : {
                label: { key: "widget.notifications.action.copy" },
                command: { kind: "copyText", text: data.transcript },
              };

        show({
          id: uuid(),
          type: data.type,
          tone: config.tone,
          title: data.uiTitle ?? injectParams(config.title),
          description,
          // "Your recording is saved" must not show when the failure sealed
          // before any recording began (refusals, STARTING fast-fails).
          subDescription:
            preview ?? (data.noRecording ? undefined : config.subDescription),
          errorCode: data.errorCode,
          traceId: data.traceId,
          primaryAction:
            copyAction ??
            (memberAtCap ? config.secondaryAction : config.primaryAction),
          secondaryAction: memberAtCap ? undefined : config.secondaryAction,
          timestamp: Date.now(),
        });
      };

      const unsubscribeLifecycle = lifecycle.onNotification(handleNotification);
      // Second source: the vocabulary learning service builds its toasts
      // (title, Undo and View actions) itself.
      const unsubscribeLearned =
        vocabularyLearningNotifications.onLearned(show);
      // Third source: the Bluetooth-mic tip.
      const unsubscribeBluetooth = bluetoothMicNotices.onNotice(show);
      return () => {
        unsubscribeLifecycle();
        unsubscribeLearned();
        unsubscribeBluetooth();
      };
    });
  }),

  // Draft review: the held generated text awaiting the user's insert/dismiss.
  // Emits the current draft on subscribe and on every change; null = cleared.
  draftReview: procedure.subscription(({ ctx }) => {
    return observable<{ sessionId: string; text: string } | null>((emit) => {
      const lifecycle = requireLifecycle(ctx);
      emit.next(lifecycle.getPendingDraft());
      return lifecycle.onDraftChanged((draft) => emit.next(draft));
    });
  }),
});
