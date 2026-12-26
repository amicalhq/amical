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
        var client = device.AudioClient;
        // Not mono for a stereo microphone: Windows then gives only the left
        // channel.
        var channels = Math.Min(client.MixFormat.Channels, 2);
        reader = new(client, AudioClientStreamFlags.None, channels, onSamples, onFailed);
    }

    public string DeviceId { get; }

    public string DeviceName { get; }

    public void Stop() => reader.Stop();
}
