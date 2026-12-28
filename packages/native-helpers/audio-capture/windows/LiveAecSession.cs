namespace AudioCapture;

/// <summary>
/// Writes the system audio at once, and the microphone when the system audio of
/// the same time is there, so that its echo can be removed.
/// </summary>
internal sealed class LiveAecSession(PacketWriter writer)
{
    private const int FrameSize = Aec3Processor.FrameSize;
    private const int MicrophoneHoldbackMs = 300;
    private const int MicrophoneHoldbackSamples = Aec3Processor.SampleRate * MicrophoneHoldbackMs / 1000;
    private const long RenderWaitTimeout = HostTime.PerSecond * MicrophoneHoldbackMs / 1000;
    // The times of some devices put the echo a little before its sound, and then
    // almost nothing of it is removed. So the echo cancellation gets the sound early.
    private const int RenderLeadSamples = Aec3Processor.SampleRate * 40 / 1000;

    private readonly Aec3Processor aecProcessor = new();
    private readonly SourceTimeline microphone = new();
    private readonly SourceTimeline render = new();
    // The microphone audio that waits: where it ends, and until when it waits.
    private readonly Queue<(long End, long Deadline)> microphoneFrameWaitRuns = new();
    private long timedOutEnd;
    private long nextMicrophoneFrame;
    private long nextSystemFrame;

    /// <summary>Gives how many samples came too late.</summary>
    public int IngestMicrophone(long start, float[] samples)
    {
        var dropped = microphone.Append(start, samples);
        microphoneFrameWaitRuns.Enqueue((microphone.End, HostTime.Now() + RenderWaitTimeout));
        DrainMicrophoneFrames(MicrophoneDrainBoundary());
        return dropped;
    }

    public void IngestSystem(long start, float[] samples)
    {
        render.Append(start, samples);
        DrainSystemPackets(render.End);
        DrainMicrophoneFrames(MicrophoneDrainBoundary());
    }

    /// <summary>Writes the audio that still waits; the last frame is padded.</summary>
    public void Finish()
    {
        var end = Math.Max(microphone.End, render.End) + FrameSize - 1;
        DrainSystemPackets(end);
        DrainMicrophoneFrames(end);
    }

    private long MicrophoneDrainBoundary()
    {
        var now = HostTime.Now();
        while (microphoneFrameWaitRuns.TryPeek(out var wait) && wait.Deadline <= now)
        {
            timedOutEnd = wait.End;
            microphoneFrameWaitRuns.Dequeue();
        }
        return Math.Max(
            Math.Min(microphone.End, render.End - MicrophoneHoldbackSamples),
            timedOutEnd
        );
    }

    private void DrainSystemPackets(long end)
    {
        while (nextSystemFrame + FrameSize <= end)
        {
            var frame = render.Read(nextSystemFrame, FrameSize);
            writer.Write(CaptureSource.System, frame, nextSystemFrame);
            nextSystemFrame += FrameSize;
        }
    }

    private void DrainMicrophoneFrames(long end)
    {
        while (nextMicrophoneFrame + FrameSize <= end)
        {
            var start = nextMicrophoneFrame;
            nextMicrophoneFrame += FrameSize;
            var frame = microphone.Read(start, FrameSize);
            aecProcessor.IngestRender(render.Read(start + RenderLeadSamples, FrameSize));
            writer.Write(CaptureSource.MicRaw, frame, start);
            writer.Write(CaptureSource.MicProcessed, aecProcessor.ProcessCapture(frame), start);
        }
        microphone.RemoveBefore(nextMicrophoneFrame);
        // The system audio can come after the microphone; it is written when it comes.
        render.RemoveBefore(Math.Min(nextMicrophoneFrame, nextSystemFrame));
    }
}
