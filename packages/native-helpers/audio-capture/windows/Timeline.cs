using System.Diagnostics;
using System.Runtime.InteropServices;

namespace AudioCapture;

/// <summary>
/// The time of the computer, in units of 100 ns. It stops while the computer
/// sleeps: that time is not on the timeline of the app.
/// </summary>
internal static class HostTime
{
    public const long PerSecond = TimeSpan.TicksPerSecond;

    public static long Now()
    {
        QueryUnbiasedInterruptTimePrecise(out var time);
        return time;
    }

    /// <summary>From the performance counter, which does not stop in sleep.</summary>
    public static long FromPerformanceCounter(long time) =>
        Now() - (Stopwatch.GetElapsedTime(0).Ticks - time);

    [DllImport("api-ms-win-core-realtime-l1-1-1.dll")]
    private static extern void QueryUnbiasedInterruptTimePrecise(out long time);
}

/// <summary>Gives the 48 kHz sample index of a time. Index 0 is now.</summary>
internal sealed class SharedAudioSampleClock
{
    private readonly long anchor = HostTime.Now();

    public long SampleIndex(long hostTime) =>
        (hostTime - anchor) * Aec3Processor.SampleRate / HostTime.PerSecond;
}

/// <summary>
/// The audio of one source on the timeline of the session. Audio that is missing
/// is silence.
/// </summary>
internal sealed class SourceTimeline
{
    // The time of a packet varies a little, and no two devices have exactly the
    // same speed. Up to this difference the audio is joined; after it, silence is
    // added or audio is dropped. Small steps, so that the echo stays removed.
    private const int MaxDifference = Aec3Processor.SampleRate * 5 / 1000;

    private readonly List<float> samples = [];
    private long start;

    public long End => start + samples.Count;

    /// <summary>Gives how many samples were dropped.</summary>
    public int Append(long audioStart, float[] audio)
    {
        var difference = audioStart - End;
        if (difference > MaxDifference) samples.AddRange(new float[difference]);
        var dropped =
            difference < -MaxDifference ? (int)Math.Min(-difference, audio.Length) : 0;
        samples.AddRange(audio.AsSpan(dropped));
        return dropped;
    }

    public float[] Read(long from, int count)
    {
        var read = new float[count];
        var first = Math.Max(from, start);
        var last = Math.Min(from + count, End);
        if (first < last)
        {
            samples.CopyTo(
                (int)(first - start),
                read,
                (int)(first - from),
                (int)(last - first)
            );
        }
        return read;
    }

    public void RemoveBefore(long position)
    {
        if (position <= start) return;
        samples.RemoveRange(0, (int)Math.Min(position - start, samples.Count));
        start = position;
    }
}
