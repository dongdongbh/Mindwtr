public struct AlarmRetry: Sendable {
    public struct Step: Equatable, Sendable {
        public let confirmed: String?
        public let attempt: Int
        public let delayMs: UInt64?
    }

    private static let delaysMs: [UInt64] = [2_000, 10_000, 30_000]
    private var wake: [UInt64] = []
    private var owed: AlarmLeaveCheck?
    private var refusals = 0

    public init() {}

    public mutating func settle(wake: [UInt64], owed check: AlarmLeaveCheck) -> Step {
        if self.wake != wake { self.wake = wake; owed = nil; refusals = 0 }
        let attempt = refusals
        let confirmed = [owed?.reminders == true && !check.reminders ? "reminders" : nil,
                         owed?.pomodoro == true && !check.pomodoro ? "pomodoro" : nil].compactMap { $0 }
        owed = check
        let delay = check.owed && refusals < Self.delaysMs.count ? Self.delaysMs[refusals] : nil
        refusals += 1
        return Step(confirmed: confirmed.count == 2 ? "both" : confirmed.first, attempt: attempt, delayMs: delay)
    }
}
