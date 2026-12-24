import { z } from "zod";
import { vocabularyRouter } from "./routers/vocabulary";
import { snippetsRouter } from "./routers/snippets";
import { transcriptionsRouter } from "./routers/transcriptions";
import { modelsRouter } from "./routers/models";
import { settingsRouter } from "./routers/settings";
import { updaterRouter } from "./routers/updater";
import { recordingRouter } from "./routers/recording";
import { widgetRouter } from "./routers/widget";
import { notesRouter } from "./routers/notes";
import { authRouter } from "./routers/auth";
import { onboardingRouter } from "./routers/onboarding";
import { featureFlagsRouter } from "./routers/feature-flags";
import { remoteConfigRouter } from "./routers/remote-config";
import { telemetryRouter } from "./routers/telemetry";
import { skillsRouter } from "./routers/skills";
import { usageRouter } from "./routers/usage";
import { referralsRouter } from "./routers/referrals";
import { noteRecordingRouter } from "./routers/note-recording";
import { meetingNotesRouter } from "./routers/meeting-notes";
import { askRouter } from "./routers/ask";
import { createRouter, procedure } from "./trpc";

export const router = createRouter({
  // Test procedures
  greeting: procedure.input(z.object({ name: z.string() })).query((req) => {
    return {
      text: `Hello ${req.input.name}`,
      timestamp: new Date(), // Date objects require transformation
    };
  }),

  // Example of a simple procedure without input
  ping: procedure.query(() => {
    return {
      message: "pong",
      timestamp: new Date(),
    };
  }),

  // Example mutation
  echo: procedure.input(z.object({ message: z.string() })).mutation((req) => {
    return {
      echo: req.input.message,
      timestamp: new Date(),
    };
  }),

  // Vocabulary router
  vocabulary: vocabularyRouter,

  // Snippets router
  snippets: snippetsRouter,

  // Transcriptions router
  transcriptions: transcriptionsRouter,

  // Models router
  models: modelsRouter,

  // Settings router
  settings: settingsRouter,

  // Auto-updater router
  updater: updaterRouter,

  // Recording router
  recording: recordingRouter,

  // Widget router
  widget: widgetRouter,

  // Notes router
  notes: notesRouter,

  // Auth router
  auth: authRouter,

  // Onboarding router
  onboarding: onboardingRouter,

  // Feature flags router
  featureFlags: featureFlagsRouter,

  // Remote config (server-controlled surfaces)
  remoteConfig: remoteConfigRouter,

  // Telemetry router
  telemetry: telemetryRouter,

  // Personalization skills (per-app dictation formatting rules)
  skills: skillsRouter,

  // Cloud word allowance for the sidebar meter
  usage: usageRouter,

  // RefRef referral Widget token
  referrals: referralsRouter,

  // Note recording (development builds only)
  noteRecording: noteRecordingRouter,

  // Meeting notes: what a note with recordings shows
  meetingNotes: meetingNotesRouter,

  // Ask: chats about the notes of the user
  ask: askRouter,
});

export type AppRouter = typeof router;
