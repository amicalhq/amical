import AVFoundation
import CoreAudio
import AudioToolbox
import Darwin
import Foundation

// Shared capture enums, errors, logging, and small PCM-format helpers.

enum CaptureMode: String {
    case mic
    case system
    case dual
}

enum CaptureSource: UInt8 {
    case micRaw = 1
    case system = 2
    case micProcessed = 3
}

enum PacketFormat: UInt8 {
    case float32LE = 1
}

enum CaptureError: Error, LocalizedError {
    case invalidArguments
    case microphoneUnavailable
    case unsupportedSystemAudioCapture
    case unsupportedSystemAudioBuffer
    case unsupportedSystemAudioOSVersion
    case coreAudioOperationFailed(String, OSStatus)

    var errorDescription: String? {
        switch self {
        case .invalidArguments:
            return "Invalid arguments. Use --mode mic|system|dual."
        case .microphoneUnavailable:
            return "Microphone input is unavailable."
        case .unsupportedSystemAudioCapture:
            return "System audio capture is unavailable with the current Core Audio tap configuration."
        case .unsupportedSystemAudioBuffer:
            return "Unsupported system audio buffer format."
        case .unsupportedSystemAudioOSVersion:
            return "System audio capture via Core Audio taps requires macOS 14.2 or newer."
        case .coreAudioOperationFailed(let operation, let status):
            let description = SecCopyErrorMessageString(status, nil) as String? ?? "OSStatus \(status)"
            return "\(operation) failed: \(description)"
        }
    }
}

/// The app sees that the helper ended, and starts a new one.
func exitWithError(_ message: String) -> Never {
    Logger.error(message)
    exit(1)
}

final class Logger {
    static func info(_ message: String) {
        record("info", message)
    }

    static func error(_ message: String) {
        record("error", message)
    }

    static func micEvent(_ fields: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(fields),
              let data = try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]),
              let json = String(data: data, encoding: .utf8)
        else {
            return
        }
        write("mic-event=\(json)\n")
    }

    /// The app tells the user when system audio is missing.
    static func systemAudioEvent(isAvailable: Bool) {
        write("system-audio-event={\"state\":\"\(isAvailable ? "ok" : "unavailable")\"}\n")
    }

    private static func record(_ level: String, _ message: String) {
        let timestamp = ISO8601DateFormatter()
        timestamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let frame: [String: Any] = ["schemaVersion": 1, "timestamp": timestamp.string(from: Date()),
            "level": level, "scope": "audio-capture", "message": String(message.prefix(2048))]
        guard let data = try? JSONSerialization.data(withJSONObject: frame, options: [.sortedKeys]),
              let line = String(data: data, encoding: .utf8) else { return }
        write(line + "\n")
    }

    private static func write(_ value: String) {
        guard let data = value.data(using: .utf8) else { return }
        FileHandle.standardError.write(data)
    }
}

func commonFormat(from streamDescription: AudioStreamBasicDescription) -> AVAudioCommonFormat? {
    guard streamDescription.mFormatID == kAudioFormatLinearPCM else {
        return nil
    }

    if streamDescription.mFormatFlags & kAudioFormatFlagIsFloat != 0 {
        return streamDescription.mBitsPerChannel == 64 ? .pcmFormatFloat64 : .pcmFormatFloat32
    }

    switch streamDescription.mBitsPerChannel {
    case 16:
        return .pcmFormatInt16
    case 32:
        return .pcmFormatInt32
    default:
        return nil
    }
}

func commonFormatName(_ format: AVAudioCommonFormat) -> String {
    switch format {
    case .pcmFormatFloat32:
        return "float32"
    case .pcmFormatFloat64:
        return "float64"
    case .pcmFormatInt16:
        return "int16"
    case .pcmFormatInt32:
        return "int32"
    default:
        return "other"
    }
}

func normalizeInt16(_ value: Int16) -> Float {
    Float(value) / 32768.0
}

func normalizeInt32(_ value: Int32) -> Float {
    Float(value) / 2147483648.0
}

typealias NormalizedSampleHandler = (_ samples: [Float], _ hostTime: UInt64?) -> Void
