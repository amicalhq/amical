using System.Runtime.InteropServices;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace AudioCapture;

/// <summary>
/// Reads a microphone, or what an output device plays, as 48 kHz mono; Windows
/// converts the rate.
/// </summary>
internal sealed class AudioClientReader
{
    // Windows keeps this much audio while the thread does not run.
    private const long BufferDuration = HostTime.PerSecond;
    private const int PollMs = 10;
    // Some outputs give the time when the sound will be heard, not that of now.
    private const long OutputLead = HostTime.PerSecond / 5;

    private readonly bool isOutput;
    private readonly int channels;
    private readonly Action<float[], long> onSamples;
    private readonly ManualResetEvent stopping = new(false);
    private readonly Thread thread;
    private long? nextTime;

    /// <summary>
    /// Starts to read. onSamples gets the audio and the time of its first sample.
    /// onFailed is called when the reading ends on its own.
    /// </summary>
    public AudioClientReader(
        MMDevice device,
        Action<float[], long> onSamples,
        Action<Exception> onFailed
    )
    {
        this.onSamples = onSamples;
        isOutput = device.DataFlow == DataFlow.Render;
        var client = device.AudioClient;
        try
        {
            // Not mono for a stereo device: Windows then gives only the left channel.
            channels = Math.Min(client.MixFormat.Channels, 2);
            client.Initialize(
                AudioClientShareMode.Shared,
                (isOutput ? AudioClientStreamFlags.Loopback : AudioClientStreamFlags.None)
                    | AudioClientStreamFlags.AutoConvertPcm
                    | AudioClientStreamFlags.SrcDefaultQuality,
                BufferDuration,
                0,
                WaveFormat.CreateIeeeFloatWaveFormat(Aec3Processor.SampleRate, channels),
                Guid.Empty
            );
            client.Start();
        }
        catch
        {
            client.Dispose();
            throw;
        }
        thread = new Thread(() =>
        {
            try
            {
                // Here, because Windows wants it released on the thread that got it.
                var packets = client.AudioCaptureClient;
                while (!stopping.WaitOne(PollMs)) ReadPackets(packets);
                ReadPackets(packets);
            }
            catch (Exception exception)
            {
                if (!stopping.WaitOne(0)) onFailed(exception);
            }
            finally
            {
                client.Dispose();
            }
        })
        {
            IsBackground = true,
            // The sound of an output is mixed soon, also when the PC is busy.
            Priority = ThreadPriority.Highest,
        };
        thread.Start();
    }

    public bool IsReading => thread.IsAlive;

    /// <summary>Does not wait: the last audio can still come.</summary>
    public void Stop() => stopping.Set();

    public void WaitForEnd() => thread.Join();

    private void ReadPackets(AudioCaptureClient packets)
    {
        while (packets.GetNextPacketSize() > 0)
        {
            var data = packets.GetBuffer(
                out var frames,
                out var flags,
                out _,
                out var counterTime
            );
            var samples = flags.HasFlag(AudioClientBufferFlags.Silent)
                ? new float[frames]
                : ToMono(data, frames);
            packets.ReleaseBuffer(frames);
            var time = StartTime(flags, counterTime, frames);
            nextTime = time + Duration(frames);
            onSamples(samples, time);
        }
    }

    /// <summary>
    /// The time that the device gives. Some drivers give none, or one that cannot
    /// be right; then the audio follows the packet before it, if that can still be
    /// used.
    /// </summary>
    private long StartTime(AudioClientBufferFlags flags, long counterTime, int frames)
    {
        var now = HostTime.Now();
        var time = HostTime.FromPerformanceCounter(counterTime);
        var isUsable =
            !flags.HasFlag(AudioClientBufferFlags.TimestampError)
            && time <= now + (isOutput ? OutputLead : 0)
            && time >= now - BufferDuration;
        if (isUsable) return time;
        var oldest = now - (isOutput ? SystemAudioCapture.MixDelay : BufferDuration);
        return nextTime >= oldest && nextTime <= now + OutputLead
            ? nextTime.Value
            : now - Duration(frames);
    }

    private static long Duration(int frames) =>
        frames * HostTime.PerSecond / Aec3Processor.SampleRate;

    private float[] ToMono(IntPtr data, int frames)
    {
        var samples = new float[frames * channels];
        Marshal.Copy(data, samples, 0, samples.Length);
        if (channels == 1) return samples;
        var mono = new float[frames];
        for (var i = 0; i < frames; i++)
        {
            mono[i] = (samples[2 * i] + samples[2 * i + 1]) / 2;
        }
        return mono;
    }
}
