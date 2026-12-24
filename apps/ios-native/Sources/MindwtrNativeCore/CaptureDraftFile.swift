import Foundation

public struct CaptureDraft: Codable, Equatable, Sendable {
    public let captureID: String
    public let text: String
    public let note: String

    public init(captureID: String, text: String, note: String) {
        self.captureID = captureID
        self.text = text
        self.note = note
    }

    public var isEmpty: Bool {
        (text + note).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

public struct CaptureDraftFile: Sendable {
    let url: URL
    var damagedURL: URL { url.appendingPathExtension("damaged") }

    init(databaseURL: URL) { url = databaseURL.appendingPathExtension("capture-draft.json") }

    public func keep(_ draft: CaptureDraft) throws {
        guard !draft.isEmpty else { return try remove(draft.captureID) }
        var drafts = try keptBeforeWriting()
        if let index = drafts.firstIndex(where: { $0.captureID == draft.captureID }) { drafts[index] = draft }
        else { drafts.append(draft) }
        try write(drafts)
    }

    public func remove(_ captureID: String) throws {
        let drafts = try keptBeforeWriting(), left = drafts.filter { $0.captureID != captureID }
        guard left.count < drafts.count else { return }
        if left.isEmpty { try DurableFile.remove(url) } else { try write(left) }
    }

    public func readOldestFirst() throws -> [CaptureDraft] {
        guard FileManager.default.fileExists(atPath: url.path) else { return [] }
        let data = try Data(contentsOf: url)
        if let single = try? JSONDecoder().decode(CaptureDraft.self, from: data) { return [single] }
        do { return try JSONDecoder().decode([CaptureDraft].self, from: data) }
        catch {
            guard rename(url.path, damagedURL.path) == 0 else { throw HostFailure("Cannot set aside the damaged Add Task text") }
            throw error
        }
    }

    private func keptBeforeWriting() throws -> [CaptureDraft] {
        do { return try readOldestFirst() }
        catch is DecodingError { return [] }
    }

    private func write(_ drafts: [CaptureDraft]) throws {
        try DurableFile.write(JSONEncoder().encode(drafts), to: url, privateDraft: true)
    }
}
