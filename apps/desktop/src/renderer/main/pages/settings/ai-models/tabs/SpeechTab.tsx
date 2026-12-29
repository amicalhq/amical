"use client";
import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { AccuracyRating, SpeedRating } from "../components/model-ratings";
import { LocalModelAction } from "../components/local-model-action";
import { ModelFeatureIcons } from "../components/model-feature-icons";
import { DeleteModelDialog } from "../components/delete-model-dialog";
import { useLocalModelActions } from "../hooks/use-local-model-actions";
import { SpeechModelStartupSetting } from "../components/speech-model-startup-setting";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Loader2, LogIn, Cloud } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  TooltipContent,
  Tooltip,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/trpc/react";
import { useLocalModelSupported } from "@/hooks/useLocalModelSupported";
import { useTranslation } from "react-i18next";

export default function SpeechTab() {
  const { t } = useTranslation();
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [pendingCloudModel, setPendingCloudModel] = useState<string | null>(
    null,
  );
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | undefined>(
    undefined,
  );

  // tRPC queries
  const availableModelsQuery = api.models.getAvailableModels.useQuery();
  const downloadedModelsQuery = api.models.getDownloadedModels.useQuery();
  const isTranscriptionAvailableQuery =
    api.models.isTranscriptionAvailable.useQuery();
  const selectedModelQuery = api.models.getSelectedModel.useQuery();
  const { localSupported, isLoading: localSupportedLoading } =
    useLocalModelSupported();

  const utils = api.useUtils();
  const modelActions = useLocalModelActions(() => {
    utils.models.getDownloadedModels.invalidate();
    // Also invalidate selected model in case of auto-selection
    utils.models.getSelectedModel.invalidate();
  });

  // tRPC mutations
  const setSelectedModelMutation = api.models.setSelectedModel.useMutation({
    onSuccess: (_data, variables) => {
      utils.models.getSelectedModel.invalidate();
      if (variables.modelId === "amical-cloud") {
        toast.success(t("settings.aiModels.speech.toast.cloudSelected"));
      }
    },
    onError: (error) => {
      console.error("Failed to select model:", error);
      toast.error(t("settings.aiModels.speech.toast.selectFailed"));
    },
  });

  // Auth mutations
  const loginMutation = api.auth.login.useMutation({
    onSuccess: () => {
      toast.info(t("settings.aiModels.speech.toast.loginInBrowser"));
    },
    onError: (error) => {
      console.error("Failed to initiate login:", error);
      toast.error(t("settings.aiModels.speech.toast.loginStartFailed"));
    },
  });

  // Auth state subscription - update auth state and handle pending cloud model selection
  api.auth.onAuthStateChange.useSubscription(undefined, {
    onData: (authState) => {
      setIsAuthenticated(authState.isAuthenticated);

      if (authState.isAuthenticated && pendingCloudModel) {
        toast.success(t("settings.aiModels.speech.toast.loginSuccess"));
        setSelectedModelMutation.mutate({ modelId: pendingCloudModel });
        setPendingCloudModel(null);
      }
    },
    onError: (error) => {
      console.error("Auth state subscription error:", error);
    },
  });

  const handleSelectModel = async (modelId: string) => {
    // Check if this is a cloud model
    const model = availableModels.find((m) => m.id === modelId);
    const isCloudModel = model?.provider === "Amical Cloud";

    // If cloud model and not authenticated, show login dialog
    if (isCloudModel && !isAuthenticated) {
      setPendingCloudModel(modelId);
      setShowLoginDialog(true);
      return;
    }

    try {
      await setSelectedModelMutation.mutateAsync({ modelId });
    } catch (err) {
      console.error("Failed to select model:", err);
      // Error is already handled by the mutation's onError
    }
  };

  const handleLogin = async () => {
    try {
      await loginMutation.mutateAsync();
      setShowLoginDialog(false);
      toast.info(t("settings.aiModels.speech.toast.loginInBrowser"));
      // Auth state subscription will handle the rest when login completes
    } catch (err) {
      console.error("Failed to login:", err);
      toast.error(t("settings.aiModels.speech.toast.loginStartFailed"));
    }
  };

  // Loading state
  const loading =
    availableModelsQuery.isLoading ||
    downloadedModelsQuery.isLoading ||
    isTranscriptionAvailableQuery.isLoading ||
    selectedModelQuery.isLoading ||
    localSupportedLoading;

  // Data from queries
  const availableModels = availableModelsQuery.data || [];
  const downloadedModels = downloadedModelsQuery.data || {};
  const isTranscriptionAvailable = isTranscriptionAvailableQuery.data || false;
  const selectedModel = selectedModelQuery.data;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 animate-spin" />
        <span className="ml-2">{t("settings.aiModels.speech.loading")}</span>
      </div>
    );
  }
  return (
    <>
      <Card>
        <CardContent gap={6}>
          <div>
            <Label size="xl" className="mb-2 block">
              {t("settings.aiModels.speech.availableModels")}
            </Label>
            <div className="divide-y border rounded-md bg-muted/30">
              <TooltipProvider>
                <RadioGroup
                  value={selectedModel || ""}
                  onValueChange={handleSelectModel}
                >
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>
                          {t("settings.aiModels.speech.table.model")}
                        </TableHead>
                        <TableHead>
                          {t("settings.aiModels.speech.table.features")}
                        </TableHead>
                        <TableHead>
                          {t("settings.aiModels.speech.table.speed")}
                        </TableHead>
                        <TableHead>
                          {t("settings.aiModels.speech.table.accuracy")}
                        </TableHead>
                        <TableHead></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {availableModels.map((model) => {
                        const isDownloaded = !!downloadedModels[model.id];
                        const progress =
                          modelActions.downloadProgress[model.id];
                        const isCloudModel = model.provider === "Amical Cloud";

                        // Cloud models can be selected if authenticated, local models need to be
                        // downloaded — and local requires macOS 15+.
                        const canSelect = isCloudModel
                          ? (isAuthenticated ?? false)
                          : isDownloaded &&
                            isTranscriptionAvailable &&
                            localSupported;

                        return (
                          <TableRow
                            key={model.id}
                            className={canSelect ? "cursor-pointer" : undefined}
                            onClick={() =>
                              canSelect && handleSelectModel(model.id)
                            }
                          >
                            <TableCell>
                              <div className="flex items-center space-x-3">
                                <RadioGroupItem
                                  value={model.id}
                                  id={model.id}
                                  disabled={!canSelect}
                                />
                                <div>
                                  <Label
                                    htmlFor={model.id}
                                    className="cursor-pointer"
                                  >
                                    <span className="font-semibold">
                                      {model.name}
                                    </span>
                                  </Label>
                                  <div className="flex items-center gap-2 text-sm text-muted-foreground mt-1">
                                    <Avatar className="w-4 h-4">
                                      <AvatarImage
                                        src={model.providerIcon}
                                        alt={t(
                                          "settings.aiModels.speech.providerIconAlt",
                                          { provider: model.provider },
                                        )}
                                      />
                                      <AvatarFallback>
                                        <span className="text-xs">
                                          {model.provider
                                            .charAt(0)
                                            .toUpperCase()}
                                        </span>
                                      </AvatarFallback>
                                    </Avatar>
                                    <span>{model.provider}</span>
                                  </div>
                                  {isCloudModel && (
                                    <div className="mt-1">
                                      <Tooltip>
                                        <TooltipTrigger
                                          render={
                                            <Badge
                                              variant="secondary"
                                              size="sm"
                                            />
                                          }
                                        >
                                          {t(
                                            "settings.aiModels.speech.cloudFormatting.badge",
                                          )}
                                        </TooltipTrigger>
                                        <TooltipContent>
                                          {t(
                                            "settings.aiModels.speech.cloudFormatting.tooltip",
                                          )}
                                        </TooltipContent>
                                      </Tooltip>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </TableCell>
                            <TableCell>
                              <ModelFeatureIcons features={model.features} />
                            </TableCell>
                            <TableCell>
                              <SpeedRating rating={model.speed} />
                            </TableCell>
                            <TableCell>
                              <AccuracyRating rating={model.accuracy} />
                            </TableCell>
                            <TableCell>
                              {isCloudModel ? (
                                <div className="flex flex-col items-center space-y-1">
                                  {isAuthenticated ? (
                                    <div className="w-8 h-8 rounded-full bg-info/10 flex items-center justify-center">
                                      <Cloud className="w-4 h-4 text-info" />
                                    </div>
                                  ) : (
                                    <button
                                      onClick={() => setShowLoginDialog(true)}
                                      className="w-8 h-8 rounded-full bg-info hover:bg-info/90 flex items-center justify-center text-info-foreground transition-colors"
                                      title={t(
                                        "settings.aiModels.speech.cloudFormatting.signInTitle",
                                      )}
                                    >
                                      <LogIn className="w-4 h-4" />
                                    </button>
                                  )}
                                  <div className="text-xs text-muted-foreground text-center">
                                    {model.sizeFormatted}
                                  </div>
                                </div>
                              ) : (
                                <LocalModelAction
                                  modelId={model.id}
                                  modelName={model.name}
                                  sizeFormatted={model.sizeFormatted}
                                  isDownloaded={isDownloaded}
                                  progress={progress}
                                  localSupported={localSupported}
                                  onDownload={modelActions.onDownload}
                                  onCancel={modelActions.onCancel}
                                  onDelete={modelActions.onDelete}
                                />
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </RadioGroup>
              </TooltipProvider>
            </div>
          </div>
          <SpeechModelStartupSetting />
        </CardContent>
      </Card>

      <DeleteModelDialog {...modelActions.deleteDialog} />

      <Dialog open={showLoginDialog} onOpenChange={setShowLoginDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("settings.aiModels.speech.loginDialog.title")}
            </DialogTitle>
            <DialogDescription>
              {t("settings.aiModels.speech.loginDialog.description")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <p className="text-sm text-muted-foreground">
              {t("settings.aiModels.speech.loginDialog.browserNotice")}
            </p>
            <div className="flex items-center space-x-2 text-sm">
              <Cloud className="w-4 h-4 text-info" />
              <span>
                {t("settings.aiModels.speech.loginDialog.cloudBenefit")}
              </span>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowLoginDialog(false)}>
              {t("settings.aiModels.speech.loginDialog.cancel")}
            </Button>
            <Button onClick={handleLogin} disabled={loginMutation.isPending}>
              {loginMutation.isPending ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t("settings.aiModels.speech.loginDialog.openingBrowser")}
                </>
              ) : (
                <>
                  <LogIn className="w-4 h-4" />
                  {t("settings.aiModels.speech.loginDialog.signIn")}
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
