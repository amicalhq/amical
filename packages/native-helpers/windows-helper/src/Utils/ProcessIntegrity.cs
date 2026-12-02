using System;
using System.Runtime.InteropServices;

namespace WindowsHelper.Utils
{
    /// <summary>
    /// Reads the integrity level of the foreground window's process. Windows
    /// blocks input from a lower level into a higher one (for example into an
    /// app run as administrator). Used for diagnostics only.
    /// </summary>
    internal static class ProcessIntegrity
    {
        private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        private const uint TOKEN_QUERY = 0x0008;
        private const int TokenIntegrityLevel = 25;
        private const int ERROR_ACCESS_DENIED = 5;

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

        [DllImport("kernel32.dll")]
        private static extern IntPtr GetCurrentProcess();

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr hObject);

        [DllImport("advapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);

        [DllImport("advapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetTokenInformation(
            IntPtr tokenHandle,
            int tokenInformationClass,
            IntPtr tokenInformation,
            int tokenInformationLength,
            out int returnLength);

        [DllImport("advapi32.dll")]
        private static extern IntPtr GetSidSubAuthorityCount(IntPtr pSid);

        [DllImport("advapi32.dll")]
        private static extern IntPtr GetSidSubAuthority(IntPtr pSid, uint nSubAuthority);

        // This helper's own level never changes while it runs.
        private static uint? ownLevel;

        /// <summary>
        /// True when the foreground process runs at a higher integrity level
        /// than this helper, false when not, null when unknown. Access denied
        /// on OpenProcess counts as higher. Never throws.
        /// </summary>
        internal static bool? IsForegroundElevated()
        {
            try
            {
                return ReadForegroundElevated();
            }
            catch (Exception ex)
            {
                LogToStderr($"Could not read the foreground integrity level: {ex.Message}");
                return null;
            }
        }

        private static bool? ReadForegroundElevated()
        {
            var hwnd = GetForegroundWindow();
            if (hwnd == IntPtr.Zero)
            {
                return null;
            }

            GetWindowThreadProcessId(hwnd, out var processId);
            if (processId == 0)
            {
                return null;
            }

            var process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
            if (process == IntPtr.Zero)
            {
                var error = Marshal.GetLastWin32Error();
                if (error == ERROR_ACCESS_DENIED)
                {
                    return true;
                }
                LogToStderr($"OpenProcess failed (error {error})");
                return null;
            }

            uint? targetLevel;
            try
            {
                targetLevel = ReadIntegrityLevel(process);
            }
            finally
            {
                CloseHandle(process);
            }

            // GetCurrentProcess returns a pseudo handle that needs no close.
            ownLevel ??= ReadIntegrityLevel(GetCurrentProcess());
            if (targetLevel == null || ownLevel == null)
            {
                return null;
            }

            return targetLevel > ownLevel;
        }

        /// <summary>
        /// Returns the integrity level RID of the process token (for example
        /// 0x2000 medium, 0x3000 high), or null on failure.
        /// </summary>
        private static uint? ReadIntegrityLevel(IntPtr process)
        {
            if (!OpenProcessToken(process, TOKEN_QUERY, out var token))
            {
                LogToStderr($"OpenProcessToken failed (error {Marshal.GetLastWin32Error()})");
                return null;
            }

            var buffer = IntPtr.Zero;
            try
            {
                // The first call only reads the needed size.
                GetTokenInformation(token, TokenIntegrityLevel, IntPtr.Zero, 0, out var length);
                buffer = Marshal.AllocHGlobal(length);
                if (!GetTokenInformation(token, TokenIntegrityLevel, buffer, length, out _))
                {
                    LogToStderr($"GetTokenInformation failed (error {Marshal.GetLastWin32Error()})");
                    return null;
                }

                // TOKEN_MANDATORY_LABEL starts with the label SID pointer.
                // The level is the last sub-authority of that SID.
                var sid = Marshal.ReadIntPtr(buffer);
                int count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
                return unchecked((uint)Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1))));
            }
            finally
            {
                if (buffer != IntPtr.Zero)
                {
                    Marshal.FreeHGlobal(buffer);
                }
                CloseHandle(token);
            }
        }

        private static void LogToStderr(string message)
        {
            HelperLogger.LogToStderr($"[ProcessIntegrity] {message}");
        }
    }
}
