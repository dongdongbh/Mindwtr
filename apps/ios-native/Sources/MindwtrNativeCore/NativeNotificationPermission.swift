import Foundation
import UserNotifications


struct NativeNotificationPermission: Sendable {
    typealias Reader = @Sendable () async throws -> NativeNotificationPermission
    let status: String
    let granted: Bool
    let canAskAgain: Bool
    var json: [String: Any] { ["status": status, "granted": granted, "canAskAgain": canAskAgain] }

    static func observed(status: UNAuthorizationStatus, alertEnabled: Bool) -> Self {
        switch status {
        case .notDetermined: return Self(status: "not-determined", granted: false, canAskAgain: true)
        case .denied: return Self(status: "denied", granted: false, canAskAgain: false)
        case .authorized: return Self(status: "authorized", granted: alertEnabled, canAskAgain: false)
        case .provisional: return Self(status: "provisional", granted: alertEnabled, canAskAgain: false)
        #if os(iOS)
        case .ephemeral: return Self(status: "ephemeral", granted: alertEnabled, canAskAgain: false)
        #endif
        default: return Self(status: "unavailable", granted: false, canAskAgain: false)
        }
    }

    static func read() async -> Self {
        await withCheckedContinuation { continuation in
            UNUserNotificationCenter.current().getNotificationSettings { settings in
                continuation.resume(returning: observed(status: settings.authorizationStatus,
                    alertEnabled: settings.alertSetting == .enabled))
            }
        }
    }
}

struct NativeReminderPlanReadAdmission: Sendable {
    let generation: UInt64
    let read: NativeNotificationPermission.Reader
}

struct NativeNotificationUnanswered: LocalizedError {
    let waitedMs: Int
    var errorDescription: String? { NativeAttachmentFileJobsError.cancelled.errorDescription }
}

private final class NativeNotificationAnswer<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Value, Error>?
    init(_ continuation: CheckedContinuation<Value, Error>) { self.continuation = continuation }
    func settle(_ result: Result<Value, Error>) {
        lock.lock(); let waiting = continuation; continuation = nil; lock.unlock()
        waiting?.resume(with: result)
    }
}

extension NativeAttachmentCancellation {
    func notificationAnswer<Value: Sendable>(_ question: @escaping @Sendable () async throws -> Value) async throws -> Value {
        try check()
        let askedAt = DispatchTime.now().uptimeNanoseconds
        defer { setCancellationHandler(nil) }
        return try await withCheckedThrowingContinuation { continuation in
            let answer = NativeNotificationAnswer(continuation)
            setCancellationHandler {
                answer.settle(.failure(NativeNotificationUnanswered(
                    waitedMs: Int((DispatchTime.now().uptimeNanoseconds - askedAt) / 1_000_000))))
            }
            Task {
                do { answer.settle(.success(try await question())) }
                catch { answer.settle(.failure(error)) }
            }
        }
    }
}
