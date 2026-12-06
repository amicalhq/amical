import path from "node:path";
import fs from "node:fs";

const GPU_FIRST_CANDIDATES = ["metal", "openblas", "cuda", "vulkan"] as const;

function candidateDirs(platform: string, arch: string): string[] {
  return [
    ...GPU_FIRST_CANDIDATES.map((tag) => `${platform}-${arch}-${tag}`),
    `${platform}-${arch}`,
    "cpu-fallback",
  ];
}

function bindingPathFor(dir: string): string {
  return path.join(__dirname, "..", "native", dir, "llama.node");
}

function isLoadableError(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ERR_DLOPEN_FAILED"
  );
}

export function loadBinding(): any {
  const { platform, arch } = process;
  const attempted: string[] = [];
  let lastLoadError: unknown = null;

  for (const dir of candidateDirs(platform, arch)) {
    const candidate = bindingPathFor(dir);
    if (!fs.existsSync(candidate)) {
      continue;
    }

    attempted.push(candidate);
    try {
      const mod = require(candidate);
      if (attempted.length > 1) {
        console.warn(
          `[llama-wrapper] loaded fallback binary: ${candidate} (attempted ${attempted.length} candidates)`,
        );
      }

      return mod;
    } catch (error) {
      if (isLoadableError(error)) {
        console.warn(
          `[llama-wrapper] failed to load ${candidate}: ${(error as Error).message}. Trying next candidate...`,
        );
        lastLoadError = error;
        continue;
      }

      throw error;
    }
  }

  if (lastLoadError) {
    const error = new Error(
      `Unable to load llama.node for ${platform}-${arch}. Attempted: ${attempted.join(", ")}`,
      { cause: lastLoadError },
    );
    throw error;
  }

  throw new Error(
    `No suitable llama.node binary found for ${platform}-${arch}`,
  );
}
