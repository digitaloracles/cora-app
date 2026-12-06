import CoraKit
import SwiftUI
import UIKit
import UserNotifications

/// The APNs side of the app: asks once for permission, keeps this phone's token and hands it to every connected space,
/// shows notices while the app is in front and opens what a tapped one is about, also when the tap launches the app.
@MainActor
final class Notices: NSObject, ObservableObject, UNUserNotificationCenterDelegate {
    static let shared = Notices()

    @Published private(set) var token: String?
    @Published var notice: Notice?
    /// The APNs environment this build is signed for (`aps-environment`), as the space must send to it:
    /// TestFlight and App Store builds are production, development builds the sandbox.
    let environment = Notices.pushEnvironment(Bundle.main.object(forInfoDictionaryKey: "CoraPushEnvironment") as? String)

    nonisolated static func pushEnvironment(_ entitlement: String?) -> String {
        entitlement == "production" ? "production" : "sandbox"
    }

    func ask() {
        #if DEBUG
        // The update checks run without anyone to answer the permission alert, which would keep the scene inactive.
        if ProcessInfo.processInfo.environment["CORA_TEST_NO_NOTIFICATIONS"] == "1" { return }
        #endif
        UNUserNotificationCenter.current().delegate = self
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            guard granted else { return }
            Task { @MainActor in UIApplication.shared.registerForRemoteNotifications() }
        }
    }

    func received(_ deviceToken: Data) {
        token = deviceToken.map { String(format: "%02x", $0) }.joined()
    }

    // The completion handlers are called on the main thread: the async versions of these methods return on a background thread,
    // and UIKit then updates the app snapshot from there and stops the app ("Call must be made on main thread") when a tap brings it back from the background.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        DispatchQueue.main.async { completionHandler([.banner, .list, .sound]) }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let notice = Notice(payload: response.notification.request.content.userInfo)
        DispatchQueue.main.async {
            MainActor.assumeIsolated { if let notice { self.notice = notice } }
            completionHandler()
        }
    }

    /// `CORA_DEMO_NOTICE`: the sample space posts itself a notification with that payload (JSON) a few seconds in, so a UI test can tap it from the lock screen or the home screen.
    func scheduleDemoNotice() {
        guard Spaces.demo, let json = ProcessInfo.processInfo.environment["CORA_DEMO_NOTICE"], let data = json.data(using: .utf8),
              let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        let delay = Double(ProcessInfo.processInfo.environment["CORA_DEMO_NOTICE_DELAY"] ?? "") ?? 4
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = payload["title"] as? String ?? "Cora"
            content.body = payload["body"] as? String ?? ""
            content.userInfo = payload
            center.add(UNNotificationRequest(identifier: "demo-notice", content: content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)))
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = Notices.shared
        PanelSession.prepareAfterUpdate()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in Notices.shared.received(deviceToken) }
    }
}
