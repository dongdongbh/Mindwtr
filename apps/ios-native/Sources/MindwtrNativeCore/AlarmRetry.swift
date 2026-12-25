public struct AlarmRetry: Sendable {
    public struct Step: Equatable, Sendable {
        public let confirmed: String?
        public let attempt: Int
        public let delayMs: UInt64?
    }

    private static let delaysMs: [UInt64] = [2_000, 10_000, 30_000]
    private var wake: [UInt64] = []
    private var owed: AlarmLeaveCheck?
    private var tries = 0

    public init() {}

    public func belongs(to wake: [UInt64]) -> Bool { self.wake == wake }

    public mutating func carry(from old: [UInt64], to new: [UInt64]) {
        guard wake == old else { return }
        wake = new; owed = nil
    }

    public mutating func settle(wake: [UInt64], owed check: AlarmLeaveCheck, waiting: Bool) -> Step {
        if self.wake != wake { self.wake = wake; owed = nil; tries = 0 }
        let attempt = tries
        let confirmed = [owed?.reminders == true && !check.reminders ? "reminders" : nil,
                         owed?.pomodoro == true && !check.pomodoro ? "pomodoro" : nil].compactMap { $0 }
        owed = check
        var delay: UInt64?
        if !check.owed { tries = 0 }
        else if !waiting, tries < Self.delaysMs.count { delay = Self.delaysMs[tries]; tries += 1 }
        return Step(confirmed: confirmed.count == 2 ? "both" : confirmed.first, attempt: attempt, delayMs: delay)
    }
}
