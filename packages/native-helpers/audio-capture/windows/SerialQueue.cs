using System.Collections.Concurrent;

namespace AudioCapture;

/// <summary>Runs actions one after the other, like a serial dispatch queue.</summary>
internal sealed class SerialQueue
{
    private readonly BlockingCollection<Action> actions = [];

    public SerialQueue(string name) =>
        new Thread(() =>
        {
            foreach (var action in actions.GetConsumingEnumerable()) action();
        })
        {
            IsBackground = true,
            Name = name,
        }.Start();

    public void Async(Action action) => actions.Add(action);

    public void AsyncAfter(TimeSpan delay, Action action) =>
        Task.Delay(delay).ContinueWith(_ => Async(action));

    /// <summary>Waits for the action. Not for use on the queue itself.</summary>
    public T Sync<T>(Func<T> action)
    {
        var result = new TaskCompletionSource<T>();
        Async(() => result.SetResult(action()));
        return result.Task.Result;
    }

    public void Sync(Action action) =>
        Sync(() =>
        {
            action();
            return true;
        });
}
