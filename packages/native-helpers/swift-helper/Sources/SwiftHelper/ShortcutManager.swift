import CoreGraphics
import Foundation

struct KeyResyncResult {
    let clearedRegularKeys: [Int]
    let clearedModifiers: [Int]
}

/// Manages configured shortcuts and determines if key events should be consumed
/// Thread-safe singleton that can be updated from IOBridge (background thread)
/// and queried from event tap callback (main thread)
class ShortcutManager {
    static let shared = ShortcutManager()

    // Configured shortcut chords as grouped by the desktop (see
    // SetShortcutsParamsSchema): subsetChords = push-to-talk/draft,
    // exactChords = toggle/paste/new-note. Both groups are now consumed
    // identically — only when the full chord is exactly held — so the split is
    // vestigial (see the TODO in set-shortcuts.ts).
    private var subsetChords: [[Int]] = []
    private var exactChords: [[Int]] = []
    private var shortcutKeysSet = Set<Int>()

    // ============================================================================
    // Draft-Enter mask
    // ============================================================================
    // While a Draft review window is open, the desktop arms this so the helper
    // swallows the Enter key (the desktop routes the forwarded key-down to Insert
    // instead of letting Enter reach the focused app).
    //
    // SELF-DISARMING: `draftEnterArmed` is cleared on the Enter key-up, so a
    // missed/dropped disarm from the desktop swallows at most ONE Enter press —
    // the mask can never become permanent. `consumingEnter` keeps swallowing the
    // whole press (incl. auto-repeat) once started, even if the desktop disarms
    // mid-press, so no stray Enter leaks to the focused app.
    private var draftEnterArmed = false
    private var consumingEnter = false
    // Return (36) + KeypadEnter (76); 52 is the desktop keycode-map's legacy
    // Enter alias, kept here so native masking matches desktop detection.
    private let enterKeyCodes: Set<Int> = [36, 52, 76]

    // Whether the current Fn press was consumed; nil while Fn is up (see consumeFn).
    private var fnConsumed: Bool?

    // ============================================================================
    // Modifier Key State Tracking (left/right)
    // ============================================================================
    // We track modifier key state via flagsChanged events and keep left/right
    // modifiers distinct (e.g., Shift vs RShift).
    //
    // NOTE: We do NOT trust event.flags on keyDown/keyUp for Fn, and we do not
    // rely on combined modifier state. The helper owns modifier state.
    // ============================================================================
    private var pressedModifierKeys = Set<Int>()
    // ============================================================================
    // Non-Modifier Key State Tracking
    // ============================================================================
    // We track currently pressed non-modifier keys across keyDown/keyUp events.
    // This is necessary for multi-key shortcuts like Shift+A+B where we need to
    // know that 'A' is still held when 'B' is pressed.
    //
    // WARNING: pressedRegularKeys can get stuck if keyUp events are missed
    // (e.g., event tap disabled by timeout, sleep/wake cycles, accessibility
    // permission changes). This will cause shortcuts to stop matching because
    // activeKeys retains extra keys. Consider clearing this state on:
    // - flagsChanged showing all modifiers released
    // - App/tap re-initialization
    // - Sleep/wake notifications
    // ============================================================================
    private var pressedRegularKeys = Set<Int>()

    private let lock = NSLock()

    private init() {}

    private func logToStderr(_ message: String) {
        HelperLogger.logToStderr(message)
    }

    /// Update the configured shortcuts
    /// Called from IOBridge when setShortcuts RPC is received
    func setShortcuts(
        subsetChords: [[Int]],
        exactChords: [[Int]]
    ) {
        lock.lock()
        defer { lock.unlock() }
        self.subsetChords = subsetChords
        self.exactChords = exactChords
        self.shortcutKeysSet = Set((subsetChords + exactChords).flatMap { $0 })
        logToStderr(
            "[ShortcutManager] Shortcuts updated - subset: \(subsetChords), exact: \(exactChords)"
        )
    }

    /// Arm/disarm the Draft-Enter mask. Called from IOBridge on setDraftEnterCapture.
    /// Disarming leaves any in-flight Enter press (`consumingEnter`) to finish
    /// swallowing through its key-up so no stray key reaches the focused app.
    func setDraftEnterCapture(_ enabled: Bool) {
        lock.lock()
        defer { lock.unlock() }
        draftEnterArmed = enabled
    }

    /// Decide whether to swallow an Enter key event for the Draft-Enter mask.
    /// One press at a time; self-disarms on key-up so the mask can never stick.
    func consumeDraftEnter(keyCode: Int, isKeyUp: Bool) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard enterKeyCodes.contains(keyCode) else { return false }
        if isKeyUp {
            guard consumingEnter else { return false }
            consumingEnter = false
            draftEnterArmed = false  // disarm-on-key-up: bounds any desync to one press
            return true
        }
        // key-down (incl. auto-repeat): swallow the whole press once started
        if draftEnterArmed || consumingEnter {
            consumingEnter = true
            return true
        }
        return false
    }

    /// Update the tracked modifier key state (left/right)
    /// Called from event tap callback when flagsChanged event is received
    func setModifierKey(_ keyCode: Int, isDown: Bool) {
        lock.lock()
        defer { lock.unlock() }
        if isDown {
            pressedModifierKeys.insert(keyCode)
        } else {
            pressedModifierKeys.remove(keyCode)
        }
    }

    /// Check if a modifier is currently pressed
    func isModifierPressed(_ keyCode: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return pressedModifierKeys.contains(keyCode)
    }

    /// Check if a key is part of any configured shortcut
    func isShortcutKey(_ keyCode: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return shortcutKeysSet.contains(keyCode)
    }

    /// Add a regular (non-modifier) key to the tracked set
    /// Called from event tap callback on keyDown events
    func addRegularKey(_ keyCode: Int) {
        lock.lock()
        defer { lock.unlock() }
        pressedRegularKeys.insert(keyCode)
    }

    /// Remove a regular (non-modifier) key from the tracked set
    /// Called from event tap callback on keyUp events
    func removeRegularKey(_ keyCode: Int) {
        lock.lock()
        defer { lock.unlock() }
        pressedRegularKeys.remove(keyCode)
    }

    /// Check if a non-modifier key (or Fn) is actually pressed using CGEventSource.
    /// Must use .hidSystemState here: our event tap consumes shortcut key events
    /// (returns nil), which removes them from .combinedSessionState. This caused
    /// recheckPressedKeys to see held-but-consumed keys as "not pressed", emitting
    /// false keyUp events that stopped PTT recording mid-speech.
    func isKeyActuallyPressed(_ keyCode: CGKeyCode) -> Bool {
        return CGEventSource.keyState(.hidSystemState, key: keyCode)
    }

    /// Modifier flags from OS truth. Modifiers use .combinedSessionState: they pass
    /// through the event tap unconsumed, so it is accurate for them and is more
    /// compatible with key remapping software (e.g. Karabiner). A consumed Fn press
    /// is missing from it, so Fn is then checked like any other consumed key.
    /// Call with the lock held.
    private func currentModifierFlags() -> CGEventFlags {
        var flags = CGEventSource.flagsState(.combinedSessionState)
        if fnConsumed == true {
            flags.remove(.maskSecondaryFn)
            if isKeyActuallyPressed(CGKeyCode(fnKeyCode)) {
                flags.insert(.maskSecondaryFn)
            }
        }
        return flags
    }

    /// Check provided key codes against OS truth and return any stale entries.
    func getStalePressedKeyCodes(_ keyCodes: [Int]) -> [Int] {
        // Modifiers: see currentModifierFlags. Other keys: see isKeyActuallyPressed.
        lock.lock()
        let flags = currentModifierFlags()
        lock.unlock()
        var stale: [Int] = []
        for keyCode in keyCodes {
            if let modifierFlag = modifierFlag(for: keyCode) {
                if !flags.contains(modifierFlag) {
                    stale.append(keyCode)
                }
                continue
            }

            if !isKeyActuallyPressed(CGKeyCode(keyCode)) {
                stale.append(keyCode)
            }
        }

        if !stale.isEmpty {
            logToStderr("[ShortcutManager] Recheck: stale keys detected: \(stale)")
        }

        return stale
    }

    // modifierFlag(for:) is defined in ModifierFlagHelpers.swift

    /// Validate all tracked key states against actual OS state.
    /// Removes any keys that are not actually pressed (stuck keys).
    /// Returns details about any corrections performed.
    ///
    /// Modifiers are validated against currentModifierFlags, NOT the triggering
    /// event's flags. Per-event flags are unreliable in both
    /// directions: macOS sets .maskSecondaryFn on function-section keys (arrows,
    /// nav cluster, F-keys) regardless of the physical Fn key, and synthetic or
    /// remapper-reposted events (third-party automation tools, Karabiner's
    /// virtual keyboard) carry whatever flags their creator set — which can
    /// falsely OMIT a genuinely-held modifier. Trusting such an event here would
    /// clear a held Fn and emit a phantom keyUp that stops PTT mid-speech, with
    /// no recovery until the user physically re-presses it.
    func validateAndResyncKeyState(
        excluding keyCodeToExclude: Int? = nil
    ) -> KeyResyncResult {
        lock.lock()
        defer { lock.unlock() }

        let flags = currentModifierFlags()
        var clearedModifiers: [Int] = []

        let modifierGroups: [(flag: CGEventFlags, keyCodes: [Int])] = [
            (.maskCommand, [leftCommandKeyCode, rightCommandKeyCode]),
            (.maskControl, [leftControlKeyCode, rightControlKeyCode]),
            (.maskAlternate, [leftOptionKeyCode, rightOptionKeyCode]),
            (.maskShift, [leftShiftKeyCode, rightShiftKeyCode]),
            (.maskSecondaryFn, [fnKeyCode]),
        ]

        // Validate modifier keys using event flags.
        for group in modifierGroups {
            let flagIsSet = flags.contains(group.flag)
            let trackedKeys = group.keyCodes.filter {
                pressedModifierKeys.contains($0) && $0 != keyCodeToExclude
            }

            if !flagIsSet && !trackedKeys.isEmpty {
                for keyCode in trackedKeys {
                    pressedModifierKeys.remove(keyCode)
                    clearedModifiers.append(keyCode)
                }
            }
        }

        if clearedModifiers.contains(fnKeyCode) {
            fnConsumed = nil
        }

        if !clearedModifiers.isEmpty {
            logToStderr("[ShortcutManager] Resync: Modifiers were stuck, cleared: \(clearedModifiers)")
        }

        // Validate regular keys
        var staleKeys: [Int] = []
        for keyCode in pressedRegularKeys {
            if keyCode == keyCodeToExclude { continue }
            if !isKeyActuallyPressed(CGKeyCode(keyCode)) {
                staleKeys.append(keyCode)
            }
        }

        if !staleKeys.isEmpty {
            for keyCode in staleKeys {
                pressedRegularKeys.remove(keyCode)
            }
            logToStderr("[ShortcutManager] Resync: Regular keys were stuck, cleared: \(staleKeys)")
        }

        return KeyResyncResult(
            clearedRegularKeys: staleKeys,
            clearedModifiers: clearedModifiers
        )
    }

    /// Decide whether to swallow a Fn event. Unlike the other modifiers, a lone Fn
    /// press can start a macOS action (emoji picker, input source, Dictation), so a
    /// press that completes a chord is consumed. Duplicate presses and the release
    /// follow the decision made for the first press. Two cases pass through:
    /// - A press the HID state does not show (posted by a remapper): once consumed,
    ///   nothing could tell us that it is still held.
    /// - A release while the session state still shows Fn held (events of other keys,
    ///   e.g. Ctrl in Fn+Ctrl, carry the Fn flag): apps must see Fn go up.
    func consumeFn(isDown: Bool, isDownInHIDState: Bool, isDownInSessionState: Bool) -> Bool {
        let completesChord = isDown && shouldConsumeKey(keyCode: fnKeyCode)
        lock.lock()
        defer { lock.unlock() }
        let consume = fnConsumed ?? (completesChord && isDownInHIDState)
        fnConsumed = isDown ? consume : nil
        return consume && (isDown || !isDownInSessionState)
    }

    /// Check if Fn with no other key is a configured shortcut
    func isFnAloneShortcut() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return (subsetChords + exactChords).contains([fnKeyCode])
    }

    /// Check if this key event should be consumed (prevent default behavior)
    /// Called from event tap callback for key-down events and Fn presses
    func shouldConsumeKey(keyCode: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }

        // Early exit if no shortcuts configured
        if subsetChords.isEmpty && exactChords.isEmpty {
            return false
        }

        // Build full set of active keys (modifiers + tracked regular keys + current key)
        var activeKeys = pressedModifierKeys
        activeKeys.formUnion(pressedRegularKeys)
        activeKeys.insert(keyCode)

        // Consume a key only when a configured chord is *exactly* held — i.e. the
        // key being pressed is the final key completing the chord. A
        // partially-held chord never consumes, so a chord like Shift+Ctrl+D does
        // not swallow Shift+D or Ctrl+D and those stay typeable. Both chord
        // classes match identically now; the subset/exact split survives only as
        // the desktop's RPC grouping. (AMIC-19)
        func matchesExactly(_ chord: [Int]) -> Bool {
            !chord.isEmpty && Set(chord) == activeKeys
        }
        return subsetChords.contains(where: matchesExactly)
            || exactChords.contains(where: matchesExactly)
    }
}
