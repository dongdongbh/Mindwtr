import Foundation

final class NativeReadLane: @unchecked Sendable {
    static let methods: Set<String> = ["menuRead", "inboxView", "areaFilter", "captureOpen", "captureOpenContext", "captureView", "captureEdit", "captureAutocomplete"]
    static let writesThatKeepSyncRunning: Set<String> = ["supportPromptShown"]
    static let syncCommands: Set<String> = ["syncStored", "syncResume", "syncChange", "syncPush", "syncPull", "syncNow"]
    static let budget: TimeInterval = 0.05

    enum Owner { case lane, queue }

    struct Refusal: Error {
        let reason: String
        init(_ reason: String) { self.reason = reason }
    }

    final class Request: @unchecked Sendable {
        let method: String
        let argumentsJSON: String
        let sequence: UInt64
        private let lock = NSLock()
        private var owner: Owner?
        private var continuation: CheckedContinuation<String, Error>?

        init(method: String, argumentsJSON: String, sequence: UInt64, continuation: CheckedContinuation<String, Error>) {
            self.method = method
            self.argumentsJSON = argumentsJSON
            self.sequence = sequence
            self.continuation = continuation
        }

        func claim(_ claimant: Owner) -> Bool {
            lock.withLock {
                guard owner == nil else { return false }
                owner = claimant
                return true
            }
        }

        func release() { lock.withLock { if owner == .lane { owner = nil } } }

        var isClaimed: Bool { lock.withLock { owner != nil } }

        func finish(_ result: Result<String, Error>, as claimant: Owner) {
            let waiting: CheckedContinuation<String, Error>? = lock.withLock {
                if owner == nil { owner = claimant }
                guard owner == claimant else { return nil }
                defer { continuation = nil }
                return continuation
            }
            waiting?.resume(with: result)
        }
    }

    private let lock = NSLock()
    private var open = false
    private var waiting: [Request] = []
    private var nextSequence: UInt64 = 0
    private var orderHolds: Set<UInt64> = []
    private var stopRequested = false
    private var firstFallback: String?
    private(set) var served = 0
    private(set) var fallback = 0

    var isOpen: Bool { lock.withLock { open } }

    func sequence(holdsOrder: Bool) -> UInt64 {
        lock.withLock {
            nextSequence &+= 1
            if holdsOrder { orderHolds.insert(nextSequence) }
            return nextSequence
        }
    }

    func started(_ sequence: UInt64) { lock.withLock { _ = orderHolds.remove(sequence) } }

    func offer(_ request: Request) {
        lock.withLock {
            waiting.removeAll { $0.isClaimed }
            waiting.append(request)
        }
    }

    func begin() { lock.withLock { open = true; served = 0; fallback = 0; stopRequested = false; firstFallback = nil } }

    func requestStop() { lock.withLock { if open { stopRequested = true } } }

    func takeStop() -> Bool {
        lock.withLock {
            defer { stopRequested = false }
            return open && stopRequested
        }
    }

    func end() -> (served: Int, fallback: Int, reason: String) {
        lock.withLock {
            open = false
            waiting.removeAll { $0.isClaimed }
            if !waiting.isEmpty, firstFallback == nil { firstFallback = "unserved" }
            fallback += waiting.count
            return (served, fallback, firstFallback ?? "none")
        }
    }

    func next() -> Request? {
        lock.withLock {
            guard open else { return nil }
            while let first = waiting.first {
                if let oldestHold = orderHolds.min(), oldestHold < first.sequence {
                    if firstFallback == nil { firstFallback = "order" }
                    return nil
                }
                waiting.removeFirst()
                if first.claim(.lane) { return first }
            }
            return nil
        }
    }

    func noteServed() { lock.withLock { served += 1 } }

    func handBack(_ request: Request, reason: String) {
        lock.withLock {
            fallback += 1
            if firstFallback == nil { firstFallback = reason }
        }
        request.release()
    }
}
