import Foundation
import Network

final class NativeHTTPJobs: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    static let maximumBytes = 8 * 1024 * 1024
    private static let methods: Set<String> = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "PROPFIND", "MKCOL", "MOVE", "COPY"]
    private static let framing: Set<String> = ["host", "content-length", "transfer-encoding", "connection", "proxy-connection", "upgrade", "te", "trailer"]
    private static let runningLimit = 4
    private static let jobLimit = 16
    private static let unansweredReportInterval: TimeInterval = 60
    private static let pathMonitor: NWPathMonitor = {
        let monitor = NWPathMonitor()
        monitor.start(queue: DispatchQueue(label: "tech.dongdongbh.mindwtr.native-http-path"))
        return monitor
    }()
    private let condition = NSCondition()
    private let registry: NativeAttachmentLocalRequests
    private let delegateQueue = OperationQueue()
    private var session: URLSession!
    private let generation = UUID().uuidString.lowercased()
    private var sequence: UInt64 = 0
    private var jobs: [String: Job] = [:]
    private var taskIDs: [Int: String] = [:]
    private var ready: [String] = []
    private var waiting: [String] = []
    private var taken: String?
    private var accepting = true
    private var invalidated = false
    private var wake: (() -> Void)?
    private var report: ((String, [String: String]) -> Void)?
    private var lastUnansweredReports: [String: TimeInterval] = [:]
    private var suppressedUnanswered: [String: Int] = [:]
    private var byteLimit = NativeHTTPJobs.maximumBytes
    private var responseLimit = NativeHTTPJobs.maximumBytes
    private var localHTTPLogged = false
    #if DEBUG
    var beforeCompletion: (() -> Void)?
    #endif

    private final class Job {
        let id: String, registryID: UUID, token: NativeAttachmentCancellation
        let method: String, redirect: String, origin: URL
        let authorization: String?
        let userAgent: String?
        let fileStartBytes: Int?
        let task: URLSessionDataTask
        var response: HTTPURLResponse?
        var data = Data()
        var expectedLength: Int64?
        var unsupportedEncoding = false
        var hops = 0
        var error: String?
        var responseTooLarge = false
        var receivedFileStart = false
        var cancelled = false
        var finished = false
        var submittedAt: TimeInterval = 0
        var resumedAt: TimeInterval?
        var metrics: URLSessionTaskMetrics?
        init(id: String, registryID: UUID, token: NativeAttachmentCancellation, method: String,
             redirect: String, origin: URL, authorization: String?, userAgent: String?, fileStartBytes: Int?, task: URLSessionDataTask) {
            self.id = id; self.registryID = registryID; self.token = token
            self.method = method; self.redirect = redirect; self.origin = origin; self.task = task
            self.authorization = authorization; self.userAgent = userAgent; self.fileStartBytes = fileStartBytes
        }
        var serverIgnoredRange: Bool { fileStartBytes != nil && response?.statusCode == 200 }
        var bodyless: Bool { method == "HEAD" || response?.statusCode == 204 || response?.statusCode == 304 }
    }

    convenience init(registry: NativeAttachmentLocalRequests) {
        self.init(registry: registry, configuration: .ephemeral, limit: Self.maximumBytes, timeout: 300)
    }
    #if DEBUG
    convenience init(registry: NativeAttachmentLocalRequests, faults: HostIOFaults?) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = faults?.httpConfiguration?.protocolClasses ?? configuration.protocolClasses
        let limit = faults?.httpByteLimit ?? Self.maximumBytes
        self.init(registry: registry, configuration: configuration,
                  limit: (1...Self.maximumBytes).contains(limit) ? limit : Self.maximumBytes, timeout: faults?.httpTimeout ?? 300)
    }
    #endif
    convenience init(voiceRegistry registry: NativeAttachmentLocalRequests, configuration: URLSessionConfiguration = .ephemeral) {
        self.init(registry: registry, configuration: configuration, limit: Self.maximumBytes, timeout: 30, responseLimit: 2 * 1024 * 1024)
    }
    private init(registry: NativeAttachmentLocalRequests, configuration: URLSessionConfiguration, limit: Int, timeout: TimeInterval, responseLimit: Int? = nil) {
        self.registry = registry
        super.init()
        _ = Self.pathMonitor
        byteLimit = limit; self.responseLimit = responseLimit ?? limit
        configuration.urlCache = nil; configuration.httpCookieStorage = nil; configuration.urlCredentialStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForResource = timeout
        configuration.timeoutIntervalForRequest = timeout
        configuration.waitsForConnectivity = false
        delegateQueue.name = "tech.dongdongbh.mindwtr.native-http"
        delegateQueue.maxConcurrentOperationCount = 1
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: delegateQueue)
    }

    func setWake(_ callback: (() -> Void)?) { condition.lock(); wake = callback; condition.unlock() }
    func setReport(_ callback: ((String, [String: String]) -> Void)?) { condition.lock(); report = callback; condition.unlock() }

    private func failure(_ message: String = "HTTP request is invalid") -> HostFailure { HostFailure(message) }
    private func requestTooLarge() -> HostFailure { HostFailure("Request exceeds the \(byteLimit) byte upload limit") }
    private func allowedURL(_ url: URL) -> Bool { Self.allowedURL(url) }


    static func allowedURL(_ url: URL) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let raw = parts.host, !raw.isEmpty, parts.user == nil, parts.password == nil else { return false }
        switch parts.scheme?.lowercased() {
        case "https": return true
        case "http": break
        default: return false
        }
        var host = raw.lowercased()
        if host.hasPrefix("["), host.hasSuffix("]") { host = String(host.dropFirst().dropLast()) }
        if host == "localhost" || host == "::1" { return true }
        if host.contains(":") { return host.hasPrefix("fc") || host.hasPrefix("fd") || host.hasPrefix("fe80:") }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        func decimal(_ label: Substring) -> Bool { !label.isEmpty && label.utf8.allSatisfy { (48...57).contains($0) } }
        let last = labels.last(where: { !$0.isEmpty }) ?? ""


        if decimal(last) || (last.hasPrefix("0x") && last.dropFirst(2).allSatisfy(\.isHexDigit)) {
            guard labels.count == 4, labels.allSatisfy({ decimal($0) && ($0.count == 1 || $0.first != "0") }) else { return false }
            let octets = labels.compactMap { Int($0) }
            guard octets.count == 4, octets.allSatisfy({ (0...255).contains($0) }) else { return false }
            let (first, second) = (octets[0], octets[1])
            return first == 127 || first == 10 || (first == 172 && (16...31).contains(second))
                || (first == 192 && second == 168) || (first == 100 && (64...127).contains(second))
        }
        if host.contains(".") { return host.hasSuffix(".local") || host.hasSuffix(".localdomain") || host.hasSuffix(".home.arpa") }
        return host.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "-" }
    }
    private func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        a.scheme?.lowercased() == b.scheme?.lowercased() && a.host?.lowercased() == b.host?.lowercased()
            && (a.port ?? (a.scheme?.lowercased() == "https" ? 443 : 80)) == (b.port ?? (b.scheme?.lowercased() == "https" ? 443 : 80))
    }

    func submit(_ json: String) throws -> String {
        guard json.utf8.count <= 12 * 1024 * 1024 else { throw requestTooLarge() }
        guard let input = try? NativeJSON.jsonObject(with: Data(json.utf8)) as? [String: Any],
              Set(input.keys).isSubset(of: Set(["url", "method", "redirect", "headers", "text", "base64"])),
              ["url", "method", "redirect", "headers"].allSatisfy({ input[$0] != nil }),
              !(input["text"] != nil && input["base64"] != nil),
              let rawURL = input["url"] as? String, !rawURL.isEmpty, rawURL.utf8.count <= 16 * 1024,
              !rawURL.unicodeScalars.contains(where: { $0.value <= 32 || $0.value == 127 }),
              let url = URL(string: rawURL), allowedURL(url),
              let method = input["method"] as? String, Self.methods.contains(method),
              let redirect = input["redirect"] as? String, ["follow", "manual", "error"].contains(redirect),
              let pairs = input["headers"] as? [[Any]], pairs.count <= 1024 else { throw failure() }
        var request = URLRequest(url: url)
        request.httpMethod = method
        var headerBytes = 0, names = Set<String>()
        for pair in pairs {
            guard pair.count == 2, let name = pair[0] as? String, let value = pair[1] as? String,
                  !name.isEmpty, name.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || Array("!#$%&'*+-.^_`|~".utf8).contains($0) }),
                  !value.unicodeScalars.contains(where: { ($0.value < 32 && $0.value != 9) || $0.value == 127 }),
                  !Self.framing.contains(name.lowercased()), names.insert(name.lowercased()).inserted else { throw failure() }
            headerBytes += name.utf8.count + value.utf8.count
            guard headerBytes <= 64 * 1024 else { throw failure() }
            if name.lowercased() == "accept-encoding", value.trimmingCharacters(in: .whitespaces).lowercased() != "identity" { throw failure() }
            request.setValue(value, forHTTPHeaderField: name)
        }
        if !names.contains("accept-encoding") { request.setValue("identity", forHTTPHeaderField: "Accept-Encoding") }
        if input["text"] != nil {
            guard let text = input["text"] as? String else { throw failure() }
            guard text.utf8.count <= byteLimit else { throw requestTooLarge() }
            request.httpBody = Data(text.utf8)
        } else if input["base64"] != nil {
            guard let encoded = input["base64"] as? String else { throw failure() }
            guard encoded.utf8.count <= ((byteLimit + 2) / 3) * 4 else { throw requestTooLarge() }
            guard let bytes = Data(base64Encoded: encoded), bytes.base64EncodedString() == encoded else { throw failure() }
            guard bytes.count <= byteLimit else { throw requestTooLarge() }
            request.httpBody = bytes
        }
        guard !["GET", "HEAD"].contains(method) || request.httpBody == nil else { throw failure() }
        if request.httpBody == nil, ["POST", "PUT", "PATCH"].contains(method) { request.httpBody = Data() }
        let token = NativeAttachmentCancellation(), registryID = UUID()
        registry.register(token, id: registryID)
        condition.lock()
        guard accepting, !token.isCancelled, jobs.count < Self.jobLimit, sequence < UInt64.max else {
            condition.unlock(); registry.remove(registryID)
            throw failure("HTTP bridge is unavailable or at capacity")
        }
        sequence += 1
        let id = "net:\(generation):\(sequence)", task = session.dataTask(with: request)
        let startNow = jobs.count - waiting.count < Self.runningLimit
        let job = Job(id: id, registryID: registryID, token: token, method: method, redirect: redirect,
                      origin: url, authorization: request.value(forHTTPHeaderField: "Authorization"),
                      userAgent: request.value(forHTTPHeaderField: "User-Agent"),
                      fileStartBytes: Self.fileStartBytes(request.value(forHTTPHeaderField: "Range"), limit: responseLimit), task: task)
        jobs[id] = job
        taskIDs[task.taskIdentifier] = id
        job.submittedAt = ProcessInfo.processInfo.systemUptime
        if startNow { job.resumedAt = job.submittedAt } else { waiting.append(id) }
        let firstLocalHTTP = url.scheme?.lowercased() == "http" && !localHTTPLogged
        if firstLocalHTTP { localHTTPLogged = true }
        let reporter = report
        condition.unlock()
        if firstLocalHTTP { reporter?("local-http", [:]) }
        token.setCancellationHandler { [weak self] in self?.abort(id) }
        if startNow { task.resume() }
        return id
    }

    static func fileStartBytes(_ range: String?, limit: Int) -> Int? {
        let prefix = "bytes=0-"
        guard let range, range.hasPrefix(prefix) else { return nil }
        let digits = range.dropFirst(prefix.count)
        guard digits.utf8.allSatisfy({ (48...57).contains($0) }), let last = Int(digits), last < limit else { return nil }
        return last + 1
    }

    func abort(_ id: String) {
        condition.lock(); let job = jobs[id]; job?.cancelled = true; job?.responseTooLarge = false
        let queued = waiting.contains(id) ? job.map { unansweredSummary($0, outcome: "cancelled", queued: true) } : nil
        let dequeued = dequeue([id]), callback = dequeued.isEmpty ? nil : wake
        condition.unlock()
        settleDequeued(dequeued); callback?()
        if dequeued.isEmpty { job?.task.cancel() }
        if let queued { emitUnanswered(queued) }
    }

    private func dequeue(_ ids: [String]) -> [Job] {
        let dequeued = ids.compactMap { id in waiting.firstIndex(of: id).map { waiting.remove(at: $0) } }.compactMap { jobs[$0] }
        for job in dequeued {
            job.cancelled = true; job.error = "Request cancelled"; job.finished = true
            taskIDs.removeValue(forKey: job.task.taskIdentifier); ready.append(job.id)
        }
        if !dequeued.isEmpty { condition.broadcast() }
        return dequeued
    }

    private func settleDequeued(_ dequeued: [Job]) {
        for job in dequeued { registry.remove(job.registryID); job.task.cancel() }
    }

    private func resumeWaiting() {
        guard accepting else { return }
        while jobs.count - waiting.count < Self.runningLimit, !waiting.isEmpty, let job = jobs[waiting.removeFirst()] {
            job.resumedAt = ProcessInfo.processInfo.systemUptime
            job.task.resume()
        }
    }


    func next() throws -> (json: String, body: Bool)? {
        condition.lock(); defer { condition.unlock() }
        guard taken == nil else { throw failure("HTTP response body is unavailable") }
        guard !ready.isEmpty, let job = jobs[ready.removeFirst()] else { return nil }
        var input: [String: Any]
        if let error = job.error {
            input = ["id": job.id, "error": error]
            if job.responseTooLarge {
                input["errorCode"] = "response-too-large"; input["limitBytes"] = responseLimit
            }
            jobs.removeValue(forKey: job.id)
            resumeWaiting()
        } else if let response = job.response, let url = response.url {
            input = ["id": job.id, "status": response.statusCode, "statusText": "", "url": url.absoluteString,
                     "redirected": job.hops > 0, "headers": headers(response), "body": true]
            taken = job.id
        } else { throw failure("HTTP response is unavailable") }
        return (String(decoding: try JSONSerialization.data(withJSONObject: input), as: UTF8.self), taken != nil)
    }

    func body() throws -> (base64: String, completed: Bool) {
        condition.lock(); defer { condition.unlock() }
        guard let id = taken, let job = jobs.removeValue(forKey: id), job.finished, job.error == nil else {
            throw failure("HTTP response body is unavailable")
        }
        taken = nil
        resumeWaiting()
        return (job.data.base64EncodedString(), !job.cancelled && !job.token.isCancelled)
    }

    private func headers(_ response: HTTPURLResponse) -> [[String]] {
        response.allHeaderFields.map { [String(describing: $0.key), String(describing: $0.value)] }.sorted { $0[0] < $1[0] }
    }
    private func value(_ name: String, in response: HTTPURLResponse) -> String? {
        headers(response).first { $0[0].lowercased() == name }?[1]
    }
    private func job(_ task: URLSessionTask) -> Job? { taskIDs[task.taskIdentifier].flatMap { jobs[$0] } }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        condition.lock()
        var next: URLRequest?
        if let job = job(task), !job.cancelled {
            if job.redirect == "manual" {                                                  }
            else if job.redirect == "error" { job.error = "fetch failed: unexpected redirect" }
            else if job.hops < 5, let url = request.url, allowedURL(url), sameOrigin(url, job.origin) {


                var followed = request
                if let authorization = job.authorization { followed.setValue(authorization, forHTTPHeaderField: "Authorization") }
                if let userAgent = job.userAgent { followed.setValue(userAgent, forHTTPHeaderField: "User-Agent") }
                job.hops += 1; next = followed
            } else { job.error = "fetch failed: unexpected redirect" }
        }
        condition.unlock(); completionHandler(next)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        condition.lock()
        var disposition: URLSession.ResponseDisposition = .cancel
        if let job = job(dataTask), !job.cancelled, job.error == nil, let response = response as? HTTPURLResponse,
           let url = response.url, allowedURL(url), sameOrigin(url, job.origin), (100...599).contains(response.statusCode) {
            job.response = response
            let pairs = headers(response)
            if pairs.reduce(0, { $0 + $1[0].utf8.count + $1[1].utf8.count }) > 64 * 1024 { job.error = "HTTP response headers exceed the limit" }
            if let raw = value("content-length", in: response) {
                let text = raw.trimmingCharacters(in: .whitespaces)
                if text.isEmpty || !text.utf8.allSatisfy({ (48...57).contains($0) }) || Int64(text) == nil { job.error = "Network request failed" }
                else { job.expectedLength = Int64(text) }
            }
            let encoding = value("content-encoding", in: response)?.trimmingCharacters(in: .whitespaces).lowercased()
            job.unsupportedEncoding = encoding != nil && encoding != "identity"
            if !job.bodyless, !job.serverIgnoredRange, let length = job.expectedLength, length > Int64(responseLimit) {
                job.error = "Response exceeds the \(responseLimit) byte download limit"; job.responseTooLarge = true
            }
            if job.error == nil { disposition = .allow }
        } else if let job = job(dataTask), !job.cancelled, job.error == nil {
            job.error = "Network request failed"
        }
        condition.unlock(); completionHandler(disposition)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        condition.lock()
        var cancel = false
        if let job = job(dataTask), !job.finished, !job.cancelled, job.error == nil, !job.bodyless {
            if job.unsupportedEncoding { job.error = "HTTP response encoding is unsupported"; cancel = true }
            else if job.serverIgnoredRange, let wanted = job.fileStartBytes {
                job.data.append(data.prefix(wanted - job.data.count))
                if job.data.count == wanted { job.receivedFileStart = true; cancel = true }
            }
            else if data.count > responseLimit - job.data.count {
                job.error = "Response exceeds the \(responseLimit) byte download limit"; job.responseTooLarge = true; cancel = true
            }
            else { job.data.append(data) }
        }
        condition.unlock(); if cancel { dataTask.cancel() }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        #if DEBUG
        beforeCompletion?()
        #endif
        condition.lock()
        guard let job = job(task), !job.finished else { condition.unlock(); return }
        let unanswered = job.response == nil && (job.cancelled || (job.error == nil && error != nil))
            ? unansweredSummary(job, outcome: Self.unansweredOutcome(cancelled: job.cancelled, error: error)) : nil
        if job.cancelled { job.error = "Request cancelled"; job.responseTooLarge = false }
        else if job.error == nil, !job.receivedFileStart {
            if let error {
                let code = (error as NSError).code
                job.error = code == NSURLErrorTimedOut ? "Network request failed: request timed out"
                    : [NSURLErrorNotConnectedToInternet, NSURLErrorDataNotAllowed].contains(code)
                        ? "Network request failed: The Internet connection appears to be offline." : "Network request failed"
            }
            else if job.response == nil || (!job.bodyless && job.expectedLength != nil && job.expectedLength != Int64(job.data.count)) { job.error = "Network request failed" }
        }
        if job.error != nil { job.data = Data() }
        job.finished = true; taskIDs.removeValue(forKey: task.taskIdentifier); ready.append(job.id)
        let callback = wake
        condition.broadcast(); condition.unlock()
        registry.remove(job.registryID); callback?()
        if let unanswered { deliverUnanswered(unanswered, host: job.origin.host) }
    }

    private func deliverUnanswered(_ summary: [String: String], host: String?) {
        guard summary["phase"] == "none", let host = host?.trimmingCharacters(in: CharacterSet(charactersIn: "[]")), !host.isEmpty else {
            emitUnanswered(summary)
            return
        }
        DispatchQueue.global(qos: .utility).async { [weak self] in
            var resolved = summary
            if let address = Self.lookupAddress(host) {
                let kind = Self.addressClass(address)
                resolved["phase"] = "connect"; resolved["family"] = kind.family; resolved["privateAddress"] = kind.privateAddress
            } else {
                resolved["phase"] = "dns"
            }
            self?.emitUnanswered(resolved)
        }
    }

    private func emitUnanswered(_ summary: [String: String]) {
        condition.lock()
        let now = ProcessInfo.processInfo.systemUptime, kind = (summary["phase"] ?? "") + "/" + (summary["outcome"] ?? "")
        var admitted: [String: String]?
        if let last = lastUnansweredReports[kind], now - last < Self.unansweredReportInterval {
            suppressedUnanswered[kind, default: 0] += 1
        } else {
            lastUnansweredReports[kind] = now
            admitted = summary
            admitted?["suppressed"] = String(suppressedUnanswered.removeValue(forKey: kind) ?? 0)
        }
        let reporter = report
        condition.unlock()
        if let admitted { reporter?("unanswered", admitted) }
    }

    private static func lookupAddress(_ host: String) -> String? {
        var hints = addrinfo()
        hints.ai_socktype = SOCK_STREAM
        var list: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host, nil, &hints, &list) == 0, let first = list else { return nil }
        defer { freeaddrinfo(list) }
        var name = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        guard getnameinfo(first.pointee.ai_addr, first.pointee.ai_addrlen, &name, socklen_t(name.count), nil, 0, NI_NUMERICHOST) == 0 else { return nil }
        return name.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        condition.lock(); job(task)?.metrics = metrics; condition.unlock()
    }

    private static func unansweredOutcome(cancelled: Bool, error: Error?) -> String {
        if cancelled { return "cancelled" }
        switch (error as NSError?)?.code {
        case NSURLErrorCancelled: return "cancelled"
        case NSURLErrorTimedOut: return "timeout"
        case NSURLErrorNotConnectedToInternet, NSURLErrorDataNotAllowed: return "offline"
        default: return "failed"
        }
    }

    private func unansweredSummary(_ job: Job, outcome: String, queued: Bool = false) -> [String: String] {
        let now = ProcessInfo.processInfo.systemUptime
        var summary = Self.pathSummary(queued ? nil : job.metrics?.transactionMetrics.last, path: Self.pathMonitor.currentPath)
        if queued { summary["phase"] = "queued" }
        summary["elapsedMs"] = Self.milliseconds(now - job.submittedAt)
        summary["queuedMs"] = Self.milliseconds((job.resumedAt ?? now) - job.submittedAt)
        summary["outcome"] = outcome
        return summary
    }

    private static func milliseconds(_ interval: TimeInterval) -> String {
        String(min(9_999_999, max(0, Int((interval * 1000).rounded()))))
    }

    private static func pathSummary(_ transaction: URLSessionTaskTransactionMetrics?, path: NWPath) -> [String: String] {
        let phase: String
        if transaction?.requestStartDate != nil { phase = "sent" }
        else if transaction?.secureConnectionStartDate != nil { phase = "tls" }
        else if transaction?.connectStartDate != nil { phase = "connect" }
        else if transaction?.domainLookupStartDate != nil { phase = "dns" }
        else { phase = "none" }
        let interface: String
        if path.availableInterfaces.isEmpty { interface = "none" }
        else if path.usesInterfaceType(.wifi) { interface = "wifi" }
        else if path.usesInterfaceType(.cellular) { interface = "cellular" }
        else if path.usesInterfaceType(.wiredEthernet) { interface = "wired" }
        else { interface = "other" }
        let status: String
        switch path.status {
        case .satisfied: status = "satisfied"
        case .unsatisfied: status = "unsatisfied"
        case .requiresConnection: status = "requires-connection"
        @unknown default: status = "unknown"
        }
        let address = addressClass(transaction?.remoteAddress)
        return ["phase": phase, "interface": interface, "pathStatus": status,
                "expensive": String(path.isExpensive), "constrained": String(path.isConstrained),
                "reused": transaction.map { String($0.isReusedConnection) } ?? "unknown",
                "family": address.family, "privateAddress": address.privateAddress]
    }

    static func addressClass(_ address: String?) -> (family: String, privateAddress: String) {
        guard var text = address?.lowercased(), !text.isEmpty else { return ("none", "unknown") }
        if let zone = text.firstIndex(of: "%") { text = String(text[..<zone]) }
        if text.hasPrefix("::ffff:"), text.contains(".") { text = String(text.dropFirst(7)) }
        if text.contains(":") {
            let local = text == "::1" || text.hasPrefix("fc") || text.hasPrefix("fd")
                || ["fe8", "fe9", "fea", "feb"].contains { text.hasPrefix($0) }
            return ("ipv6", String(local))
        }
        let octets = text.split(separator: ".").compactMap { Int($0) }
        guard octets.count == 4 else { return ("ipv4", "unknown") }
        let (first, second) = (octets[0], octets[1])
        let local = first == 10 || first == 127 || (first == 172 && (16...31).contains(second)) || (first == 192 && second == 168)
            || (first == 169 && second == 254) || (first == 100 && (64...127).contains(second))
        return ("ipv4", String(local))
    }

    func urlSession(_ session: URLSession, didBecomeInvalidWithError error: Error?) {
        condition.lock(); invalidated = true; condition.broadcast(); condition.unlock()
    }

    func cancelAndDrain() {
        condition.lock()
        let dequeued = dequeue(waiting), callback = dequeued.isEmpty ? nil : wake
        let active = jobs.values.filter { !$0.finished }.map { $0.task }
        condition.unlock()
        settleDequeued(dequeued); callback?()
        active.forEach { $0.cancel() }
        condition.lock()
        while jobs.values.contains(where: { !$0.finished }) { condition.wait() }
        condition.unlock()
    }
    func shutdown() {
        condition.lock(); accepting = false; wake = nil; report = nil; let dequeued = dequeue(waiting); condition.unlock()
        settleDequeued(dequeued)
        session.invalidateAndCancel()
        condition.lock()


        while !invalidated || jobs.values.contains(where: { !$0.finished }) { condition.wait() }
        condition.unlock()
        delegateQueue.waitUntilAllOperationsAreFinished()
        condition.lock(); jobs.removeAll(); taskIDs.removeAll(); ready.removeAll(); taken = nil; condition.unlock()
    }
    #if DEBUG
    var counters: (jobs: Int, running: Int) {
        condition.lock(); defer { condition.unlock() }
        return (jobs.count, jobs.values.filter { !$0.finished }.count)
    }
    #endif
}
