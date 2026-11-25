// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "AudioCapture",
    platforms: [
        .macOS(.v13)
    ],
    targets: [
        .target(
            name: "Aec3Bridge",
            path: "Sources/Aec3Bridge",
            publicHeadersPath: "include",
            linkerSettings: [
                .unsafeFlags(["-L", "\(Context.packageDirectory)/Vendor/WebRTC/macOS/lib"]),
                .linkedLibrary("webrtc_aec3")
            ]
        ),
        .executableTarget(
            name: "AudioCapture",
            dependencies: ["Aec3Bridge"]
        )
    ],
    cxxLanguageStandard: .cxx17
)
