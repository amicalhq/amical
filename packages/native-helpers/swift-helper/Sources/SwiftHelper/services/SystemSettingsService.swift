import AppKit

/// Response result for getSystemSettingsState
struct GetSystemSettingsStateResult: Codable {
    struct Window: Codable {
        let layer: Int
        let x: Double
        let y: Double
        let width: Double
        let height: Double
    }

    struct Buttons: Codable {
        let override: String
        let allow: String
        let ok: String
        let add: String
        let done: String
    }

    let isRunning: Bool
    let isFrontmost: Bool
    let isRightToLeft: Bool
    /// Access of this app: to some apps or more, and to every app
    let hasPermission: Bool
    let hasFullAccess: Bool
    let windows: [Window]
    let buttons: Buttons
}

/// Reads where the System Settings windows are, for the permission guide.
/// Position and level of a window need no permission; titles and content do.
enum SystemSettingsService {
    private static let bundleIdentifier = "com.apple.systempreferences"

    static func getState() -> GetSystemSettingsStateResult {
        let app = NSRunningApplication.runningApplications(
            withBundleIdentifier: bundleIdentifier
        ).first

        return GetSystemSettingsStateResult(
            isRunning: app != nil,
            isFrontmost: NSWorkspace.shared.frontmostApplication?.bundleIdentifier
                == bundleIdentifier,
            isRightToLeft: isRightToLeft,
            hasPermission: PermissionsService.checkPermissions(),
            hasFullAccess: PermissionsService.hasFullAccess(),
            windows: app.map { windows(of: $0.processIdentifier) } ?? [],
            buttons: buttons
        )
    }

    private static func windows(of pid: pid_t) -> [GetSystemSettingsStateResult.Window] {
        let list =
            CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[CFString: Any]]
        return (list ?? []).compactMap { info in
            guard info[kCGWindowOwnerPID] as? pid_t == pid,
                let layer = info[kCGWindowLayer] as? Int,
                let bounds = info[kCGWindowBounds] as? NSDictionary,
                let frame = CGRect(dictionaryRepresentation: bounds)
            else { return nil }
            return .init(
                layer: layer, x: frame.minX, y: frame.minY,
                width: frame.width, height: frame.height)
        }
    }

    // MARK: - Language

    /// System Settings can have its own language, different from the language of macOS.
    private static let languages: [String] =
        CFPreferencesCopyAppValue("AppleLanguages" as CFString, bundleIdentifier as CFString)
        as? [String] ?? Locale.preferredLanguages

    private static let isRightToLeft =
        languages.first.map { NSLocale.characterDirection(forLanguage: $0) == .rightToLeft }
        ?? false

    /// The names come from macOS, so the guide shows the same words as the
    /// buttons. The English names are for a macOS version without these keys.
    private static let buttons = GetSystemSettingsStateResult.Buttons(
        override: buttonName("ACCESSIBILITY_ADD_BYPASS", "Override System Protections"),
        allow: buttonName("ACCESSIBILITY_BYPASS_ALLOW", "Allow System & App Protection Override"),
        ok: buttonName("BYPASS_APPROVAL_OK", "OK"),
        add: buttonName("ADD", "Add"),
        done: buttonName("DONE", "Done")
    )

    private static func buttonName(_ key: String, _ english: String) -> String {
        guard #available(macOS 15.4, *),
            let bundle = Bundle(
                path: "/System/Library/ExtensionKit/Extensions/SecurityPrivacyExtension.appex")
        else { return english }
        return bundle.localizedString(
            forKey: key, value: english, table: nil,
            localizations: languages.map { Locale.Language(identifier: $0) })
    }
}
