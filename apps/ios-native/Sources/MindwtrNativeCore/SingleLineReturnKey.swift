import Foundation

public enum SingleLineReturnKey: Equatable, Sendable {
    case returnKey
    case text(String)

    public static func classify(_ text: String, current: String) -> SingleLineReturnKey {
        guard text.contains(where: \.isNewline) else { return .text(text) }
        if text.count == current.count + 1, String(text.filter { !$0.isNewline }) == current { return .returnKey }
        return .text(text.split(whereSeparator: \.isNewline).joined(separator: " "))
    }
}

public struct SingleLineReturnField: Sendable {
    private var textBeforeRedraw: String?

    public init() {}

    public mutating func classify(_ text: String, current: String) -> SingleLineReturnKey {
        guard let textBeforeRedraw, text.hasPrefix(textBeforeRedraw) else {
            textBeforeRedraw = nil
            return SingleLineReturnKey.classify(text, current: current)
        }
        return SingleLineReturnKey.classify(String(text.dropFirst(textBeforeRedraw.count)), current: current)
    }

    public mutating func submitted(_ text: String, current: String) {
        textBeforeRedraw = current.isEmpty ? text : nil
    }
}
