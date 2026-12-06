import Foundation

public struct TaskEditorRowValue: Equatable, Sendable {
    public enum Tone: String, Equatable, Sendable {
        case value
        case placeholder
        case danger
    }

    public let text: String
    public let tone: Tone

    public init(text: String, tone: Tone) {
        self.text = text
        self.tone = tone
    }

    public static let fields = [
        "status", "destination", "section", "startTime", "dueDate", "reviewAt",
        "recurrence", "priority", "energyLevel", "timeEstimate", "assignedTo",
    ]

    public static func read(_ editor: [String: Any], field: String) -> TaskEditorRowValue? {
        guard let values = editor["displayValues"] as? [String: Any],
              let entry = values[field] as? [String: Any],
              let text = entry["text"] as? String,
              let rawTone = entry["tone"] as? String,
              let tone = Tone(rawValue: rawTone) else {
            return nil
        }
        return TaskEditorRowValue(text: text, tone: tone)
    }
}
