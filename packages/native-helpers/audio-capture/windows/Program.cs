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

        var capture = new DualModeCapture(microphoneId);
        capture.Start();
        // stdin ends when the app stops the recording, and also when the app is
        // gone. Windows has no signal that a process can handle for this.
        var stopping = new ManualResetEventSlim();
        new MicrophoneCommandReader(capture, stopping.Set).Start();
        stopping.Wait();
        capture.Stop();
        return 0;
    }
}
