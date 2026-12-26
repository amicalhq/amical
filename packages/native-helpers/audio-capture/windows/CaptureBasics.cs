using System.Text.Json.Nodes;

namespace AudioCapture;

internal enum CaptureSource : byte
{
    MicRaw = 1,
    System = 2,
    MicProcessed = 3,
}

internal static class Logger
{
    public static void Info(string message) => Write("info", message);

    public static void Error(string message) => Write("error", message);

    public static void MicEvent(JsonObject fields) =>
        Console.Error.WriteLine($"mic-event={fields.ToJsonString()}");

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
