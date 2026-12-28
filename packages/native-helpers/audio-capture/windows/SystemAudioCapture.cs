using NAudio.CoreAudioApi;

namespace AudioCapture;

/// <summary>
/// Records the sound of all apps: what each output device plays, added up. It
/// gives silence while nothing plays, and goes on when an output is gone.
/// </summary>
/// <remarks>
/// Not with a loopback of the processes: there, Windows leaves out the sound that
/// an app marks as communications, for example the voices of a call.
/// </remarks>
internal sealed class SystemAudioCapture(Action<float[], long> onSamples)
{
    // An output gives its sound a little late. What comes later than this is lost.
    public const long MixDelay = HostTime.PerSecond / 10;
    private const int MixMs = 10;
    // How soon it finds an output that is new, or that works again.
    private const int ScanMs = 1000;

    private readonly ManualResetEvent stopping = new(false);
    // By device id. Its lock is also for the audio of the outputs and mixedEnd.
    private readonly Dictionary<string, Output> outputs = [];
    private SharedAudioSampleClock clock = null!;
    private Thread mixer = null!;
    private long mixedEnd;

    /// <summary>
    /// Does not wait for the outputs: to open one can take almost a second.
    /// onSamples gets the audio and the sample index of its start.
    /// </summary>
    public void Start(SharedAudioSampleClock clock)
    {
        this.clock = clock;
        mixer = StartThread("system audio", () =>
        {
            while (!stopping.WaitOne(MixMs)) Mix(HostTime.Now() - MixDelay);
        });
        StartThread("outputs", ScanOutputs);
    }

    /// <summary>Waits until the last audio was given.</summary>
    public void Stop()
    {
        stopping.Set();
        mixer.Join();
        List<Output> last;
        lock (outputs) last = [.. outputs.Values];
        foreach (var output in last) output.Reader.Stop();
        foreach (var output in last) output.Reader.WaitForEnd();
        Mix(HostTime.Now());
    }

    private void Mix(long until)
    {
        float[] mix;
        var start = mixedEnd;
        lock (outputs)
        {
            var end = clock.SampleIndex(until);
            if (end <= start) return;
            mix = new float[end - start];
            foreach (var output in outputs.Values)
            {
                var samples = output.Audio.Read(start, mix.Length);
                for (var i = 0; i < mix.Length; i++) mix[i] += samples[i];
                output.Audio.RemoveBefore(end);
            }
            mixedEnd = end;
        }
        onSamples(mix, start);
    }

    private void ScanOutputs()
    {
        var devices = new MMDeviceEnumerator();
        // Why an output is not recorded, until its reader has worked for one scan.
        var failed = new Dictionary<string, string>();
        var reported = "ok";
        var previous = "ok";
        do
        {
            var active = devices
                .EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active)
                .ToDictionary(device => device.ID);
            foreach (var (id, output) in outputs.ToList())
            {
                if (active.ContainsKey(id) && output.Reader.IsReading)
                {
                    failed.Remove(id);
                    continue;
                }
                failed[id] = "stopped";
                output.Reader.Stop();
                lock (outputs) outputs.Remove(id);
            }
            foreach (var id in failed.Keys.Except(active.Keys).ToList()) failed.Remove(id);
            var workingCount = outputs.Count;
            // First the outputs that a call plays on by default: each one takes a moment.
            var call = devices.FindDefault(DataFlow.Render, Role.Communications)?.ID;
            var other = devices.FindDefault(DataFlow.Render, Role.Multimedia)?.ID;
            foreach (
                var (id, device) in active.OrderByDescending(item =>
                    item.Key == call || item.Key == other
                )
            )
            {
                if (outputs.ContainsKey(id)) continue;
                try
                {
                    Open(id, device);
                }
                catch (Exception exception)
                {
                    failed[id] = exception.Message;
                }
            }

            var state =
                failed.Count == 0 ? "ok" : workingCount == 0 ? "unavailable" : "partial";
            // Only when it stays: a device that comes or goes can fail for a moment.
            if (state == previous && state != reported)
            {
                reported = state;
                Logger.SystemAudioEvent(
                    new()
                    {
                        ["state"] = state,
                        ["failed"] = string.Join(", ", failed.Select(f => $"{f.Key}: {f.Value}")),
                    }
                );
            }
            previous = state;
        } while (!stopping.WaitOne(ScanMs));
    }

    private void Open(string id, MMDevice device)
    {
        var audio = new SourceTimeline();
        lock (outputs) audio.RemoveBefore(mixedEnd);
        var reader = new AudioClientReader(
            device,
            (samples, time) =>
            {
                lock (outputs) audio.Append(clock.SampleIndex(time), samples);
            },
            exception => Logger.Error($"Output {id} stopped: {exception.Message}")
        );
        lock (outputs) outputs.Add(id, new(audio, reader));
    }

    private static Thread StartThread(string name, ThreadStart run)
    {
        var thread = new Thread(run) { IsBackground = true, Name = name };
        thread.Start();
        return thread;
    }

    private sealed record Output(SourceTimeline Audio, AudioClientReader Reader);
}
