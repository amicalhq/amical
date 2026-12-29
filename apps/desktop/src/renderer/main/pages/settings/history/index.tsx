import { useState, type CSSProperties, type ReactNode } from "react";
import type { Transcription } from "@/db/schema";
import {
  Card,
  CardContent,
  CardHeader,
  CardDescription,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableRow, TableCell } from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Copy,
  Play,
  Pause,
  Download,
  Trash2,
  MicOff,
  Search,
  RotateCcw,
  Loader2,
  Flag,
  MoreHorizontal,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { api } from "@/trpc/react";
import { useAudioPlayer } from "@/hooks/useAudioPlayer";
import { useNow } from "@/hooks/useNow";
import { format } from "date-fns";
import { useTranslation } from "react-i18next";
import type { RecordingState } from "@/types/recording";
import { useDictationStats } from "./use-dictation-stats";
import { formatShortcut } from "@/utils/keycode-map";

function formatDate(timestamp: Date) {
  return format(timestamp, "MMM d, h:mm a");
}

function getDateGroup(timestamp: Date, today: number) {
  const itemDate = new Date(timestamp);

  // Reset time to compare only dates
  const itemDateOnly = new Date(
    itemDate.getFullYear(),
    itemDate.getMonth(),
    itemDate.getDate(),
  );

  const diffTime = today - itemDateOnly.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return "today";
  if (diffDays === 1) return "yesterday";
  return "earlier";
}

/** `today`: the start of the day. */
function groupHistoryByDate(history: Transcription[], today: number) {
  const grouped = {
    today: [] as Transcription[],
    yesterday: [] as Transcription[],
    earlier: [] as Transcription[],
  };

  history.forEach((item) => {
    const group = getDateGroup(item.timestamp, today);
    grouped[group as keyof typeof grouped].push(item);
  });

  return grouped;
}

function getActionBarWidth(item: Transcription) {
  const actionCount =
    2 +
    (item.audioFile ? 3 : 0) +
    (item.audioFile && item.speechModel === "amical-cloud" ? 1 : 0);

  return actionCount * 32 + (actionCount - 1) * 8;
}

function InteractiveHistoryRow({
  children,
}: {
  children: (showActions: boolean) => ReactNode;
}) {
  const [isPointerHovered, setIsPointerHovered] = useState(false);
  const [hasFocusWithin, setHasFocusWithin] = useState(false);

  return (
    <TableRow
      tabIndex={0}
      onPointerEnter={() => setIsPointerHovered(true)}
      onPointerLeave={() => setIsPointerHovered(false)}
      onFocusCapture={() => setHasFocusWithin(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setHasFocusWithin(false);
        }
      }}
      className="group"
    >
      {children(isPointerHovered || hasFocusWithin)}
    </TableRow>
  );
}

interface HistoryTableCardProps {
  items: Transcription[];
  onCopy: (text: string, id: number) => void;
  onPlay: (transcriptionId: number) => void;
  onDownload: (transcriptionId: number) => void;
  onDelete: (id: number) => void;
  onRetry: (id: number) => void;
  onReport: (id: number, feedbackText: string) => void;
  isTelemetryEnabled: boolean;
  currentPlayingId: number | null;
  isPlaying: boolean;
  retryingId: number | null;
  retryDisabledByRecording: boolean;
}

export function HistoryTableCard({
  items,
  onCopy,
  onPlay,
  onDownload,
  onDelete,
  onRetry,
  onReport,
  isTelemetryEnabled,
  currentPlayingId,
  isPlaying,
  retryingId,
  retryDisabledByRecording,
}: HistoryTableCardProps) {
  const { t } = useTranslation();
  const [selectedText, setSelectedText] = useState<string | null>(null);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [reportDialogOpen, setReportDialogOpen] = useState(false);
  const [reportTranscriptionId, setReportTranscriptionId] = useState<
    number | null
  >(null);
  const [reportText, setReportText] = useState("");
  const retryInProgress = retryingId !== null;
  const retryTooltipKey = retryDisabledByRecording
    ? "settings.history.actions.retryDisabledRecording"
    : retryInProgress
      ? "settings.history.actions.retryDisabledInProgress"
      : "settings.history.actions.retry";

  const handleReadMore = (text: string) => {
    setSelectedText(text);
    setIsDialogOpen(true);
  };

  const getTitle = (text: string, disposition?: string | null) => {
    if (!text || text.trim() === "") {
      if (disposition === "failure") {
        return t("settings.history.item.failed");
      }
      if (disposition === "dismissed") {
        return t("settings.history.item.dismissed");
      }
      return t("settings.history.item.noWords");
    }
    return text;
  };

  return (
    <>
      <Card size="flush">
        <CardContent>
          <Table>
            <TableBody>
              {items.map((item) => (
                <InteractiveHistoryRow key={item.id}>
                  {(showActions) => (
                    <>
                      <TableCell className="align-top">
                        <div className="px-2 pt-2.5 text-xs text-muted-foreground">
                          {formatDate(item.timestamp)}
                        </div>
                      </TableCell>
                      <TableCell className="align-top">
                        <div className="m-2 max-w-[500px] text-foreground">
                          <div
                            className={`line-clamp-3 whitespace-pre-line ${
                              !item.text.trim()
                                ? item.disposition === "failure"
                                  ? "font-mono text-destructive"
                                  : "font-mono text-muted-foreground"
                                : ""
                            }`}
                          >
                            {getTitle(item.text, item.disposition)}
                          </div>
                          {item.text.split("\n").length > 3 ||
                          item.text.length > 200 ? (
                            <Button
                              variant="link-muted"
                              size="inline"
                              className="mt-1"
                              onClick={() => handleReadMore(item.text)}
                            >
                              {t("settings.history.readMore")}
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="w-32 align-top text-right">
                        <div
                          className="flex h-8 w-(--action-bar-width) justify-end gap-2"
                          style={
                            {
                              "--action-bar-width": `${getActionBarWidth(item)}px`,
                            } as CSSProperties
                          }
                        >
                          {showActions ? (
                            <>
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      aria-label={t(
                                        "settings.history.actions.copy",
                                      )}
                                      onClick={() => onCopy(item.text, item.id)}
                                    />
                                  }
                                >
                                  <Copy className="w-4 h-4" />
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p>{t("settings.history.actions.copy")}</p>
                                </TooltipContent>
                              </Tooltip>
                              {item.audioFile ? (
                                <Tooltip>
                                  <TooltipTrigger
                                    render={
                                      <Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={
                                          currentPlayingId === item.id &&
                                          isPlaying
                                            ? t(
                                                "settings.history.actions.pauseAudio",
                                              )
                                            : t(
                                                "settings.history.actions.playAudio",
                                              )
                                        }
                                        onClick={() => onPlay(item.id)}
                                      />
                                    }
                                  >
                                    {currentPlayingId === item.id &&
                                    isPlaying ? (
                                      <Pause className="w-4 h-4" />
                                    ) : (
                                      <Play className="w-4 h-4" />
                                    )}
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>
                                      {currentPlayingId === item.id && isPlaying
                                        ? t(
                                            "settings.history.actions.pauseAudio",
                                          )
                                        : t(
                                            "settings.history.actions.playAudio",
                                          )}
                                    </p>
                                  </TooltipContent>
                                </Tooltip>
                              ) : null}
                              {item.audioFile ? (
                                <Tooltip>
                                  <TooltipTrigger
                                    render={
                                      <Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={t(
                                          "settings.history.actions.downloadAudio",
                                        )}
                                        onClick={() => onDownload(item.id)}
                                      />
                                    }
                                  >
                                    <Download className="w-4 h-4" />
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>
                                      {t(
                                        "settings.history.actions.downloadAudio",
                                      )}
                                    </p>
                                  </TooltipContent>
                                </Tooltip>
                              ) : null}
                              {item.audioFile ? (
                                <Tooltip>
                                  <TooltipTrigger
                                    render={<span className="inline-flex" />}
                                  >
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      aria-label={t(
                                        "settings.history.actions.retry",
                                      )}
                                      disabled={
                                        retryDisabledByRecording ||
                                        retryInProgress
                                      }
                                      onClick={() => onRetry(item.id)}
                                    >
                                      {retryingId === item.id ? (
                                        <Loader2 className="w-4 h-4 animate-spin" />
                                      ) : (
                                        <RotateCcw className="w-4 h-4" />
                                      )}
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>{t(retryTooltipKey)}</p>
                                  </TooltipContent>
                                </Tooltip>
                              ) : null}
                              {item.audioFile &&
                              item.speechModel === "amical-cloud" ? (
                                <Tooltip>
                                  <TooltipTrigger
                                    render={<span className="inline-flex" />}
                                  >
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      aria-label={
                                        isTelemetryEnabled
                                          ? t("settings.history.actions.report")
                                          : t(
                                              "settings.history.actions.reportDisabledTelemetry",
                                            )
                                      }
                                      disabled={!isTelemetryEnabled}
                                      onClick={() => {
                                        if (!isTelemetryEnabled) {
                                          return;
                                        }
                                        setReportTranscriptionId(item.id);
                                        setReportText("");
                                        setReportDialogOpen(true);
                                      }}
                                    >
                                      <Flag className="w-4 h-4" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>
                                      {isTelemetryEnabled
                                        ? t("settings.history.actions.report")
                                        : t(
                                            "settings.history.actions.reportDisabledTelemetry",
                                          )}
                                    </p>
                                  </TooltipContent>
                                </Tooltip>
                              ) : null}
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      aria-label={t(
                                        "settings.history.actions.delete",
                                      )}
                                      onClick={() => onDelete(item.id)}
                                    />
                                  }
                                >
                                  <Trash2 className="w-4 h-4 text-destructive" />
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p>{t("settings.history.actions.delete")}</p>
                                </TooltipContent>
                              </Tooltip>
                            </>
                          ) : null}
                        </div>
                      </TableCell>
                    </>
                  )}
                </InteractiveHistoryRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("settings.history.dialog.title")}</DialogTitle>
          </DialogHeader>
          <div className="whitespace-pre-line text-sm leading-relaxed">
            {selectedText}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={reportDialogOpen} onOpenChange={setReportDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("settings.history.report.title")}</DialogTitle>
            <DialogDescription>
              {t("settings.history.report.description")}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={reportText}
            onChange={(e) => setReportText(e.target.value)}
            placeholder={t("settings.history.report.placeholder")}
            maxLength={2000}
            rows={4}
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setReportDialogOpen(false)}
            >
              {t("settings.history.report.cancel")}
            </Button>
            <Button
              disabled={!reportText.trim()}
              onClick={() => {
                if (reportTranscriptionId && reportText.trim()) {
                  onReport(reportTranscriptionId, reportText.trim());
                  setReportDialogOpen(false);
                }
              }}
            >
              {t("settings.history.report.submit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default function HistorySettingsPage() {
  const { t, i18n } = useTranslation();
  const [searchTerm, setSearchTerm] = useState("");
  const [deleteAllDialogOpen, setDeleteAllDialogOpen] = useState(false);
  const [recordingState, setRecordingState] = useState<RecordingState | null>(
    null,
  );
  const audioPlayer = useAudioPlayer();
  // Only a new day changes the groups.
  const today = new Date(useNow()).setHours(0, 0, 0, 0);
  const telemetrySettingsQuery = api.settings.getTelemetrySettings.useQuery();
  const isTelemetryEnabled = telemetrySettingsQuery.data?.enabled === true;
  const retryDisabledByRecording = recordingState !== "idle";

  api.recording.stateUpdates.useSubscription(undefined, {
    onData: (update) => {
      setRecordingState(update.state);
    },
    onError: (error) => {
      setRecordingState(null);
      console.error("Error subscribing to recording state updates", error);
    },
  });

  const totalWords = useDictationStats();
  const shortcutsQuery = api.settings.getShortcuts.useQuery();
  const pasteLastKeys = shortcutsQuery.data?.pasteLastTranscript[0] ?? [];

  // tRPC React Query hooks
  const transcriptionsQuery = api.transcriptions.getTranscriptions.useQuery(
    {
      limit: 200,
      offset: 0,
      sortBy: "timestamp",
      sortOrder: "desc",
      search: searchTerm || undefined,
    },
    {
      refetchInterval: 5000, // Poll every 5 seconds for updates
    },
  );

  const utils = api.useUtils();

  const deleteTranscriptionMutation =
    api.transcriptions.deleteTranscription.useMutation({
      onSuccess: () => {
        // Invalidate and refetch transcriptions data
        utils.transcriptions.getTranscriptions.invalidate();
        utils.transcriptions.getLifetimeStats.invalidate();
        toast.success(t("settings.history.toast.deleted"));
      },
      onError: (error) => {
        console.error("Error deleting transcription:", error);
        toast.error(t("settings.history.toast.deleteFailed"));
      },
    });

  const deleteAllTranscriptionsMutation =
    api.transcriptions.deleteAllTranscriptions.useMutation({
      onSuccess: () => {
        utils.transcriptions.getTranscriptions.invalidate();
        utils.transcriptions.getLifetimeStats.invalidate();
        toast.success(t("settings.history.toast.allDeleted"));
      },
      onError: (error) => {
        console.error("Error deleting all transcriptions:", error);
        toast.error(t("settings.history.toast.allDeleteFailed"));
      },
    });

  const [retryingId, setRetryingId] = useState<number | null>(null);

  const retryTranscriptionMutation =
    api.transcriptions.retryTranscription.useMutation({
      onSuccess: () => {
        utils.transcriptions.getTranscriptions.invalidate();
        toast.success(t("settings.history.toast.retrySuccess"));
        setRetryingId(null);
      },
      onError: (error) => {
        console.error("Error retrying transcription:", error);
        toast.error(t("settings.history.toast.retryFailed"));
        setRetryingId(null);
      },
    });

  const downloadAudioMutation =
    api.transcriptions.downloadAudioFile.useMutation({
      onSuccess: () => {
        toast.success(t("settings.history.toast.downloaded"));
      },
      onError: (error) => {
        console.error("Error downloading audio:", error);
        toast.error(t("settings.history.toast.downloadFailed"));
      },
    });

  const reportTranscriptionMutation =
    api.transcriptions.reportTranscription.useMutation({
      onSuccess: () => {
        toast.success(t("settings.history.toast.reportSuccess"));
      },
      onError: (error) => {
        console.error("Error reporting transcription:", error);
        toast.error(t("settings.history.toast.reportFailed"));
      },
    });

  // Using mutation for fetching audio data instead of query to:
  // - Prevent caching of large binary audio files in memory
  // - Avoid automatic refetching behaviors (window focus, network reconnect)
  // - Clearly indicate this is a user-triggered action (play button click)
  // - Track loading state per transcription ID efficiently
  const getAudioFileMutation = api.transcriptions.getAudioFile.useMutation({
    onSuccess: (data, variables) => {
      if (data?.data) {
        // Decode base64 to ArrayBuffer
        const base64 = data.data;
        const binaryString = atob(base64);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }
        // Pass the MIME type from the server response
        audioPlayer.toggle(
          bytes.buffer,
          variables.transcriptionId,
          data.mimeType,
        );
      }
    },
    onError: (error) => {
      console.error("Error fetching audio file:", error);
      toast.error(t("settings.history.toast.loadAudioFailed"));
    },
  });

  const transcriptions = transcriptionsQuery.data || [];

  function handleCopy(text: string, id: number) {
    navigator.clipboard.writeText(text);
    // The newest row is what the paste-last shortcut pastes, so name it.
    const isLatest = !searchTerm && transcriptions[0]?.id === id;
    toast.success(
      isLatest && pasteLastKeys.length > 0
        ? t("settings.history.toast.copiedWithPasteTip", {
            shortcut: formatShortcut(pasteLastKeys),
          })
        : t("settings.history.toast.copied"),
    );
  }

  const handlePlayAudio = (transcriptionId: number) => {
    if (
      audioPlayer.currentPlayingId === transcriptionId &&
      audioPlayer.isPlaying
    ) {
      audioPlayer.stop();
    } else {
      getAudioFileMutation.mutate({ transcriptionId });
    }
  };

  function handleDownload(transcriptionId: number) {
    downloadAudioMutation.mutate({ transcriptionId });
  }

  function handleRetry(id: number) {
    setRetryingId(id);
    retryTranscriptionMutation.mutate({ id });
  }

  function handleReport(id: number, feedbackText: string) {
    reportTranscriptionMutation.mutate({
      transcriptionId: id,
      feedbackText,
    });
  }

  function handleDelete(id: number) {
    deleteTranscriptionMutation.mutate({ id });
  }

  const groupedHistory = groupHistoryByDate(transcriptions, today);
  const formattedLifetimeWords =
    totalWords === undefined
      ? "—"
      : new Intl.NumberFormat(i18n.language).format(totalWords);
  return (
    <div>
      {/* Header Section */}
      <div className="mb-8">
        <h1 className="text-xl font-bold">{t("settings.history.title")}</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          {t("settings.history.description")}
        </p>
      </div>

      <div className="space-y-6">
        <Card size="flush" className="max-w-xs overflow-clip">
          <div className="bg-linear-to-t from-primary/5 to-card py-4">
            <CardHeader>
              <CardDescription>
                {t("settings.history.stats.wordsDictated")}
              </CardDescription>
              <CardTitle>
                <span className="block text-2xl tabular-nums">
                  {formattedLifetimeWords}
                </span>
              </CardTitle>
            </CardHeader>
          </div>
        </Card>

        {/* Search Bar */}
        <div className="flex items-center">
          <InputGroup className="max-w-sm flex-1">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              placeholder={t("settings.history.search.placeholder")}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </InputGroup>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="outline" size="icon" className="ml-auto" />
              }
            >
              <MoreHorizontal className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto">
              <DropdownMenuItem
                variant="destructive"
                onClick={() => setDeleteAllDialogOpen(true)}
              >
                <Trash2 className="h-4 w-4" />
                {t("settings.history.deleteAll.menuItem")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <AlertDialog
          open={deleteAllDialogOpen}
          onOpenChange={setDeleteAllDialogOpen}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("settings.history.deleteAll.dialog.title")}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t("settings.history.deleteAll.dialog.description")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>
                {t("settings.history.deleteAll.dialog.cancel")}
              </AlertDialogCancel>
              <Button
                variant="destructive"
                disabled={deleteAllTranscriptionsMutation.isPending}
                onClick={() => {
                  deleteAllTranscriptionsMutation.mutate(undefined, {
                    onSettled: () => setDeleteAllDialogOpen(false),
                  });
                }}
              >
                {deleteAllTranscriptionsMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : null}
                {t("settings.history.deleteAll.dialog.confirm")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {transcriptions.length === 0 ? (
          <Card size="flush">
            <CardContent>
              <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground gap-2">
                <MicOff className="w-10 h-10 mb-2" />
                <div className="text-base font-semibold">
                  {searchTerm
                    ? t("settings.history.empty.searchTitle")
                    : t("settings.history.empty.defaultTitle")}
                </div>
                <div className="text-xs">
                  {searchTerm
                    ? t("settings.history.empty.searchDescription")
                    : t("settings.history.empty.defaultDescription")}
                </div>
              </div>
            </CardContent>
          </Card>
        ) : (
          <>
            {/* Today's Entries */}
            {groupedHistory.today.length > 0 && (
              <>
                <div className="text-sm font-medium text-muted-foreground">
                  {t("settings.history.group.today")}
                </div>
                <HistoryTableCard
                  items={groupedHistory.today}
                  onCopy={handleCopy}
                  onPlay={handlePlayAudio}
                  onDownload={handleDownload}
                  onDelete={handleDelete}
                  onRetry={handleRetry}
                  onReport={handleReport}
                  isTelemetryEnabled={isTelemetryEnabled}
                  currentPlayingId={audioPlayer.currentPlayingId}
                  isPlaying={audioPlayer.isPlaying}
                  retryingId={retryingId}
                  retryDisabledByRecording={retryDisabledByRecording}
                />
              </>
            )}

            {/* Yesterday's Entries */}
            {groupedHistory.yesterday.length > 0 && (
              <>
                <div className="text-sm font-medium text-muted-foreground">
                  {t("settings.history.group.yesterday")}
                </div>
                <HistoryTableCard
                  items={groupedHistory.yesterday}
                  onCopy={handleCopy}
                  onPlay={handlePlayAudio}
                  onDownload={handleDownload}
                  onDelete={handleDelete}
                  onRetry={handleRetry}
                  onReport={handleReport}
                  isTelemetryEnabled={isTelemetryEnabled}
                  currentPlayingId={audioPlayer.currentPlayingId}
                  isPlaying={audioPlayer.isPlaying}
                  retryingId={retryingId}
                  retryDisabledByRecording={retryDisabledByRecording}
                />
              </>
            )}

            {/* Earlier Entries */}
            {groupedHistory.earlier.length > 0 && (
              <>
                <div className="text-sm font-medium text-muted-foreground">
                  {t("settings.history.group.earlier")}
                </div>
                <HistoryTableCard
                  items={groupedHistory.earlier}
                  onCopy={handleCopy}
                  onPlay={handlePlayAudio}
                  onDownload={handleDownload}
                  onDelete={handleDelete}
                  onRetry={handleRetry}
                  onReport={handleReport}
                  isTelemetryEnabled={isTelemetryEnabled}
                  currentPlayingId={audioPlayer.currentPlayingId}
                  isPlaying={audioPlayer.isPlaying}
                  retryingId={retryingId}
                  retryDisabledByRecording={retryDisabledByRecording}
                />
              </>
            )}

            {/* Show message when no entries in any group after filtering */}
            {groupedHistory.today.length === 0 &&
              groupedHistory.yesterday.length === 0 &&
              groupedHistory.earlier.length === 0 && (
                <Card size="flush">
                  <CardContent>
                    <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground gap-2">
                      <MicOff className="w-10 h-10 mb-2" />
                      <div className="text-lg font-semibold">
                        {t("settings.history.empty.searchTitle")}
                      </div>
                      <div className="text-sm">
                        {t("settings.history.empty.searchDescription")}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}
          </>
        )}
      </div>
    </div>
  );
}
