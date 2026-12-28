using NAudio.CoreAudioApi;

namespace AudioCapture;

/// <summary>Records one microphone.</summary>
internal sealed class MicrophoneCapture
{
    private readonly AudioClientReader reader;

    public MicrophoneCapture(
        MMDevice device,
        Action<float[], long> onSamples,
        Action<Exception> onFailed
    )
    {
        DeviceId = device.ID;
        DeviceName = device.FriendlyName;
        reader = new(device, onSamples, onFailed);
    }

    public string DeviceId { get; }

    public string DeviceName { get; }

    public void Stop() => reader.Stop();
}
