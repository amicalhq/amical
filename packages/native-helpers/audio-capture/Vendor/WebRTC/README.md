# WebRTC echo cancellation (AEC3)

`macOS/lib/libwebrtc_aec3.a` is a prebuilt universal static library
(arm64 and x86_64) with the audio-processing subset of Google's WebRTC project
behind a small C interface, `Sources/Aec3Bridge/include/webrtc_aec3.h`.
`macOS/BUILD_INFO.txt` records the WebRTC revision.

WebRTC is licensed under the BSD 3-Clause license (`LICENSE`). The licenses of
the code that it links are in `macOS/THIRD_PARTY_LICENSES.md`.
