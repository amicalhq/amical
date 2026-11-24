import { randomUUID } from "node:crypto";
import { EventEmitter } from "events";
import { globalShortcut } from "electron";
import { SettingsService } from "@/services/settings-service";
import { NativeBridge } from "@/services/platform/native-bridge-service";
import {
  HoldSupport,
  KeyEventPayload,
  HelperEvent,
  ShortcutDescriptor,
  ShortcutsBoundEvent,
} from "@amical/types";
import type { AppSettingsData } from "@/db/schema";
import { getApplicationLocale } from "@/i18n/application-locale";
import { initMainI18n } from "@/i18n/main";
import { logger } from "@/main/logger";
import { getKeyFromKeycode } from "@/utils/keycode-map";
import { isLinux } from "@/utils/platform";
import {
  validateShortcutBindings,
  type ShortcutBindings,
  type ShortcutsConfig,
  type ShortcutType,
  type ValidationResult,
} from "@/utils/shortcut-validation";
import { Effect, Layer } from "effect";
import {
  ShortcutManagerTag,
  SettingsServiceTag,
  NativeBridgeTag,
  RecordingLifecycleTag,
  AppScopeTag,
} from "../runtime/tags";
import { addRelease, step, up } from "../runtime/layer-helpers";
import { watchWindowKeys } from "./window-key-source";

const log = logger.main;
const PRESSED_KEYS_RECHECK_INTERVAL_MS = 10000;
// Chord mode: a hold shortcut with a reliable release stops after this long
// without one, in case the compositor lost it.
const CHORD_HOLD_LIMIT_MS = 60_000;
// Chord mode: how long a shortcut change waits for the system dialog.
const SYSTEM_BIND_WAIT_MS = 5 * 60_000;

// The shortcuts sent to a portal backend, with the label that the system
// dialog shows and how each one is used.
const CHORD_SHORTCUTS = [
  {
    type: "pushToTalk",
    label: "settings.shortcuts.pushToTalk.label",
    kind: "hold",
  },
  { type: "draftMode", label: "settings.shortcuts.draft.label", kind: "hold" },
  {
    type: "toggleRecording",
    label: "settings.shortcuts.handsFree.label",
    kind: "tap",
  },
  {
    type: "pasteLastTranscript",
    label: "settings.shortcuts.pasteLastTranscript.label",
    kind: "tap",
  },
  { type: "newNote", label: "settings.shortcuts.newNote.label", kind: "tap" },
] as const;

type SystemShortcutIds = NonNullable<AppSettingsData["systemShortcutIds"]>;
type ShortcutBindFailure = ShortcutsBoundEvent["payload"]["failed"][number];

/** One key set's identity, independent of key order. */
function chordKey(keyCodes: number[]): string {
  return [...keyCodes].sort((a, b) => a - b).join("+");
}

interface KeyInfo {
  keyCode: number;
  timestamp: number;
}

export class ShortcutManager extends EventEmitter {
  private activeKeys = new Map<number, KeyInfo>();
  // Timestamp of the last DELIVERED key-up (handleKeyUp). A resync trigger
  // whose key-down predates this means the user released something after
  // pressing it — the held set collapsed by release, and a resync completing
  // that collapse must not be evaluated as a press.
  private lastDeliveredKeyUpAt = 0;
  private shortcuts: ShortcutsConfig = {
    pushToTalk: [],
    toggleRecording: [],
    pasteLastTranscript: [],
    newNote: [],
    draftMode: [],
  };
  private settingsService: SettingsService;
  // Null on Linux when the helper is missing: no hotkeys, settings still work.
  private nativeBridge: NativeBridge | null;
  private shortcutMutationChain: Promise<void> = Promise.resolve();
  private isRecordingShortcut: boolean = false;
  private recheckInFlight = false;
  // A resync requested while another was in flight (set = request pending;
  // triggerKeyCode set = it was driven by a real key-down, with that key-down's
  // time captured at request time). One follow-up runs once the in-flight
  // recheck settles, giving the queued key-down a fresh snapshot + OS sample.
  private pendingRecheck:
    | { triggerKeyCode?: number; triggerDownAt?: number }
    | undefined;
  private recheckInterval: NodeJS.Timeout | null = null;
  private exactMatchState = {
    toggleRecording: false,
    pasteLastTranscript: false,
    newNote: false,
  };

  // PTT activates on an exact match but stays active while every PTT key remains
  // held (subset). This hysteresis keeps a transient extra key — e.g. the Space
  // that upgrades PTT→toggle — from dropping and re-asserting PTT, which would
  // fire a phantom press and stop a hands-free session.
  private pttActive = false;

  // Whether the active PTT session was engaged via the "draft" binding (i.e. the
  // draft chord is currently exactly held). Recomputed live each evaluation, so a
  // draft chord that is a superset of plain PTT (e.g. Fn+Ctrl over Fn) still tags
  // as draft even if the base key lands a tick before the rest. recording-manager
  // reads this (latched per session) to send the instruct preset.
  private pttDraftActive = false;

  // Chord mode (Linux portal shortcuts): the latest bind says which hold
  // shortcuts get a reliable release. The hold that engaged PTT, if any.
  private chordHoldReliable = new Map<string, boolean>();
  private chordHold: { id: string; reliable: boolean } | null = null;
  private chordHoldTimer: NodeJS.Timeout | null = null;
  // Chord mode: the shortcut id of each key set. The system keeps the first
  // key that it stored for an id, so a changed key set gets a new id (one
  // system dialog) and an unchanged one keeps its id (no dialog).
  private systemIds: SystemShortcutIds = {};
  // A shortcut change made in Amical waits for the system's answer.
  private systemBindWaiter: {
    ids: Set<string>;
    finish: (failure: ShortcutBindFailure | null) => void;
  } | null = null;
  // Chord mode recording: the keys held in Amical's windows, and the keys of
  // an Amical shortcut that the system took before the window saw them.
  private stopWindowKeys: (() => void) | null = null;
  private windowKeys: number[] = [];
  private grabbedKeys: number[] = [];

  // Generic command kill-switch (the onboarding wizard sets it: on while the
  // wizard is open, off while a dictation try-it step is on screen). While
  // suppressed, command emissions are dropped HERE at the source so no
  // consumer needs its own check; raw key-state events (activeKeysChanged)
  // keep flowing for UIs that read key state (the shortcut screen's keycaps,
  // the shortcut recorder). PTT is masked to "not pressed" rather than
  // skipped so the matcher's latch keeps tracking the keyboard and a mid-hold
  // suppression flip still delivers a release on the next key event.
  private commandsSuppressed = false;

  // While a Draft review window is open, Enter routes to Insert (and is masked
  // by the native helper) instead of reaching the focused app. Set by
  // the recording lifecycle in lockstep with the pending draft.
  private draftActive = false;

  // Construction goes through Live: the graph is the only thing that may
  // build this manager, which also makes single-construction structural.
  private constructor(
    settingsService: SettingsService,
    nativeBridge: NativeBridge | null,
  ) {
    super();
    this.settingsService = settingsService;
    this.nativeBridge = nativeBridge;
  }

  /**
   * Whether global shortcuts can work. macOS and Windows always have them.
   * Linux needs a helper that reports a key input mode.
   */
  shortcutsAvailable(): boolean {
    if (!this.nativeBridge) return false;
    if (!isLinux()) return true;
    const capabilities = this.nativeBridge.getHelperCapabilities();
    return !!capabilities && capabilities.keyInputMode !== "none";
  }

  /**
   * Chord mode facts for the Shortcuts page: whether the system binds the
   * shortcuts, and which hold shortcuts get a reliable release.
   */
  systemShortcutSupport(): {
    systemShortcuts: boolean;
    holdSupport: HoldSupport;
  } {
    return {
      systemShortcuts: this.isChordMode(),
      holdSupport:
        this.nativeBridge?.getHelperCapabilities()?.holdSupport ?? "any",
    };
  }

  setCommandsSuppressed(suppressed: boolean) {
    this.commandsSuppressed = suppressed;
  }

  setDraftActive(active: boolean) {
    this.draftActive = active;
  }

  /**
   * The manager's layer: dependencies are the yield* lines, initialization
   * is the acquire, teardown registers on the app scope. Composed into
   * AppLive by src/main/runtime/layers.ts.
   */
  static readonly Live: Layer.Layer<
    ShortcutManagerTag,
    never,
    SettingsServiceTag | NativeBridgeTag | RecordingLifecycleTag | AppScopeTag
  > = Layer.effect(
    ShortcutManagerTag,
    Effect.gen(function* () {
      const settingsService = yield* SettingsServiceTag;
      const nativeBridge = yield* NativeBridgeTag;
      const recordingLifecycle = yield* RecordingLifecycleTag;
      const appScope = yield* AppScopeTag;
      const manager = new ShortcutManager(settingsService, nativeBridge);
      yield* addRelease(
        appScope,
        "Cleaning up shortcut manager...",
        "shortcutManager",
        () => manager.cleanup(),
      );
      yield* step(() => manager.initialize());
      // Connect the hotkey stream into the recording lifecycle.
      yield* Effect.sync(() => recordingLifecycle.bindShortcutManager(manager));
      logger.main.info("Shortcut manager initialized");
      up("shortcutManager");
      return manager;
    }),
  );

  /**
   * Test-only escape hatch: a raw, UNINITIALIZED instance for unit tests
   * that drive key events against internals directly. Production
   * construction goes through Live.
   */
  static createForTests(
    settingsService: SettingsService,
    nativeBridge: NativeBridge,
  ): ShortcutManager {
    return new ShortcutManager(settingsService, nativeBridge);
  }

  private async initialize() {
    await this.loadShortcuts();
    if (!this.nativeBridge) {
      log.warn("No native helper: global shortcuts are unavailable");
      return;
    }
    void this.resyncNativeHelper(this.nativeBridge, "startup");
    this.setupEventListeners(this.nativeBridge);
    this.startPeriodicRecheck();
  }

  private async loadShortcuts() {
    try {
      const shortcuts = await this.settingsService.getShortcuts();
      this.shortcuts = shortcuts;
      if (isLinux()) {
        this.systemIds =
          (await this.settingsService.getSystemShortcutIds()) ?? {};
      }
      log.info("Shortcuts loaded", { shortcuts });
    } catch (error) {
      log.error("Failed to load shortcuts", { error });
    }
  }

  /**
   * Sync the configured shortcuts to the native helper for key consumption.
   * This tells the native helper which key combinations to consume
   * (prevent default behavior like cursor movement for arrow keys).
   *
   * The helper consumes a key only when a full chord is exactly held, and only
   * on key-down, except Fn on macOS (see SetShortcutsParamsSchema). Both groups
   * are matched identically now; the split (push-to-talk/draft vs
   * toggle/paste/new-note) is retained only as this grouping and may be
   * collapsed later. Empty chords are dropped. Returns whether the helper took
   * the list.
   */
  private async syncShortcutsToNative(): Promise<boolean> {
    if (!this.nativeBridge) return false;
    try {
      const subsetChords = [
        ...this.shortcuts.pushToTalk,
        ...this.shortcuts.draftMode,
      ].filter((chord) => chord.length > 0);
      const exactChords = [
        ...this.shortcuts.toggleRecording,
        ...this.shortcuts.pasteLastTranscript,
        ...this.shortcuts.newNote,
      ].filter((chord) => chord.length > 0);
      const synced = await this.nativeBridge.setShortcuts({
        subsetChords,
        exactChords,
        // A portal backend binds each shortcut by id with the compositor.
        ...(isLinux() && { shortcuts: await this.shortcutDescriptors() }),
      });
      log.info("Shortcuts synced to native helper");
      return synced;
    } catch (error) {
      log.error("Failed to sync shortcuts to native helper", { error });
      return false;
    }
  }

  /** One descriptor per configured chord, with its stored shortcut id. */
  private async shortcutDescriptors(): Promise<ShortcutDescriptor[]> {
    await this.refreshSystemIds();
    const i18n = await initMainI18n(getApplicationLocale());
    return CHORD_SHORTCUTS.flatMap(({ type, label, kind }) =>
      this.shortcuts[type].flatMap((keyCodes, index) =>
        keyCodes.length === 0
          ? []
          : [
              {
                // refreshSystemIds gave every chord an id.
                id: this.systemIdOf(type, keyCodes)!,
                keyCodes,
                label:
                  index === 0
                    ? i18n.t(label)
                    : `${i18n.t(label)} (${index + 1})`,
                kind,
              },
            ],
      ),
    );
  }

  /**
   * Gives each configured chord a shortcut id, drops the ids of chords that
   * are gone, and stores the result when it changed. Returns the new ids.
   *
   * A new id is random, not made from the keys: KDE stores a cancelled id
   * with no key, so a retry with the same keys needs an id it has not seen.
   */
  private async refreshSystemIds(): Promise<string[]> {
    const added: string[] = [];
    let dropped = false;
    const next: SystemShortcutIds = {};
    for (const { type } of CHORD_SHORTCUTS) {
      const known = this.systemIds[type] ?? {};
      const ids: Record<string, string> = {};
      for (const keyCodes of this.shortcuts[type]) {
        if (keyCodes.length === 0) continue;
        const key = chordKey(keyCodes);
        ids[key] = known[key] ?? `${type}:${randomUUID().slice(0, 8)}`;
        if (!known[key]) added.push(ids[key]);
      }
      if (Object.keys(known).some((key) => !ids[key])) dropped = true;
      if (Object.keys(ids).length > 0) next[type] = ids;
    }
    this.systemIds = next;
    if (added.length > 0 || dropped) {
      try {
        await this.settingsService.setSystemShortcutIds(next);
      } catch (error) {
        log.error("Failed to store the system shortcut ids", { error });
      }
    }
    return added;
  }

  private systemIdOf(type: ShortcutType, keyCodes: number[]) {
    return this.systemIds[type]?.[chordKey(keyCodes)];
  }

  /** Chord mode: the system binds the shortcuts (Linux portal shortcuts). */
  private isChordMode(): boolean {
    return (
      isLinux() &&
      this.nativeBridge?.getHelperCapabilities()?.keyInputMode === "chord"
    );
  }

  /**
   * Resolves with the first failure of `ids` in the system's answer, or null
   * when all of them are bound (or after SYSTEM_BIND_WAIT_MS).
   */
  private waitForSystemBind(
    ids: Set<string>,
  ): Promise<ShortcutBindFailure | null> {
    this.systemBindWaiter?.finish(null);
    return new Promise((resolve) => {
      const finish = (failure: ShortcutBindFailure | null) => {
        clearTimeout(timer);
        this.systemBindWaiter = null;
        resolve(failure);
      };
      const timer = setTimeout(() => {
        log.warn("No answer from the system shortcut dialog");
        finish(null);
      }, SYSTEM_BIND_WAIT_MS);
      this.systemBindWaiter = { ids, finish };
    });
  }

  async reloadShortcuts() {
    await this.loadShortcuts();
    this.syncShortcutsToNative(); // fire-and-forget
  }

  /**
   * Sync the "allow injected keys" preference to the native helper.
   *
   * Windows only in effect: when enabled, the Windows helper stops filtering
   * third-party injected keystrokes (LLKHF_INJECTED), so keys from remote
   * desktop / KVM switches / virtual keyboards / key remappers can drive
   * shortcut matching. The helper always ignores its OWN injected events
   * regardless. The macOS helper accepts this call and no-ops. Called on init
   * and whenever the preference is toggled.
   */
  async syncAllowInjectedKeysToNative() {
    if (!this.nativeBridge) return;
    try {
      const { allowInjectedKeys } = await this.settingsService.getPreferences();
      await this.nativeBridge.setAllowInjectedKeys(allowInjectedKeys);
      log.info("Allow-injected-keys synced to native helper", {
        allowInjectedKeys,
      });
    } catch (error) {
      log.error("Failed to sync allow-injected-keys to native helper", {
        error,
      });
    }
  }

  /**
   * Gated entry point for recheckPressedKeys (which see for the full
   * contract): skipped entirely while the shortcut recorder is capturing.
   * Routine callers — the periodic sweep, the superset trigger, the
   * recorder-exit cleanup — come through here.
   */
  async maybeRecheckPressedKeys(
    triggerKeyCode?: number,
    triggerDownAt?: number,
  ): Promise<void> {
    // Gate: while the shortcut recorder is capturing, do not prune. The OS
    // sample is poisonable by injected events that bypass our hook (see
    // getEngagedChordKeys for the mechanism), so a prune can fake a release
    // of a genuinely-held key — and the recorder consumes the raw
    // activeKeysChanged stream while DEFINING a new chord, so there is no
    // key set to scope an exemption to: any held key may be part of the
    // capture, and the only safe policy is no pruning at all. The
    // capture-time prunes that must run anyway (recorder start drain, queued
    // refires) call recheckPressedKeys directly — they land while
    // checkShortcuts is suppressed, so they can only prune, never fire.
    // (The latched PTT chord is protected by a key-level filter at
    // prune-apply time in recheckPressedKeys instead, so rechecks keep running
    // during dictation sessions.)
    if (this.isRecordingShortcut) {
      return;
    }

    return this.recheckPressedKeys(triggerKeyCode, triggerDownAt);
  }

  /**
   * Recheck currently pressed keys against OS truth.
   * Clears stale keys locally to avoid stuck states.
   *
   * Ungated: routine callers go through maybeRecheckPressedKeys; only the
   * prunes that must run while the capture gate is up (recorder start drain,
   * queued refires) call this directly.
   *
   * Self-recovery: when a key-down-driven recheck prunes stale keys and the
   * triggering key SURVIVES the prune (see triggerSurvived below), the prune
   * is evaluated as that key-down — a PTT press that was masked by a stuck key
   * latches as if the stuck key had never been there. The periodic sweep, or a
   * trigger that was itself pruned, evaluates as a key-up and never latches.
   *
   * Known residual (deliberate trade-off): if an extra key genuinely held at
   * the trigger key-down is released DURING this recheck and that key-up is
   * MISSED, the prune collapses to the exact PTT set and latches a press the
   * user produced by release. A single later OS sample cannot distinguish
   * "already stale at press time" from "went stale just after" — the event
   * that would tell us is missed by definition. We accept it because it needs
   * an event miss to coincide with this sub-700ms window, the user is then
   * physically holding the exact PTT chord having just pressed the PTT key,
   * and the win — masked presses registering at all — is the common
   * stuck-key support case. The RPC timeout hard-bounds the window (700ms,
   * see NativeBridge.recheckPressedKeys); a slower answer is discarded.
   *
   * Single flight: at most one recheck is in flight, so at most one latch
   * authority exists at a time and it acts on the freshest sample we have.
   * Requests that land mid-flight queue the latest key-down trigger and
   * refire once settled. recheckInFlight MUST be cleared in `finally`: the
   * bridge always settles (700ms timeout, reject-on-crash, helper-unavailable
   * short-circuit) so this cannot deadlock, but clearing only on success
   * would wedge rechecks after a single timeout.
   */
  private async recheckPressedKeys(
    triggerKeyCode?: number,
    triggerDownAt?: number,
  ): Promise<void> {
    // Capture the trigger's key-down time at request time: KeyInfo.timestamp
    // is refreshed by auto-repeat key-downs, and a refresh mid-recheck must
    // not re-order the trigger after a later delivered key-up (which would
    // turn a key-up collapse into a phantom press).
    const triggerPressedAt =
      triggerDownAt ??
      (triggerKeyCode === undefined
        ? undefined
        : this.activeKeys.get(triggerKeyCode)?.timestamp);

    if (this.recheckInFlight) {
      // A key-down always records its trigger, overwriting an earlier one
      // (latest intent wins — in a clean event stream it is the final
      // key-down of a chord that latches it, so the most recent press is the
      // faithful attribution); a passive request never downgrades a pending
      // key-down. Overwriting is safe because a trigger is EVIDENCE of a
      // recent press, not an instruction to latch: a latch additionally
      // requires the post-prune set to be exactly the PTT chord with the
      // trigger inside it, so a slot stolen by a non-PTT key can only fail
      // the guards and degrade to key-up semantics. The worst case is a lost
      // recovery (the masked press needs one re-press) — never a phantom.
      if (triggerKeyCode !== undefined || this.pendingRecheck === undefined) {
        this.pendingRecheck = {
          triggerKeyCode,
          triggerDownAt: triggerPressedAt,
        };
      }
      return;
    }

    const pressedKeyCodes = this.getActiveKeys();
    if (pressedKeyCodes.length === 0 || !this.nativeBridge) {
      return;
    }

    const requestStartedAt = Date.now();
    this.recheckInFlight = true;

    try {
      const result = await this.nativeBridge.recheckPressedKeys({
        pressedKeyCodes,
      });
      const staleKeyCodes = result.staleKeyCodes ?? [];

      // Never prune a key of an engaged chord. While the user holds it, the
      // OS sample is poisonable by injected events, and pruning an engaged
      // chord key would truncate a PTT recording (latch break) or oscillate
      // an edge chord into a phantom re-fire (prune → auto-repeat re-add →
      // false rising edge). Computed at apply time against CURRENT state, so
      // a recheck in flight when the chord engaged is still filtered;
      // protection ends the moment a delivered key-up disengages the chord.
      // Non-chord keys stay prunable so a stale key can't block the
      // toggle-stop exact match mid-session.
      const engagedChordKeys = this.getEngagedChordKeys();

      const keysToClear: number[] = [];
      for (const keyCode of staleKeyCodes) {
        const keyInfo = this.activeKeys.get(keyCode);
        if (!keyInfo) continue;
        if (keyInfo.timestamp > requestStartedAt) {
          continue;
        }
        if (engagedChordKeys.has(keyCode)) {
          continue;
        }
        keysToClear.push(keyCode);
      }

      // The trigger key-down is honored only when OS truth vouches for it:
      // its key was in the snapshot we asked about, wasn't pruned, is still
      // held, and no key-up was DELIVERED after it went down (per the time
      // captured at request) — a chord collapsing via a delivered release
      // must never read as a press.
      const triggerSurvived =
        triggerKeyCode !== undefined &&
        triggerPressedAt !== undefined &&
        this.activeKeys.has(triggerKeyCode) &&
        pressedKeyCodes.includes(triggerKeyCode) &&
        !keysToClear.includes(triggerKeyCode) &&
        this.lastDeliveredKeyUpAt < triggerPressedAt;

      if (keysToClear.length > 0) {
        this.removeActiveKeys(keysToClear, triggerSurvived);
        log.info("Cleared stale pressed keys after recheck", {
          staleKeyCodes: keysToClear,
        });
      } else if (triggerSurvived) {
        // Nothing to prune, but a validated key-down drove this recheck and
        // an earlier prune may have already cleared the keys that masked it
        // at press time — re-evaluate the clean state as that key-down.
        this.checkShortcuts(true);
      }
    } catch (error) {
      log.warn("Failed to recheck pressed keys", { error });
    } finally {
      this.recheckInFlight = false;
      const pending = this.pendingRecheck;
      this.pendingRecheck = undefined;
      if (pending) {
        // Always refire ungated. When capturing, the queued request is the
        // recorder-start drain or predates capture — both exist to prune so
        // the recorder can arm, and checkShortcuts is suppressed, so the
        // prune is silent (routing through the gate would drop the one
        // start-of-capture drain whenever capture began mid-recheck). When
        // not capturing, the gate is open and would fall through anyway.
        void this.recheckPressedKeys(
          pending.triggerKeyCode,
          pending.triggerDownAt,
        );
      }
    }
  }

  /**
   * Keys of every chord that delivered events say is currently engaged.
   * OS-sample prunes must never act against an engaged chord: injected
   * events (PowerToys-class remappers, our own masking/paste SendInput)
   * update the OS key table without ever reaching our hook, so a
   * physically-held chord key can read as released. Each shortcut type
   * contributes via its own engagement signal: PTT via the latch (pttActive
   * sustains on a subset, so exact-match would drop protection the moment an
   * extra key joins mid-hold), edge shortcuts via their exact-match state
   * (true exactly while the full chord is held). When an edge chord is
   * exactly held, activeKeys contains only chord keys, so this never shields
   * a stale extra from pruning.
   *
   * Known residual, evaluated and ACCEPTED: mid-chord (pressing a multi-key
   * chord slowly) nothing is engaged yet, so a poisoned sweep landing in the
   * inter-key gap can prune a held chord key. Odds are ~gap/10s per slow
   * press, only with an injector resident; on Windows the held modifier's
   * auto-repeat re-adds it within one typematic delay and that repeat
   * key-down can complete the latch itself. Worst case is a late or retried
   * press start — never a truncated recording.
   */
  private getEngagedChordKeys(): Set<number> {
    const keys = new Set<number>();
    const activeKeys = this.getActiveKeys();
    const addMatchingKeys = (
      bindings: ShortcutBindings,
      matches: (binding: number[]) => boolean,
    ) => {
      for (const binding of bindings) {
        if (!matches(binding)) continue;
        for (const key of binding) keys.add(key);
      }
    };

    if (this.pttActive) {
      addMatchingKeys(
        [...this.shortcuts.pushToTalk, ...this.shortcuts.draftMode],
        (binding) => this.allHeld(binding, activeKeys),
      );
    }
    if (this.exactMatchState.toggleRecording) {
      addMatchingKeys(this.shortcuts.toggleRecording, (binding) =>
        this.isExactMatch(binding, activeKeys),
      );
    }
    if (this.exactMatchState.pasteLastTranscript) {
      addMatchingKeys(this.shortcuts.pasteLastTranscript, (binding) =>
        this.isExactMatch(binding, activeKeys),
      );
    }
    if (this.exactMatchState.newNote) {
      addMatchingKeys(this.shortcuts.newNote, (binding) =>
        this.isExactMatch(binding, activeKeys),
      );
    }
    return keys;
  }

  /**
   * Replace one action's shortcut bindings with full validation.
   * Serializes the complete mutation so each validation and merge sees the
   * result of the previous write, and native updates are applied in order.
   */
  setShortcutBindings(
    type: ShortcutType,
    bindings: ShortcutBindings,
  ): Promise<ValidationResult> {
    return this.enqueueShortcutMutation(() =>
      this.applyShortcutBindings(type, bindings),
    );
  }

  // Run shortcut writes one at a time, in order; a failed write does not
  // block the next one.
  private enqueueShortcutMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const run = this.shortcutMutationChain.then(mutation);
    this.shortcutMutationChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async applyShortcutBindings(
    type: ShortcutType,
    bindings: ShortcutBindings,
  ): Promise<ValidationResult> {
    const chordMode = this.isChordMode();
    const result = validateShortcutBindings({
      candidateBindings: bindings,
      candidateType: type,
      shortcutsByType: this.shortcuts,
      platform: process.platform,
      systemShortcuts: chordMode,
    });

    if (!result.valid) {
      return result;
    }

    // Persist to settings
    const previousShortcuts = this.shortcuts;
    const updatedShortcuts = {
      ...this.shortcuts,
      [type]: bindings,
    };
    await this.settingsService.setShortcuts(updatedShortcuts);

    // Update internal state
    this.shortcuts = updatedShortcuts;
    log.info("Shortcut bindings updated", { type, bindings });

    const error = await this.syncChangedShortcuts(previousShortcuts);
    return error ? { valid: false, error } : result;
  }

  /**
   * Sends changed shortcuts to the native helper; the caller has stored them.
   *
   * Chord mode: a new key set gets a new id, which the system shows in its
   * dialog. This waits for the answer; without approval it restores
   * `previousShortcuts` (the system now has none for this session) and returns
   * the error to show.
   */
  private async syncChangedShortcuts(
    previousShortcuts: ShortcutsConfig,
  ): Promise<ValidationResult["error"]> {
    const previousSystemIds = this.systemIds;
    let systemAnswer: Promise<ShortcutBindFailure | null> | null = null;
    if (this.isChordMode()) {
      const newIds = await this.refreshSystemIds();
      if (newIds.length > 0) {
        systemAnswer = this.waitForSystemBind(new Set(newIds));
      }
    }

    // A helper that did not take the list binds it when it starts; do not wait
    // for that.
    const synced = await this.syncShortcutsToNative();
    if (!synced) this.systemBindWaiter?.finish(null);

    const failure = systemAnswer ? await systemAnswer : null;
    if (!failure) return undefined;

    log.warn("The system did not bind the new shortcuts; restoring", {
      id: failure.id,
      reason: failure.reason,
    });
    // The old keys keep their old ids, which the system binds silently.
    await this.settingsService.setShortcuts(previousShortcuts);
    await this.settingsService.setSystemShortcutIds(previousSystemIds);
    this.shortcuts = previousShortcuts;
    this.systemIds = previousSystemIds;
    await this.syncShortcutsToNative();
    return {
      key:
        failure.reason === "dismissed" || failure.reason === "denied"
          ? "settings.shortcuts.toast.systemDialogClosed"
          : "settings.shortcuts.toast.systemShortcutFailed",
    };
  }

  /**
   * Replace every action's bindings with the platform defaults in one write.
   * Runs on the same chain as setShortcutBindings. The defaults are valid as a
   * set, so it skips per-binding validation (a per-action reset could clash
   * with a custom binding on another action). Not valid when the system
   * refused the defaults (chord mode); the old shortcuts are back then.
   */
  resetShortcutsToDefaults(): Promise<ValidationResult> {
    return this.enqueueShortcutMutation(async () => {
      const previousShortcuts = this.shortcuts;
      this.shortcuts = await this.settingsService.resetShortcuts();
      log.info("Shortcuts reset to defaults", { shortcuts: this.shortcuts });
      const error = await this.syncChangedShortcuts(previousShortcuts);
      return error ? { valid: false, error } : { valid: true };
    });
  }

  setIsRecordingShortcut(isRecording: boolean) {
    this.isRecordingShortcut = isRecording;
    // Chord mode: the helper sees no keys; read them from Amical's windows.
    this.stopWindowKeys?.();
    this.stopWindowKeys = null;
    this.windowKeys = [];
    this.grabbedKeys = [];
    if (isRecording && this.isChordMode()) {
      this.stopWindowKeys = watchWindowKeys((keys) => {
        this.windowKeys = keys;
        this.emitRecordingKeys();
      });
    }
    if (isRecording) {
      this.exactMatchState.toggleRecording = false;
      this.exactMatchState.pasteLastTranscript = false;
      this.exactMatchState.newNote = false;
      this.pttActive = false;
      // The shortcut recorder ignores keys held before recording started and
      // arms only once the active set drains to empty. A stale key (missed
      // key-up) would block arming until the periodic sweep prunes it — prune
      // now instead. Passive (no trigger key-down), so it can never latch PTT,
      // and checkShortcuts is skipped while recording anyway. Ungated: the
      // capture flag is already set, and this start-of-capture drain is the
      // one prune that must run during capture.
      void this.recheckPressedKeys();
    } else {
      // Capture gated the sweep; clean anything that went stale during it (a
      // stale just-recorded key would otherwise eat its next press via the
      // wasActive dedup in addActiveKey). The prune lands after the RPC,
      // unsuppressed — if it collapses the held set onto an existing edge
      // chord, that chord fires. Evaluated and ACCEPTED: same harm class,
      // rarity (requires a mid-capture missed key-up), and one-shot shape as
      // the accepted stale-key + chord-completion fire; preventing it took
      // deferred flag-drop machinery (.finally + a generation token) that
      // produced a real bug of its own (a stale finally clobbering a quickly
      // re-opened capture session) plus two documented timing corners — the
      // mechanism cost more than the bug.
      void this.maybeRecheckPressedKeys();
    }
    log.info("Shortcut recording state changed", { isRecording });
  }

  private setupEventListeners(nativeBridge: NativeBridge) {
    nativeBridge.on("helperEvent", (event: HelperEvent) => {
      switch (event.type) {
        case "keyDown":
          this.handleKeyDown(event.payload);
          break;
        case "keyUp":
          this.handleKeyUp(event.payload);
          break;
        case "shortcutActivated":
          this.handleChordEdge(event.payload.id, true);
          break;
        case "shortcutDeactivated":
          this.handleChordEdge(event.payload.id, false);
          break;
        case "shortcutsBound":
          this.handleShortcutsBound(event.payload);
          break;
        case "capabilitiesChanged":
          // The Linux helper learned more after its first answer (for
          // example, the desktop portal started late).
          void this.resyncNativeHelper(nativeBridge, "capabilities changed");
          break;
      }
    });
    // Each helper start (also a crash restart) emits "ready", and the new
    // process has none of the old one's state. The boot "ready" fires before
    // this subscribes; if not, the re-sync only repeats the initial sync.
    nativeBridge.on("ready", () => {
      void this.resyncNativeHelper(nativeBridge, "helper started");
    });
  }

  /**
   * Push all helper state to a new helper process. Each push logs its own
   * failure.
   */
  private async resyncNativeHelper(nativeBridge: NativeBridge, reason: string) {
    log.info("Re-syncing native helper state", { reason });
    // The Linux helper reports what this session allows; ask first.
    if (isLinux()) await nativeBridge.refreshHelperCapabilities();
    await this.syncShortcutsToNative();
    await this.syncAllowInjectedKeysToNative();
    if (this.draftActive) {
      await nativeBridge.setDraftEnterCapture(true);
    }
  }

  private handleShortcutsBound(payload: ShortcutsBoundEvent["payload"]) {
    if (payload.pending) {
      log.info("Waiting for the system shortcut dialog");
      return;
    }
    this.chordHoldReliable = new Map(
      payload.bound.map(({ id, holdReliable }) => [id, holdReliable]),
    );
    log.info("System shortcuts bound", {
      bound: payload.bound.map(({ id }) => id),
      failed: payload.failed.map(({ id, reason }) => ({ id, reason })),
    });
    // An answer for an older list names none of the waited-for ids.
    const waiter = this.systemBindWaiter;
    if (!waiter) return;
    const failure = payload.failed.find(({ id }) => waiter.ids.has(id));
    if (failure) {
      waiter.finish(failure);
    } else if (
      [...waiter.ids].every((id) => payload.bound.some((b) => b.id === id))
    ) {
      waiter.finish(null);
    }
  }

  // Chord mode: the compositor reports bound shortcuts by id.
  private handleChordEdge(id: string, down: boolean) {
    const type = id.slice(0, id.indexOf(":"));
    if (this.isRecordingShortcut) {
      if (this.stopWindowKeys) this.recordGrabbedShortcut(id, down);
      return;
    }
    if (type === "pushToTalk" || type === "draftMode") {
      this.handleChordHold(id, type === "draftMode", down);
      return;
    }
    if (!down || this.commandsSuppressed) return;
    if (type === "toggleRecording") this.emit("toggle-recording-triggered");
    if (type === "pasteLastTranscript") {
      this.emit("paste-last-transcript-triggered");
    }
    if (type === "newNote") this.emit("open-notes-window-triggered");
  }

  // While recording, the system takes the keys of an Amical shortcut before
  // the window sees them; its Activated stands in for them, so that the
  // recorder sees the whole chord (and validation names the conflict).
  private recordGrabbedShortcut(id: string, down: boolean) {
    const keyCodes = CHORD_SHORTCUTS.flatMap(({ type }) =>
      this.shortcuts[type].filter((keys) => this.systemIdOf(type, keys) === id),
    )[0];
    this.grabbedKeys = down && keyCodes ? keyCodes : [];
    this.emitRecordingKeys();
  }

  private emitRecordingKeys() {
    this.emit("activeKeysChanged", [
      ...new Set([...this.windowKeys, ...this.grabbedKeys]),
    ]);
  }

  // A hold shortcut with a reliable release is push to talk; without one it
  // toggles. A press while one is engaged stops it: the second tap, or a
  // press after a release that the compositor lost.
  private handleChordHold(id: string, draft: boolean, down: boolean) {
    if (!down) {
      if (this.chordHold?.id === id && this.chordHold.reliable) {
        this.endChordHold();
      }
      return;
    }
    if (this.chordHold) {
      this.endChordHold();
      return;
    }
    const reliable = this.chordHoldReliable.get(id) === true;
    this.chordHold = { id, reliable };
    this.pttActive = true;
    this.pttDraftActive = draft;
    this.emit("ptt-state-changed", !this.commandsSuppressed);
    if (reliable) {
      this.chordHoldTimer = setTimeout(() => {
        log.warn("No release for a held system shortcut; stopping", { id });
        this.endChordHold();
      }, CHORD_HOLD_LIMIT_MS);
    }
  }

  private endChordHold() {
    if (this.chordHoldTimer) clearTimeout(this.chordHoldTimer);
    this.chordHoldTimer = null;
    this.chordHold = null;
    this.pttActive = false;
    this.pttDraftActive = false;
    this.emit("ptt-state-changed", false);
  }

  private startPeriodicRecheck() {
    if (this.recheckInterval) {
      return;
    }

    this.recheckInterval = setInterval(() => {
      void this.maybeRecheckPressedKeys();
    }, PRESSED_KEYS_RECHECK_INTERVAL_MS);
  }

  private stopPeriodicRecheck() {
    if (!this.recheckInterval) {
      return;
    }
    clearInterval(this.recheckInterval);
    this.recheckInterval = null;
  }

  private handleKeyDown(payload: KeyEventPayload) {
    const keyCode = this.getKeycodeFromPayload(payload);
    if (!this.isKnownKeycode(keyCode)) {
      return;
    }
    // ESC is not a configurable chord — emit a dedicated dismiss signal and do
    // not track it in activeKeys (it must not perturb chord/superset matching).
    if (getKeyFromKeycode(keyCode) === "Escape") {
      this.emit("escape-pressed");
      return;
    }
    // While a draft review is open, Enter routes to Insert (and is masked by the
    // native helper); like ESC, don't track it in activeKeys / chord matching.
    if (this.draftActive) {
      const keyName = getKeyFromKeycode(keyCode);
      if (keyName === "Enter" || keyName === "KeypadEnter") {
        this.emit("enter-pressed");
        return;
      }
    }
    this.addActiveKey(keyCode);
  }

  private handleKeyUp(payload: KeyEventPayload) {
    const keyCode = this.getKeycodeFromPayload(payload);
    if (!this.isKnownKeycode(keyCode)) {
      return;
    }
    this.removeActiveKey(keyCode);
  }

  private addActiveKey(keyCode: number) {
    const wasActive = this.activeKeys.has(keyCode);
    this.activeKeys.set(keyCode, { keyCode, timestamp: Date.now() });
    if (!wasActive) {
      this.emitActiveKeysChanged();
      this.checkShortcuts(true, keyCode);
    }
  }

  private removeActiveKey(keyCode: number) {
    if (this.activeKeys.delete(keyCode)) {
      this.lastDeliveredKeyUpAt = Date.now();
      this.emitActiveKeysChanged();
      this.checkShortcuts(false);
    }
  }

  // `triggeredByKeyDown` carries the origin of the prune through to shortcut
  // evaluation: a prune whose triggering key-down survived it is evaluated as
  // that key-down (self-recovery — an unmasked PTT match may latch); a passive
  // prune — the periodic sweep, or a trigger that was itself pruned — as a
  // key-up. A key-up prune still releases a latched PTT whose own key was
  // pruned (rescuing a recording stuck on a missed key-up) and still fires
  // edge shortcuts it frees.
  private removeActiveKeys(keyCodes: number[], triggeredByKeyDown: boolean) {
    let changed = false;
    for (const keyCode of keyCodes) {
      if (this.activeKeys.delete(keyCode)) {
        changed = true;
      }
    }
    if (changed) {
      this.emitActiveKeysChanged();
      this.checkShortcuts(triggeredByKeyDown);
    }
  }

  private emitActiveKeysChanged() {
    this.emit("activeKeysChanged", this.getActiveKeys());
  }

  getActiveKeys(): number[] {
    return Array.from(this.activeKeys.keys());
  }

  // `triggerKeyCode` is set only when this evaluation is driven by a real
  // key-down (handleKeyDown → addActiveKey); it identifies the pressed key so
  // a superset-triggered resync can verify the key survived the prune before
  // treating that prune as a key-down.
  private checkShortcuts(isKeyDown: boolean, triggerKeyCode?: number) {
    // Skip shortcut detection when recording shortcuts
    if (this.isRecordingShortcut) {
      return;
    }

    // Snapshot the active keys once; every matcher below reads the same set.
    const activeKeys = this.getActiveKeys();

    // Check PTT shortcuts. Normal and Draft binding lists are handled inside
    // the matcher (it owns the pttActive latch and live pttDraftActive flag).
    // Draft is NOT a separate event: it rides the same ptt-state-changed edge,
    // only tagged. Suppression only masks the EMITTED level to false, so a
    // mid-hold flip still delivers a release.
    const isPTTPressed = this.isPTTShortcutPressed(isKeyDown, activeKeys);
    this.emit("ptt-state-changed", isPTTPressed && !this.commandsSuppressed);

    // Toggle/paste/newNote are edge shortcuts (one-shot on the exact-match rising
    // edge); they deliberately don't take isKeyDown — a stray edge there is rare and
    // harmless, unlike PTT where a phantom press stops an active session.

    // Check toggle recording shortcut. Edge state is tracked even while
    // suppressed so lifting suppression mid-hold can't fire a stale rising
    // edge (same for the edge shortcuts below).
    const toggleMatch = this.isToggleRecordingShortcutPressed(activeKeys);
    if (
      toggleMatch &&
      !this.exactMatchState.toggleRecording &&
      !this.commandsSuppressed
    ) {
      this.emit("toggle-recording-triggered");
    }
    this.exactMatchState.toggleRecording = toggleMatch;

    // Check paste last transcript shortcut
    const pasteMatch = this.isPasteLastTranscriptShortcutPressed(activeKeys);
    if (
      pasteMatch &&
      !this.exactMatchState.pasteLastTranscript &&
      !this.commandsSuppressed
    ) {
      this.emit("paste-last-transcript-triggered");
    }
    this.exactMatchState.pasteLastTranscript = pasteMatch;

    // Check open notes window shortcut
    const newNoteMatch = this.isNewNoteShortcutPressed(activeKeys);
    if (
      newNoteMatch &&
      !this.exactMatchState.newNote &&
      !this.commandsSuppressed
    ) {
      this.emit("open-notes-window-triggered");
    }
    this.exactMatchState.newNote = newNoteMatch;

    // If the held set strictly contains a shortcut, the extra key(s) may be
    // stuck from a missed key-up — which would block exact-match shortcuts from
    // ever firing. Resync against OS truth to prune anything no longer
    // physically held; the prune re-runs checkShortcuts, letting a freed exact
    // match fire. Deliberately stateless — fire on EVERY real key-down in this
    // state (edge-tracking "only when the superset newly arises" missed stale
    // keys whenever a later key completed a different shortcut). The cost is
    // bounded: the single-flight guard coalesces bursts to one RPC per
    // round-trip, auto-repeats never reach here (wasActive in addActiveKey),
    // and plain typing isn't a superset of modifier-style shortcuts. The prune
    // path passes no triggerKeyCode, so a prune can never chain into another
    // resync.
    if (
      triggerKeyCode !== undefined &&
      this.isStrictSupersetOfAnyShortcut(activeKeys)
    ) {
      void this.maybeRecheckPressedKeys(triggerKeyCode);
    }
  }

  // True when every key of some configured shortcut is held *and* at least one
  // extra key is also down (a strict superset). Empty shortcuts are ignored.
  private isStrictSupersetOfAnyShortcut(activeKeys: number[]): boolean {
    return Object.values(this.shortcuts)
      .flatMap((bindings) => bindings)
      .some(
        (keys) =>
          keys.length > 0 &&
          activeKeys.length > keys.length &&
          this.allHeld(keys, activeKeys),
      );
  }

  // True when every shortcut key is currently held (extra keys allowed).
  private allHeld(keys: number[], activeKeys: number[]): boolean {
    return keys.every((keyCode) => activeKeys.includes(keyCode));
  }

  // True when exactly the shortcut keys are held — no extra keys.
  private isExactMatch(keys: number[], activeKeys: number[]): boolean {
    return keys.length === activeKeys.length && this.allHeld(keys, activeKeys);
  }

  // PTT accepts normal and Draft binding lists. Start only on a key-down that
  // EXACTLY matches one chord (never latch on a key-up collapse). Sustain while
  // any PTT or Draft chord remains fully held, which also permits a seamless
  // handoff when the user holds a second binding before releasing the first.
  // Draft is preferred when the current exact chord belongs to that list.
  private isPTTShortcutPressed(
    isKeyDown: boolean,
    activeKeys: number[],
  ): boolean {
    const pttBindings = this.shortcuts.pushToTalk;
    const draftBindings = this.shortcuts.draftMode;
    const allBindings = [...pttBindings, ...draftBindings];
    const exactDraft = draftBindings.some((binding) =>
      this.isExactMatch(binding, activeKeys),
    );
    const exactPtt = pttBindings.some((binding) =>
      this.isExactMatch(binding, activeKeys),
    );

    if (allBindings.length === 0) {
      this.pttActive = false;
      this.pttDraftActive = false;
      return false;
    }

    if (this.pttActive) {
      this.pttActive = allBindings.some((binding) =>
        this.allHeld(binding, activeKeys),
      );
    } else if (isKeyDown && (exactDraft || exactPtt)) {
      this.pttActive = true;
    }

    // Tag (live): is the draft chord exactly held right now?
    this.pttDraftActive = this.pttActive && exactDraft;

    return this.pttActive;
  }

  /**
   * Whether the current PTT session is engaged via the draft binding. Read by
   * recording-manager at chunk time and latched per session, so a draft chord
   * that is a superset of plain PTT tags correctly regardless of key order.
   */
  public isPTTDraftActive(): boolean {
    return this.pttDraftActive;
  }

  private isToggleRecordingShortcutPressed(activeKeys: number[]): boolean {
    return this.shortcuts.toggleRecording.some((binding) =>
      this.isExactMatch(binding, activeKeys),
    );
  }

  private isPasteLastTranscriptShortcutPressed(activeKeys: number[]): boolean {
    return this.shortcuts.pasteLastTranscript.some((binding) =>
      this.isExactMatch(binding, activeKeys),
    );
  }

  private isNewNoteShortcutPressed(activeKeys: number[]): boolean {
    return this.shortcuts.newNote.some((binding) =>
      this.isExactMatch(binding, activeKeys),
    );
  }

  private getKeycodeFromPayload(payload: KeyEventPayload): number {
    return payload.keyCode;
  }

  private isKnownKeycode(keyCode: number): boolean {
    return getKeyFromKeycode(keyCode) !== undefined;
  }

  // Register/unregister global shortcuts (for non-Swift platforms)
  registerGlobalShortcuts() {
    // This can be implemented for Windows/Linux using Electron's globalShortcut
    // For now, we rely on Swift bridge for macOS
  }

  unregisterAllShortcuts() {
    globalShortcut.unregisterAll();
  }

  cleanup() {
    this.unregisterAllShortcuts();
    this.stopPeriodicRecheck();
    if (this.chordHoldTimer) clearTimeout(this.chordHoldTimer);
    this.removeAllListeners();
    this.activeKeys.clear();
  }
}
