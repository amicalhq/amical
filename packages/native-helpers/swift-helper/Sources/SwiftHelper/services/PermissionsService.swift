import Foundation
import ApplicationServices

// =============================================================================
// PermissionsService - Accessibility Permission Management
// =============================================================================
// Handles checking and requesting accessibility permissions.
// =============================================================================

/// Service for managing accessibility permissions
class PermissionsService {

    // MARK: - Permission Check

    /// Check if accessibility permissions are granted
    /// - Parameter prompt: If true, show the system prompt to request permissions
    /// - Returns: True if permissions are granted
    static func checkPermissions(prompt: Bool = false) -> Bool {
        return AXHelpers.checkAccessibilityPermissions(prompt: prompt)
    }

    /// The options that ask about access to every app, or nil before macOS 27.3,
    /// where access is never limited to some apps. Looked up at run time because
    /// the build can use an SDK that does not have the constants.
    private static let allAppsOptions: CFDictionary? = {
        func constant(_ name: String) -> CFString? {
            let defaultHandle = UnsafeMutableRawPointer(bitPattern: -2)  // RTLD_DEFAULT
            return dlsym(defaultHandle, name)?.load(as: CFString.self)
        }
        guard let target = constant("kAXTrustedCheckOptionTargetBundleIdentifier"),
              let allApps = constant("kAXTrustedCheckTargetAllApplications") else {
            return nil
        }
        return [target: allApps] as CFDictionary
    }()

    /// Check if the permission covers every app. The plain check is also true
    /// when the user allowed only some apps.
    static func hasFullAccess() -> Bool {
        guard let allAppsOptions else { return checkPermissions() }
        return AXIsProcessTrustedWithOptions(allAppsOptions)
    }

    static let hadFullAccessAtStart = hasFullAccess()

    // MARK: - Permission Status

    /// Get detailed permission status
    /// - Returns: GetAccessibilityStatusResult with permission details
    static func getStatus() -> GetAccessibilityStatusResult {
        let hasPermission = checkPermissions(prompt: false)

        // On macOS, accessibility is always "enabled" system-wide
        // The question is whether the app has permission
        let isEnabled = true

        let hasFullAccess = hasFullAccess()

        return GetAccessibilityStatusResult(
            hasPermission: hasPermission,
            isEnabled: isEnabled,
            hasFullAccess: hasFullAccess,
            needsRestart: allAppsOptions != nil && hasFullAccess && !hadFullAccessAtStart
        )
    }

    // MARK: - Request Permission

    /// Request accessibility permission (shows system prompt)
    /// - Returns: RequestAccessibilityPermissionResult with grant status
    static func requestPermission() -> RequestAccessibilityPermissionResult {
        // Show the system accessibility prompt
        let granted = checkPermissions(prompt: true)

        return RequestAccessibilityPermissionResult(granted: granted)
    }
}
