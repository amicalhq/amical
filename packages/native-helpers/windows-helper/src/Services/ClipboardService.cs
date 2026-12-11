using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using ComTypes = System.Runtime.InteropServices.ComTypes;

namespace WindowsHelper.Services
{
    /// <summary>
    /// Handles clipboard operations on the main STA thread via Form.Invoke.
    /// Provides save/set/restore functionality for clipboard content.
    /// </summary>
    public class ClipboardService
    {
        private const string ExcludeFromMonitorProcessingFormat = "ExcludeClipboardContentFromMonitorProcessing";
        private const string ClipboardViewerIgnoreFormat = "Clipboard Viewer Ignore";
        private const string CanIncludeInClipboardHistoryFormat = "CanIncludeInClipboardHistory";
        private const string CanUploadToCloudClipboardFormat = "CanUploadToCloudClipboard";
        private const string PreferredDropEffectFormat = "Preferred DropEffect";
        private const string UntrustedDragDropFormat = "UntrustedDragDrop";

        private const uint CF_UNICODETEXT = 13;
        private const uint GMEM_MOVEABLE = 0x0002;
        private const int WM_RENDERFORMAT = 0x0305;
        private const int WM_RENDERALLFORMATS = 0x0306;
        private const int WM_DESTROYCLIPBOARD = 0x0307;
        private static readonly IntPtr HWND_MESSAGE = new IntPtr(-3);
        private const int PromiseAttempts = 10;
        private const int PromiseRetryDelayMs = 50;

        // Formats that tell clipboard history, cloud sync and clipboard
        // monitors to skip the content.
        private static readonly string[] ExcludeFromHistoryFormats =
        {
            ExcludeFromMonitorProcessingFormat,
            CanIncludeInClipboardHistoryFormat,
            CanUploadToCloudClipboardFormat
        };

        // Registered once; the IDs stay valid while the helper runs.
        private static readonly uint[] ExcludeFromHistoryFormatIds =
            Array.ConvertAll(ExcludeFromHistoryFormats, format => (uint)DataFormats.GetFormat(format).Id);

        // Value 0 for the two "Can..." formats means "do not".
        private static readonly byte[] ZeroDword = new byte[sizeof(uint)];

        [DllImport("user32.dll")]
        private static extern int GetClipboardSequenceNumber();

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool OpenClipboard(IntPtr hWndNewOwner);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseClipboard();

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EmptyClipboard();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsClipboardFormatAvailable(uint format);

        [DllImport("user32.dll")]
        private static extern IntPtr GetClipboardOwner();

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalFree(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern UIntPtr GlobalSize(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalLock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GlobalUnlock(IntPtr hMem);

        [DllImport("ole32.dll")]
        private static extern void ReleaseStgMedium(ref ComTypes.STGMEDIUM medium);

        private static readonly HashSet<string> NonDetachableClipboardFormats = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "Embed Source",
            "Embedded Object",
            "Link Source",
            "Custom Link Source",
            "Object Descriptor",
            "Link Source Descriptor",
            "Ole Private Data",
            "FileContents",
            "FileGroupDescriptor",
            "FileGroupDescriptorW",
            "Native",
            "ObjectLink",
            "OwnerLink",
            "DataObject"
        };

        private static readonly HashSet<string> DetachableRegisteredClipboardFormats = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            DataFormats.Rtf,
            DataFormats.Html,
            DataFormats.CommaSeparatedValue,
            "FileName",
            "FileNameW",
            "PNG",
            "JFIF",
            "image/png",
            "image/jpeg",
            "image/jpg",
            "image/gif",
            "image/bmp",
            "image/tiff"
        };

        private static readonly HashSet<string> PresenceOnlyClipboardFormats = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ExcludeFromMonitorProcessingFormat
        };

        private static readonly HashSet<string> DwordClipboardFormats = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            CanIncludeInClipboardHistoryFormat,
            CanUploadToCloudClipboardFormat,
            PreferredDropEffectFormat,
            UntrustedDragDropFormat
        };

        private readonly Form mainForm;
        private readonly ClipboardOwnerWindow ownerWindow;

        // The promise the owner window serves now. Main thread only.
        private TextPromise? activePromise;

        internal enum StoredDataType { RawHGlobal, Bitmap }

        /// <summary>
        /// Holds detached clipboard data so no source COM object reaches restoration.
        /// HGLOBAL payloads are copied as raw bytes, with bounded semantic metadata
        /// canonicalized as needed; Bitmap is stored as detached PNG bytes.
        /// </summary>
        internal class ClipboardContent
        {
            public Dictionary<string, (byte[] Data, StoredDataType Type)> Formats { get; } = new Dictionary<string, (byte[], StoredDataType)>();
            public bool OriginalWasEmpty { get; set; }
            public bool SaveFailed { get; set; }  // Track save failure separately - don't clear clipboard on restore
            public bool CaptureIncomplete { get; set; }
        }

        /// <summary>
        /// Text promised on the clipboard. The owner window renders it when an
        /// app first reads it. ReadTimestamp changes on the main thread.
        /// </summary>
        internal class TextPromise
        {
            public TextPromise(string text)
            {
                Text = text;
            }

            public string Text { get; }
            public long? ReadTimestamp { get; set; }  // Stopwatch timestamp of the first read
            public bool Read => ReadTimestamp != null;

            // Set on the first read, or when the clipboard is emptied.
            public ManualResetEventSlim Settled { get; } = new ManualResetEventSlim(false);
        }

        /// <summary>
        /// Message-only window that owns the clipboard while text is promised.
        /// It receives the clipboard render and destroy messages.
        /// </summary>
        private sealed class ClipboardOwnerWindow : NativeWindow
        {
            private readonly ClipboardService service;

            public ClipboardOwnerWindow(ClipboardService service)
            {
                this.service = service;
                CreateHandle(new CreateParams { Parent = HWND_MESSAGE });
            }

            protected override void WndProc(ref Message m)
            {
                if (m.Msg != WM_RENDERFORMAT && m.Msg != WM_RENDERALLFORMATS && m.Msg != WM_DESTROYCLIPBOARD)
                {
                    base.WndProc(ref m);
                    return;
                }

                // An exception here would open the WinForms error dialog. Log it instead.
                try
                {
                    service.OnClipboardMessage(m.Msg, m.WParam);
                }
                catch (Exception ex)
                {
                    LogToStderr($"Error handling clipboard message 0x{m.Msg:X4}: {ex.Message}");
                }
            }
        }

        public ClipboardService(Form mainForm)
        {
            this.mainForm = mainForm ?? throw new ArgumentNullException(nameof(mainForm));
            // The main thread pumps the messages of the owner window.
            ownerWindow = InvokeOnMainThread(() => new ClipboardOwnerWindow(this));
        }
        
        private T InvokeOnMainThread<T>(Func<T> action)
        {
            if (mainForm.InvokeRequired)
            {
                return (T)mainForm.Invoke(action);
            }
            return action();
        }
        
        private void InvokeOnMainThread(Action action)
        {
            if (mainForm.InvokeRequired)
            {
                mainForm.Invoke(action);
            }
            else
            {
                action();
            }
        }

        /// <summary>
        /// Gets the current clipboard sequence number.
        /// </summary>
        public int GetSequenceNumber()
        {
            return GetClipboardSequenceNumber();
        }

        /// <summary>
        /// Saves detachable clipboard formats to memory for a temporary clipboard transaction.
        /// </summary>
        internal ClipboardContent SaveForClipboardTransaction()
        {
            return InvokeOnMainThread(DoSave);
        }

        /// <summary>
        /// Puts the text on the clipboard as a promise that the owner window
        /// renders on the first read. Also adds the formats that tell clipboard
        /// history and monitors to skip it: their read would look like a paste.
        /// Returns null when the clipboard could not be set.
        /// </summary>
        internal TextPromise? PromiseText(string text)
        {
            TextPromise? promise = null;
            RetryOnMainThread(() => (promise = DoPromiseText(text)) != null);
            return promise;
        }

        /// <summary>
        /// Waits up to timeoutMs for the first read of the promise and returns
        /// its Stopwatch timestamp. Without a read, writes the text as plain
        /// text (when we still own the clipboard) and returns null.
        /// </summary>
        internal long? WaitForRead(TextPromise promise, int timeoutMs)
        {
            if (promise.Settled.Wait(timeoutMs) && promise.Read)
            {
                return promise.ReadTimestamp;
            }

            // Check and replace on the main thread, where reads are served,
            // so a read just before the replace is not lost.
            var read = false;
            if (!RetryOnMainThread(() => (read = promise.Read) || DoReplaceWithPlainText(promise)))
            {
                // When the clipboard stayed busy, the owner window keeps
                // serving the promise until the helper exits.
                LogToStderr($"Gave up writing the text as plain text after {PromiseAttempts} attempts.");
            }
            return read ? promise.ReadTimestamp : null;
        }

        /// <summary>
        /// Writes the text as plain text (no skip formats) when we still own
        /// the clipboard: it outlives the helper, and clipboard history can keep it.
        /// </summary>
        internal void ReplaceWithPlainText(TextPromise promise)
        {
            if (!RetryOnMainThread(() => DoReplaceWithPlainText(promise)))
            {
                LogToStderr($"Gave up writing the text as plain text after {PromiseAttempts} attempts.");
            }
        }

        /// <summary>
        /// Runs the step on the main thread until it returns true, at most
        /// PromiseAttempts times. Returns false when every attempt failed.
        /// Another app can hold the clipboard open for a moment, so retry.
        /// Wait on this thread, so the main thread keeps pumping messages and
        /// serving reads.
        /// </summary>
        private bool RetryOnMainThread(Func<bool> step)
        {
            for (var attempt = 1; ; attempt++)
            {
                if (InvokeOnMainThread(step))
                {
                    return true;
                }
                if (attempt == PromiseAttempts)
                {
                    return false;
                }
                Thread.Sleep(PromiseRetryDelayMs);
            }
        }

        /// <summary>
        /// Reads clipboard text, or null when the clipboard holds no text format.
        /// </summary>
        public string? GetTextOrNull()
        {
            return InvokeOnMainThread(() => Clipboard.ContainsText() ? Clipboard.GetText() : (string?)null);
        }

        /// <summary>
        /// Restores previously saved clipboard content synchronously.
        /// Returns a warning/error message when preservation was incomplete, null on full success.
        /// </summary>
        internal string? RestoreSync(ClipboardContent content, int expectedSeq)
        {
            return InvokeOnMainThread(() => DoRestore(content, expectedSeq));
        }

        /// <summary>
        /// Restores previously saved clipboard content synchronously when our
        /// owner window still owns the clipboard. Same return as RestoreSync.
        /// </summary>
        internal string? RestoreIfOwnedSync(ClipboardContent content)
        {
            return InvokeOnMainThread(() => DoRestore(content, null));
        }

        private TextPromise? DoPromiseText(string text)
        {
            if (!OpenClipboard(ownerWindow.Handle))
            {
                LogToStderr($"OpenClipboard failed (error {Marshal.GetLastWin32Error()})");
                return null;
            }

            try
            {
                // Sends WM_DESTROYCLIPBOARD to the old owner, which can be our window.
                if (!EmptyClipboard())
                {
                    LogToStderr($"EmptyClipboard failed (error {Marshal.GetLastWin32Error()})");
                    return null;
                }

                // A null handle is a promise: Windows sends WM_RENDERFORMAT when
                // an app reads it. Success also returns null, and the last error
                // can be set on success. The clipboard is empty, so the format is
                // available only when the promise is set.
                SetClipboardData(CF_UNICODETEXT, IntPtr.Zero);
                if (!IsClipboardFormatAvailable(CF_UNICODETEXT))
                {
                    LogToStderr($"SetClipboardData for the promise failed (error {Marshal.GetLastWin32Error()})");
                    return null;
                }

                // Only the presence of the monitor format counts.
                for (var i = 0; i < ExcludeFromHistoryFormatIds.Length; i++)
                {
                    if (!SetClipboardBytes(ExcludeFromHistoryFormatIds[i], ZeroDword))
                    {
                        LogToStderr($"Could not set clipboard format '{ExcludeFromHistoryFormats[i]}'");
                        return null;
                    }
                }

                // Readers cannot open the clipboard until CloseClipboard below.
                var promise = new TextPromise(text);
                activePromise = promise;
                return promise;
            }
            finally
            {
                CloseClipboard();
            }
        }

        /// <summary>
        /// Returns false when the replace failed and can be tried again.
        /// </summary>
        private bool DoReplaceWithPlainText(TextPromise promise)
        {
            var owner = ownerWindow.Handle;
            if (!OpenClipboard(owner))
            {
                LogToStderr($"OpenClipboard failed (error {Marshal.GetLastWin32Error()})");
                return false;
            }

            try
            {
                if (GetClipboardOwner() != owner)
                {
                    LogToStderr("Clipboard taken by another process; leaving it.");
                    return true;
                }

                // EmptyClipboard sends WM_DESTROYCLIPBOARD to our window, which
                // stops serving the promise.
                if (!EmptyClipboard() || !SetClipboardText(promise.Text))
                {
                    LogToStderr("Could not replace the promise with plain text.");
                    return false;
                }
                return true;
            }
            finally
            {
                CloseClipboard();
            }
        }

        /// <summary>
        /// Handles the clipboard messages of the owner window (main thread).
        /// </summary>
        private void OnClipboardMessage(int msg, IntPtr wParam)
        {
            var promise = activePromise;
            if (promise == null)
            {
                return;
            }

            switch (msg)
            {
                case WM_RENDERFORMAT:
                    // An app reads the text now. It has the clipboard open,
                    // so set the data without opening it.
                    if (unchecked((uint)wParam.ToInt64()) != CF_UNICODETEXT)
                    {
                        return;
                    }
                    if (!SetClipboardText(promise.Text))
                    {
                        LogToStderr("Could not render the promised text.");
                        return;
                    }
                    promise.ReadTimestamp = Stopwatch.GetTimestamp();
                    promise.Settled.Set();
                    return;

                case WM_RENDERALLFORMATS:
                    // The owner window is destroyed before a read: render the
                    // text so it stays on the clipboard.
                    if (promise.Read || !OpenClipboard(ownerWindow.Handle))
                    {
                        return;
                    }
                    try
                    {
                        if (GetClipboardOwner() == ownerWindow.Handle)
                        {
                            SetClipboardText(promise.Text);
                        }
                    }
                    finally
                    {
                        CloseClipboard();
                    }
                    return;

                case WM_DESTROYCLIPBOARD:
                    // The clipboard was emptied, by another app or by us.
                    activePromise = null;
                    promise.Settled.Set();
                    return;
            }
        }

        /// <summary>
        /// Puts the text on the open clipboard as null-terminated CF_UNICODETEXT.
        /// </summary>
        private static bool SetClipboardText(string text) =>
            SetClipboardBytes(CF_UNICODETEXT, Encoding.Unicode.GetBytes(text + "\0"));

        /// <summary>
        /// Copies data into new global memory and puts it on the open clipboard.
        /// The clipboard owns the memory after a successful call.
        /// </summary>
        private static bool SetClipboardBytes(uint format, byte[] data)
        {
            var handle = GlobalAlloc(GMEM_MOVEABLE, (UIntPtr)data.Length);
            if (handle == IntPtr.Zero)
            {
                return false;
            }

            var pointer = GlobalLock(handle);
            if (pointer == IntPtr.Zero)
            {
                GlobalFree(handle);
                return false;
            }
            Marshal.Copy(data, 0, pointer, data.Length);
            GlobalUnlock(handle);

            if (SetClipboardData(format, handle) == IntPtr.Zero)
            {
                GlobalFree(handle);
                return false;
            }
            return true;
        }

        private ClipboardContent DoSave()
        {
            var content = new ClipboardContent();

            try
            {
                var dataObject = Clipboard.GetDataObject();

                if (dataObject == null)
                {
                    // Can't read clipboard - might be busy/locked, NOT necessarily empty
                    // Mark as failed so we don't wipe it on restore
                    LogToStderr("Clipboard.GetDataObject() returned null - clipboard may be busy");
                    content.SaveFailed = true;
                    return content;
                }

                return CaptureDataObject(dataObject);
            }
            catch (Exception ex)
            {
                LogToStderr($"Error saving clipboard: {ex.Message}");
                content.SaveFailed = true;  // Don't set OriginalWasEmpty - that would clear clipboard on restore
            }

            return content;
        }

        internal static ClipboardContent CaptureDataObject(IDataObject dataObject)
        {
            var content = new ClipboardContent();
            var formats = dataObject.GetFormats(autoConvert: false);
            content.OriginalWasEmpty = formats.Length == 0;

            if (dataObject is not ComTypes.IDataObject oleDataObject)
            {
                if (!content.OriginalWasEmpty)
                {
                    content.CaptureIncomplete = true;
                }
                LogToStderr("Clipboard data object does not expose OLE format metadata; skipping format preservation.");
                return content;
            }

            string? preferredDropEffectFormat = null;
            var capturedFilePayload = false;

            foreach (var format in formats)
            {
                try
                {
                    if (format.Equals(ClipboardViewerIgnoreFormat, StringComparison.OrdinalIgnoreCase))
                    {
                        content.Formats[ExcludeFromMonitorProcessingFormat] = (new byte[] { 1 }, StoredDataType.RawHGlobal);
                        content.CaptureIncomplete = true;
                        LogToStderr("Translated legacy 'Clipboard Viewer Ignore' to the official clipboard-monitor exclusion format.");
                        continue;
                    }

                    if (TryCaptureSafeFormat(oleDataObject, format, out var data, out var dataType))
                    {
                        content.Formats[format] = (data, dataType);
                        capturedFilePayload |= IsFilePayloadFormat(format);
                        if (format.Equals(PreferredDropEffectFormat, StringComparison.OrdinalIgnoreCase))
                        {
                            preferredDropEffectFormat = format;
                        }
                    }
                    else
                    {
                        content.CaptureIncomplete = true;
                        if (TryAddRestrictiveSecurityFallback(content, format))
                        {
                            LogToStderr($"Could not capture security clipboard format '{format}'; using a restrictive fallback.");
                        }
                        else
                        {
                            LogToStderr($"Skipping unsupported or non-detachable clipboard format: '{format}'");
                        }
                    }
                }
                catch (Exception ex)
                {
                    content.CaptureIncomplete = true;
                    if (TryAddRestrictiveSecurityFallback(content, format))
                    {
                        LogToStderr($"Could not save security clipboard format '{format}'; using a restrictive fallback: {ex.Message}");
                    }
                    else
                    {
                        LogToStderr($"Could not save clipboard format '{format}': {ex.Message}");
                    }
                }
            }

            if (preferredDropEffectFormat != null && !capturedFilePayload)
            {
                content.Formats.Remove(preferredDropEffectFormat);
                content.CaptureIncomplete = true;
                LogToStderr("Skipping 'Preferred DropEffect' because no file payload was captured.");
            }

            return content;
        }

        internal static bool TryCaptureSafeFormat(
            ComTypes.IDataObject dataObject,
            string format,
            out byte[] data,
            out StoredDataType dataType)
        {
            data = Array.Empty<byte>();
            dataType = default;

            // This format's payload has no semantics; its presence protects the
            // whole clipboard item. Avoid invoking a renderer and store a bounded,
            // non-empty replacement so WinForms can publish it as HGLOBAL.
            if (PresenceOnlyClipboardFormats.Contains(format))
            {
                data = new byte[] { 1 };
                dataType = StoredDataType.RawHGlobal;
                return true;
            }

            if (!TryGetSafeMedium(format, out var requestedMedium))
            {
                return false;
            }

            var formatEtc = new ComTypes.FORMATETC
            {
                cfFormat = unchecked((short)DataFormats.GetFormat(format).Id),
                dwAspect = ComTypes.DVASPECT.DVASPECT_CONTENT,
                lindex = -1,
                ptd = IntPtr.Zero,
                tymed = requestedMedium
            };

            // A positive exact-medium query avoids asking a storage- or stream-only
            // source to render. GetData below repeats the same single-medium request.
            if (dataObject.QueryGetData(ref formatEtc) != 0)
            {
                return false;
            }

            var medium = default(ComTypes.STGMEDIUM);
            try
            {
                dataObject.GetData(ref formatEtc, out medium);

                if (medium.tymed != requestedMedium || medium.unionmember == IntPtr.Zero)
                {
                    return false;
                }

                if (requestedMedium == ComTypes.TYMED.TYMED_GDI)
                {
                    using (var sourceImage = System.Drawing.Image.FromHbitmap(medium.unionmember))
                    using (var bitmap = new System.Drawing.Bitmap(sourceImage))
                    using (var stream = new MemoryStream())
                    {
                        bitmap.Save(stream, System.Drawing.Imaging.ImageFormat.Png);
                        data = stream.ToArray();
                    }
                    dataType = StoredDataType.Bitmap;
                    return true;
                }

                var size = GlobalSize(medium.unionmember).ToUInt64();
                var bytesToCopy = 0;
                if (DwordClipboardFormats.Contains(format))
                {
                    if (size < sizeof(uint))
                    {
                        return false;
                    }
                    bytesToCopy = sizeof(uint);
                }
                else
                {
                    if (size == 0 || size > int.MaxValue)
                    {
                        return false;
                    }
                    bytesToCopy = (int)size;
                }

                var pointer = GlobalLock(medium.unionmember);
                if (pointer == IntPtr.Zero)
                {
                    return false;
                }

                try
                {
                    data = new byte[bytesToCopy];
                    Marshal.Copy(pointer, data, 0, data.Length);
                }
                finally
                {
                    GlobalUnlock(medium.unionmember);
                }

                dataType = StoredDataType.RawHGlobal;
                return true;
            }
            finally
            {
                if (medium.tymed != ComTypes.TYMED.TYMED_NULL)
                {
                    ReleaseStgMedium(ref medium);
                }
            }
        }

        private static bool TryGetSafeMedium(string format, out ComTypes.TYMED medium)
        {
            medium = ComTypes.TYMED.TYMED_NULL;

            if (NonDetachableClipboardFormats.Contains(format))
            {
                return false;
            }

            var formatId = DataFormats.GetFormat(format).Id & 0xFFFF;
            switch (formatId)
            {
                // Self-contained standard HGLOBAL formats: text, TIFF, DIB,
                // file drop, locale, and DIBV5 (which WinForms names Format17).
                case 1:  // CF_TEXT
                case 6:  // CF_TIFF
                case 7:  // CF_OEMTEXT
                case 8:  // CF_DIB
                case 13: // CF_UNICODETEXT
                case 15: // CF_HDROP
                case 16: // CF_LOCALE
                case 17: // CF_DIBV5
                    medium = ComTypes.TYMED.TYMED_HGLOBAL;
                    return true;

                case 2: // CF_BITMAP
                    medium = ComTypes.TYMED.TYMED_GDI;
                    return true;
            }

            if (DetachableRegisteredClipboardFormats.Contains(format))
            {
                medium = ComTypes.TYMED.TYMED_HGLOBAL;
                return true;
            }

            if (PresenceOnlyClipboardFormats.Contains(format) || DwordClipboardFormats.Contains(format))
            {
                medium = ComTypes.TYMED.TYMED_HGLOBAL;
                return true;
            }

            return false;
        }

        private static bool IsFilePayloadFormat(string format)
        {
            return (DataFormats.GetFormat(format).Id & 0xFFFF) == 15 ||
                format.Equals("FileName", StringComparison.OrdinalIgnoreCase) ||
                format.Equals("FileNameW", StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsMetadataFormat(string format)
        {
            return PresenceOnlyClipboardFormats.Contains(format) || DwordClipboardFormats.Contains(format);
        }

        private static bool IsSecurityPolicyFormat(string format)
        {
            return PresenceOnlyClipboardFormats.Contains(format) ||
                format.Equals(CanIncludeInClipboardHistoryFormat, StringComparison.OrdinalIgnoreCase) ||
                format.Equals(CanUploadToCloudClipboardFormat, StringComparison.OrdinalIgnoreCase) ||
                format.Equals(UntrustedDragDropFormat, StringComparison.OrdinalIgnoreCase);
        }

        private static bool TryAddRestrictiveSecurityFallback(ClipboardContent content, string format)
        {
            byte[]? data = null;
            if (format.Equals(CanIncludeInClipboardHistoryFormat, StringComparison.OrdinalIgnoreCase) ||
                format.Equals(CanUploadToCloudClipboardFormat, StringComparison.OrdinalIgnoreCase))
            {
                data = new byte[sizeof(uint)];
            }
            else if (format.Equals(UntrustedDragDropFormat, StringComparison.OrdinalIgnoreCase))
            {
                // URLACTION_SHELL_ENHANCED_DRAGDROP_SECURITY (0x0000180B).
                data = new byte[] { 0x0B, 0x18, 0, 0 };
            }

            if (data == null)
            {
                return false;
            }

            content.Formats[format] = (data, StoredDataType.RawHGlobal);
            return true;
        }

        private static bool HasSubstantiveFormat(ClipboardContent content)
        {
            foreach (var format in content.Formats.Keys)
            {
                if (!IsMetadataFormat(format))
                {
                    return true;
                }
            }

            return false;
        }

        private static void AddRestoredFormat(
            DataObject dataObject,
            string format,
            byte[] data,
            StoredDataType dataType,
            List<IDisposable> restoreResources)
        {
            if (dataType == StoredDataType.Bitmap)
            {
                using (var stream = new MemoryStream(data, writable: false))
                using (var image = System.Drawing.Image.FromStream(stream))
                {
                    var bitmap = new System.Drawing.Bitmap(image);
                    restoreResources.Add(bitmap);
                    dataObject.SetData(format, autoConvert: false, bitmap);
                }
            }
            else
            {
                // WinForms writes Stream contents verbatim to HGLOBAL. Keeping
                // auto-conversion off offers only the captured exact format.
                var stream = new MemoryStream(data, writable: false);
                restoreResources.Add(stream);
                dataObject.SetData(format, autoConvert: false, stream);
            }
        }

        /// <summary>
        /// Returns a warning/error message when preservation was incomplete, null on full success.
        /// A null expectedSeq checks the owner window instead of the sequence
        /// number: rendering a promise changes the sequence number.
        /// </summary>
        private string? DoRestore(ClipboardContent content, int? expectedSeq)
        {
            var restoreResources = new List<IDisposable>();
            var clipboardMayOwnRestoreResources = false;
            try
            {
                // If save failed, don't touch the clipboard - we don't know what was there
                if (content.SaveFailed)
                {
                    var msg = "Save failed earlier; skipping restore to avoid data loss.";
                    LogToStderr(msg);
                    return msg;
                }

                // Only restore if our temporary content is still on the clipboard
                if (expectedSeq == null)
                {
                    if (GetClipboardOwner() != ownerWindow.Handle)
                    {
                        // Not an error - clipboard was changed by user/another app
                        LogToStderr("Clipboard taken by another process; not restoring.");
                        return null;
                    }
                }
                else
                {
                    int currentSeq = GetClipboardSequenceNumber();
                    if (currentSeq != expectedSeq)
                    {
                        // Not an error - clipboard was changed by user/another app
                        LogToStderr($"Clipboard changed by another process (expected: {expectedSeq}, current: {currentSeq}); not restoring.");
                        return null;
                    }
                }

                if (content.OriginalWasEmpty)
                {
                    Clipboard.Clear();
                    LogToStderr("Clipboard cleared (original was empty).");
                    return null;
                }

                if (!HasSubstantiveFormat(content))
                {
                    var msg = "No substantive clipboard formats could be captured; cannot restore original content.";
                    LogToStderr(msg);
                    return msg;
                }

                var dataObject = new DataObject();
                var restoredFormatCount = 0;
                var restoredSubstantiveFormatCount = 0;
                var restoredFilePayload = false;
                var restoredPartially = content.CaptureIncomplete;

                foreach (var kvp in content.Formats)
                {
                    if (IsMetadataFormat(kvp.Key))
                    {
                        continue;
                    }

                    try
                    {
                        var (data, dataType) = kvp.Value;
                        AddRestoredFormat(dataObject, kvp.Key, data, dataType, restoreResources);
                        restoredFormatCount++;
                        restoredSubstantiveFormatCount++;
                        restoredFilePayload |= IsFilePayloadFormat(kvp.Key);
                    }
                    catch (Exception ex)
                    {
                        restoredPartially = true;
                        LogToStderr($"Could not restore clipboard format '{kvp.Key}': {ex.Message}");
                        // Continue trying other formats
                    }
                }

                if (restoredSubstantiveFormatCount == 0)
                {
                    var msg = "No substantive clipboard formats could be reconstructed; cannot restore original content.";
                    LogToStderr(msg);
                    return msg;
                }

                foreach (var kvp in content.Formats)
                {
                    if (!IsMetadataFormat(kvp.Key))
                    {
                        continue;
                    }

                    if (kvp.Key.Equals(PreferredDropEffectFormat, StringComparison.OrdinalIgnoreCase) && !restoredFilePayload)
                    {
                        restoredPartially = true;
                        LogToStderr("Could not restore 'Preferred DropEffect' because no file payload was reconstructed.");
                        continue;
                    }

                    try
                    {
                        var (data, dataType) = kvp.Value;
                        AddRestoredFormat(dataObject, kvp.Key, data, dataType, restoreResources);
                        restoredFormatCount++;
                    }
                    catch (Exception ex)
                    {
                        if (IsSecurityPolicyFormat(kvp.Key))
                        {
                            var msg = $"Could not reconstruct security clipboard format '{kvp.Key}'; refusing to restore content without its policy: {ex.Message}";
                            LogToStderr(msg);
                            return msg;
                        }

                        restoredPartially = true;
                        LogToStderr($"Could not restore clipboard format '{kvp.Key}': {ex.Message}");
                    }
                }

                try
                {
                    Clipboard.SetDataObject(dataObject, true);
                }
                catch
                {
                    // OleSetClipboard may have succeeded before OleFlushClipboard
                    // failed. In that case OLE can still request delayed rendering
                    // from this DataObject, so its backing resources must stay alive.
                    clipboardMayOwnRestoreResources = true;
                    throw;
                }
                if (restoredPartially)
                {
                    var msg = $"Original clipboard content restored best effort ({restoredFormatCount} formats); one or more original formats could not be preserved.";
                    LogToStderr(msg);
                    return msg;
                }

                LogToStderr($"Original clipboard content restored ({restoredFormatCount} formats).");
                return null;
            }
            catch (Exception ex)
            {
                var msg = $"Error restoring clipboard: {ex.Message}";
                LogToStderr(msg);
                return msg;
            }
            finally
            {
                if (!clipboardMayOwnRestoreResources)
                {
                    foreach (var resource in restoreResources)
                    {
                        resource.Dispose();
                    }
                }
            }
        }

        private static void LogToStderr(string message)
        {
            HelperLogger.LogToStderr($"[ClipboardService] {message}");
        }
    }
}
