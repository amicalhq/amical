#include "napi.h"

#include "llama.h"

#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#if defined(__APPLE__)
#include <sys/sysctl.h>
#elif defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <bitset>
#endif

namespace {

// All calls run synchronously on the JS thread that owns the handle.
struct LlamaHandle {
  llama_model* model = nullptr;  // nullptr once freed
  llama_context* ctx = nullptr;
};

// llama.cpp logs are verbose. Print warnings and errors only, unless
// LLAMA_WRAPPER_VERBOSE is set.
bool g_verbose = false;
ggml_log_level g_last_level = GGML_LOG_LEVEL_INFO;

void log_callback(ggml_log_level level, const char* text, void* /*user_data*/) {
  if (level == GGML_LOG_LEVEL_CONT) {
    level = g_last_level;
  } else {
    g_last_level = level;
  }
  if (g_verbose || level >= GGML_LOG_LEVEL_WARN) {
    fputs(text, stderr);
  }
}

// CPU threads: performance cores only, never more threads than the CPU has.
// Same rule as the Parakeet encoder in packages/whisper-wrapper/addon/addon.cpp.
int default_threads() {
#if defined(__APPLE__)
  int n = 0;
  size_t len = sizeof(n);
  if (sysctlbyname("hw.perflevel0.physicalcpu", &n, &len, nullptr, 0) == 0 && n > 0) {
    return n;
  }
#elif defined(_WIN32)
  // Logical processors of the cores with the highest efficiency class
  // (higher = faster). On a CPU without efficiency cores that is all of them.
  DWORD len = 0;
  GetLogicalProcessorInformationEx(RelationProcessorCore, nullptr, &len);
  std::vector<char> buf(len);
  if (len > 0 && GetLogicalProcessorInformationEx(
                   RelationProcessorCore,
                   reinterpret_cast<PSYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX>(buf.data()),
                   &len)) {
    int best_class = -1;
    int threads = 0;
    for (DWORD offset = 0; offset < len;) {
      auto* core = reinterpret_cast<PSYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX>(buf.data() + offset);
      int logical = 0;
      for (WORD g = 0; g < core->Processor.GroupCount; ++g) {
        logical += static_cast<int>(
          std::bitset<64>(static_cast<unsigned long long>(core->Processor.GroupMask[g].Mask)).count());
      }
      const int efficiency_class = core->Processor.EfficiencyClass;
      if (efficiency_class > best_class) {
        best_class = efficiency_class;
        threads = logical;
      } else if (efficiency_class == best_class) {
        threads += logical;
      }
      offset += core->Size;
    }
    if (threads > 0) {
      return threads;
    }
  }
#endif
  return std::max(1, static_cast<int>(std::thread::hardware_concurrency()));
}

double ms_since(std::chrono::steady_clock::time_point start) {
  return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
}

LlamaHandle* unwrap_handle(const Napi::CallbackInfo& info) {
  if (info.Length() < 1 || !info[0].IsExternal()) {
    throw Napi::TypeError::New(info.Env(), "Invalid llama context handle");
  }
  return info[0].As<Napi::External<LlamaHandle>>().Data();
}

void free_handle(LlamaHandle* handle) {
  if (!handle->model) return;
  llama_free(handle->ctx);
  llama_model_free(handle->model);
  handle->ctx = nullptr;
  handle->model = nullptr;
}

LlamaHandle* live_handle(const Napi::CallbackInfo& info) {
  LlamaHandle* handle = unwrap_handle(info);
  if (!handle->model) {
    throw Napi::Error::New(info.Env(), "Model has been freed");
  }
  return handle;
}

std::string token_to_piece(const llama_vocab* vocab, llama_token token) {
  std::string piece(64, '\0');
  int n = llama_token_to_piece(vocab, token, piece.data(), static_cast<int32_t>(piece.size()), 0, true);
  if (n < 0) {
    piece.resize(static_cast<size_t>(-n));
    n = llama_token_to_piece(vocab, token, piece.data(), static_cast<int32_t>(piece.size()), 0, true);
  }
  piece.resize(n > 0 ? static_cast<size_t>(n) : 0);
  return piece;
}

// Fill the batch with tokens at consecutive positions starting at pos_0.
// Only the last token of the batch outputs logits when want_logits is set.
void batch_set_tokens(llama_batch_ext* batch, const llama_token* tokens, int32_t n_tokens,
                      llama_pos pos_0, bool want_logits) {
  llama_batch_ext_clear(batch);
  for (int32_t i = 0; i < n_tokens; ++i) {
    const int32_t idx = llama_batch_ext_add_token(batch, 0, tokens[i]);
    const llama_pos pos = pos_0 + i;
    llama_batch_ext_set_pos(batch, idx, &pos);
  }
  if (want_logits) {
    llama_batch_ext_set_output_logits(batch, n_tokens - 1, true);
  }
}

Napi::Value init_model(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsObject()) {
    throw Napi::TypeError::New(env, "Expected init options object");
  }
  auto options = info[0].As<Napi::Object>();
  if (!options.Has("model") || !options.Get("model").IsString()) {
    throw Napi::TypeError::New(env, "Missing 'model' path");
  }
  std::string model_path = options.Get("model").As<Napi::String>();

  bool gpu = true;
  if (options.Has("gpu")) {
    gpu = options.Get("gpu").As<Napi::Boolean>();
  }

  llama_model_params mparams = llama_model_default_params();
  mparams.n_gpu_layers = gpu ? -1 : 0;  // negative = all layers

  llama_model* model = llama_model_load_from_file(model_path.c_str(), mparams);
  if (model == nullptr) {
    throw Napi::Error::New(env, "Failed to load model: " + model_path);
  }

  const int n_threads = default_threads();
  llama_context_params cparams = llama_context_default_params();
  // Formatter prompt ~1.2k tokens + context text + input + output (about
  // the input length). Room for long dictations; KV cache ~150 MB.
  cparams.n_ctx = 8192;
  cparams.n_threads = n_threads;
  cparams.n_threads_batch = n_threads;
  // generate() reads logits for one token only. The default (n_batch)
  // reserves logits for 512 outputs x 262k vocab: ~0.5 GB more GPU memory.
  cparams.n_outputs_max = 1;
  cparams.no_perf = true;
  // With the GPU off, keep all work on the CPU. Otherwise the scheduler still
  // sends large matrix multiplies (prompt batches) to the GPU backend.
  cparams.op_offload = gpu;

  llama_context* ctx = llama_init_from_model(model, cparams);
  if (ctx == nullptr) {
    llama_model_free(model);
    throw Napi::Error::New(env, "Failed to create llama context");
  }

  auto* handle = new LlamaHandle{model, ctx};
  return Napi::External<LlamaHandle>::New(
    env,
    handle,
    [](Napi::Env /*env*/, LlamaHandle* ptr) {
      free_handle(ptr);
      delete ptr;
    });
}

// Number of tokens in text, without special tokens (e.g. to size the output).
Napi::Value count_tokens(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2 || !info[1].IsString()) {
    throw Napi::TypeError::New(env, "Expected arguments (handle, text)");
  }
  LlamaHandle* handle = live_handle(info);
  std::string text = info[1].As<Napi::String>();
  const llama_vocab* vocab = llama_model_get_vocab(handle->model);
  const int32_t n =
    -llama_tokenize(vocab, text.c_str(), static_cast<int32_t>(text.size()), nullptr, 0, false, false);
  return Napi::Number::New(env, n);
}

// Run one greedy completion from an empty context. The prompt must already
// be in the model's chat format; special tokens in it are parsed.
Napi::Value generate(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2 || !info[1].IsObject()) {
    throw Napi::TypeError::New(env, "Expected arguments (handle, options)");
  }
  LlamaHandle* handle = live_handle(info);
  auto options = info[1].As<Napi::Object>();
  if (!options.Has("prompt") || !options.Get("prompt").IsString()) {
    throw Napi::TypeError::New(env, "Missing 'prompt'");
  }
  std::string prompt = options.Get("prompt").As<Napi::String>();
  int32_t max_tokens = 1024;
  if (options.Has("maxTokens")) {
    max_tokens = options.Get("maxTokens").As<Napi::Number>().Int32Value();
  }

  llama_context* ctx = handle->ctx;
  const llama_vocab* vocab = llama_model_get_vocab(handle->model);
  llama_memory_clear(llama_get_memory(ctx), true);

  const auto t_start = std::chrono::steady_clock::now();

  const int32_t n_prompt =
    -llama_tokenize(vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()), nullptr, 0, true, true);
  std::vector<llama_token> tokens(static_cast<size_t>(n_prompt));
  if (llama_tokenize(vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()), tokens.data(),
                     n_prompt, true, true) < 0) {
    throw Napi::Error::New(env, "Failed to tokenize prompt");
  }

  const int32_t n_ctx = static_cast<int32_t>(llama_n_ctx(ctx));
  if (n_prompt >= n_ctx) {
    throw Napi::Error::New(env, "Prompt has " + std::to_string(n_prompt) +
                                  " tokens; context size is " + std::to_string(n_ctx));
  }
  max_tokens = std::min(max_tokens, n_ctx - n_prompt);

  std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)> smpl(llama_sampler_init_greedy(),
                                                                     llama_sampler_free);
  std::unique_ptr<llama_batch_ext, decltype(&llama_batch_ext_free)> batch(llama_batch_ext_init(ctx),
                                                                         llama_batch_ext_free);

  // Prompt, in chunks of at most n_batch tokens.
  const int32_t n_batch = static_cast<int32_t>(llama_n_batch(ctx));
  for (int32_t pos = 0; pos < n_prompt; pos += n_batch) {
    const int32_t n = std::min(n_batch, n_prompt - pos);
    batch_set_tokens(batch.get(), tokens.data() + pos, n, pos, pos + n == n_prompt);
    const int32_t rc = llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch.get());
    if (rc != 0) {
      throw Napi::Error::New(env, "Prompt decode failed: " + std::to_string(rc));
    }
  }
  const double prompt_ms = ms_since(t_start);

  // Generation.
  const auto t_gen = std::chrono::steady_clock::now();
  std::string text;
  int32_t n_generated = 0;
  std::string stop_reason = "length";
  llama_pos n_pos = n_prompt;
  while (n_generated < max_tokens) {
    llama_token token = llama_sampler_sample(smpl.get(), ctx, -1);
    if (llama_vocab_is_eog(vocab, token)) {
      stop_reason = "eog";
      break;
    }
    text += token_to_piece(vocab, token);
    ++n_generated;

    batch_set_tokens(batch.get(), &token, 1, n_pos, true);
    ++n_pos;
    const int32_t rc = llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch.get());
    if (rc != 0) {
      throw Napi::Error::New(env, "Decode failed: " + std::to_string(rc));
    }
  }
  const double generate_ms = ms_since(t_gen);

  auto result = Napi::Object::New(env);
  result.Set("text", Napi::String::New(env, text));
  result.Set("promptTokens", Napi::Number::New(env, n_prompt));
  result.Set("generatedTokens", Napi::Number::New(env, n_generated));
  result.Set("promptMs", Napi::Number::New(env, prompt_ms));
  result.Set("generateMs", Napi::Number::New(env, generate_ms));
  result.Set("stopReason", Napi::String::New(env, stop_reason));
  return result;
}

Napi::Value free_model(const Napi::CallbackInfo& info) {
  free_handle(unwrap_handle(info));
  return info.Env().Undefined();
}

}  // namespace

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  const char* verbose = std::getenv("LLAMA_WRAPPER_VERBOSE");
  g_verbose = verbose != nullptr && verbose[0] != '\0' && verbose[0] != '0';
  llama_log_set(log_callback, nullptr);
  llama_backend_init();

  exports.Set("init", Napi::Function::New(env, init_model));
  exports.Set("generate", Napi::Function::New(env, generate));
  exports.Set("countTokens", Napi::Function::New(env, count_tokens));
  exports.Set("free", Napi::Function::New(env, free_model));
  return exports;
}

NODE_API_MODULE(llama_node, Init)
