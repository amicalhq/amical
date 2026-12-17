import {
  SyncBootstrapResponseSchema,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
  type SyncCanonicalItem,
} from "@amical/api-contracts/apps/v1";
import { Cause, Effect } from "effect";

import type { AuthService } from "./auth-service";
import {
  SettingsSyncContractFailure,
  SettingsSyncDependencyFailure,
  type SettingsSyncClientError,
  type SettingsSyncOperation,
} from "./settings-sync-errors";
import {
  getAmicalClientHeaders,
  getCoreApiUrl,
  getUserAgent,
} from "../utils/http-client";
import {
  AuthenticationRequired,
  CloudNetworkFailure,
  decodeCloudHttpFailure,
} from "../types/errors/cloud-request";
import { SETTINGS_SYNC_COLLECTIONS } from "../constants/sync-collections";
import {
  SettingsSyncPullRequestSchema,
  SettingsSyncPushRequestSchema,
  largeItemLimits,
  syncKeyOf,
  type LargeItemLimits,
  type SyncPushMutation,
} from "../types/settings-sync";
import type {
  CanonicalSyncItem,
  PullCollectionCursor,
  PushSyncResult,
} from "../db/sync";
import type { SyncCollection, SyncScopeType } from "../db/schema";

export interface SyncBootstrap {
  scopes: SyncBootstrapScope[];
  collections: SyncCollection[];
  maxPushBatch: number;
  maxPushBytes: number;
  pullLimit: number;
  /** Only for collections with large items. */
  itemLimits?: Partial<Record<SyncCollection, LargeItemLimits>>;
}

export interface SyncBootstrapScope {
  scopeType: SyncScopeType;
  scopeId: string;
  role: string | null;
  canWrite: boolean;
  latestSyncVersion: number;
}

export interface SyncPullCollectionPage {
  collection: SyncCollection;
  items: CanonicalSyncItem[];
  cursor: number;
  hasMore: boolean;
}

export interface SyncPullPage {
  collections: SyncPullCollectionPage[];
}

// The response schemas ignore unknown fields, so an item from a newer app is
// not an error. They do not have the blank-key rule.
function parseCanonicalItem(
  item: SyncCanonicalItem,
  collection: SyncCollection,
): CanonicalSyncItem {
  if (item.collection !== collection)
    throw new Error("Sync item collection does not match the request");
  if (syncKeyOf(collection, item.payload)?.trim() === "")
    throw new Error(`${collection} key must not be blank`);
  return item as CanonicalSyncItem;
}

export class SettingsSyncClient {
  constructor(private readonly authService: AuthService) {}

  bootstrap(
    accountId: string,
  ): Effect.Effect<SyncBootstrap, SettingsSyncClientError> {
    return Effect.gen({ self: this }, function* () {
      const raw = yield* this.requestJson(
        "bootstrap",
        "/apps/v1/sync/bootstrap",
        {},
      );
      return yield* Effect.try({
        try: () => {
          const body = SyncBootstrapResponseSchema.parse(raw);
          if (!body.capabilities.oneScopePerPush) {
            throw new Error("Bootstrap must allow one scope per push");
          }
          const userScope = body.scopes.find(
            (scope) =>
              scope.scopeType === "user" &&
              scope.scopeId === accountId &&
              scope.canWrite,
          );
          if (!userScope) {
            throw new Error("Bootstrap omitted the active writable user scope");
          }
          const organizationScopes = body.scopes.filter(
            (scope) => scope.scopeType === "org",
          );
          if (organizationScopes.length > 1) {
            throw new Error(
              "Bootstrap advertised more than one active organization",
            );
          }
          const advertisedCollections = new Set(body.capabilities.collections);
          const collections = SETTINGS_SYNC_COLLECTIONS.filter((collection) =>
            advertisedCollections.has(collection),
          );
          // The server advertises the limits of a collection under its name.
          const advertisedLimits: NonNullable<SyncBootstrap["itemLimits"]> =
            body.capabilities;
          const itemLimits = Object.fromEntries(
            collections.map((collection) => [
              collection,
              largeItemLimits(collection, advertisedLimits[collection]),
            ]),
          );

          return {
            scopes: [userScope, ...organizationScopes],
            collections,
            itemLimits,
            maxPushBatch: body.capabilities.maxPushBatch,
            maxPushBytes: body.capabilities.maxPushBytes,
            pullLimit: Math.min(
              body.capabilities.defaultPullLimit,
              body.capabilities.maxPullLimit,
            ),
          };
        },
        catch: (error) => this.contractFailure("bootstrap", "response", error),
      });
    });
  }

  pull(
    scopeType: SyncScopeType,
    scopeId: string,
    cursors: readonly PullCollectionCursor[],
    limit: number,
    itemLimits: SyncBootstrap["itemLimits"] = {},
  ): Effect.Effect<SyncPullPage, SettingsSyncClientError> {
    return Effect.gen({ self: this }, function* () {
      const url = yield* Effect.try({
        try: () => {
          const request = SettingsSyncPullRequestSchema.parse({
            scopeType,
            scopeId,
            collections: cursors.map(({ collection, cursor }) => ({
              collection,
              cursor,
              limit: Math.min(
                limit,
                itemLimits[collection]?.maxPullLimit ?? limit,
              ),
            })),
          });
          const url = getCoreApiUrl("/apps/v1/sync/pull");
          url.searchParams.set("scopeType", request.scopeType);
          url.searchParams.set("scopeId", request.scopeId);
          url.searchParams.set(
            "collections",
            JSON.stringify(request.collections),
          );
          return url;
        },
        catch: (error) => this.contractFailure("pull", "request", error),
      });
      const response = yield* this.requestJson("pull", url, {});

      return yield* Effect.try({
        try: () => {
          const raw = SyncPullResponseSchema.parse(response);
          if (raw.scopeType !== scopeType || raw.scopeId !== scopeId) {
            throw new Error("Pull response scope does not match request");
          }

          if (raw.collections.length !== cursors.length) {
            throw new Error("Pull response collections do not match request");
          }
          const collections = cursors.map(
            ({ collection, cursor: inputCursor }): SyncPullCollectionPage => {
              const block = raw.collections.find(
                (candidate) => candidate.collection === collection,
              );
              if (!block) throw new Error("Pull response omitted a collection");
              const { cursor, hasMore } = block;
              let previousVersion = inputCursor;
              const items = block.items.map((item) => {
                if (item.syncVersion <= previousVersion) {
                  throw new Error("Pull items are not strictly cursor ordered");
                }
                previousVersion = item.syncVersion;
                return parseCanonicalItem(item, collection);
              });
              if (cursor !== previousVersion) {
                throw new Error("Pull cursor does not match the last item");
              }
              return { collection, items, cursor, hasMore };
            },
          );
          // A full page of one collection can leave no space for another. But a
          // reply without any item would repeat the same request forever.
          if (
            collections.some((page) => page.hasMore) &&
            collections.every((page) => page.items.length === 0)
          ) {
            throw new Error("Pull response cannot make cursor progress");
          }
          return { collections };
        },
        catch: (error) => this.contractFailure("pull", "response", error),
      });
    });
  }

  push(
    mutations: SyncPushMutation[],
  ): Effect.Effect<PushSyncResult[], SettingsSyncClientError> {
    return Effect.gen({ self: this }, function* () {
      const request = yield* Effect.try({
        try: () => SettingsSyncPushRequestSchema.parse({ mutations }),
        catch: (error) => this.contractFailure("push", "request", error),
      });
      const response = yield* this.requestJson("push", "/apps/v1/sync/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });

      return yield* Effect.try({
        try: () => {
          const raw = SyncPushResponseSchema.parse(response);
          if (raw.results.length !== mutations.length) {
            throw new Error(
              "Push response result count does not match request",
            );
          }

          return raw.results.map((result, index) => {
            const mutation = mutations[index];
            if (result.syncId !== mutation.syncId) {
              throw new Error(
                "Push response result identity does not match request",
              );
            }
            if (result.status === "ok") {
              if (
                mutation.expectedSyncVersion !== null &&
                (result.syncVersion < mutation.expectedSyncVersion ||
                  (result.applied &&
                    result.syncVersion <= mutation.expectedSyncVersion))
              ) {
                throw new Error(
                  "Push success returned an invalid sync version",
                );
              }
              return result;
            }
            if (result.status === "error") return result;

            const canonical = result.canonical
              ? parseCanonicalItem(result.canonical, mutation.collection)
              : null;
            if (canonical && canonical.syncId !== result.syncId) {
              throw new Error(
                "Conflict canonical identity does not match result",
              );
            }
            const conflictingItem = result.conflictingItem
              ? parseCanonicalItem(result.conflictingItem, mutation.collection)
              : undefined;
            if (
              result.reason === "duplicate_key_conflict" &&
              syncKeyOf(mutation.collection, mutation.payload) === null
            ) {
              throw new Error("Duplicate conflict for an item without a key");
            }
            if (
              result.reason === "duplicate_key_conflict" &&
              !conflictingItem
            ) {
              throw new Error("Duplicate conflict omitted the winning item");
            }
            if (
              result.reason === "duplicate_key_conflict" &&
              conflictingItem &&
              (conflictingItem.syncId === result.syncId ||
                conflictingItem.payload === null ||
                syncKeyOf(
                  conflictingItem.collection,
                  conflictingItem.payload,
                ) !== syncKeyOf(mutation.collection, mutation.payload))
            ) {
              throw new Error(
                "Duplicate conflict winner does not match request key",
              );
            }
            if (result.reason === "version_conflict" && conflictingItem) {
              throw new Error("Version conflict included an unrelated item");
            }
            if (
              result.reason === "version_conflict" &&
              ((mutation.expectedSyncVersion === null && canonical === null) ||
                (mutation.expectedSyncVersion !== null &&
                  canonical !== null &&
                  canonical.syncVersion <= mutation.expectedSyncVersion))
            ) {
              throw new Error(
                "Version conflict returned a non-conflicting version",
              );
            }
            if (
              result.reason === "duplicate_key_conflict" &&
              ((mutation.expectedSyncVersion === null && canonical !== null) ||
                (mutation.expectedSyncVersion !== null &&
                  canonical?.syncVersion !== mutation.expectedSyncVersion))
            ) {
              throw new Error(
                "Duplicate conflict canonical does not match base",
              );
            }
            return { ...result, canonical, conflictingItem };
          });
        },
        catch: (error) => this.contractFailure("push", "response", error),
      });
    });
  }

  private requestJson(
    operation: SettingsSyncOperation,
    path: string | URL,
    init: RequestInit,
  ): Effect.Effect<unknown, SettingsSyncClientError> {
    return Effect.gen({ self: this }, function* () {
      const token = yield* this.authService.getIdToken().pipe(
        Effect.catchCause((cause) =>
          Effect.failCause(
            Cause.map(
              cause,
              (error) =>
                new SettingsSyncDependencyFailure({
                  message:
                    "Unable to read the settings sync authentication token",
                  dependency: "authentication",
                  cause: error,
                }),
            ),
          ),
        ),
      );
      if (!token) {
        return yield* Effect.fail(
          new AuthenticationRequired({
            message: "Sign in required",
            meta: { httpStatus: 401 },
          }),
        );
      }

      const requestController = new AbortController();
      return yield* Effect.gen({ self: this }, function* () {
        const url = yield* Effect.try({
          try: () => (typeof path === "string" ? getCoreApiUrl(path) : path),
          catch: (error) => this.contractFailure(operation, "request", error),
        });
        const response = yield* Effect.tryPromise({
          try: () =>
            fetch(url, {
              ...init,
              signal: requestController.signal,
              headers: {
                "User-Agent": getUserAgent(),
                ...getAmicalClientHeaders(),
                ...init.headers,
                Authorization: `Bearer ${token}`,
              },
            }),
          catch: (error) =>
            new CloudNetworkFailure({
              message:
                error instanceof Error
                  ? error.message
                  : "Settings sync network request failed",
              cause: error,
            }),
        });
        if (!response.ok) {
          const body = yield* Effect.promise(async () => {
            try {
              return await response.json();
            } catch {
              return undefined;
            }
          });
          return yield* Effect.fail(
            decodeCloudHttpFailure({
              status: response.status,
              statusText: response.statusText,
              body,
              fallbackMessage: `Settings sync request failed with ${response.status}`,
              retryAfter: response.headers?.get("Retry-After") ?? undefined,
            }),
          );
        }
        return yield* Effect.tryPromise({
          try: () => response.json(),
          catch: (error) => this.contractFailure(operation, "response", error),
        });
      }).pipe(
        Effect.onInterrupt(() => Effect.sync(() => requestController.abort())),
      );
    });
  }

  private contractFailure(
    operation: SettingsSyncOperation,
    phase: "request" | "response",
    cause: unknown,
  ): SettingsSyncContractFailure {
    return new SettingsSyncContractFailure({
      message:
        cause instanceof Error
          ? cause.message
          : `Invalid settings sync ${phase}`,
      operation,
      phase,
      cause,
    });
  }
}
