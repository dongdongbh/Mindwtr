import Foundation

public enum NativeLinkTitleFetch {
    public enum Outcome: Equatable, Sendable {
        case page(String)
        case refused
        case failed
    }

    public static let maximumBytes = 128 * 1024
    public static let timeout: TimeInterval = 4
    public static let userAgent = "Mindwtr (iOS; +https://github.com/dongdongbh/Mindwtr)"

    public static func configuration() -> URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = timeout
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.waitsForConnectivity = false
        return configuration
    }

    public static func page(_ address: String, configuration: URLSessionConfiguration = configuration()) async -> Outcome {
        guard let url = URL(string: address), let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              url.host?.isEmpty == false, url.user == nil, url.password == nil else { return .refused }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: timeout)
        request.httpShouldHandleCookies = false
        request.setValue("text/html, application/xhtml+xml", forHTTPHeaderField: "Accept")
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        let session = URLSession(configuration: configuration, delegate: RedirectRefusal(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let (bytes, response) = try await session.bytes(for: request)
            defer { bytes.task.cancel() }
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode),
                  htmlContentType(http.value(forHTTPHeaderField: "Content-Type")) else { return .refused }
            var data = Data()
            data.reserveCapacity(maximumBytes)
            for try await byte in bytes {
                data.append(byte)
                if data.count >= maximumBytes { break }
            }
            return .page(String(decoding: data, as: UTF8.self))
        } catch {
            return .failed
        }
    }

    static func htmlContentType(_ value: String?) -> Bool {
        guard let value else { return false }
        return value.range(of: #"^(?:text/html|application/xhtml\+xml)(?:\s*;|\s*$)"#,
                           options: [.regularExpression, .caseInsensitive]) != nil
    }

    private final class RedirectRefusal: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
}
