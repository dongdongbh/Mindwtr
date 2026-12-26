import XCTest
import Foundation
import Security
@testable import MindwtrNativeCore

enum AppFolderLayout {
    case library, production

    static let fixtures = URL(fileURLWithPath: "/private/var/tmp/mindwtr-native-tests", isDirectory: true)

    func database(_ root: URL) -> URL { root.appendingPathComponent(self == .library ? "core.sqlite" : "Documents/SQLite/mindwtr.db") }
    func managed(_ root: URL) -> URL {
        root.appendingPathComponent(self == .library ? "attachment-files/documents/attachments" : "Documents/attachments", isDirectory: true)
    }
    func cache(_ root: URL) -> URL { root.appendingPathComponent(self == .library ? "attachment-files/cache" : "Library/Caches", isDirectory: true) }
    func log(_ root: URL) -> String {
        (try? String(contentsOf: database(root).deletingLastPathComponent().appendingPathComponent("logs/mindwtr.log"), encoding: .utf8)) ?? ""
    }

    func host(_ root: URL, bundle: URL, faults: HostIOFaults) -> CoreHost {
        guard self == .production else { return CoreHost(databaseURL: database(root), bundleURL: bundle, faults: faults) }
        try! seedInstalledApp(root)
        if faults.secretStatus == nil { faults.secretStatus = { _, _ in errSecItemNotFound } }
        return try! CoreHost(rnAdoptionContainerURL: root, bundleURL: bundle, faults: faults)
    }

    func files(_ root: URL) throws -> NativeAttachmentFiles {
        guard self == .production else { return try NativeAttachmentFiles(libraryRoot: root) }
        try seedInstalledApp(root)
        return try NativeAttachmentFiles(rnAdoptionContainerURL: root)
    }

    private func seedInstalledApp(_ container: URL) throws {
        let files = FileManager.default, database = database(container)
        let manifest = container.appendingPathComponent("Library/Application Support/tech.dongdongbh.mindwtr/RCTAsyncLocalStorage_V1/manifest.json")
        for directory in [database.deletingLastPathComponent(), manifest.deletingLastPathComponent(), cache(container)] {
            try files.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        if !files.fileExists(atPath: manifest.path) { try Data(#"{"@mindwtr_sync_backend":"off"}"#.utf8).write(to: manifest) }
        guard !files.fileExists(atPath: database.path) else { return }
        let sqlite = try SQLiteBridge(url: database); defer { sqlite.close() }
        _ = try sqlite.execute("PRAGMA user_version = 0")
    }

    func install(in fixture: URL) throws -> URL {
        let container = fixture.appendingPathComponent("Application/" + UUID().uuidString, isDirectory: true)
        let root = self == .production ? container : container.appendingPathComponent("Library/NativeUITests/" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    static func touchFileRecords(under root: URL) -> () -> Void {
        let stop = DispatchSemaphore(value: 0), stopped = DispatchSemaphore(value: 0), path = root.path
        Thread.detachNewThread {
            while stop.wait(timeout: .now()) == .timedOut {
                for name in FileManager.default.enumerator(atPath: path)?.compactMap({ $0 as? String }) ?? [] where !name.contains("Application Support") && !name.contains(".db") && !name.contains("sqlite") {
                    let file = Darwin.open(path + "/" + name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
                    guard file >= 0 else { continue }
                    var value = stat()
                    if fstat(file, &value) == 0, value.st_mode & S_IFMT == S_IFREG { _ = fchmod(file, value.st_mode & 0o7777) }
                    Darwin.close(file)
                }
            }
            stopped.signal()
        }
        return { stop.signal(); stopped.wait() }
    }

    func restartPhone(_ root: URL) throws {
        var info = stat()
        guard lstat(root.path, &info) == 0 else { throw HostFailure("The app folder is missing") }
        let folder = database(root).deletingLastPathComponent(), old = "(?<![0-9:])\(UInt64(info.st_dev)):(?=[0-9])"
        let seals = draftSeals(root), files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).filter { $0.pathExtension == "json" }
        let saved = try files.map { try String(contentsOf: $0, encoding: .utf8) }.joined()
        var next = UInt64(info.st_dev) + 2; while saved.contains("\(next)") { next += 2 }
        for file in files {
            let text = try String(contentsOf: file, encoding: .utf8)
            let changed = text.replacingOccurrences(of: old, with: "\(next):", options: .regularExpression)
                .replacingOccurrences(of: "(device[^0-9a-z]+)\(UInt64(info.st_dev))(?![0-9])", with: "$1\(next)", options: .regularExpression)
            if changed != text { try Data(changed.utf8).write(to: file) }
        }
        let journal = database(root).appendingPathExtension("pending.json")
        guard var command = try? String(contentsOf: journal, encoding: .utf8) else { return }
        for (kind, seal) in draftSeals(root) { if let before = seals[kind] { command = command.replacingOccurrences(of: before, with: seal) } }
        try Data(command.utf8).write(to: journal)
    }
    private func draftSeals(_ root: URL) -> [String: String] {
        typealias Store = NativeAttachmentDraftStore
        guard let record = try? Store(databaseURL: database(root)).readVersioned()?.record else { return [:] }
        var seals: [String: String] = [:]
        switch record {
        case .legacy(let draft): seals["save"] = try? Store.ownedSaveFingerprint(draft); seals["discard"] = try? Store.ownedDiscardFingerprint(draft)
        case .mixed(let draft): seals["save"] = try? Store.mixedFingerprint(draft); seals["discard"] = try? Store.ownedMixedDiscardFingerprint(draft)
        case .availability(let draft): seals["save"] = try? Store.availabilityFingerprint(draft); seals["discard"] = try? Store.ownedAvailabilityDiscardFingerprint(draft)
        }
        return seals
    }

    func move(_ root: URL, foreign: Bool = false) throws -> URL {
        let suffix = self == .production ? [] : root.pathComponents.suffix(3)
        let old = suffix.reduce(root) { url, _ in url.deletingLastPathComponent() }
        let applications = old.deletingLastPathComponent()
        let next = (foreign ? applications.deletingLastPathComponent().appendingPathComponent("Foreign/Application", isDirectory: true) : applications)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: next.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: old, to: next)
        return suffix.reduce(next) { $0.appendingPathComponent($1, isDirectory: true) }
    }
}
