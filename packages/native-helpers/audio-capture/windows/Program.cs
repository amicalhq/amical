namespace AudioCapture;

internal static class Program
{
    public static int Main(string[] args)
    {
        AppDomain.CurrentDomain.UnhandledException += (_, unhandled) =>
        {
            Logger.Error($"Audio capture failed: {unhandled.ExceptionObject}");
            Environment.Exit(1);
        };

        string? microphoneId = null;
        if (args is ["--mode", "dual", "--mic-device", var id]) microphoneId = id;
        else if (args is not ["--mode", "dual"])
        {
            Logger.Error("Invalid arguments. Use --mode dual [--mic-device id].");
            return 1;
        }

        var exitCode = new TaskCompletionSource<int>();
        var capture = new DualModeCapture(
            microphoneId,
            exception =>
            {
                Logger.Error($"System audio capture stopped: {exception}");
                exitCode.TrySetResult(1);
            }
        );
        capture.Start();
        // stdin ends when the app stops the recording, and also when the app is
        // gone. Windows has no signal that a process can handle for this.
        new MicrophoneCommandReader(capture, () => exitCode.TrySetResult(0)).Start();
        var result = exitCode.Task.Result;
        capture.Stop();
        return result;
    }
}
