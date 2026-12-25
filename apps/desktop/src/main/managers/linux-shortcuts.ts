import { randomUUID } from "node:crypto";
import type {
  HelperEvent,
  HoldSupport,
  ShortcutDescriptor,
  ShortcutsBoundEvent,
} from "@amical/types";
import type { AppSettingsData } from "@/db/schema";
import { getApplicationLocale } from "@/i18n/application-locale";
import { initMainI18n } from "@/i18n/main";
import { logger } from "@/main/logger";
import type { NativeBridge } from "@/services/platform/native-bridge-service";
import type { SettingsService } from "@/services/settings-service";
import type {
  ShortcutsConfig,
  ShortcutType,
  ValidationResult,
} from "@/utils/shortcut-validation";
import { watchWindowKeys } from "./window-key-source";

const log = logger.main;
// A hold shortcut with a reliable release stops after this long without one,
// in case the compositor lost it.
const HOLD_LIMIT_MS = 60_000;
// How long a shortcut change waits for the system dialog.
const BIND_WAIT_MS = 5 * 60_000;

// The shortcuts sent to a portal backend, with the label that the system
// dialog shows.
const SHORTCUT_LABELS = [
  { type: "pushToTalk", label: "settings.shortcuts.pushToTalk.label" },
  { type: "draftMode", label: "settings.shortcuts.draft.label" },
  { type: "toggleRecording", label: "settings.shortcuts.handsFree.label" },
  {
    type: "pasteLastTranscript",
    label: "settings.shortcuts.pasteLastTranscript.label",
  },
  { type: "newNote", label: "settings.shortcuts.newNote.label" },
] as const;

type SystemShortcutIds = NonNullable<AppSettingsData["systemShortcutIds"]>;
type BindFailure = ShortcutsBoundEvent["payload"]["failed"][number];

/** One key set's identity, independent of key order. */
function chordKey(keyCodes: number[]): string {
  return [...keyCodes].sort((a, b) => a - b).join("+");
}

/** What the Linux part needs from the ShortcutManager. */
export interface LinuxShortcutsHost {
  getShortcuts(): ShortcutsConfig;
  setShortcuts(shortcuts: ShortcutsConfig): void;
  /** Sends the shortcuts to the helper; false when it did not take them. */
  sync(): Promise<boolean>;
  /** Sends all state to the helper again. */
  resync(reason: string): void;
  setPtt(active: boolean, draft: boolean): void;
  emitCommand(
    event:
      | "toggle-recording-triggered"
      | "paste-last-transcript-triggered"
      | "open-notes-window-triggered",
  ): void;
  /** The keys held while the user records a shortcut. */
  emitRecordingKeys(keys: number[]): void;
}

/**
 * The Linux part of the ShortcutManager: the helper's capabilities, and chord
 * mode. In chord mode (portal shortcuts, on Wayland) the helper sees no keys:
 * the system binds each shortcut by id, after a dialog, and reports presses
 * and releases by id.
 */
export class LinuxShortcuts {
  // The latest bind says which hold shortcuts get a reliable release. The
  // hold that engaged PTT, if any.
  private holdReliable = new Map<string, boolean>();
  private hold: { id: string; reliable: boolean } | null = null;
  private holdTimer: NodeJS.Timeout | null = null;
  // The shortcut id of each key set. The system keeps the first key that it
  // stored for an id, so a changed key set gets a new id (one system dialog)
  // and an unchanged one keeps its id (no dialog).
  private ids: SystemShortcutIds = {};
  // A shortcut change made in Amical waits for the system's answer.
  private bindWaiter: {
    ids: Set<string>;
    finish: (failure: BindFailure | null) => void;
  } | null = null;
  // While the user records a shortcut: the keys held in Amical's windows, and
  // the keys of an Amical shortcut that the system took before the window saw
  // them.
  private isRecording = false;
  private stopWindowKeys: (() => void) | null = null;
  private windowKeys: number[] = [];
  private grabbedKeys: number[] = [];
  // A language change needs a restart, so one instance is enough.
  private i18n: ReturnType<typeof initMainI18n> | null = null;

  constructor(
    private readonly settingsService: SettingsService,
    // Null when the helper is missing: no shortcuts, settings still work.
    private readonly nativeBridge: NativeBridge | null,
    private readonly host: LinuxShortcutsHost,
  ) {}

  async load(): Promise<void> {
    this.ids = (await this.settingsService.getSystemShortcutIds()) ?? {};
  }

  /** The helper reports what this session allows; ask before each sync. */
  async refreshCapabilities(): Promise<void> {
    await this.nativeBridge?.refreshHelperCapabilities();
  }

  /** Whether the helper has a key input mode in this session. */
  available(): boolean {
    const capabilities = this.nativeBridge?.getHelperCapabilities();
    return !!capabilities && capabilities.keyInputMode !== "none";
  }

  isChordMode(): boolean {
    return this.nativeBridge?.getHelperCapabilities()?.keyInputMode === "chord";
  }

  holdSupport(): HoldSupport {
    return this.nativeBridge?.getHelperCapabilities()?.holdSupport ?? "any";
  }

  /** One descriptor per configured chord, with its stored shortcut id. */
  async descriptors(): Promise<ShortcutDescriptor[]> {
    await this.refreshIds();
    this.i18n ??= initMainI18n(getApplicationLocale());
    const { t } = await this.i18n;
    const shortcuts = this.host.getShortcuts();
    return SHORTCUT_LABELS.flatMap(({ type, label }) =>
      shortcuts[type].flatMap((keyCodes, index) =>
        keyCodes.length === 0
          ? []
          : [
              {
                // refreshIds gave every chord an id.
                id: this.idOf(type, keyCodes)!,
                keyCodes,
                label: index === 0 ? t(label) : `${t(label)} (${index + 1})`,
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
  private async refreshIds(): Promise<string[]> {
    const shortcuts = this.host.getShortcuts();
    const added: string[] = [];
    let dropped = false;
    const next: SystemShortcutIds = {};
    for (const { type } of SHORTCUT_LABELS) {
      const known = this.ids[type] ?? {};
      const ids: Record<string, string> = {};
      for (const keyCodes of shortcuts[type]) {
        if (keyCodes.length === 0) continue;
        const key = chordKey(keyCodes);
        ids[key] = known[key] ?? `${type}:${randomUUID().slice(0, 8)}`;
        if (!known[key]) added.push(ids[key]);
      }
      if (Object.keys(known).some((key) => !ids[key])) dropped = true;
      if (Object.keys(ids).length > 0) next[type] = ids;
    }
    this.ids = next;
    if (added.length > 0 || dropped) {
      try {
        await this.settingsService.setSystemShortcutIds(next);
      } catch (error) {
        log.error("Failed to store the system shortcut ids", { error });
      }
    }
    return added;
  }

  private idOf(type: ShortcutType, keyCodes: number[]) {
    return this.ids[type]?.[chordKey(keyCodes)];
  }

  /**
   * Sends changed shortcuts to the helper; the caller has stored them.
   *
   * Chord mode: a new key set gets a new id, which the system shows in its
   * dialog. This waits for the answer; without approval it restores
   * `previousShortcuts` (the system now has none for this session) and returns
   * the error to show.
   */
  async syncChanged(
    previousShortcuts: ShortcutsConfig,
  ): Promise<ValidationResult["error"]> {
    const previousIds = this.ids;
    let answer: Promise<BindFailure | null> | null = null;
    if (this.isChordMode()) {
      const newIds = await this.refreshIds();
      if (newIds.length > 0) answer = this.waitForBind(new Set(newIds));
    }

    // A helper that did not take the list binds it when it starts; do not wait
    // for that.
    const synced = await this.host.sync();
    if (!synced) this.bindWaiter?.finish(null);

    const failure = answer ? await answer : null;
    if (!failure) return undefined;

    log.warn("The system did not bind the new shortcuts; restoring", {
      id: failure.id,
      reason: failure.reason,
    });
    // The old keys keep their old ids, which the system binds silently.
    await this.settingsService.setShortcuts(previousShortcuts);
    await this.settingsService.setSystemShortcutIds(previousIds);
    this.host.setShortcuts(previousShortcuts);
    this.ids = previousIds;
    await this.host.sync();
    return {
      key:
        failure.reason === "dismissed" || failure.reason === "denied"
          ? "settings.shortcuts.toast.systemDialogClosed"
          : "settings.shortcuts.toast.systemShortcutFailed",
    };
  }

  /**
   * Resolves with the first failure of `ids` in the system's answer, or null
   * when all of them are bound (or after BIND_WAIT_MS).
   */
  private waitForBind(ids: Set<string>): Promise<BindFailure | null> {
    this.bindWaiter?.finish(null);
    return new Promise((resolve) => {
      const finish = (failure: BindFailure | null) => {
        clearTimeout(timer);
        this.bindWaiter = null;
        resolve(failure);
      };
      const timer = setTimeout(() => {
        log.warn("No answer from the system shortcut dialog");
        finish(null);
      }, BIND_WAIT_MS);
      this.bindWaiter = { ids, finish };
    });
  }

  /** The events that only the Linux helper sends. */
  handleEvent(event: HelperEvent): void {
    switch (event.type) {
      case "shortcutActivated":
        this.handleEdge(event.payload.id, true);
        break;
      case "shortcutDeactivated":
        this.handleEdge(event.payload.id, false);
        break;
      case "shortcutsBound":
        this.handleBound(event.payload);
        break;
      case "capabilitiesChanged":
        // The helper learned more after its first answer (for example, the
        // desktop portal started late).
        this.host.resync("capabilities changed");
        break;
    }
  }

  private handleBound(payload: ShortcutsBoundEvent["payload"]) {
    if (payload.pending) {
      log.info("Waiting for the system shortcut dialog");
      return;
    }
    this.holdReliable = new Map(
      payload.bound.map(({ id, holdReliable }) => [id, holdReliable]),
    );
    log.info("System shortcuts bound", {
      bound: payload.bound.map(({ id }) => id),
      failed: payload.failed.map(({ id, reason }) => ({ id, reason })),
    });
    // An answer for an older list names none of the waited-for ids.
    const waiter = this.bindWaiter;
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

  private handleEdge(id: string, down: boolean) {
    const type = id.slice(0, id.indexOf(":"));
    if (this.isRecording) {
      if (this.stopWindowKeys) this.recordGrabbedShortcut(id, down);
      return;
    }
    if (type === "pushToTalk" || type === "draftMode") {
      this.handleHold(id, type === "draftMode", down);
      return;
    }
    if (!down) return;
    if (type === "toggleRecording") {
      this.host.emitCommand("toggle-recording-triggered");
    }
    if (type === "pasteLastTranscript") {
      this.host.emitCommand("paste-last-transcript-triggered");
    }
    if (type === "newNote") {
      this.host.emitCommand("open-notes-window-triggered");
    }
  }

  // A hold shortcut with a reliable release is push to talk; without one it
  // toggles. A press while one is engaged stops it: the second tap, or a
  // press after a release that the compositor lost.
  private handleHold(id: string, draft: boolean, down: boolean) {
    if (!down) {
      if (this.hold?.id === id && this.hold.reliable) this.endHold();
      return;
    }
    if (this.hold) {
      this.endHold();
      return;
    }
    const reliable = this.holdReliable.get(id) === true;
    this.hold = { id, reliable };
    this.host.setPtt(true, draft);
    if (reliable) {
      this.holdTimer = setTimeout(() => {
        log.warn("No release for a held system shortcut; stopping", { id });
        this.endHold();
      }, HOLD_LIMIT_MS);
    }
  }

  private endHold() {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    this.hold = null;
    this.host.setPtt(false, false);
  }

  /** Chord mode: the recorder reads the keys from Amical's windows. */
  setRecording(isRecording: boolean): void {
    this.isRecording = isRecording;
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
  }

  // While recording, the system takes the keys of an Amical shortcut before
  // the window sees them; its Activated stands in for them, so that the
  // recorder sees the whole chord (and validation names the conflict).
  private recordGrabbedShortcut(id: string, down: boolean) {
    const shortcuts = this.host.getShortcuts();
    const keyCodes = SHORTCUT_LABELS.flatMap(({ type }) =>
      shortcuts[type].filter((keys) => this.idOf(type, keys) === id),
    )[0];
    this.grabbedKeys = down && keyCodes ? keyCodes : [];
    this.emitRecordingKeys();
  }

  private emitRecordingKeys() {
    this.host.emitRecordingKeys([
      ...new Set([...this.windowKeys, ...this.grabbedKeys]),
    ]);
  }

  dispose(): void {
    if (this.holdTimer) clearTimeout(this.holdTimer);
  }
}
