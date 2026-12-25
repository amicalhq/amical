import { AVAILABLE_MODELS } from "../../constants/models";
import { isLocalModelSupported } from "../../utils/os-version";
import type { ModelService } from "../model-service";

/** The selected speech model, for a recording. No other model takes its place. */
export type NoteSpeechModel =
  | { status: "cloud" }
  | { status: "local"; id: string }
  | { status: "not_selected" }
  | { status: "not_downloaded"; name: string }
  /** Local models do not run on this macOS version. */
  | { status: "local_models_unsupported" };

export async function noteSpeechModel(
  modelService: Pick<
    ModelService,
    "getSelectedModel" | "getValidDownloadedModels"
  >,
): Promise<NoteSpeechModel> {
  const id = await modelService.getSelectedModel();
  const model = AVAILABLE_MODELS.find((entry) => entry.id === id);
  if (model?.setup === "cloud") return { status: "cloud" };
  if (!isLocalModelSupported()) return { status: "local_models_unsupported" };
  if (!id) return { status: "not_selected" };
  const downloaded = await modelService.getValidDownloadedModels();
  return downloaded[id]
    ? { status: "local", id }
    : { status: "not_downloaded", name: model?.name ?? id };
}
