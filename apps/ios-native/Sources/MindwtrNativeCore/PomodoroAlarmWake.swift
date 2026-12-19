import Foundation

public enum PomodoroAlarmWake {
    public static func afterQuietWork(panelKind: String, timerRunning: Bool, lastWakeConfirmed: Bool) -> Bool {
        !lastWakeConfirmed || timerRunning || !["ready", "uninitialized"].contains(panelKind)
    }
}
