using System.Runtime.InteropServices;

namespace AudioCapture;

/// <summary>WebRTC AEC3, for frames of 10 ms.</summary>
internal sealed class Aec3Processor
{
    public const int SampleRate = 48_000;
    public const int FrameSize = SampleRate / 100;

    private const string Library = "webrtc_aec3";

    private readonly IntPtr handle = Create(SampleRate, 1);

    public Aec3Processor()
    {
        if (handle == IntPtr.Zero)
        {
            throw new InvalidOperationException("Echo cancellation did not start");
        }
    }

    public void IngestRender(float[] played) =>
        IngestRenderSamples(handle, played, played.Length);

    /// <summary>Gives the microphone without the sound that was played.</summary>
    public float[] ProcessCapture(float[] microphone)
    {
        var output = new float[microphone.Length];
        var written = ProcessCaptureSamples(
            handle,
            microphone,
            microphone.Length,
            output,
            output.Length
        );
        if (written != output.Length)
        {
            throw new InvalidOperationException(
                $"Echo cancellation gave {written} of {output.Length} samples"
            );
        }
        return output;
    }

    [DllImport(Library, EntryPoint = "webrtc_aec3_create")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.AssemblyDirectory)]
    private static extern IntPtr Create(int sampleRate, int channels);

    [DllImport(Library, EntryPoint = "webrtc_aec3_ingest_render_samples")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.AssemblyDirectory)]
    private static extern int IngestRenderSamples(IntPtr handle, float[] render, int count);

    [DllImport(Library, EntryPoint = "webrtc_aec3_process_capture_samples")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.AssemblyDirectory)]
    private static extern int ProcessCaptureSamples(
        IntPtr handle,
        float[] capture,
        int count,
        [Out] float[] output,
        int outputCapacity
    );
}
