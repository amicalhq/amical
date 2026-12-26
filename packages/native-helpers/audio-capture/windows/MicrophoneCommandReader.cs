using System.Text.Json;
using System.Text.Json.Nodes;

namespace AudioCapture;

/// <summary>Reads the microphone commands of the app, one JSON object per line.</summary>
internal sealed class MicrophoneCommandReader(DualModeCapture capture, Action onEnd)
{
    public void Start() => new Thread(Run) { IsBackground = true }.Start();

    private void Run()
    {
        using var input = new StreamReader(Console.OpenStandardInput());
        while (input.ReadLine() is { } line) HandleLine(line);
        onEnd();
    }

    private void HandleLine(string line)
    {
        string? command;
        string? microphoneId;
        int revision;
        try
        {
            var payload = JsonNode.Parse(line)!.AsObject();
            command = (string?)payload["cmd"];
            microphoneId = (string?)payload["uid"];
            revision = (int?)payload["rev"] ?? -1;
        }
        catch (Exception exception)
            when (exception is JsonException or InvalidOperationException or FormatException)
        {
            revision = -1;
            command = microphoneId = null;
        }

        if (revision < 0)
        {
            Logger.Error("Ignoring invalid microphone command");
        }
        else if (command == "set-mic" && !string.IsNullOrEmpty(microphoneId))
        {
            capture.SetMicrophone(microphoneId, revision);
        }
        else if (command == "follow-default")
        {
            capture.FollowDefault(revision);
        }
        else
        {
            Logger.Error("Ignoring unknown microphone command");
        }
    }
}
