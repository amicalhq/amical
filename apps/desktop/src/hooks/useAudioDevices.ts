import { useState, useEffect, useCallback } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
  type AudioDevice,
  DEFAULT_DEVICE_ID,
  parseAudioInputs,
} from "@/utils/audio-devices";

async function readAudioDevices(t: TFunction) {
  if (!navigator.mediaDevices) {
    console.warn("Media devices API not available");
    return null;
  }

  try {
    // Request permissions if needed by getting a stream
    // This ensures device labels are available
    const stream = await navigator.mediaDevices
      .getUserMedia({ audio: true })
      .catch(() => null);

    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
    }

    // Enumerate devices
    const allDevices = await navigator.mediaDevices.enumerateDevices();
    const { defaultDeviceName: foundDefaultName, inputs } =
      parseAudioInputs(allDevices);
    const audioInputs = inputs.map((device) => ({
      deviceId: device.deviceId,
      label: device.label || `Microphone ${device.deviceId.slice(0, 8)}`,
    }));

    // Add system default as first option
    const devicesWithDefault: AudioDevice[] = [
      {
        deviceId: DEFAULT_DEVICE_ID,
        label: foundDefaultName
          ? t("settings.dictation.microphone.systemDefaultWithName", {
              deviceName: foundDefaultName,
            })
          : t("settings.dictation.microphone.systemDefault"),
        isDefault: true,
      },
      ...audioInputs,
    ];

    return {
      devices: devicesWithDefault,
      defaultDeviceName: foundDefaultName,
    };
  } catch (error) {
    console.error("Failed to fetch audio devices:", error);
    return null;
  }
}

/**
 * Enumerate the available audio input devices.
 *
 * @param enabled When false, the hook does no device I/O at all — no
 *   getUserMedia/enumerateDevices and no `devicechange` listener — and `devices`
 *   stays empty. Use this to avoid the permission/enumeration cost when a caller
 *   only conditionally needs the device list (e.g. the legacy-mic heal, which
 *   only needs devices when there's a pending value to resolve). Defaults to
 *   true, so callers that always want devices can omit it.
 */
export function useAudioDevices(enabled = true) {
  const { t } = useTranslation();
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [defaultDeviceName, setDefaultDeviceName] = useState<string>("");

  const fetchDevices = useCallback(
    () =>
      readAudioDevices(t).then((result) => {
        if (!result) return;
        setDevices(result.devices);
        setDefaultDeviceName(result.defaultDeviceName);
      }),
    [t],
  );

  useEffect(() => {
    if (!enabled) return;

    fetchDevices();

    // Set up device change listener
    const handleDeviceChange = () => {
      console.log("Audio devices changed");
      fetchDevices();
    };

    navigator.mediaDevices.addEventListener("devicechange", handleDeviceChange);

    return () => {
      navigator.mediaDevices.removeEventListener(
        "devicechange",
        handleDeviceChange,
      );
    };
  }, [fetchDevices, enabled]);

  return { devices, defaultDeviceName, refetch: fetchDevices };
}
