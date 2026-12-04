import Foundation

@MainActor
final class NativeSiriReminderBridge {
    private static let snapshotLifetime: TimeInterval = 23 * 60 * 60

    private var generation: UInt64?
    private var publishedItems: Data?
    private var publishedAt = Date.distantPast
    private var observer: NSObjectProtocol?

    static var available: Bool {
#if compiler(>=6.4)
        if #available(iOS 27.0, *) { return true }
#endif
        return false
    }

    func observePending(_ wake: @escaping @MainActor () -> Void) {
        guard Self.available, observer == nil else { return }
        observer = NotificationCenter.default.addObserver(forName: MindwtrSiriActionStore.pendingActionsChangedNotification,
                                                          object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { wake() }
        }
    }

    func revoke() {
        guard Self.available, generation != nil || publishedItems != nil else { return }
        generation = nil; publishedItems = nil; publishedAt = .distantPast
        MindwtrSiriActionStore.endAccessSession()
        try? MindwtrSiriActionStore.appGroupStore().clearSnapshot()
    }

    func run(snapshot: (String) async throws -> String, apply: (String, String) async throws -> String,
             current: () -> Bool) async throws -> Bool {
        guard Self.available, current() else { return false }
        let store = try MindwtrSiriActionStore.appGroupStore()
        let session = generation ?? MindwtrSiriActionStore.beginAccessSession()
        generation = session
        func owns() -> Bool { current() && generation == session }
        func publish(preferring id: String) async throws {
            let json = try await snapshot(id)
            guard owns() else { return }
            let items = try Self.items(json)
            guard id != "" || items != publishedItems || MindwtrSiriActionStore.allowedAccessSession == nil
                || Date().timeIntervalSince(publishedAt) >= Self.snapshotLifetime else { return }
            try store.publishSnapshotForAccessSession(json, generation: session)
            publishedItems = items; publishedAt = Date()
            generation = MindwtrSiriActionStore.setAccessAllowed(true, forSession: session)
        }
        try await publish(preferring: "")
        guard owns(), let access = MindwtrSiriActionStore.allowedAccessSession else { return false }
        let claims = try store.claimPending(now: Date(), accessSession: access)
        let claimed = try Self.json(claims.map { $0.request.id })
        var persisted = false
        for claim in claims {
            guard owns(), MindwtrSiriActionStore.allowedAccessSession == access else { return persisted }
            var request = try Self.object(claim.request)
            request["replayOnly"] = claim.replayOnly
            let response = try await apply(try Self.json(request), claimed)
            guard owns(), MindwtrSiriActionStore.allowedAccessSession == access else { return true }
            let result = try MindwtrSiriActionStore.decodeResultJSON(response)
            if result.outcome == .persisted, let task = result.task,
               let id = (try JSONSerialization.jsonObject(with: Data(task.utf8)) as? [String: Any])?["id"] as? String {
                persisted = true
                try await publish(preferring: id)
                guard owns(), MindwtrSiriActionStore.allowedAccessSession == access else { return true }
            }
            try store.acknowledge(id: claim.request.id, result: result, now: Date())
        }
        return persisted
    }

    private static func items(_ snapshot: String) throws -> Data {
        guard let object = try JSONSerialization.jsonObject(with: Data(snapshot.utf8)) as? [String: Any],
              let items = object["items"], let omitted = object["omittedCount"] else { throw CocoaError(.coderReadCorrupt) }
        return try JSONSerialization.data(withJSONObject: [items, omitted], options: [.sortedKeys])
    }

    private static func object(_ request: MindwtrSiriActionRequest) throws -> [String: Any] {
        guard let value = try JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: Any] else {
            throw CocoaError(.coderReadCorrupt)
        }
        return value
    }

    private static func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self)
    }
}
