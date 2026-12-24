import Foundation

public struct ChecklistAppendQueue: Equatable, Sendable {
    public private(set) var waiting: [String]
    public private(set) var refused: [String] = []

    public init(waiting: [String] = []) { self.waiting = waiting }

    public var isEmpty: Bool { waiting.isEmpty && refused.isEmpty }
    public var unsaved: [String] { refused + waiting }

    public mutating func submit(_ typed: String) -> Bool {
        guard !typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        waiting.append(typed)
        return true
    }

    public mutating func take() -> String? {
        waiting.isEmpty ? nil : waiting.removeFirst()
    }

    public mutating func refuse(_ title: String) { refused.append(title) }

    public mutating func refuseWaiting() {
        refused += waiting
        waiting = []
    }

    public mutating func sendRefusedAgain() {
        waiting = refused + waiting
        refused = []
    }

    public mutating func field(showing typed: String) -> String {
        guard typed.isEmpty, !refused.isEmpty else { return typed }
        return refused.removeFirst()
    }

    public static func savedText(queue: ChecklistAppendQueue, typed: String) -> String {
        (queue.unsaved + [typed]).joined(separator: "\n")
    }

    public static func restore(savedText: String) -> (queue: ChecklistAppendQueue, typed: String) {
        var lines = savedText.components(separatedBy: "\n")
        let typed = lines.removeLast()
        return (ChecklistAppendQueue(waiting: lines), typed)
    }
}
