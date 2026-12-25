import Foundation

/// The system audio permission of the app. A capture without it starts with no
/// error and gives silence, and macOS has no public call for the status.
enum SystemAudioPermission {
    /// The raw values are the exit codes of the helper.
    enum Status: Int32 {
        case granted = 0
        case denied = 3
        /// macOS asks the user when a capture starts.
        case notAsked = 5
    }

    static let statusArgument = "--system-audio-permission-status"

    /// Nil when this macOS version does not give the status.
    static func status() -> Status? {
        typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int
        let path = "/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC"
        guard let library = dlopen(path, RTLD_NOW),
              let symbol = dlsym(library, "TCCAccessPreflight")
        else { return nil }
        let preflight = unsafeBitCast(symbol, to: Preflight.self)
        switch preflight("kTCCServiceAudioCapture" as CFString, nil) {
        case 0: return .granted
        case 1: return .denied
        default: return .notAsked
        }
    }

    /// Waits until the user has answered the question of macOS. Each look is in
    /// a new process, because a process can keep the status that it saw first.
    static func answer() async throws -> Status? {
        while true {
            let process = Process()
            process.executableURL = Bundle.main.executableURL
            process.arguments = [statusArgument]
            try process.run()
            process.waitUntilExit()
            let status = Status(rawValue: process.terminationStatus)
            if status != .notAsked { return status }
            try await Task.sleep(for: .milliseconds(500))
        }
    }
}
