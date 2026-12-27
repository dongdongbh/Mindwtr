public struct AlarmLeaveCheck: Equatable, Sendable {
    public let reminders: Bool
    public let pomodoro: Bool

    public init(remindersWake: UInt64, remindersConfirmed: UInt64, pomodoroWake: UInt64, pomodoroConfirmed: UInt64) {
        reminders = remindersWake != remindersConfirmed
        pomodoro = pomodoroWake != pomodoroConfirmed
    }

    public var owed: Bool { reminders || pomodoro }

    public static func retryDelayMs(after refusals: Int) -> UInt64? {
        guard (1...12).contains(refusals) else { return nil }
        return min(1_000, 250 * UInt64(refusals))
    }
}
