import XCTest
@testable import MindwtrNativeCore

final class UITestSeedFilesTests: XCTestCase {
    func testRootSeedFilesRefuseBadNamesAndExistingLibraryFiles() throws {
        let library = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let attachments = library.appendingPathComponent("attachment-files/documents/attachments", isDirectory: true)
        try FileManager.default.createDirectory(at: attachments, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: library) }
        try Data("db".utf8).write(to: library.appendingPathComponent("mindwtr.sqlite"))
        XCTAssertEqual(try UITestSeedFiles.target(for: "root:feed.ics", library: library, attachments: attachments),
                       library.appendingPathComponent("feed.ics"))
        XCTAssertEqual(try UITestSeedFiles.target(for: "tone.wav", library: library, attachments: attachments),
                       attachments.appendingPathComponent("tone.wav"))
        for name in ["root:mindwtr.sqlite", "root:", "root:.", "root:..", "root:a/b", "", ".", "..", "a/b"] {
            XCTAssertThrowsError(try UITestSeedFiles.target(for: name, library: library, attachments: attachments), name)
        }
    }
}
