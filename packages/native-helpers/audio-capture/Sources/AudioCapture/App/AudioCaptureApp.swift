import Foundation
import Darwin

// Production executable entrypoint for the native audio-capture helper.

// Exit codes of --check-system-audio-permission; the app reads them.
private let unsupportedOSVersionExitCode: Int32 = 4

@main
struct AudioCaptureApp {
    static func main() {
        if CommandLine.arguments.contains(SystemAudioPermission.statusArgument) {
            exit((SystemAudioPermission.status() ?? .granted).rawValue)
        }

        let coordinator: CaptureCoordinator
        let checkSystemAudioPermission: Bool
        let readsMicrophoneCommands: Bool

        do {
            let parsedArguments = try parseArguments()
            coordinator = CaptureCoordinator(
                mode: parsedArguments.mode,
                debugArtifactsDirectory: parsedArguments.debugArtifactsDirectory,
                aecRenderHoldbackMs: parsedArguments.aecRenderHoldbackMs,
                aecRenderWaitTimeoutMs: parsedArguments.aecRenderWaitTimeoutMs,
                microphoneDeviceUID: parsedArguments.microphoneDeviceUID
            )
            checkSystemAudioPermission = parsedArguments.checkSystemAudioPermission
            readsMicrophoneCommands = parsedArguments.mode != .system
        } catch {
            Logger.error("Audio capture initialization failed")
            exit(1)
        }

        signal(SIGPIPE, SIG_IGN)
        signal(SIGTERM, SIG_IGN)
        signal(SIGINT, SIG_IGN)

        let signalQueue = DispatchQueue(label: "ai.amical.audio-capture.signals")
        let commandReader = MicrophoneCommandReader(coordinator: coordinator)
        if readsMicrophoneCommands {
            commandReader.start()
        }
        let terminationSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: signalQueue)
        let interruptSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: signalQueue)

        func installSignalHandler(_ source: DispatchSourceSignal) {
            source.setEventHandler {
                Task { @MainActor in
                    commandReader.stop()
                    await coordinator.stop()
                    exit(0)
                }
            }
            source.resume()
        }

        installSignalHandler(terminationSource)
        installSignalHandler(interruptSource)

        Task { @MainActor in
            do {
                let status = checkSystemAudioPermission ? SystemAudioPermission.status() : nil
                if #available(macOS 14.2, *), status == .denied {
                    exit(SystemAudioPermission.Status.denied.rawValue)
                }
                try await coordinator.start()
                if checkSystemAudioPermission {
                    // The first capture makes macOS ask, so it runs until the answer.
                    let answer = status == .notAsked ? try await SystemAudioPermission.answer() : status
                    await coordinator.stop()
                    exit((answer ?? .granted).rawValue)
                }
                Logger.info("Capture binary ready")
            } catch CaptureError.unsupportedSystemAudioOSVersion {
                Logger.error("System audio needs a newer macOS version")
                await coordinator.stop()
                exit(unsupportedOSVersionExitCode)
            } catch {
                Logger.error("Audio capture initialization failed")
                await coordinator.stop()
                exit(1)
            }
        }

        dispatchMain()
    }
}
