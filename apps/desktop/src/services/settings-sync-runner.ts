import { Cause, Effect, Exit, Option } from "effect";

import {
  adoptVisibleRows,
  applyPullPages,
  applyPushResults,
  capturePushHeads,
  deactivateOrganizationSyncScopes,
  getLastOutboxSequence,
  getPullCursors,
  hasUnsyncedRows,
  reconcileSyncScopes,
  removeOrganizationSyncScope,
  toPushMutation,
  type CapturedSyncHead,
  type SyncContext,
  type SyncItemRef,
} from "../db/sync";
import { SettingsSyncClient, type SyncBootstrap } from "./settings-sync-client";
import {
  SettingsSyncContractFailure,
  SettingsSyncDependencyFailure,
  SettingsSyncScopeRejected,
  type SettingsSyncAttemptError,
} from "./settings-sync-errors";
import { AccessForbidden } from "../types/errors/cloud-request";
import {
  collectionSupportsScope,
  pushRequestBytes,
  type SyncPushMutation,
} from "../types/settings-sync";

export type SyncClient = Pick<
  SettingsSyncClient,
  "bootstrap" | "pull" | "push"
>;

/** `changed` has the items that a sync changed on this device. */
export type NotifyRenderers = (changed?: readonly SyncItemRef[]) => void;

export type SyncAttemptResult = { rebootstrap: boolean };

type RunSyncDb = <T, E>(effect: Effect.Effect<T, E>) => Effect.Effect<T, E>;

export class SettingsSyncRunner {
  constructor(
    private readonly client: SyncClient,
    private readonly runDb: RunSyncDb,
    private readonly notifyRenderers: NotifyRenderers,
  ) {}

  run(
    context: SyncContext,
  ): Effect.Effect<SyncAttemptResult, SettingsSyncAttemptError> {
    return Effect.gen({ self: this }, function* () {
      const capabilities = yield* this.client.bootstrap(context.accountId);
      const reconciled = yield* this.db(() =>
        reconcileSyncScopes(context.accountId, capabilities.scopes),
      );
      if (!reconciled) return { rebootstrap: false };
      if (reconciled.organizationChanged || reconciled.capabilityChanged) {
        this.notifyRenderers();
      }
      if (capabilities.collections.length === 0) {
        return { rebootstrap: false };
      }

      const syncScope = (
        index: number,
      ): Effect.Effect<SyncAttemptResult, SettingsSyncAttemptError> => {
        const scopeContext = reconciled.contexts[index];
        if (!scopeContext) return Effect.succeed({ rebootstrap: false });
        const scope = capabilities.scopes.find(
          (candidate) =>
            candidate.scopeType === scopeContext.scopeType &&
            candidate.scopeId === scopeContext.scopeId,
        );
        if (!scope) return syncScope(index + 1);

        const scopedCapabilities = {
          ...capabilities,
          collections: capabilities.collections.filter((collection) =>
            collectionSupportsScope(collection, scopeContext.scopeType),
          ),
        };
        if (scopedCapabilities.collections.length === 0)
          return syncScope(index + 1);
        const transfer = scope.canWrite
          ? this.transfer(scopeContext, scopedCapabilities)
          : this.pullUntilCurrent(scopeContext, scopedCapabilities);

        return transfer.pipe(
          Effect.as<SyncAttemptResult>({ rebootstrap: false }),
          Effect.catchCause((cause) => {
            if (!cause.reasons.every(Cause.isFailReason)) {
              return Effect.failCause(cause);
            }
            const failure = Cause.findErrorOption(cause);
            if (Option.isNone(failure)) return Effect.failCause(cause);
            const error = failure.value;
            if (
              error instanceof SettingsSyncScopeRejected &&
              scopeContext.scopeType === "org"
            ) {
              return this.dbSync(() => deactivateOrganizationSyncScopes()).pipe(
                Effect.tap((changed) =>
                  changed
                    ? Effect.sync(() => this.notifyRenderers())
                    : Effect.void,
                ),
                Effect.as<SyncAttemptResult>({ rebootstrap: true }),
              );
            }
            if (
              scopeContext.scopeType === "org" &&
              error instanceof AccessForbidden
            ) {
              return this.db(() =>
                removeOrganizationSyncScope(scopeContext),
              ).pipe(
                Effect.tap((changed) =>
                  changed
                    ? Effect.sync(() => this.notifyRenderers())
                    : Effect.void,
                ),
                Effect.as<SyncAttemptResult>({ rebootstrap: false }),
              );
            }
            return Effect.failCause(cause);
          }),
          Effect.flatMap((result) =>
            result.rebootstrap ? Effect.succeed(result) : syncScope(index + 1),
          ),
        );
      };

      return yield* syncScope(0);
    });
  }

  private transfer(
    context: SyncContext,
    capabilities: SyncBootstrap,
  ): Effect.Effect<void, SettingsSyncAttemptError> {
    const { collections } = capabilities;
    return Effect.gen({ self: this }, function* () {
      // Rows from before the sign-in can be old, and the latest upload of a name
      // wins. So the items of the account come first.
      const hasOldRows =
        context.scopeType === "user" &&
        (yield* this.dbSync(() =>
          hasUnsyncedRows(context.accountId, collections),
        ));
      if (!hasOldRows) yield* this.pushUntilDrained(context, capabilities);
      yield* this.pullUntilCurrent(context, capabilities);
      if (hasOldRows) {
        yield* this.db(() => adoptVisibleRows(context, undefined, collections));
        this.notifyRenderers();
      }
      // The download can queue changes, for example a conflict copy.
      yield* this.pushUntilDrained(context, capabilities);
    });
  }

  private pullUntilCurrent(
    context: SyncContext,
    capabilities: SyncBootstrap,
  ): Effect.Effect<void, SettingsSyncAttemptError> {
    return Effect.gen({ self: this }, function* () {
      const changed: SyncItemRef[] = [];
      const pullPage = (): Effect.Effect<void, SettingsSyncAttemptError> =>
        this.db(() => getPullCursors(context, capabilities.collections)).pipe(
          Effect.flatMap((cursors) => {
            if (cursors === null) return Effect.void;
            return this.client
              .pull(
                context.scopeType,
                context.scopeId,
                cursors,
                capabilities.pullLimit,
                capabilities.itemLimits,
              )
              .pipe(
                Effect.flatMap((page) =>
                  this.db(() => applyPullPages(context, page.collections)).pipe(
                    Effect.flatMap((pageChanges) => {
                      if (!pageChanges) return Effect.void;
                      changed.push(...pageChanges);
                      const hasMore = page.collections.some(
                        (collection) => collection.hasMore,
                      );
                      return hasMore ? pullPage() : Effect.void;
                    }),
                  ),
                ),
              );
          }),
        );

      yield* pullPage().pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (changed.length > 0 && !Exit.hasInterrupts(exit))
              this.notifyRenderers(changed);
          }),
        ),
      );
    });
  }

  private pushUntilDrained(
    context: SyncContext,
    capabilities: SyncBootstrap,
  ): Effect.Effect<void, SettingsSyncAttemptError> {
    return Effect.gen({ self: this }, function* () {
      // Edits during the upload wait for the next run. Otherwise the upload does
      // not end while a person types.
      const lastSequence = yield* this.dbSync(() => getLastOutboxSequence());
      while (true) {
        const { heads, changed } = yield* this.db(() =>
          capturePushHeads(
            context,
            undefined,
            capabilities.collections,
            capabilities,
            lastSequence,
          ),
        );
        if (changed.length > 0) this.notifyRenderers(changed);
        if (heads.length === 0) return;

        for (let remaining = heads; remaining.length > 0; ) {
          const batch = yield* this.nextPushBatch(remaining, capabilities);
          const results = yield* this.client.push(
            batch.map((head) => toPushMutation(head)),
          );
          if (
            results.some(
              (result) =>
                result.status === "error" &&
                result.reason === "unauthorized_scope",
            )
          ) {
            return yield* Effect.fail(
              new SettingsSyncScopeRejected({
                message: `Cloud rejected the active ${context.scopeType} sync scope`,
                context,
              }),
            );
          }
          const changedByPush = yield* this.db(() =>
            applyPushResults(context, batch, results),
          );
          if (!changedByPush) return;
          if (changedByPush.length > 0) this.notifyRenderers(changedByPush);
          remaining = remaining.slice(batch.length);
        }
      }
    });
  }

  private db<T>(
    callback: () => Promise<T>,
  ): Effect.Effect<T, SettingsSyncDependencyFailure> {
    return this.runDb(
      Effect.tryPromise({
        try: callback,
        catch: (error) =>
          new SettingsSyncDependencyFailure({
            message: "Settings sync database operation failed",
            dependency: "database",
            cause: error,
          }),
      }),
    );
  }

  private dbSync<T>(
    callback: () => T,
  ): Effect.Effect<T, SettingsSyncDependencyFailure> {
    return this.runDb(
      Effect.try({
        try: callback,
        catch: (error) =>
          new SettingsSyncDependencyFailure({
            message: "Settings sync database operation failed",
            dependency: "database",
            cause: error,
          }),
      }),
    );
  }

  /** The first changes that fit in one push. */
  private nextPushBatch(
    heads: CapturedSyncHead[],
    { maxPushBatch, maxPushBytes, itemLimits }: SyncBootstrap,
  ): Effect.Effect<CapturedSyncHead[], SettingsSyncContractFailure> {
    const mutations: SyncPushMutation[] = [];
    let maxCount = maxPushBatch;
    for (const head of heads) {
      maxCount = Math.min(
        maxCount,
        itemLimits?.[head.collection]?.maxPushBatch ?? maxCount,
      );
      if (mutations.length >= maxCount) break;
      const mutation = toPushMutation(head);
      if (pushRequestBytes([...mutations, mutation]) > maxPushBytes) break;
      mutations.push(mutation);
    }
    if (mutations.length > 0) {
      // Does not cut a swap, unless the swap alone is larger than a push.
      let end = mutations.length;
      while (heads[end]?.withPrevious) end -= 1;
      return Effect.succeed(heads.slice(0, end || mutations.length));
    }
    return Effect.fail(
      new SettingsSyncContractFailure({
        message: "A sync change is larger than the maximum push size",
        operation: "push",
        phase: "batch",
        cause: null,
      }),
    );
  }
}
