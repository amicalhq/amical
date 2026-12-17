import { Cause, Effect, Exit, Option } from "effect";

import {
  applyPullPages,
  applyPushResults,
  capturePushHeads,
  deactivateOrganizationSyncScopes,
  getPullCursors,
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
          ? this.pushUntilDrained(scopeContext, scopedCapabilities).pipe(
              Effect.andThen(
                this.pullUntilCurrent(scopeContext, scopedCapabilities),
              ),
            )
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
    const pushBatch = (): Effect.Effect<void, SettingsSyncAttemptError> =>
      this.db(() =>
        capturePushHeads(
          context,
          undefined,
          capabilities.collections,
          capabilities,
        ),
      ).pipe(
        Effect.flatMap(({ heads, changed }) => {
          if (changed.length > 0) this.notifyRenderers(changed);
          if (heads.length === 0) return Effect.void;
          return Effect.try({
            try: () => this.buildPushBatch(heads, capabilities),
            catch: (error) =>
              new SettingsSyncContractFailure({
                message:
                  error instanceof Error
                    ? error.message
                    : "Unable to construct a settings sync push batch",
                operation: "push",
                phase: "batch",
                cause: error,
              }),
          }).pipe(
            Effect.flatMap((batch) =>
              this.client
                .push(batch.mutations)
                .pipe(Effect.map((results) => ({ batch, results }))),
            ),
            Effect.flatMap(({ batch, results }) => {
              if (
                results.some(
                  (result) =>
                    result.status === "error" &&
                    result.reason === "unauthorized_scope",
                )
              ) {
                return Effect.fail(
                  new SettingsSyncScopeRejected({
                    message: `Cloud rejected the active ${context.scopeType} sync scope`,
                    context,
                  }),
                );
              }
              return this.db(() =>
                applyPushResults(context, batch.heads, results),
              ).pipe(
                Effect.flatMap((changed) => {
                  if (!changed) return Effect.void;
                  if (changed.length > 0) this.notifyRenderers(changed);
                  return pushBatch();
                }),
              );
            }),
          );
        }),
      );
    return pushBatch();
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

  private buildPushBatch(
    heads: CapturedSyncHead[],
    { maxPushBatch, maxPushBytes, itemLimits }: SyncBootstrap,
  ): { heads: CapturedSyncHead[]; mutations: SyncPushMutation[] } {
    const selectedHeads: CapturedSyncHead[] = [];
    const mutations: SyncPushMutation[] = [];
    let maxCount = maxPushBatch;

    for (const head of heads) {
      maxCount = Math.min(
        maxCount,
        itemLimits?.[head.collection]?.maxPushBatch ?? maxCount,
      );
      if (selectedHeads.length >= maxCount) break;
      const mutation = toPushMutation(head);
      if (pushRequestBytes([...mutations, mutation]) > maxPushBytes) {
        if (mutations.length === 0) {
          throw new Error("Valid singleton sync mutation exceeds server cap");
        }
        break;
      }
      selectedHeads.push(head);
      mutations.push(mutation);
    }

    if (mutations.length === 0) {
      throw new Error("Unable to construct a settings sync push batch");
    }
    return { heads: selectedHeads, mutations };
  }
}
