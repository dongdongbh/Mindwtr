import Foundation

public struct NativeMarkdownEdit: Equatable, Sendable {
    public let text: String
    public let start: Int
    public let end: Int

    public init(text: String, start: Int, end: Int) {
        let length = text.utf16.count
        let lower = min(max(0, min(start, end)), length), upper = min(max(0, max(start, end)), length)
        self.text = text
        self.start = lower
        self.end = upper
    }

    public init?(reply: [String: Any]) {
        guard let text = reply["value"] as? String, let start = reply["start"] as? Int, let end = reply["end"] as? Int,
              start >= 0, start <= end, end <= text.utf16.count else { return nil }
        self.init(text: text, start: start, end: end)
    }
}

public struct NativeMarkdownHistory: Sendable {
    public static let limit = 100

    public struct Ticket: Equatable, Sendable {
        fileprivate let revision: UInt64
        public let expected: String
    }

    private var entries: [NativeMarkdownEdit] = []
    private var revision: UInt64 = 0
    private var justInsertedPair: NativeMarkdownEdit?

    public init() {}

    public var canUndo: Bool { !entries.isEmpty }
    public var depth: Int { entries.count }

    public mutating func record(_ before: NativeMarkdownEdit) {
        revision &+= 1
        justInsertedPair = nil
        guard entries.last != before else { return }
        entries.append(before)
        if entries.count > Self.limit { entries.removeFirst(entries.count - Self.limit) }
    }

    public mutating func undo() -> NativeMarkdownEdit? {
        guard let last = entries.popLast() else { return nil }
        revision &+= 1
        justInsertedPair = nil
        return last
    }

    public mutating func reset() {
        entries = []
        revision &+= 1
        justInsertedPair = nil
    }

    public mutating func externalChange() {
        revision &+= 1
        justInsertedPair = nil
    }

    public func ticket(expecting text: String) -> Ticket { Ticket(revision: revision, expected: text) }

    public func isCurrent(_ ticket: Ticket, text: String) -> Bool {
        ticket.revision == revision && ticket.expected.utf16.elementsEqual(text.utf16)
    }

    public mutating func applyAssist(_ ticket: Ticket, current: String, reply: [String: Any]) -> NativeMarkdownEdit? {
        guard isCurrent(ticket, text: current), reply["changed"] as? Bool == true,
              let edit = NativeMarkdownEdit(reply: reply) else { return nil }
        revision &+= 1
        justInsertedPair = Self.insertsOneCharacterAtCaret(edit, into: current) ? edit : nil
        return edit
    }

    public mutating func backspaceInJustInsertedPair(_ current: NativeMarkdownEdit, deleting range: NSRange, replacement: String) -> NativeMarkdownEdit? {
        guard let pair = justInsertedPair, replacement.isEmpty, range.length == 1, range.location == current.start - 1,
              current.start == current.end, current.start == pair.start, current.text.utf16.elementsEqual(pair.text.utf16) else { return nil }
        let text = current.text as NSString
        let edit = NativeMarkdownEdit(text: text.replacingCharacters(in: NSRange(location: current.start, length: 1), with: ""),
                                      start: current.start, end: current.start)
        record(current)
        return edit
    }

    private static func insertsOneCharacterAtCaret(_ edit: NativeMarkdownEdit, into typed: String) -> Bool {
        let text = edit.text as NSString
        guard edit.start == edit.end, edit.start > 0, edit.start < text.length, text.length == typed.utf16.count + 1 else { return false }
        return text.replacingCharacters(in: NSRange(location: edit.start, length: 1), with: "").utf16.elementsEqual(typed.utf16)
    }

    public mutating func applyReference(_ ticket: Ticket, before: NativeMarkdownEdit, start: Int, end: Int, token: String) -> NativeMarkdownEdit? {
        guard isCurrent(ticket, text: before.text), !token.isEmpty,
              let edit = Self.referenceInsertion(before.text, start: start, end: end, token: token) else { return nil }
        record(before)
        return edit
    }

    public static func referenceInsertion(_ text: String, start: Int, end: Int, token: String) -> NativeMarkdownEdit? {
        let units = Array(text.utf16)
        guard start >= 0, start <= end, end <= units.count else { return nil }
        let closing = units[end...].prefix(2).prefix(while: { $0 == UInt16(UInt8(ascii: "]")) }).count
        let rest = units[(end + closing)...]
        let inserted = Array(token.utf16)
        let value = String(decoding: Array(units[..<start]) + inserted + Array(rest), as: UTF16.self)
        return NativeMarkdownEdit(text: value, start: start + inserted.count, end: start + inserted.count)
    }

    public mutating func applyImages(before: NativeMarkdownEdit, attachmentIDs: [String]) -> NativeMarkdownEdit? {
        guard let edit = Self.imageInsertion(before.text, start: before.start, end: before.end, attachmentIDs: attachmentIDs) else { return nil }
        record(before)
        return edit
    }

    public static func imageInsertion(_ text: String, start: Int, end: Int, attachmentIDs: [String]) -> NativeMarkdownEdit? {
        let units = Array(text.utf16)
        guard !attachmentIDs.isEmpty, start >= 0, start <= end, end <= units.count else { return nil }
        let newline = UInt16(UInt8(ascii: "\n"))
        let lead = start > 0 && units[start - 1] != newline ? "\n" : ""
        let trail = end < units.count && units[end] != newline ? "\n" : ""
        let images = attachmentIDs.map { "![Image](mindwtr://attachment/\($0))" }.joined(separator: "\n\n")
        let inserted = Array((lead + images).utf16)
        let value = String(decoding: Array(units[..<start]) + inserted + Array(trail.utf16) + Array(units[end...]), as: UTF16.self)
        return NativeMarkdownEdit(text: value, start: start + inserted.count, end: start + inserted.count)
    }

    public static func linkMarkdown(_ rich: NSAttributedString) -> String? {
        var markdown = "", linked = false
        rich.enumerateAttribute(NSAttributedString.Key("NSLink"), in: NSRange(location: 0, length: rich.length)) { value, range, _ in
            let raw = (rich.string as NSString).substring(with: range)
            let text = raw.replacingOccurrences(of: "\u{FFFC}", with: "")
            let shown = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && raw.contains("\u{FFFC}") ? "Image" : text
            let href = (value as? URL)?.absoluteString ?? value as? String
            guard let href, let scheme = URL(string: href)?.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme),
                  !shown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { markdown += text; return }
            let label = shown.replacingOccurrences(of: "[", with: "\\[").replacingOccurrences(of: "]", with: "\\]")
            let target = href.replacingOccurrences(of: " ", with: "%20").replacingOccurrences(of: "(", with: "%28").replacingOccurrences(of: ")", with: "%29")
            markdown += "[\(label)](\(target))"
            linked = true
        }
        return linked ? markdown : nil
    }

    public mutating func applyToolbar(_ ticket: Ticket, current: String, before: NativeMarkdownEdit, reply: [String: Any]) -> NativeMarkdownEdit? {
        guard isCurrent(ticket, text: current), ticket.expected.utf16.elementsEqual(before.text.utf16),
              let edit = NativeMarkdownEdit(reply: reply) else { return nil }
        guard !edit.text.utf16.elementsEqual(before.text.utf16) || edit.start != before.start || edit.end != before.end else {
            return nil
        }
        if !edit.text.utf16.elementsEqual(before.text.utf16) { record(before) } else { revision &+= 1 }
        return edit
    }
}
