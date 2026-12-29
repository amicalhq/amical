import { describe, expect, it, vi } from "vite-plus/test";
import { Cause, Data, Deferred, Effect, Exit, Fiber, Option } from "effect";

/**
 * Executable probes for the effect semantics the tagged-error model relies
 * on. Each probe pins a library behavior the conversion is designed around;
 * a probe failing after an effect upgrade means the design assumption broke,
 * not the app.
 */

const defectsOf = (cause: Cause.Cause<unknown>): unknown[] =>
  cause.reasons.filter(Cause.isDieReason).map((reason) => reason.defect);

class QuotaExceeded extends Data.TaggedError("QuotaExceeded")<{
  message: string;
  cause?: unknown;
}> {}
class NetworkFailure extends Data.TaggedError("NetworkFailure")<{
  message: string;
}> {}

const isVariant = (e: unknown): e is QuotaExceeded | NetworkFailure =>
  e instanceof QuotaExceeded || e instanceof NetworkFailure;

const failOrDie = (
  e: unknown,
): Effect.Effect<never, QuotaExceeded | NetworkFailure> =>
  isVariant(e) ? Effect.fail(e) : Effect.die(e);

describe("error-model probes (effect semantics)", () => {
  it("P1: Data.TaggedError mechanics — Error subclass, tag, explicit message", () => {
    const v = new QuotaExceeded({ message: "technical detail", cause: "raw" });
    expect(v).toBeInstanceOf(Error);
    expect(v).toBeInstanceOf(QuotaExceeded);
    expect(v._tag).toBe("QuotaExceeded");
    expect(v.message).toBe("technical detail");
    expect(v.name).toBe("QuotaExceeded");
    expect(v.cause).toBe("raw");
  });

  it("P1: without an explicit message the instance has none — the message rule is mandatory", () => {
    class Bare extends Data.TaggedError("Bare")<{ detail?: string }> {}
    const v = new Bare({});
    expect(v.message ?? "").toBe("");
  });

  it("P2: spans preserve the original failure identity", async () => {
    const original = new QuotaExceeded({ message: "span msg" });
    const exit = await Effect.runPromiseExit(
      Effect.fail(original).pipe(Effect.withSpan("probe-span")),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    const cause = Exit.isFailure(exit) ? exit.cause : Cause.empty;
    const failure = Cause.findErrorOption(cause);
    expect(Option.isSome(failure)).toBe(true);
    const value = Option.isSome(failure) ? failure.value : null;
    expect(value).toBe(original);
    expect(value).toBeInstanceOf(QuotaExceeded);
    expect((value as QuotaExceeded)._tag).toBe("QuotaExceeded");
    expect((value as QuotaExceeded).message).toBe("span msg");
  });

  it("P5: try + failOrDie turns a thrown variant into a typed failure", async () => {
    const lifted = Effect.try(() => {
      throw new QuotaExceeded({ message: "disposed" });
    }).pipe(Effect.catch(({ cause }) => failOrDie(cause)));
    const exit = await Effect.runPromiseExit(lifted);
    const failure = Exit.isFailure(exit)
      ? Cause.findErrorOption(exit.cause)
      : Option.none();
    expect(Option.isSome(failure)).toBe(true);
    expect(Option.isSome(failure) ? failure.value : null).toBeInstanceOf(
      QuotaExceeded,
    );
  });

  it("P5: failOrDie sends a non-variant rejection to the defect channel", async () => {
    const lifted = Effect.tryPromise(() =>
      Promise.reject(new TypeError("bug")),
    ).pipe(Effect.catch(({ cause }) => failOrDie(cause)));
    const exit = await Effect.runPromiseExit(lifted);
    const cause = Exit.isFailure(exit) ? exit.cause : Cause.empty;
    expect(Option.isNone(Cause.findErrorOption(cause))).toBe(true);
    expect(defectsOf(cause)[0]).toBeInstanceOf(TypeError);
  });

  it("P6: a finalizer defect turns the typed failure into a defect too", async () => {
    const failure = new QuotaExceeded({ message: "typed" });
    const finalizerBug = new RangeError("finalizer bug");
    const handler = vi.fn(() => Effect.succeed("handled"));
    const mapper = vi.fn(() => "mapped");
    const mixed = Effect.fail(failure).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          throw finalizerBug;
        }),
      ),
    );

    // No typed recovery runs, so a crash in cleanup is never hidden.
    for (const effect of [
      mixed,
      mixed.pipe(Effect.catch(handler)),
      mixed.pipe(Effect.mapError(mapper)),
      Effect.result(mixed),
    ]) {
      const exit = await Effect.runPromiseExit<unknown, unknown>(effect);
      const cause = Exit.isFailure(exit) ? exit.cause : Cause.empty;
      expect(Option.isNone(Cause.findErrorOption(cause))).toBe(true);
      expect(defectsOf(cause)).toEqual([failure, finalizerBug]);
    }
    expect(handler).not.toHaveBeenCalled();
    expect(mapper).not.toHaveBeenCalled();
  });

  it("P7: a sync throw of a tagged error inside Effect.gen is a defect, not a failure", async () => {
    const eff = Effect.gen(function* () {
      const openSession = () => {
        throw new QuotaExceeded({ message: "disposed" });
      };
      openSession();
      yield* Effect.void;
      return "unreachable";
    });
    const exit = await Effect.runPromiseExit(eff);
    const cause = Exit.isFailure(exit) ? exit.cause : Cause.empty;
    expect(Option.isNone(Cause.findErrorOption(cause))).toBe(true);
    expect(defectsOf(cause)[0]).toBeInstanceOf(QuotaExceeded);
  });

  it("P8: an interrupted fiber with a dying finalizer keeps the defect visible in the cause", async () => {
    const finalizerBug = new SyntaxError("finalizer bug on interrupt");
    const gate = Deferred.makeUnsafe<void>();
    const work = Deferred.await(gate).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          throw finalizerBug;
        }),
      ),
    );
    const fiber = Effect.runFork(work);
    fiber.interruptUnsafe(fiber.id);
    const exit = await Effect.runPromise(Fiber.await(fiber));
    const cause = Exit.isFailure(exit) ? exit.cause : Cause.empty;
    expect(Cause.hasInterrupts(cause)).toBe(true);
    expect(Option.isNone(Cause.findErrorOption(cause))).toBe(true);
    expect(defectsOf(cause)).toContain(finalizerBug);
    expect(Cause.hasDies(cause)).toBe(true);
  });

  it("P8: Effect.promise treats a rejection as a defect", async () => {
    const exit = await Effect.runPromiseExit(
      Effect.promise(() => Promise.reject(new EvalError("dependency bug"))),
    );
    const cause = Exit.isFailure(exit) ? exit.cause : Cause.empty;
    expect(Option.isNone(Cause.findErrorOption(cause))).toBe(true);
    expect(defectsOf(cause)[0]).toBeInstanceOf(EvalError);
  });

  it("P8: combine keeps first-occurrence order and deduplicates equal reasons", () => {
    const a = new Error("A");
    const b = new Error("B");
    const cause = Cause.combine(
      Cause.die(a),
      Cause.combine(Cause.die(b), Cause.die(a)),
    );
    expect(defectsOf(cause)).toEqual([a, b]);
  });
});
