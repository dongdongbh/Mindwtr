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

    public func keep(_ draft: CaptureDraft?) throws {
        if let draft, !draft.isEmpty { try DurableFile.write(JSONEncoder().encode(draft), to: url, privateDraft: true) }
        else if FileManager.default.fileExists(atPath: url.path) { try DurableFile.remove(url) }
    }

    public func read() throws -> CaptureDraft? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let data = try Data(contentsOf: url)
        do { return try JSONDecoder().decode(CaptureDraft.self, from: data) }
        catch {
            guard rename(url.path, damagedURL.path) == 0 else { throw HostFailure("Cannot set aside the damaged Add Task text") }
            throw error
        }
    }
}
