using System.Text.Json.Nodes;
using NAudio.CoreAudioApi;
using NAudio.CoreAudioApi.Interfaces;

namespace AudioCapture;

/// <summary>
/// Keeps a microphone recording: the default one, or one that the app selected.
/// It changes the device in place when the default changes, when the device is
/// gone, and when it gives no audio.
/// </summary>
internal sealed class MicBindingController(
    string? selectedDeviceId,
    Func<float[], long, int> onSamples,
    Action onRealAudioStopped
) : IMMNotificationClient
{
    private static readonly TimeSpan ActivationTimeout = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan StreamingTimeout = TimeSpan.FromSeconds(1);
    private static readonly int[] RetryDelaysSeconds = [1, 2, 5, 10];
    private const int DeviceNotFound = unchecked((int)0x80070490); // E_NOTFOUND

    private readonly SerialQueue queue = new("microphone");
    private readonly MMDeviceEnumerator devices = new();

    /// <summary>Null = the default microphone.</summary>
    private string? selectedDeviceId = selectedDeviceId;
    private int revision;
    private MicrophoneCapture? capture;
    // Of the current capture; what an older one still gives does not count.
    private long generation;
    private bool deliveringRealAudio;
    private long bindStartedAt;
    private long lastSamplesAt;
    private string pendingReason = "command";
    private int retryAttempt;
    private bool isUnbound;
    private bool recoverOnActivation;
    private bool unavailableEventActive;
    private bool stopped;

    public void Start()
    {
        devices.RegisterEndpointNotificationCallback(this);
        queue.Async(() =>
        {
            if (FindActiveDevice(selectedDeviceId) is { } device) Bind(device, "command");
            else BindDefault(selectedDeviceId == null ? "command" : "autonomous-fallback");
        });
    }

    public void Stop() =>
        queue.Sync(() =>
        {
            stopped = true;
            capture?.Stop();
        });

    public void SetMicrophone(string deviceId, int commandRevision) =>
        OnCommand(commandRevision, () =>
        {
            selectedDeviceId = deviceId;
            if (capture?.DeviceId == deviceId)
            {
                KeepBinding();
            }
            else if (FindActiveDevice(deviceId) is { } device)
            {
                Bind(device, "command");
            }
            else
            {
                EmitBindFailed(deviceId, "device-not-found", null, DeviceNotFound);
                BindDefault("autonomous-fallback");
            }
        });

    public void FollowDefault(int commandRevision) =>
        OnCommand(commandRevision, () =>
        {
            selectedDeviceId = null;
            if (capture != null && capture.DeviceId == FindDefaultDevice()?.ID)
            {
                KeepBinding();
            }
            else
            {
                BindDefault("command");
            }
        });

    public void OnDefaultDeviceChanged(DataFlow flow, Role role, string defaultDeviceId)
    {
        if (flow == DataFlow.Capture && role == Role.Multimedia)
        {
            queue.Async(HandleDefaultInputChange);
        }
    }

    public void OnDeviceStateChanged(string deviceId, DeviceState newState) =>
        queue.Async(HandleDeviceListChange);

    public void OnDeviceAdded(string pwstrDeviceId) => queue.Async(HandleDeviceListChange);

    public void OnDeviceRemoved(string deviceId) => queue.Async(HandleDeviceListChange);

    public void OnPropertyValueChanged(string pwstrDeviceId, PropertyKey key) { }

    private void OnCommand(int commandRevision, Action action) =>
        queue.Async(() =>
        {
            if (stopped || commandRevision < revision) return;
            revision = commandRevision;
            retryAttempt = 0;
            action();
        });

    private void KeepBinding()
    {
        if (deliveringRealAudio) EmitBound("command", 0, 0);
        else pendingReason = "command";
    }

    private void BindDefault(string reason, string? excludedDeviceId = null)
    {
        selectedDeviceId = null;
        if (FindDefaultDevice() is not { } device || device.ID == excludedDeviceId)
        {
            DisposeCurrentCapture();
            EnterUnbound();
        }
        else if (device.ID == capture?.DeviceId && deliveringRealAudio)
        {
            EmitBound(reason, 0, 0);
        }
        else
        {
            Bind(device, reason);
        }
    }

    private void Bind(MMDevice device, string reason)
    {
        DisposeCurrentCapture();
        recoverOnActivation |= isUnbound;
        isUnbound = false;
        bindStartedAt = HostTime.Now();
        pendingReason = reason;
        var bound = generation;
        try
        {
            capture = new MicrophoneCapture(
                device,
                (samples, time) => queue.Async(() => HandleSamples(bound, samples, time)),
                exception =>
                    queue.Async(() =>
                    {
                        if (!IsCurrent(bound)) return;
                        HandleFailure(
                            device.ID,
                            "wasapi",
                            "AudioCaptureClient.GetBuffer(microphone)",
                            exception.HResult
                        );
                    })
            );
        }
        catch (Exception exception)
        {
            HandleFailure(
                device.ID,
                "wasapi",
                "AudioClient.Start(microphone)",
                exception.HResult
            );
            return;
        }
        ScheduleActivationWatchdog(bound, device.ID);
    }

    private void ScheduleActivationWatchdog(long bound, string deviceId) =>
        queue.AsyncAfter(ActivationTimeout, () =>
        {
            if (IsCurrent(bound) && !deliveringRealAudio)
            {
                HandleFailure(deviceId, "callback-timeout");
            }
        });

    private void HandleSamples(long bound, float[] samples, long time)
    {
        if (!IsCurrent(bound)) return;
        var first = !deliveringRealAudio;
        lastSamplesAt = HostTime.Now();
        deliveringRealAudio = true;
        var trimmedSamples = onSamples(samples, time);
        if (!first) return;

        retryAttempt = 0;
        if (recoverOnActivation)
        {
            Logger.MicEvent(
                new()
                {
                    ["kind"] = "recovered",
                    ["uid"] = capture!.DeviceId,
                    ["rev"] = revision,
                }
            );
            recoverOnActivation = false;
        }
        unavailableEventActive = false;
        EmitBound(pendingReason, lastSamplesAt - bindStartedAt, trimmedSamples);
        ScheduleStreamingWatchdog(bound);
    }

    private void ScheduleStreamingWatchdog(long bound) =>
        queue.AsyncAfter(StreamingTimeout, () =>
        {
            if (!IsCurrent(bound)) return;
            if (HostTime.Now() - lastSamplesAt >= StreamingTimeout.Ticks) HandleDeviceLoss();
            else ScheduleStreamingWatchdog(bound);
        });

    private void HandleFailure(
        string deviceId,
        string reason,
        string? operation = null,
        int? status = null
    )
    {
        EmitBindFailed(deviceId, reason, operation, status);
        if (selectedDeviceId != null)
        {
            BindDefault("autonomous-fallback", excludedDeviceId: deviceId);
            return;
        }
        DisposeCurrentCapture();
        EnterUnbound();
    }

    private void HandleDeviceLoss()
    {
        var deviceId = capture!.DeviceId;
        Logger.MicEvent(new() { ["kind"] = "lost", ["uid"] = deviceId, ["rev"] = revision });
        BindDefault("autonomous-fallback", excludedDeviceId: deviceId);
    }

    private void HandleDefaultInputChange()
    {
        if (stopped || selectedDeviceId != null) return;
        if (FindDefaultDevice()?.ID != capture?.DeviceId) BindDefault("default-change");
    }

    private void HandleDeviceListChange()
    {
        if (stopped) return;
        if (capture != null && FindActiveDevice(capture.DeviceId) == null)
        {
            HandleDeviceLoss();
        }
        else if (isUnbound && HasMicrophone())
        {
            retryAttempt = 0;
            BindDefault("autonomous-fallback");
        }
    }

    private void DisposeCurrentCapture()
    {
        generation++;
        capture?.Stop();
        capture = null;
        if (deliveringRealAudio) onRealAudioStopped();
        deliveringRealAudio = false;
    }

    private void EnterUnbound()
    {
        isUnbound = true;
        if (!unavailableEventActive)
        {
            unavailableEventActive = true;
            Logger.MicEvent(new() { ["kind"] = "unavailable", ["rev"] = revision });
        }
        // Without a microphone, the next change of the devices starts it again.
        if (!HasMicrophone()) return;
        var delay = RetryDelaysSeconds[Math.Min(retryAttempt, RetryDelaysSeconds.Length - 1)];
        retryAttempt++;
        var unbound = generation;
        queue.AsyncAfter(TimeSpan.FromSeconds(delay), () =>
        {
            if (IsCurrent(unbound) && isUnbound) BindDefault("autonomous-fallback");
        });
    }

    private bool IsCurrent(long bound) => !stopped && bound == generation;

    private bool HasMicrophone() =>
        devices.EnumerateAudioEndPoints(DataFlow.Capture, DeviceState.Active).Count > 0;

    private MMDevice? FindDefaultDevice()
    {
        try
        {
            return devices.GetDefaultAudioEndpoint(DataFlow.Capture, Role.Multimedia);
        }
        catch (Exception exception) when (exception.HResult == DeviceNotFound)
        {
            return null;
        }
    }

    private MMDevice? FindActiveDevice(string? deviceId) =>
        devices
            .EnumerateAudioEndPoints(DataFlow.Capture, DeviceState.Active)
            .FirstOrDefault(device => device.ID == deviceId);

    private void EmitBound(string reason, long blackout, int trimmedSamples) =>
        Logger.MicEvent(
            new()
            {
                ["kind"] = "bound",
                ["uid"] = capture!.DeviceId,
                ["name"] = capture.DeviceName,
                ["mode"] = selectedDeviceId == null ? "follow-default" : "fixed",
                ["rev"] = revision,
                ["reason"] = reason,
                ["blackout_ms"] = blackout / TimeSpan.TicksPerMillisecond,
                ["trimmed_ms"] = trimmedSamples * 1000 / Aec3Processor.SampleRate,
            }
        );

    private void EmitBindFailed(
        string deviceId,
        string reason,
        string? operation,
        int? status
    )
    {
        JsonObject fields = new()
        {
            ["kind"] = "bind-failed",
            ["uid"] = deviceId,
            ["rev"] = revision,
            ["reason"] = reason,
        };
        if (status != null) fields["os_status"] = status;
        if (operation != null) fields["operation"] = operation;
        Logger.MicEvent(fields);
    }
}
