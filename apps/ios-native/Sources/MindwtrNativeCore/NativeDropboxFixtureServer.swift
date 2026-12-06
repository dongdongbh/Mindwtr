#if DEBUG
import Foundation

final class NativeDropboxFixtureServer: @unchecked Sendable {
    private let lock = NSLock()
    private var files: [String: (bytes: Data, rev: String)] = [:]
    private var revision = 0
    private var unexpected: [String] = []
    private var uploads = 0
    var current = true
    var latency: TimeInterval = 0
    var refusesEncryptedUploads = false
    var offline = false
    var observed: (uploads: Int, unexpected: [String]) { lock.lock(); defer { lock.unlock() }; return (uploads, unexpected) }
    func text(_ path: String) -> String? { lock.lock(); defer { lock.unlock() }; return files[path].map { String(decoding: $0.bytes, as: UTF8.self) } }
    var isCurrent: Bool { lock.lock(); defer { lock.unlock() }; return current }
    func setCurrent(_ value: Bool) { lock.lock(); current = value; lock.unlock() }
    func seed(_ path: String, _ bytes: Data) {
        lock.lock(); defer { lock.unlock() }
        revision += 1
        files[path.lowercased()] = (bytes: bytes, rev: "rev" + String(revision))
    }

    private func metadata(_ path: String, _ entry: (bytes: Data, rev: String)) -> [String: Any] {
        [".tag": "file", "rev": entry.rev, "path_lower": path, "path_display": path,
         "name": String(path.split(separator: "/").last ?? ""), "size": entry.bytes.count, "id": "id:" + path]
    }
    private func encoded(_ value: Any) -> Data { (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data() }
    private let missing = Data("{\"error_summary\":\"path/not_found/..\",\"error\":{\".tag\":\"path\",\"path\":{\".tag\":\"not_found\"}}}".utf8)

    func respond(_ request: URLRequest, body: Data) -> (Int, Data, [String: String]) {
        lock.lock(); defer { lock.unlock() }
        let url = request.url?.absoluteString ?? ""
        guard request.httpMethod == "POST" else { unexpected.append(url); return (400, Data(), [:]) }
        if url == "https://api.dropboxapi.com/oauth2/token" {
            if String(decoding: body, as: UTF8.self).contains("grant_type=authorization_code") {
                return (200, Data("{\"access_token\":\"controlled-refreshed\",\"refresh_token\":\"controlled-refresh\",\"expires_in\":14400}".utf8), [:])
            }
            return (200, Data("{\"access_token\":\"controlled-refreshed\",\"expires_in\":14400}".utf8), [:])
        }
        guard request.value(forHTTPHeaderField: "Authorization") == "Bearer controlled-refreshed" else { unexpected.append(url); return (401, Data(), [:]) }
        let header = request.value(forHTTPHeaderField: "Dropbox-API-Arg").map { Data($0.utf8) } ?? body
        let arg = (try? JSONSerialization.jsonObject(with: header)) as? [String: Any] ?? [:]
        let path = (arg["path"] as? String ?? "").lowercased()
        switch url {
        case "https://api.dropboxapi.com/2/files/get_metadata":
            guard let entry = files[path] else { return (409, missing, [:]) }
            return (200, encoded(metadata(path, entry)), [:])
        case "https://api.dropboxapi.com/2/files/list_folder":
            let children = files.filter { $0.key.hasPrefix(path + "/") && !$0.key.dropFirst(path.count + 1).contains("/") }
            if children.isEmpty && !path.isEmpty { return (409, missing, [:]) }
            return (200, encoded(["entries": children.map { metadata($0.key, $0.value) }, "has_more": false, "cursor": "end"]), [:])
        case "https://content.dropboxapi.com/2/files/download":
            guard let entry = files[path] else { return (409, missing, [:]) }
            return (200, entry.bytes, ["Dropbox-API-Result": String(decoding: encoded(metadata(path, entry)), as: UTF8.self)])
        case "https://content.dropboxapi.com/2/files/upload":
            let mode = arg["mode"] as? [String: Any], tag = mode?[".tag"] as? String
            if tag == "add" && files[path] != nil || tag == "update" && files[path]?.rev != mode?["update"] as? String {
                return (409, Data("{\"error_summary\":\"path/conflict/..\",\"error\":{\".tag\":\"path\",\"path\":{\".tag\":\"conflict\"}}}".utf8), [:])
            }
            if refusesEncryptedUploads && path.contains(".enc") {
                return (507, Data("{\"error_summary\":\"path/insufficient_space/..\",\"error\":{\".tag\":\"path\",\"path\":{\".tag\":\"insufficient_space\"}}}".utf8), [:])
            }
            revision += 1; uploads += 1
            let entry = (bytes: body, rev: "rev" + String(revision)); files[path] = entry
            return (200, encoded(metadata(path, entry)), [:])
        case "https://api.dropboxapi.com/2/files/delete_v2":
            guard let entry = files.removeValue(forKey: path) else { return (409, missing, [:]) }
            return (200, encoded(["metadata": metadata(path, entry)]), [:])
        default:
            unexpected.append(url); return (400, Data(), [:])
        }
    }
}

final class NativeDropboxFixtureProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var store: NativeDropboxFixtureServer?
    static func install(_ value: NativeDropboxFixtureServer) { lock.lock(); store = value; lock.unlock() }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock(); let state = Self.store; Self.lock.unlock()
        guard let state, let url = request.url else { client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost)); return }
        if state.offline { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)); return }
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; body.append(buffer, count: count) }
        }
        if state.latency > 0 { Thread.sleep(forTimeInterval: state.latency) }
        let (status, bytes, extra) = state.respond(request, body: body)
        var headers = ["Content-Type": "application/json", "Content-Length": String(bytes.count), "Date": HTTPURLResponse.dropboxFixtureDateFormatter.string(from: Date())]
        for (name, value) in extra { headers[name] = value }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: bytes); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private extension HTTPURLResponse {
    static let dropboxFixtureDateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.timeZone = TimeZone(identifier: "GMT")
        formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        return formatter
    }()
}

extension NativeDropboxFixtureServer {
    static func configuration(seed: [String: Data] = [:], latency: TimeInterval = 0, refusesEncryptedUploads: Bool = false,
                              offline: Bool = false) -> URLSessionConfiguration {
        let server = NativeDropboxFixtureServer()
        server.latency = latency
        server.refusesEncryptedUploads = refusesEncryptedUploads
        server.offline = offline
        for (path, bytes) in seed { server.seed(path, bytes) }
        NativeDropboxFixtureProtocol.install(server)
        let value = URLSessionConfiguration.ephemeral
        value.protocolClasses = [NativeDropboxFixtureProtocol.self]
        return value
    }
}
#endif
