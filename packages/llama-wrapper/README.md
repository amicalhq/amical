# @amical/llama-wrapper

Node addon for `llama.cpp`, to run local GGUF language models. The desktop
app uses it in the llama worker process to format dictations with a local
model.

It follows `packages/whisper-wrapper`: a cmake-js N-API addon with static ggml
in one `llama.node` file per variant, loaded by `src/loader.ts` with the same
GPU-first fallback order. It has its own ggml copy, so it must not share a
process with `whisper.node`; run it in its own worker.

## Build

`llama.cpp` is a git submodule (pinned to a release tag). As for
whisper-wrapper, `pnpm install` (postinstall) runs `bin/build-addon.js` and
puts `llama.node` in `native/<platform-arch(-tag)>/`. To build again:

```bash
git submodule update --init packages/llama-wrapper/llama.cpp
pnpm --filter @amical/llama-wrapper build:native   # default variants for this platform
LLAMA_TARGETS=win32-x64-vulkan pnpm --filter @amical/llama-wrapper build:native   # Vulkan on Windows x64
LLAMA_TARGETS=darwin-arm64-metal pnpm --filter @amical/llama-wrapper build:native
pnpm --filter @amical/llama-wrapper test:load   # load the binary once
```

Without a binary, the desktop app formats nothing locally: the worker fails
to start and dictations keep the raw text.

CI and release builds set `GGML_NATIVE=OFF`, as for whisper-wrapper (see its
README). The packaged app ships `native/` and `dist/`; Forge prunes the
`llama.cpp` sources.

The Vulkan backend builds a helper tool as a CMake ExternalProject.
`addon/CMakeLists.txt` sets `EP_BASE` so that its build directory stays
short: Windows builds fail when a path is longer than 260 characters.

Only `libllama` is linked (no `common` library), so the addon has no Jinja
chat templates: the caller sends a prompt already in the model's chat format.

## Runtime API

- `new Llama(modelPath, { gpu? })` loads the model (context 8192 tokens,
  CPU threads = performance cores).
- `llama.generate({ prompt, maxTokens? })` runs one greedy completion from an
  empty context and returns the text, token counts and timings. Calls are
  synchronous. The whole prompt is decoded on each call (no prefix cache yet).
- `llama.startChat({ prompt, maxTokens, contextTokens })`, then
  `llama.stepChat()` until it returns `"eog"` or `"length"`: a completion in
  short steps, with a context of its own, so `generate` can run between the
  steps. A prompt that starts like the one before it reads only the new part.
  `llama.freeChat()` frees that context.
- `llama.countTokens(text)` counts the tokens of a text (no special tokens).
- `llama.free()`

Set `LLAMA_WRAPPER_VERBOSE=1` to see all llama.cpp logs (default: warnings
and errors).
