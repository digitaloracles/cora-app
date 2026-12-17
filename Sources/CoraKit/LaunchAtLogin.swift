import Foundation
#if os(macOS)
import ServiceManagement
#endif

/// Operating-system login-item status for Cora.
public enum LaunchAtLoginStatus: String, Sendable, Equatable {
    case enabled
    case requiresApproval = "requires-approval"
    case notRegistered = "not-registered"
    case notFound = "not-found"
    case unsupported

    public var isEnabled: Bool { self == .enabled }
    public var needsApproval: Bool { self == .requiresApproval }
    public var isRegistered: Bool { self == .enabled || self == .requiresApproval }
}

/// Injectable backend so unit tests can exercise every transition without mutating macOS Login Items.
public protocol LaunchAtLoginBackend: Sendable {
    func currentStatus() -> LaunchAtLoginStatus
    func register() throws
    func unregister() throws
    func openSystemSettings()
}

#if os(macOS)
public struct SMAppServiceLaunchAtLoginBackend: LaunchAtLoginBackend {
    public init() {}

    public func currentStatus() -> LaunchAtLoginStatus {
        switch SMAppService.mainApp.status {
        case .enabled: return .enabled
        case .requiresApproval: return .requiresApproval
        case .notRegistered: return .notRegistered
        case .notFound: return .notFound
        @unknown default: return .notRegistered
        }
    }

    public func register() throws {
        try SMAppService.mainApp.register()
    }

    public func unregister() throws {
        try SMAppService.mainApp.unregister()
    }

    public func openSystemSettings() {
        SMAppService.openSystemSettingsLoginItems()
    }
}
#endif

public struct UnsupportedLaunchAtLoginBackend: LaunchAtLoginBackend {
    public init() {}
    public func currentStatus() -> LaunchAtLoginStatus { .unsupported }
    public func register() throws {}
    public func unregister() throws {}
    public func openSystemSettings() {}
}

/// Reads and updates whether Cora starts automatically at user login.
public final class LaunchAtLoginController: @unchecked Sendable {
    private let backend: LaunchAtLoginBackend

    public init(backend: LaunchAtLoginBackend? = nil) {
        if let backend {
            self.backend = backend
        } else {
            #if os(macOS)
            self.backend = SMAppServiceLaunchAtLoginBackend()
            #else
            self.backend = UnsupportedLaunchAtLoginBackend()
            #endif
        }
    }

    public func status() -> LaunchAtLoginStatus {
        backend.currentStatus()
    }

    @discardableResult
    public func setEnabled(_ enabled: Bool) throws -> LaunchAtLoginStatus {
        let before = backend.currentStatus()
        if enabled {
            if before != .enabled {
                try backend.register()
            }
        } else {
            if before == .enabled || before == .requiresApproval {
                try backend.unregister()
            }
        }
        return backend.currentStatus()
    }

    @discardableResult
    public func toggle() throws -> LaunchAtLoginStatus {
        let current = backend.currentStatus()
        return try setEnabled(!current.isRegistered)
    }

    public func openSystemSettings() {
        backend.openSystemSettings()
    }
}
