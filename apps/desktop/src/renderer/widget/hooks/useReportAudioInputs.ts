import { useCallback, useEffect, useRef } from "react";
import { api } from "@/trpc/react";
import { parseAudioInputs } from "@/utils/audio-devices";
import type { RecordingState } from "@/types/recording";

/**
 * Report the connected audio inputs to main, which cannot enumerate devices,
 * for the microphone menus. Uses enumerateDevices only (no getUserMedia, so
 * no mic indicator). Reports on mount, on device changes, when recording
 * returns to idle (labels appear after the first permission grant). Sends
 * only when the list changed; devices without a label are left out.
 */
export function useReportAudioInputs(recordingState: RecordingState) {
  const { mutate } = api.widget.reportAudioInputs.useMutation();
  const lastSentRef = useRef<string | null>(null);

  const report = useCallback(async () => {
    if (!navigator.mediaDevices) return;
    try {
      const { defaultDeviceName, inputs } = parseAudioInputs(
        await navigator.mediaDevices.enumerateDevices(),
      );
      const payload = {
        defaultDeviceName,
        devices: inputs.filter((device) => device.label),
      };
      const key = JSON.stringify(payload);
      if (key === lastSentRef.current) return;
      lastSentRef.current = key;
      mutate(payload, {
        onError: () => {
          lastSentRef.current = null;
        },
      });
    } catch (error) {
      console.error("Failed to report audio inputs", error);
    }
  }, [mutate]);

  useEffect(() => {
    if (!navigator.mediaDevices) return;
    void report();
    const handleDeviceChange = () => void report();
    navigator.mediaDevices.addEventListener("devicechange", handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener(
        "devicechange",
        handleDeviceChange,
      );
    };
  }, [report]);

  useEffect(() => {
    if (recordingState === "idle") {
      void report();
    }
  }, [recordingState, report]);
}
