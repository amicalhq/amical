import XCTest

@testable import SwiftHelper

final class ShortcutManagerTests: XCTestCase {
    private let manager = ShortcutManager.shared

    override func setUp() {
        manager.setShortcuts(subsetChords: [[fnKeyCode]], exactChords: [])
    }

    private func press(isDownInHIDState: Bool = true) -> Bool {
        manager.consumeFn(
            isDown: true, isDownInHIDState: isDownInHIDState, isDownInSessionState: false)
    }

    private func release(isDownInSessionState: Bool = false) -> Bool {
        manager.consumeFn(
            isDown: false, isDownInHIDState: false, isDownInSessionState: isDownInSessionState)
    }

    func testConsumedFnPressAlsoConsumesItsReleaseWhenShortcutsChange() {
        XCTAssertTrue(press())
        manager.setShortcuts(subsetChords: [], exactChords: [])
        XCTAssertTrue(release())
    }

    func testReleaseOfConsumedFnPassesWhileSessionShowsItHeld() {
        XCTAssertTrue(press())
        XCTAssertFalse(release(isDownInSessionState: true))
    }

    func testFnPressThatDoesNotCompleteAChordPassesWithItsRelease() {
        manager.setModifierKey(leftShiftKeyCode, isDown: true)
        XCTAssertFalse(press())

        // Shift goes up, then a duplicate Fn press arrives: same answer as before.
        manager.setModifierKey(leftShiftKeyCode, isDown: false)
        XCTAssertFalse(press())
        XCTAssertFalse(release())
    }

    func testFnPressMissingFromHIDStatePasses() {
        XCTAssertFalse(press(isDownInHIDState: false))
        XCTAssertFalse(release())
    }
}
