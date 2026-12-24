import Foundation

public protocol KeptText: Codable, Equatable, Sendable {
    var keptID: String { get }
    var isEmpty: Bool { get }
}

public struct CaptureDraft: KeptText {
    public let captureID: String
    public let text: String
    public let note: String

    public init(captureID: String, text: String, note: String) {
        self.captureID = captureID
        self.text = text
        self.note = note
    }

    public var keptID: String { captureID }
    public var isEmpty: Bool {
        (text + note).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

public struct InboxDraft: KeptText {
    public let keptID: String
    public let taskID: String
    public let title: String
    public let note: String
    public let openedTitle: String
    public let openedNote: String

    public init(keptID: String, taskID: String, title: String, note: String, openedTitle: String, openedNote: String) {
        self.keptID = keptID
        self.taskID = taskID
        self.title = title
        self.note = note
        self.openedTitle = openedTitle
        self.openedNote = openedNote
    }

    public var isEmpty: Bool { isSame(title: openedTitle, note: openedNote) }
    public func isSame(title: String, note: String) -> Bool { self.title == title && self.note == note }
    public func wasOpened(title: String, note: String) -> Bool { openedTitle == title && openedNote == note }
}

public typealias CaptureDraftFile = KeptTextFile<CaptureDraft>
public typealias InboxDraftFile = KeptTextFile<InboxDraft>

extension KeptTextFile where Entry == CaptureDraft {
    init(databaseURL: URL) { url = databaseURL.appendingPathExtension("capture-draft.json") }
}

extension KeptTextFile where Entry == InboxDraft {
    init(databaseURL: URL) { url = databaseURL.appendingPathExtension("inbox-draft.json") }
}

public struct KeptTextFile<Entry: KeptText>: Sendable {
    let url: URL
    var damagedURL: URL { url.appendingPathExtension("damaged") }

    public func keep(_ draft: Entry) throws {
        guard !draft.isEmpty else { return try remove(draft.keptID) }
        var drafts = try keptBeforeWriting()
        if let index = drafts.firstIndex(where: { $0.keptID == draft.keptID }) { drafts[index] = draft }
        else { drafts.append(draft) }
        try write(drafts)
    }

    public func remove(_ keptID: String) throws {
        let drafts = try keptBeforeWriting(), left = drafts.filter { $0.keptID != keptID }
        guard left.count < drafts.count else { return }
        if left.isEmpty { try DurableFile.remove(url) } else { try write(left) }
    }

    public func readOldestFirst() throws -> [Entry] {
        guard FileManager.default.fileExists(atPath: url.path) else { return [] }
        let data = try Data(contentsOf: url)
        if let single = try? JSONDecoder().decode(Entry.self, from: data) { return [single] }
        do { return try JSONDecoder().decode([Entry].self, from: data) }
        catch {
            guard rename(url.path, damagedURL.path) == 0 else { throw HostFailure("Cannot set aside the damaged kept text") }
            throw error
        }
    }

    private func keptBeforeWriting() throws -> [Entry] {
        do { return try readOldestFirst() }
        catch is DecodingError { return [] }
    }

    private func write(_ drafts: [Entry]) throws {
        try DurableFile.write(JSONEncoder().encode(drafts), to: url, privateDraft: true)
    }
}
