import Foundation

#if DEBUG
public enum UITestSeedFiles {
    public static func target(for name: String, library: URL, attachments: URL) throws -> URL {
        let inRoot = name.hasPrefix("root:")
        let fileName = inRoot ? String(name.dropFirst("root:".count)) : name
        guard !fileName.isEmpty, !fileName.contains("/"), fileName != ".", fileName != ".." else {
            throw CocoaError(.coderReadCorrupt)
        }
        let target = (inRoot ? library : attachments).appendingPathComponent(fileName)
        guard !inRoot || !FileManager.default.fileExists(atPath: target.path) else { throw CocoaError(.coderReadCorrupt) }
        return target
    }
}
#endif
