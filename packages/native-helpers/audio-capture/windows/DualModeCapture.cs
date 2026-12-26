namespace AudioCapture;

/// <summary>
/// Records the microphone and the system audio on one timeline. The system audio
/// goes on when there is no microphone; its track is then silent.
/// </summary>
internal sealed class DualModeCapture
{
    private readonly SerialQueue processingQueue = new("session");
    private readonly LiveAecSession session = new(new PacketWriter());
    private readonly MicBindingController microphone;
    private readonly SystemAudioCapture system;
    private SharedAudioSampleClock? clock;
    private bool microphoneIsLive;

    /// <summary>onFailed is called when the system audio stops on its own.</summary>
    public DualModeCapture(string? microphoneId, Action<Exception> onFailed)
    {
        microphone = new(
            microphoneId,
            HandleMicrophoneSamples,
            onRealAudioStopped: () => processingQueue.Sync(() => microphoneIsLive = false)
        );
        system = new(HandleSystemSamples, onFailed);
    }

    public void Start()
    {
        // First what can fail. The app starts the recording with the next line,
        // and then repairs a failure with a new helper.
        system.Start();
        processingQueue.Sync(() =>
        {
            clock = new SharedAudioSampleClock();
            // The app maps sample index 0 to the time when it reads this line.
            Logger.Info("Capture timeline anchored");
        });
        microphone.Start();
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
            return session.IngestMicrophone(clock!.SampleIndex(time), samples);
        });

    private void HandleSystemSamples(float[] samples, long time) =>
        processingQueue.Async(() =>
        {
            if (clock == null) return;
            var start = clock.SampleIndex(time);
            if (!microphoneIsLive)
            {
                session.IngestMicrophone(start, new float[samples.Length]);
            }
            session.IngestSystem(start, samples);
        });
}
