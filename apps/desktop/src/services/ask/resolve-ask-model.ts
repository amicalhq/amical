import type { LanguageModel } from "ai";
import { PROVIDER_TYPES } from "../../constants/provider-types";
import {
  createOllamaSdkModel,
  createSdkLanguageModel,
} from "../../pipeline/providers/formatting/remote-generate";
import { isAmicalCloudSelectionValue } from "../../utils/model-selection";
import { runAuthEffect, type AuthService } from "../auth-service";
import type { ModelService } from "../model-service";
import { makeNoteAuth } from "../note-recording/service";
import type { SettingsService } from "../settings-service";
import type { TranscriptionService } from "../transcription-service";
import { resolveLanguageModel } from "../transcription/prepare-transcript-text";
import type { AskModel } from "./ask-model";
import { cloudAskModel } from "./cloud-model";
import { askEndpoint } from "./endpoint";
import { providerAskModel } from "./provider-model";

/** Ollama on a slow computer can read a long note for minutes. */
const MAX_SILENCE_MS = 300_000;

/**
 * The language model that the user chose. Null when none is chosen, or when it
 * cannot run: no sign-in, no settings, or no file.
 */
export async function resolveAskModel({
  authService,
  settingsService,
  modelService,
  transcriptionService,
}: {
  authService: AuthService;
  settingsService: SettingsService;
  modelService: ModelService;
  transcriptionService: Pick<TranscriptionService, "localChatModel">;
}): Promise<AskModel | null> {
  const config = await settingsService.getFormatterConfig();
  if (isAmicalCloudSelectionValue(config?.modelId)) {
    return cloudModel(authService);
  }
  const { model: chosen } = await resolveLanguageModel(
    { settingsService, modelService },
    config,
  );
  if (!chosen) return null;
  const { id, providerType } = chosen;
  let maxSilenceMs: number | null = MAX_SILENCE_MS;
  let model: LanguageModel | null;
  switch (providerType) {
    case PROVIDER_TYPES.localLlama:
      maxSilenceMs = null;
      model = transcriptionService.localChatModel(chosen);
      break;
    case PROVIDER_TYPES.ollama:
      model = await createOllamaSdkModel(settingsService, id);
      break;
    default:
      model = await createSdkLanguageModel(settingsService, providerType, id);
  }
  return model && providerAskModel({ model, maxSilenceMs });
}

async function cloudModel(authService: AuthService): Promise<AskModel | null> {
  const state = await runAuthEffect(authService.getAuthState());
  const accountId = state?.isAuthenticated && state.userInfo?.sub;
  const endpoint = askEndpoint();
  if (!accountId || !endpoint) return null;
  const auth = makeNoteAuth(authService);
  return cloudAskModel({ endpoint, auth, accountId });
}
