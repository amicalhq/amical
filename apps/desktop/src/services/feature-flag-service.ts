import { Effect, Layer, Scope } from "effect";

import { logger } from "../main/logger";
import {
  FeatureFlagServiceTag,
  PostHogClientTag,
  SettingsServiceTag,
  TelemetryServiceTag,
  AppScopeTag,
} from "../main/runtime/tags";
import { addRelease, step, up } from "../main/runtime/layer-helpers";
import type { PostHogClient } from "./posthog-client";
import type { SettingsService } from "./settings-service";

const FLAG_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000; // 1 day
/** How often the cache age is checked. A timer stops while a Mac sleeps, so
 * a 24 h timer can take days of real time; the check uses the real clock. */
const FLAG_REFRESH_CHECK_MS = 60 * 60 * 1000; // 1 hour

export class FeatureFlagService {
  private client: PostHogClient;
  private settingsService: SettingsService;

  private flags: Record<string, string | boolean> = {};
  private payloads: Record<string, unknown> = {};
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private refreshPromise: Promise<void> | null = null;
  /** When the cached flags were fetched (ms); null when never. */
  private lastFetchedAt: number | null = null;
  private readonly listeners = new Set<() => void>();
  /** True after a fetch in this session returned flags. */
  private fetchSucceeded = false;
  /** True when the last fetch sent person properties without the system
   * info, because it was not in yet. */
  private fetchedWithoutSystemInfo = false;

  // Construction goes through Live: the graph is the only thing that may
  // build this service, which also makes single-construction structural.
  private constructor(client: PostHogClient, settingsService: SettingsService) {
    this.client = client;
    this.settingsService = settingsService;
  }

  /**
   * The service's layer: dependencies are the yield* lines, initialization
   * is the acquire, teardown registers on the app scope. Composed into
   * AppLive by src/main/runtime/layers.ts.
   */
  static readonly Live: Layer.Layer<
    FeatureFlagServiceTag,
    never,
    PostHogClientTag | SettingsServiceTag | TelemetryServiceTag | AppScopeTag
  > = Layer.effect(
    FeatureFlagServiceTag,
    Effect.gen(function* () {
      const client = yield* PostHogClientTag;
      const settingsService = yield* SettingsServiceTag;
      // Telemetry sets the PostHog identity during its init; flags must not
      // be evaluated before that (old init order steps 5 -> 6). It is also
      // the identity-change signal subscribed to below.
      const telemetryService = yield* TelemetryServiceTag;
      const appScope = yield* AppScopeTag;
      const service = new FeatureFlagService(client, settingsService);
      yield* addRelease(
        appScope,
        "Shutting down feature flag service...",
        "featureFlagService",
        () => service.shutdown(),
      );
      yield* step(() => service.initialize());
      // Re-evaluate flags whenever the telemetry identity ACTUALLY changed
      // (identify after sign-in, reset after a signed-in logout) — the gate
      // lives in telemetry's auth subscription.
      const onIdentityChanged = () => {
        service.refresh().catch((error) => {
          logger.main.warn("Feature flag refresh after auth change failed", {
            error,
          });
        });
      };
      const onSystemInfoCollected = () => {
        service.refreshWithSystemInfo().catch((error) => {
          logger.main.warn("Feature flag refresh with system info failed", {
            error,
          });
        });
      };
      telemetryService.on("identity-changed", onIdentityChanged);
      client.on("system-info-collected", onSystemInfoCollected);
      // The values can come in before this subscription.
      if (client.systemInfo) onSystemInfoCollected();
      yield* Scope.addFinalizer(
        appScope,
        Effect.sync(() => {
          telemetryService.off("identity-changed", onIdentityChanged);
          client.off("system-info-collected", onSystemInfoCollected);
        }),
      );
      logger.main.info("Feature flag service initialized");
      up("featureFlagService");
      return service;
    }),
  );

  private async initialize(): Promise<void> {
    // Load persisted flags from DB (fast, no network)
    const lastFetchedAt = await this.loadPersistedFlags();
    this.lastFetchedAt = lastFetchedAt
      ? new Date(lastFetchedAt).getTime()
      : null;

    // Background refresh if no cache or cache is stale
    if (this.isStale()) {
      this.refresh().catch((err) => {
        logger.main.error("Startup feature flag refresh failed:", err);
      });
    }

    // Periodic refresh when the cache is over a day old
    this.refreshTimer = setInterval(() => {
      if (!this.isStale()) return;
      this.refresh().catch((err) => {
        logger.main.error("Periodic feature flag refresh failed:", err);
      });
    }, FLAG_REFRESH_CHECK_MS);
  }

  private isStale(): boolean {
    return (
      this.lastFetchedAt === null ||
      Date.now() - this.lastFetchedAt > FLAG_REFRESH_INTERVAL_MS
    );
  }

  /**
   * The system info comes in after startup. If the last fetch went out
   * without it, fetch once more, so flags that target device properties see
   * them.
   */
  private async refreshWithSystemInfo(): Promise<void> {
    // refresh() would join a running fetch: let it finish first, then check
    // whether it had the values.
    while (this.refreshPromise) await this.refreshPromise;
    if (this.fetchedWithoutSystemInfo) await this.refresh();
  }

  async shutdown(): Promise<void> {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  /**
   * Fetch flags from PostHog and update cache + DB.
   * Does NOT depend on telemetry opt-in — flags work regardless.
   */
  async refresh(): Promise<void> {
    if (!this.client.posthog || !this.client.distinctId) {
      return;
    }

    // Deduplicate concurrent refresh calls
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.doRefresh();
    try {
      await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  private async doRefresh(): Promise<void> {
    try {
      const telemetrySettings =
        await this.settingsService.getTelemetrySettings();
      this.fetchedWithoutSystemInfo =
        telemetrySettings.enabled !== false && !this.client.systemInfo;
      const result =
        telemetrySettings.enabled === false
          ? await this.client.posthog!.getAllFlagsAndPayloads(
              this.client.distinctId,
            )
          : await this.client.posthog!.getAllFlagsAndPayloads(
              this.client.distinctId,
              {
                personProperties: this.client.personProperties,
              },
            );
      // The SDK returns empty maps, not an error, when the request fails
      // (network, timeout, flag quota). The project always has active
      // flags, so an empty result is a failure: keep the current flags.
      const flags = result.featureFlags ?? {};
      if (Object.keys(flags).length === 0) {
        logger.main.warn("Feature flag fetch returned no flags, keeping cache");
        return;
      }
      this.flags = flags;
      this.payloads = result.featureFlagPayloads ?? {};
      this.fetchSucceeded = true;
      for (const listener of this.listeners) listener();

      this.lastFetchedAt = Date.now();
      await this.settingsService.setFeatureFlags({
        flags: this.flags,
        payloads: this.payloads,
        lastFetchedAt: new Date(this.lastFetchedAt).toISOString(),
      });

      logger.main.info("Feature flags refreshed", {
        count: Object.keys(this.flags).length,
      });
      logger.main.debug("Feature flags refreshed details", {
        flags: Object.keys(this.flags).map((key) => ({
          key,
          value: this.flags[key],
          payload: this.payloads[key],
        })),
      });
    } catch (err) {
      logger.main.error("Failed to refresh feature flags:", err);
    }
  }

  /** Called after each flag fetch. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getAllFlags(): Record<string, string | boolean> {
    return this.flags;
  }

  getAllPayloads(): Record<string, unknown> {
    return this.payloads;
  }

  /**
   * Returns the flag value and payload.
   */
  async getFlagWithPayload(
    key: string,
  ): Promise<{ value: string | boolean | undefined; payload: unknown }> {
    // A key can be missing because the cache predates it (a flag new in
    // this version). After a fetch in this session succeeded, a missing key
    // means PostHog does not have it: do not fetch again on each read.
    if (!(key in this.flags) && !this.fetchSucceeded) {
      await this.refresh();
    }

    return { value: this.flags[key], payload: this.payloads[key] };
  }

  /**
   * Returns lastFetchedAt if persisted flags were found, null otherwise.
   */
  private async loadPersistedFlags(): Promise<string | null> {
    try {
      const persisted = await this.settingsService.getFeatureFlags();
      if (persisted) {
        this.flags = persisted.flags ?? {};
        this.payloads = persisted.payloads ?? {};
        logger.main.debug("Loaded persisted feature flags", {
          count: Object.keys(this.flags).length,
          lastFetchedAt: persisted.lastFetchedAt,
        });
        return persisted.lastFetchedAt ?? null;
      }
      return null;
    } catch (err) {
      logger.main.error("Failed to load persisted feature flags:", err);
      return null;
    }
  }
}
