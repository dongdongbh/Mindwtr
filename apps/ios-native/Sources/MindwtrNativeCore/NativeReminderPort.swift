import Foundation
import UserNotifications


struct NativeReminderObservation: Sendable, Equatable {
    let identifier: String
    let ownedID: Int?
    let threadIdentifier: String
    let deliveredAtMs: Double?
    var reactNativeAlarm = false

    static func read(_ request: UNNotificationRequest, namespace: String, deliveredAt: Date? = nil) -> Self {
        let ownedID = NativeReminderRequest.ownedID(identifier: request.identifier,
            metadata: request.content.userInfo["mindwtrNativeReminder"], namespace: namespace)
        return Self(identifier: request.identifier, ownedID: ownedID,
             threadIdentifier: request.content.threadIdentifier, deliveredAtMs: deliveredAt.map { $0.timeIntervalSince1970 * 1000 },
             reactNativeAlarm: ownedID == nil && isReactNativeAlarm(request))
    }

    static func isReactNativeAlarm(_ request: UNNotificationRequest) -> Bool {
        let identifier = request.identifier
        return !identifier.isEmpty && identifier.utf8.count <= 20 && identifier.utf8.allSatisfy { (48...57).contains($0) }
            && request.content.userInfo["alarmId"] as? String == identifier
    }
}

protocol NativeReminderPort: Sendable {
    func permission() async throws -> NativeNotificationPermission
    func pending(namespace: String) async throws -> [NativeReminderObservation]
    func delivered(namespace: String) async throws -> [NativeReminderObservation]
    func add(_ alarm: NativeReminderEffects.Alarm, namespace: String) async throws
    func removePending(_ identifiers: [String]) async throws
    func removeDelivered(_ identifiers: [String]) async throws
}

struct NativeCancellableReminderPort: NativeReminderPort {
    let port: any NativeReminderPort
    let cancellation: NativeAttachmentCancellation
    func permission() async throws -> NativeNotificationPermission {
        try await cancellation.notificationAnswer { try await port.permission() }
    }
    func pending(namespace: String) async throws -> [NativeReminderObservation] {
        try await cancellation.notificationAnswer { try await port.pending(namespace: namespace) }
    }
    func delivered(namespace: String) async throws -> [NativeReminderObservation] {
        try await cancellation.notificationAnswer { try await port.delivered(namespace: namespace) }
    }
    func add(_ alarm: NativeReminderEffects.Alarm, namespace: String) async throws { try await port.add(alarm, namespace: namespace) }
    func removePending(_ identifiers: [String]) async throws { try await port.removePending(identifiers) }
    func removeDelivered(_ identifiers: [String]) async throws { try await port.removeDelivered(identifiers) }
}

#if DEBUG
actor NativeSimulatorReminderPort: NativeReminderPort {
    private var refusals: Int
    private var pendingValues: [NativeReminderObservation] = []
    init(refusals: Int) { self.refusals = refusals }
    func permission() async throws -> NativeNotificationPermission { .observed(status: .authorized, alertEnabled: true) }
    func pending(namespace: String) async throws -> [NativeReminderObservation] { pendingValues }
    func delivered(namespace: String) async throws -> [NativeReminderObservation] { [] }
    func add(_ alarm: NativeReminderEffects.Alarm, namespace: String) async throws {
        if refusals > 0 { refusals -= 1; throw NativeReminderEffects.unavailable }
        guard let value = try NativeJSON.jsonObject(with: Data(alarm.json.utf8)) as? [String: Any] else { throw NativeReminderEffects.unavailable }
        let request = try NativeReminderRequest.make(alarm: value, namespace: namespace)
        pendingValues.removeAll { $0.identifier == request.identifier }
        pendingValues.append(.read(request, namespace: namespace))
    }
    func removePending(_ identifiers: [String]) async throws { pendingValues.removeAll { identifiers.contains($0.identifier) } }
    func removeDelivered(_ identifiers: [String]) async throws {}
}
#endif

final class NativeSystemReminderPort: NativeReminderPort, @unchecked Sendable {
    private let center = UNUserNotificationCenter.current()
    func permission() async throws -> NativeNotificationPermission { await NativeNotificationPermission.read() }
    func pending(namespace: String) async throws -> [NativeReminderObservation] {
        await withCheckedContinuation { continuation in
            center.getPendingNotificationRequests { requests in
                continuation.resume(returning: requests.map { .read($0, namespace: namespace) })
            }
        }
    }
    func delivered(namespace: String) async throws -> [NativeReminderObservation] {
        await withCheckedContinuation { continuation in
            center.getDeliveredNotifications { notifications in
                continuation.resume(returning: notifications.map { .read($0.request, namespace: namespace, deliveredAt: $0.date) })
            }
        }
    }
    func add(_ alarm: NativeReminderEffects.Alarm, namespace: String) async throws {
        guard let value = try NativeJSON.jsonObject(with: Data(alarm.json.utf8)) as? [String: Any] else {
            throw NativeReminderEffects.unavailable
        }
        let request = try NativeReminderRequest.make(alarm: value, namespace: namespace)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            center.add(request) { error in
                if error != nil { continuation.resume(throwing: NativeReminderEffects.unavailable) }
                else { continuation.resume() }
            }
        }
    }
    func removePending(_ identifiers: [String]) async throws { center.removePendingNotificationRequests(withIdentifiers: identifiers) }
    func removeDelivered(_ identifiers: [String]) async throws { center.removeDeliveredNotifications(withIdentifiers: identifiers) }
}
