import { Button } from "@/components/ui/button";
import type { NoteRecordingStatus } from "@/services/note-recording/service";
import { api } from "@/trpc/react";

/** Start, stop and watch a note recording. Shown in unpackaged builds only. */
export function NoteRecordingDevPanel() {
  const statusQuery = api.noteRecording.status.useQuery(undefined, {
    refetchInterval: ({ state }) => (state.data ? 500 : false),
  });
  const startMutation = api.noteRecording.start.useMutation();
  const stopMutation = api.noteRecording.stop.useMutation();

  const status = statusQuery.data;
  if (!status) return null;

  const error =
    startMutation.error?.message ??
    startMutation.data?.failure?.reason ??
    stopMutation.error?.message;
  return (
    <div className="mt-6 space-y-2">
      <Button
        variant="outline"
        disabled={startMutation.isPending || stopMutation.isPending}
        onClick={() =>
          status.capture ? stopMutation.mutate() : startMutation.mutate()
        }
      >
        {status.capture
          ? "Stop note recording (dev)"
          : "Start note recording (dev)"}
      </Button>
      <pre className="min-w-0 whitespace-pre-wrap text-xs">
        {[...(error ? [`error: ${error}`] : []), ...describe(status)].join(
          "\n",
        )}
      </pre>
    </div>
  );
}

function describe({ capture, recordings }: NoteRecordingStatus): string[] {
  return [
    capture
      ? `capture: ${capture.state}${capture.error ? ` (${capture.error})` : ""}`
      : "capture: off",
    ...(capture?.tracks ?? []).map(
      ({ track, level, capturedMs }) =>
        `  ${track}: level ${level.toFixed(3)}, ${(capturedMs / 1000).toFixed(1)} s`,
    ),
    ...recordings.flatMap(({ recordingId, state, stream, ...text }) => [
      "",
      `${recordingId}: ${state}`,
      ...(stream
        ? [
            `  packet ${stream.packetMs} ms, window ${stream.windowPackets} packets, end ${stream.endSaved ? "saved" : stream.endSent ? "sent" : "not sent"}`,
            `  backfill bytes: sent ${stream.backfillSent}, received ${stream.backfillReceived}`,
            ...stream.tracks.map(
              ({ track, live, windowsStored }) =>
                `  ${track}: ${live ? `live from ${live.start}, sent ${live.sent}, received ${live.received}` : "no live audio"}, windows stored ${windowsStored}`,
            ),
          ]
        : []),
      ...text.segments.map(
        ({ track, startMs, text }) =>
          `  [${(startMs / 1000).toFixed(1)} s] ${track}: ${text}`,
      ),
      ...text.partials.map(({ track, text }) => `  [...] ${track}: ${text}`),
    ]),
  ];
}
