using System.Runtime.InteropServices;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace AudioCapture;

/// <summary>Reads an audio client as 48 kHz mono; Windows converts the rate.</summary>
internal sealed class AudioClientReader
{
    // Windows keeps this much of a microphone while the thread does not run. Of the
    // sound of the apps it keeps only 30 ms, whatever is asked.
    private const long BufferDuration = HostTime.PerSecond;
    private const int PollMs = 10;

    private readonly int channels;
    private readonly Action<float[], long> onSamples;
    private readonly ManualResetEvent stopping = new(false);
    private readonly Thread thread;
    private long? nextTime;

    /// <summary>
    /// Starts the client. onSamples gets the audio and the time of its first
    /// sample. onFailed is called when the reading ends on its own.
    /// </summary>
    public AudioClientReader(
        AudioClient client,
        AudioClientStreamFlags flags,
        int channels,
        Action<float[], long> onSamples,
        Action<Exception> onFailed
    )
    {
        this.channels = channels;
        this.onSamples = onSamples;
        client.Initialize(
            AudioClientShareMode.Shared,
            flags
                | AudioClientStreamFlags.AutoConvertPcm
                | AudioClientStreamFlags.SrcDefaultQuality,
            BufferDuration,
            0,
            WaveFormat.CreateIeeeFloatWaveFormat(Aec3Processor.SampleRate, channels),
            Guid.Empty
        );
        client.Start();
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
            // For the 30 ms above, also when the PC is busy.
            Priority = ThreadPriority.Highest,
        };
        thread.Start();
    }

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
    /// be right; then the audio follows the packet before it.
    /// </summary>
    private long StartTime(AudioClientBufferFlags flags, long counterTime, int frames)
    {
        var now = HostTime.Now();
        var time = HostTime.FromPerformanceCounter(counterTime);
        var isUsable =
            !flags.HasFlag(AudioClientBufferFlags.TimestampError)
            && time <= now
            && time >= now - BufferDuration;
        return isUsable ? time : nextTime ?? now - Duration(frames);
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
