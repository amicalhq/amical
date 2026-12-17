import ApplicationServices
import CoreGraphics
import Foundation

// Function to handle the event tap
func eventTapCallback(
    proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, refcon: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    guard let refcon = refcon else {
        return Unmanaged.passRetained(event)
    }
    let anInstance = Unmanaged<SwiftHelper>.fromOpaque(refcon).takeUnretainedValue()

    // Skip events we synthesized (e.g., Cmd+V for paste) to prevent feedback loops
    if event.getIntegerValueField(.eventSourceUserData) == SELF_GENERATED_EVENT_TAG {
        return Unmanaged.passRetained(event)
    }

    if type == .keyDown || type == .keyUp {
        let shouldConsume = handleKeyEvent(anInstance, type: type, event: event)
        return shouldConsume ? nil : Unmanaged.passRetained(event)
    } else if type == .flagsChanged {
        handleFlagsChangedEvent(anInstance, event: event)
        if event.getIntegerValueField(.keyboardEventKeycode) == fnKeyCode,
            ShortcutManager.shared.consumeFn(
                isDown: event.flags.contains(.maskSecondaryFn),
                isDownInHIDState: ShortcutManager.shared.isKeyActuallyPressed(
                    CGKeyCode(fnKeyCode)),
                isDownInSessionState: CGEventSource.flagsState(.combinedSessionState)
                    .contains(.maskSecondaryFn))
        {
            return nil
        }
    } else if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        handleTapDisabledEvent(anInstance)
    }

    return Unmanaged.passRetained(event)
}

private func handleKeyEvent(_ helper: SwiftHelper, type: CGEventType, event: CGEvent) -> Bool {
    let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
    let eventTypeString = (type == .keyDown) ? "keyDown" : "keyUp"

    // Modifiers are handled via flagsChanged to preserve left/right identity
    if isModifierKeyCode(Int(keyCode)) {
        return false
    }

    if Int(keyCode) == globeKeyCode && ShortcutManager.shared.isFnAloneShortcut() {
        return true
    }

    // Track regular key state for multi-key shortcuts
    // We need to track which non-modifier keys are held down so that
    // shortcuts like Shift+A+B can work properly
    if type == .keyUp {
        ShortcutManager.shared.removeRegularKey(Int(keyCode))
    }

    if ShortcutManager.shared.isShortcutKey(Int(keyCode)) {
        let excludeKeyCode = Int(keyCode)
        let resyncResult = ShortcutManager.shared.validateAndResyncKeyState(
            excluding: excludeKeyCode
        )
        emitResyncKeyEvents(helper, event: event, resyncResult: resyncResult, excluding: excludeKeyCode)
    }

    // Emit the current key event
    emitHelperEvent(helper, type: eventTypeString, keyName: nil, keyCode: Int(keyCode), event: event)

    if type == .keyDown {
        ShortcutManager.shared.addRegularKey(Int(keyCode))
    }

    // Draft-Enter mask: swallow Enter while a draft review window is open (the
    // key-down was already emitted above so the desktop can route it to Insert).
    // Self-disarms on key-up, so a missed disarm swallows at most one press.
    if ShortcutManager.shared.consumeDraftEnter(keyCode: Int(keyCode), isKeyUp: type == .keyUp) {
        return true
    }

    // Design choice: this gate only ever consumes key-DOWN; it never swallows a
    // key-UP. Letting every release reach the focused app guarantees a key can
    // never be stranded in the "held" state. The risk this avoids: when a base
    // key's key-down was NOT consumed (an out-of-order chord press leaks the down
    // to the app), swallowing its key-up would leave the app believing the key is
    // still held — a stuck, phantom key. The reverse is harmless — a consumed
    // key-down whose key-up passes through just hands the app a lone release for a
    // key it never saw pressed, which it ignores. (The draft-Enter mask above is
    // a deliberate exception that swallows a key-up; it stays balanced by
    // swallowing the Enter down and up together. Globe above does the same; for Fn,
    // see ShortcutManager.consumeFn.)
    if type == .keyDown {
        return ShortcutManager.shared.shouldConsumeKey(keyCode: Int(keyCode))
    }
    return false
}

private func handleFlagsChangedEvent(_ helper: SwiftHelper, event: CGEvent) {
    // Handle modifier state changes (like Fn/Cmd/Ctrl/Alt/Shift)
    // Modifier events pass through, except Fn (see ShortcutManager.consumeFn)
    let keyCode = Int(event.getIntegerValueField(.keyboardEventKeycode))
    guard isModifierKeyCode(keyCode) else {
        return
    }

    // ====================================================================
    // IMPORTANT: Track modifier state via flagsChanged (NOT keyDown flags)
    // ====================================================================
    // macOS reports UNRELIABLE .maskSecondaryFn on keyDown events,
    // especially on MacBooks. The flag can be TRUE even when Fn is NOT
    // pressed! flagsChanged events are reliable, so we track modifier state
    // here and use it in ShortcutManager.shouldConsumeKey().
    // See ShortcutManager.swift for more details.
    // ====================================================================
    guard let flag = modifierFlag(for: keyCode) else {
        return
    }

    let isDown = event.flags.contains(flag)
    let wasDown = ShortcutManager.shared.isModifierPressed(keyCode)
    if wasDown == isDown {
        return
    }

    if ShortcutManager.shared.isShortcutKey(keyCode) {
        let resyncResult = ShortcutManager.shared.validateAndResyncKeyState(
            excluding: keyCode
        )
        emitResyncKeyEvents(helper, event: event, resyncResult: resyncResult, excluding: keyCode)
    }

    let updatedWasDown = ShortcutManager.shared.isModifierPressed(keyCode)
    if updatedWasDown == isDown {
        return
    }

    ShortcutManager.shared.setModifierKey(keyCode, isDown: isDown)

    let eventTypeString = isDown ? "keyDown" : "keyUp"
    emitHelperEvent(helper, type: eventTypeString, keyName: nil, keyCode: keyCode, event: event)
}

private func handleTapDisabledEvent(_ helper: SwiftHelper) {
    // Re-enable the tap if it times out or is disabled by user input
    if let tap = helper.eventTap {
        CGEvent.tapEnable(tap: tap, enable: true)
    }
}

