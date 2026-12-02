import { EventEmitter } from "events";
import { PostHog } from "posthog-node";
import { Effect, Layer } from "effect";
import { machineIdSync } from "node-machine-id";
import { randomUUID } from "crypto";
import * as si from "systeminformation";
import { app } from "electron";
import { logger } from "../main/logger";
import { getSettingsSection, updateSettingsSection } from "../db/app-settings";
import {
  PostHogClientTag,
  SettingsServiceTag,
  AppScopeTag,
} from "../main/runtime/tags";
import { addRelease, step, up } from "../main/runtime/layer-helpers";

export interface SystemInfo {
  // Hardware
  cpu_model: string;
  cpu_cores: number;
  cpu_threads: number;
  cpu_speed_ghz: number;
  memory_total_gb: number;

  // OS
  os_platform: string;
  os_distro: string;
  os_release: string;
  os_arch: string;

  // Graphics
  gpu_model: string;
  gpu_vendor: string;

  // System
  manufacturer: string;
  model: string;
}

/** Time limit for the system info collection. Past it, the collection is
 * reported as timed out; values that come later are still used. */
export const SYSTEM_INFO_TIMEOUT_MS = 10 * 60 * 1000;

export interface IdentifiedUser {
  userId: string;
  email?: string;
  name?: string;
}

/**
 * Emits "system-info-collected" (with the values) when the system info
 * collection finishes, and "system-info-timeout" when it is not in by the
 * time limit. Subscribers check `systemInfo` first: the values can come in
 * before they subscribe.
 */
export class PostHogClient extends EventEmitter {
  readonly posthog: PostHog | null = null;
  private _machineId: string = "";
  private _systemInfo: SystemInfo | null = null;
  private _identifiedUser: IdentifiedUser | null = null;
  private systemInfoTimer: ReturnType<typeof setTimeout> | undefined;
  private _systemInfoDurationMs: number | null = null;

  // Construction goes through Live: the graph is the only thing that may
  // build this service, which also makes single-construction structural.
  private constructor() {
    super();
    const host = process.env.POSTHOG_HOST || __BUNDLED_POSTHOG_HOST;
    const apiKey = process.env.POSTHOG_API_KEY || __BUNDLED_POSTHOG_API_KEY;

    const telemetryEnabled = process.env.TELEMETRY_ENABLED
      ? process.env.TELEMETRY_ENABLED !== "false"
      : __BUNDLED_TELEMETRY_ENABLED;

    if (!host || !apiKey || !telemetryEnabled) {
      logger.main.info(
        "PostHog disabled since either api key or host has not been provided",
      );
      return;
    }

    this.posthog = new PostHog(apiKey, {
      host,
      flushAt: 1,
      flushInterval: 10000,
      enableExceptionAutocapture: true,
      defaultOptIn: false,
    });
  }

  /**
   * The service's layer: dependencies are the yield* lines, initialization
   * is the acquire, teardown registers on the app scope. Composed into
   * AppLive by src/main/runtime/layers.ts.
   */
  static readonly Live: Layer.Layer<
    PostHogClientTag,
    never,
    SettingsServiceTag | AppScopeTag
  > = Layer.effect(
    PostHogClientTag,
    Effect.gen(function* () {
      // Ordering-only: the install-id fallback reads the settings DB, so it
      // must run after settings default-creation/migrations (old init order
      // steps 1 -> 4).
      yield* SettingsServiceTag;
      const appScope = yield* AppScopeTag;
      const client = new PostHogClient();
      // Registered first so PostHog releases last among capturers — and so a
      // failed boot still flushes at cleanup() (crash path).
      yield* addRelease(
        appScope,
        "Shutting down PostHog client...",
        "posthogClient",
        () => client.shutdown(),
      );
      yield* step(() => client.initialize());
      logger.main.info("PostHog client initialized");
      up("posthogClient");
      return client;
    }),
  );

  private async initialize(): Promise<void> {
    this._machineId = await this.resolveDeviceId();
    logger.main.info("Machine ID resolved", { machineId: this._machineId });

    // Not awaited: on some Windows PCs these queries take minutes, and
    // startup must not wait for them. Captures made before the values are
    // in go without them.
    const startedAt = Date.now();
    this.systemInfoTimer = setTimeout(() => {
      logger.main.warn("System information timed out", {
        timeoutMs: SYSTEM_INFO_TIMEOUT_MS,
      });
      this.emit("system-info-timeout");
    }, SYSTEM_INFO_TIMEOUT_MS);
    void this.collectSystemInfo().then((systemInfo) => {
      clearTimeout(this.systemInfoTimer);
      this._systemInfo = systemInfo;
      this._systemInfoDurationMs = Date.now() - startedAt;
      logger.main.info("System information collected", {
        systemInfo,
        durationMs: this._systemInfoDurationMs,
      });
      this.emit("system-info-collected", systemInfo);
    });
  }

  async shutdown(timeout?: number): Promise<void> {
    clearTimeout(this.systemInfoTimer);
    if (!this.posthog) {
      return;
    }

    await this.posthog.shutdown(timeout);
    logger.main.info("PostHog client shut down");
  }

  get machineId(): string {
    return this._machineId;
  }

  get distinctId(): string {
    return this._identifiedUser?.userId || this._machineId;
  }

  get isIdentified(): boolean {
    return !!this._identifiedUser?.userId;
  }

  get identifiedUser(): IdentifiedUser | null {
    return this._identifiedUser;
  }

  get systemInfo(): SystemInfo | null {
    return this._systemInfo;
  }

  /** How long the collection took; null until it is in. */
  get systemInfoDurationMs(): number | null {
    return this._systemInfoDurationMs;
  }

  get personProperties(): Record<string, string> {
    const systemInfo = this._systemInfo;
    return {
      app_version: app.getVersion(),
      app_is_packaged: String(app.isPackaged),
      ...(systemInfo && {
        os_platform: systemInfo.os_platform,
        os_distro: systemInfo.os_distro,
        os_release: systemInfo.os_release,
        os_arch: systemInfo.os_arch,
        cpu_model: systemInfo.cpu_model,
        cpu_cores: String(systemInfo.cpu_cores),
        memory_total_gb: String(systemInfo.memory_total_gb),
        gpu_model: systemInfo.gpu_model,
        gpu_vendor: systemInfo.gpu_vendor,
      }),
      ...(this._machineId && { $device_id: this._machineId }),
    };
  }

  get eventIdentityProperties(): Record<string, string | boolean> {
    return {
      ...(this._machineId && { $device_id: this._machineId }),
      $process_person_profile: this.isIdentified,
      $is_identified: this.isIdentified,
    };
  }

  setIdentifiedUser(userId: string, email?: string, name?: string): void {
    this._identifiedUser = { userId, email, name };
  }

  clearIdentifiedUser(): void {
    this._identifiedUser = null;
  }

  // Reads the OS machine id (sha256 of the hardware guid). On Windows this shells
  // out to reg.exe, which enterprise hardening (AppLocker / GPO) can block — that
  // must never keep the app from starting, so any failure falls back to a stable,
  // persisted per-install id instead of throwing.
  private async resolveDeviceId(): Promise<string> {
    try {
      const id = machineIdSync();
      if (id) {
        return id;
      }
      logger.main.warn(
        "Machine id read returned empty, using install id fallback",
      );
    } catch (error) {
      logger.main.warn("Failed to read machine id, using install id fallback", {
        error,
      });
    }
    return this.getOrCreateInstallId();
  }

  private async getOrCreateInstallId(): Promise<string> {
    const existing = await getSettingsSection("installId");
    if (existing) {
      return existing;
    }
    const installId = randomUUID();
    await updateSettingsSection("installId", installId);
    logger.main.info("Generated fallback install id", { installId });
    return installId;
  }

  private async collectSystemInfo(): Promise<SystemInfo> {
    try {
      const [cpu, mem, osInfo, graphics, system] = await Promise.all([
        si.cpu(),
        si.mem(),
        si.osInfo(),
        si.graphics(),
        si.system(),
      ]);

      return {
        cpu_model: `${cpu.manufacturer} ${cpu.brand}`.trim(),
        cpu_cores: cpu.physicalCores,
        cpu_threads: cpu.cores,
        cpu_speed_ghz: cpu.speed,
        memory_total_gb: Math.round(mem.total / 1073741824),
        os_platform: osInfo.platform,
        os_distro: osInfo.distro,
        os_release: osInfo.release,
        os_arch: osInfo.arch,
        gpu_model: graphics.controllers[0]?.model || "Unknown",
        gpu_vendor: graphics.controllers[0]?.vendor || "Unknown",
        manufacturer: system.manufacturer || "Unknown",
        model: system.model || "Unknown",
      };
    } catch (error) {
      logger.main.error("Failed to collect system info:", error);
      return {
        cpu_model: "Unknown",
        cpu_cores: 0,
        cpu_threads: 0,
        cpu_speed_ghz: 0,
        memory_total_gb: 0,
        os_platform: process.platform,
        os_distro: "Unknown",
        os_release: "Unknown",
        os_arch: process.arch,
        gpu_model: "Unknown",
        gpu_vendor: "Unknown",
        manufacturer: "Unknown",
        model: "Unknown",
      };
    }
  }
}
