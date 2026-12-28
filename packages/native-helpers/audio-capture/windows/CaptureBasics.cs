using System.Text.Json.Nodes;
using NAudio.CoreAudioApi;

namespace AudioCapture;

internal enum CaptureSource : byte
{
    MicRaw = 1,
    System = 2,
    MicProcessed = 3,
}

internal static class Devices
{
    public const int NotFound = unchecked((int)0x80070490); // E_NOTFOUND

    public static MMDevice? FindDefault(
        this MMDeviceEnumerator devices,
        DataFlow flow,
        Role role
    )
    {
        try
        {
            return devices.GetDefaultAudioEndpoint(flow, role);
        }
        catch (Exception exception) when (exception.HResult == NotFound)
        {
            return null;
        }
    }
}

internal static class Logger
{
    public static void Info(string message) => Write("info", message);

    public static void Error(string message) => Write("error", message);

    public static void MicEvent(JsonObject fields) =>
        Console.Error.WriteLine($"mic-event={fields.ToJsonString()}");

    /// <summary>The app tells the user when system audio is missing.</summary>
    public static void SystemAudioEvent(JsonObject fields) =>
        Console.Error.WriteLine($"system-audio-event={fields.ToJsonString()}");

    private static void Write(string level, string message) =>
        Console.Error.WriteLine(
            new JsonObject
            {
                ["schemaVersion"] = 1,
                ["timestamp"] = DateTime.UtcNow.ToString("O"),
                ["level"] = level,
                ["scope"] = "audio-capture",
                ["message"] = message,
            }.ToJsonString()
        );
}
