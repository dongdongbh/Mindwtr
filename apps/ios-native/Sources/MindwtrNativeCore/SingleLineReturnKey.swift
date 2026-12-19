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
