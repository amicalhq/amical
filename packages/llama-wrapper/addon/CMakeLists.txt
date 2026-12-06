cmake_minimum_required(VERSION 3.20)
project(llama_node LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

if (APPLE AND NOT CMAKE_OSX_DEPLOYMENT_TARGET)
  set(CMAKE_OSX_DEPLOYMENT_TARGET "14.0" CACHE STRING "Minimum macOS version" FORCE)
endif()

add_definitions(-DNAPI_VERSION=8)

# Static libllama + ggml linked into the one .node file, nothing else.
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_COMMON OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_APP OFF CACHE BOOL "" FORCE)
# The Vulkan backend builds a helper tool as an ExternalProject. Its default
# directory, deep inside the llama.cpp build tree, goes past the Windows
# 260-character path limit that MSBuild has. EP_BASE moves it to <build>/ep.
set_property(DIRECTORY PROPERTY EP_BASE "${CMAKE_BINARY_DIR}/ep")
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../llama.cpp llamacpp EXCLUDE_FROM_ALL)

add_library(llama_node SHARED ${CMAKE_CURRENT_SOURCE_DIR}/addon.cpp)
set_target_properties(llama_node PROPERTIES
  PREFIX ""
  SUFFIX ".node"
  OUTPUT_NAME "llama"
  CXX_VISIBILITY_PRESET hidden
  VISIBILITY_INLINES_HIDDEN ON)

if (CMAKE_CXX_COMPILER_ID MATCHES "Clang" OR CMAKE_CXX_COMPILER_ID STREQUAL "GNU")
  target_compile_options(llama_node PRIVATE -Wall -Wextra -Wno-unused-parameter)
endif()

# llama brings its own include directories and Threads.
target_include_directories(llama_node PRIVATE ${CMAKE_JS_INC})
target_link_libraries(llama_node PRIVATE llama ${CMAKE_JS_LIB})

# On macOS we need to allow undefined symbols for node addon
if (APPLE)
  target_link_options(llama_node PRIVATE "-undefined" "dynamic_lookup")
endif()
