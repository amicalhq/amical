import { Effect } from "effect";
import { DependencyFailure } from "./service";
import { isDictationError, type DictationError } from "./union";

/**
 * Wrap policy: an expected foreign rejection becomes a typed
 * DependencyFailure; an already-typed value passes through.
 */
export const toDependencyFailure = (cause: unknown): DictationError =>
  isDictationError(cause)
    ? cause
    : new DependencyFailure({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      });

/**
 * Pass-through/die policy: after `Effect.try` or `Effect.tryPromise` without
 * `catch` (the failure holds the thrown value as `cause`), refine by VALUE —
 * a domain variant fails typed, anything else is a programming defect and
 * dies. Never cast around this; a cast silently defeats the die policy.
 */
export const failOrDie = (
  error: unknown,
): Effect.Effect<never, DictationError> =>
  isDictationError(error) ? Effect.fail(error) : Effect.die(error);

/**
 * Promise bridge: fails with the rejected value itself, for callers that give
 * it back to Promise code or check it by class.
 */
export const tryPromiseRaw = <A>(
  work: (signal: AbortSignal) => Promise<A>,
): Effect.Effect<A, unknown> =>
  Effect.tryPromise(work).pipe(Effect.mapError(({ cause }) => cause));
