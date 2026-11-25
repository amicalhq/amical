#pragma once

#include <stdint.h>

#if defined(_WIN32)
#if defined(WEBRTC_AEC3_BUILDING_DLL)
#define WEBRTC_AEC3_API __declspec(dllexport)
#else
#define WEBRTC_AEC3_API __declspec(dllimport)
#endif
#else
#define WEBRTC_AEC3_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef void WebrtcAec3Handle;
typedef void WebrtcAec3TimedSessionHandle;

typedef enum WebrtcAec3TimedSessionSource {
  WEBRTC_AEC3_TIMED_SESSION_MIC_RAW = 1,
  WEBRTC_AEC3_TIMED_SESSION_SYSTEM = 2,
  WEBRTC_AEC3_TIMED_SESSION_MIC_PROCESSED = 3
} WebrtcAec3TimedSessionSource;

typedef struct WebrtcAec3TimedSessionOutput {
  int32_t source;
  int64_t start_sample_index;
  int32_t sample_count;
  int32_t reserved;
} WebrtcAec3TimedSessionOutput;

WEBRTC_AEC3_API WebrtcAec3Handle * webrtc_aec3_create(int sample_rate_hz, int channels);
WEBRTC_AEC3_API void webrtc_aec3_destroy(WebrtcAec3Handle * handle);

WEBRTC_AEC3_API void webrtc_aec3_analyze_render(
  WebrtcAec3Handle * handle,
  const float * render,
  int frame_count
);

WEBRTC_AEC3_API void webrtc_aec3_process_capture(
  WebrtcAec3Handle * handle,
  const float * capture_in,
  float * capture_out,
  int frame_count
);

WEBRTC_AEC3_API int webrtc_aec3_ingest_render_samples(
  WebrtcAec3Handle * handle,
  const float * render,
  int sample_count
);

WEBRTC_AEC3_API int webrtc_aec3_process_capture_samples(
  WebrtcAec3Handle * handle,
  const float * capture_in,
  int sample_count,
  float * capture_out,
  int output_capacity
);

WEBRTC_AEC3_API int webrtc_aec3_flush_capture(
  WebrtcAec3Handle * handle,
  float * capture_out,
  int output_capacity
);

WEBRTC_AEC3_API void webrtc_aec3_set_stream_delay_ms(
  WebrtcAec3Handle * handle,
  int delay_ms
);

WEBRTC_AEC3_API void webrtc_aec3_reset(WebrtcAec3Handle * handle);

WEBRTC_AEC3_API WebrtcAec3TimedSessionHandle * webrtc_aec3_timed_session_create(
  int sample_rate_hz,
  int channels,
  int microphone_holdback_ms
);

WEBRTC_AEC3_API void webrtc_aec3_timed_session_destroy(
  WebrtcAec3TimedSessionHandle * handle
);

WEBRTC_AEC3_API void webrtc_aec3_timed_session_ingest_microphone(
  WebrtcAec3TimedSessionHandle * handle,
  const float * samples,
  int sample_count,
  int64_t start_sample_index
);

WEBRTC_AEC3_API void webrtc_aec3_timed_session_ingest_render(
  WebrtcAec3TimedSessionHandle * handle,
  const float * samples,
  int sample_count,
  int64_t start_sample_index
);

WEBRTC_AEC3_API void webrtc_aec3_timed_session_finish(
  WebrtcAec3TimedSessionHandle * handle
);

WEBRTC_AEC3_API int webrtc_aec3_timed_session_dequeue_output(
  WebrtcAec3TimedSessionHandle * handle,
  WebrtcAec3TimedSessionOutput * output_info,
  float * output_samples,
  int output_capacity
);

WEBRTC_AEC3_API void webrtc_aec3_timed_session_reset(
  WebrtcAec3TimedSessionHandle * handle
);

WEBRTC_AEC3_API int webrtc_aec3_is_real();

#ifdef __cplusplus
}
#endif
