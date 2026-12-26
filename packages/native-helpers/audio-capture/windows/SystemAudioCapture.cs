using System.Runtime.InteropServices;
using NAudio.CoreAudioApi;
using NAudio.CoreAudioApi.Interfaces;
using NAudio.Wasapi.CoreAudioApi.Interfaces;

namespace AudioCapture;

/// <summary>
/// Records the sound of all apps, on every output device, without this process.
/// It gives silence while nothing plays.
/// </summary>
internal sealed class SystemAudioCapture(
    Action<float[], long> onSamples,
    Action<Exception> onFailed
)
{
    private const string VirtualDevice = @"VAD\Process_Loopback";
    private static readonly TimeSpan ActivationTimeout = TimeSpan.FromSeconds(5);

    private AudioClientReader? reader;

    /// <summary>Fails on a Windows version before 10 2004.</summary>
    public void Start() =>
        // Not mono: Windows then gives only the left channel.
        reader = new(Activate(), AudioClientStreamFlags.Loopback, 2, onSamples, onFailed);

    /// <summary>Waits until the last audio was given.</summary>
    public void Stop()
    {
        reader?.Stop();
        reader?.WaitForEnd();
    }

    private static unsafe AudioClient Activate()
    {
        var parameters = new ActivationParameters
        {
            ActivationType = 1, // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
            TargetProcessId = Environment.ProcessId,
            LoopbackMode = 1, // PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
        };
        var variant = new PropVariant
        {
            vt = (short)VarEnum.VT_BLOB,
            blobVal = new Blob
            {
                Length = sizeof(ActivationParameters),
                Data = (IntPtr)(&parameters),
            },
        };
        var completion = new ActivationCompletion();
        ActivateAudioInterfaceAsync(
            VirtualDevice,
            typeof(IAudioClient).GUID,
            variant,
            completion,
            out var operation
        );
        if (!completion.Done.Wait(ActivationTimeout))
        {
            throw new TimeoutException("System audio capture did not start");
        }
        operation.GetActivateResult(out var result, out var client);
        Marshal.ThrowExceptionForHR(result);
        return new AudioClient((IAudioClient)client);
    }

    [DllImport("mmdevapi.dll", PreserveSig = false)]
    private static extern void ActivateAudioInterfaceAsync(
        [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
        in Guid interfaceId,
        in PropVariant activationParameters,
        IActivateAudioInterfaceCompletionHandler completionHandler,
        out IActivateAudioInterfaceAsyncOperation operation
    );

    [StructLayout(LayoutKind.Sequential)]
    private struct ActivationParameters
    {
        public int ActivationType;
        public int TargetProcessId;
        public int LoopbackMode;
    }

    // Windows calls it on another thread, so it has to be agile.
    private sealed class ActivationCompletion
        : IActivateAudioInterfaceCompletionHandler,
            IAgileObject
    {
        public ManualResetEventSlim Done { get; } = new();

        public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation operation) => Done.Set();
    }

    [ComImport]
    [Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAgileObject;
}
