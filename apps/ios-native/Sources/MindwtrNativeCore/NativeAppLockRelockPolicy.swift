public struct NativeAppLockRelockPolicy {
    private var leftUnlockedAt: ContinuousClock.Instant?
    public init() {}
    public static func showsLockScreen(lockEnabled: Bool?, busy: Bool) -> Bool { lockEnabled == true || !busy }
    public mutating func leave(unlocked: Bool, now: ContinuousClock.Instant = .now) {
        if unlocked && leftUnlockedAt == nil { leftUnlockedAt = now }
    }
    public mutating func reset() { leftUnlockedAt = nil }
    public mutating func resume(delayMinutes: Int, now: ContinuousClock.Instant = .now) -> Bool {
        defer { leftUnlockedAt = nil }
        guard [1, 5, 15].contains(delayMinutes), let departure = leftUnlockedAt else { return false }
        let elapsed = departure.duration(to: now)
        return elapsed >= .zero && elapsed < .seconds(delayMinutes * 60)
    }
}
