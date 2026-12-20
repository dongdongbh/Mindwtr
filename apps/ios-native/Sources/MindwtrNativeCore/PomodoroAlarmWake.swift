import Foundation

public enum PomodoroAlarmWake {
    private static let timerFields = ["kind", "sessionID", "generation", "phase", "isRunning", "phaseEndsAtMs", "needsReconcile", "completionAlert"]

    public static func timer(_ panel: [String: Any]) -> String {
        timerFields.map { panel[$0].map { "\($0)" } ?? "-" }.joined(separator: "|")
    }

    public static func afterQuietWork(panelKind: String, visible: Bool, timerRunning: Bool, timer: String,
                                      confirmedTimer: String?, lastWakeConfirmed: Bool) -> Bool {
        guard lastWakeConfirmed, ["ready", "uninitialized"].contains(panelKind), timer == confirmedTimer else { return true }
        return timerRunning && !visible
    }
}
