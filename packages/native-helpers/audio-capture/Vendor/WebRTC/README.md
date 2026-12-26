# WebRTC echo cancellation (AEC3)

`macOS/lib/libwebrtc_aec3.a` is a prebuilt universal static library
(arm64 and x86_64) with the audio-processing subset of Google's WebRTC project
behind a small C interface, `Sources/Aec3Bridge/include/webrtc_aec3.h`.
`macOS/BUILD_INFO.txt` records the WebRTC revision.

`windows/x64/webrtc_aec3.dll` is the same for Windows x64. There is no build for
Windows ARM64: the helper is an x64 program there too, which Windows 11 can run.

WebRTC is licensed under the BSD 3-Clause license (`LICENSE`). The licenses of
the code that it links are in the `THIRD_PARTY_LICENSES.md` of each platform.
