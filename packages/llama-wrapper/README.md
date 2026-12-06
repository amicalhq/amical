# @amical/llama-wrapper

Node addon for `llama.cpp`, to run local GGUF language models (for example
for formatting).

It follows `packages/whisper-wrapper`: a cmake-js N-API addon with static ggml
in one `llama.node` file per variant, loaded by `src/loader.ts` with the same
GPU-first fallback order. It has its own ggml copy, so it must not share a
process with `whisper.node`; run it in its own worker.

## Build

`llama.cpp` is a git submodule (pinned to a release tag). There is no
postinstall build yet; build on demand:

```bash
git submodule update --init packages/llama-wrapper/llama.cpp
pnpm --filter @amical/llama-wrapper build:native   # Metal + CPU on macOS
LLAMA_TARGETS=darwin-arm64-metal pnpm --filter @amical/llama-wrapper build:native
```

Only `libllama` is linked (no `common` library), so the addon has no Jinja
chat templates: the caller sends a prompt already in the model's chat format.

## Runtime API

- `new Llama(modelPath, { gpu? })` loads the model (context 8192 tokens,
  CPU threads = performance cores).
- `llama.generate({ prompt, maxTokens? })` runs one greedy completion from an
  empty context and returns the text, token counts and timings. Calls are
  synchronous. The whole prompt is decoded on each call (no prefix cache yet).
- `llama.countTokens(text)` counts the tokens of a text (no special tokens).
- `llama.free()`

Set `LLAMA_WRAPPER_VERBOSE=1` to see all llama.cpp logs (default: warnings
and errors).
