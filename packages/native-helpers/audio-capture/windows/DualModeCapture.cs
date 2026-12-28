namespace AudioCapture;

/// <summary>
/// Records the microphone and the system audio on one timeline. Each goes on
/// without the other; the track of the other is then silent.
/// </summary>
internal sealed class DualModeCapture
{
    private readonly SerialQueue processingQueue = new("session");
    private readonly LiveAecSession session = new(new PacketWriter());
    private readonly MicBindingController microphone;
    private readonly SystemAudioCapture system;
    private SharedAudioSampleClock clock = null!;
    private bool microphoneIsLive;

    public DualModeCapture(string? microphoneId)
    {
        microphone = new(
            microphoneId,
            HandleMicrophoneSamples,
            onRealAudioStopped: () => processingQueue.Sync(() => microphoneIsLive = false)
        );
        system = new(HandleSystemSamples);
    }

    public void Start()
    {
        clock = new SharedAudioSampleClock();
        // The app maps sample index 0 to the time when it reads this line.
        Logger.Info("Capture timeline anchored");
        microphone.Start();
        system.Start(clock);
    }

    /// <summary>Writes all audio that came until now.</summary>
    public void Stop()
    {
        microphone.Stop();
        system.Stop();
        processingQueue.Sync(session.Finish);
    }

    public void SetMicrophone(string deviceId, int revision) =>
        microphone.SetMicrophone(deviceId, revision);

    public void FollowDefault(int revision) => microphone.FollowDefault(revision);

    private int HandleMicrophoneSamples(float[] samples, long time) =>
        processingQueue.Sync(() =>
        {
            microphoneIsLive = true;
            return session.IngestMicrophone(clock.SampleIndex(time), samples);
        });

    private void HandleSystemSamples(float[] samples, long start) =>
        processingQueue.Async(() =>
        {
            if (!microphoneIsLive)
            {
                session.IngestMicrophone(start, new float[samples.Length]);
            }
            session.IngestSystem(start, samples);
        });
}
