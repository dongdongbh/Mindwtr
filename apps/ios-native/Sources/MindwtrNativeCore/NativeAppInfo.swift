import Foundation

public enum NativeAppInfo {
    public static let defaultAnalyticsHeartbeatURL = "https://mindwtr-analytics.mindwtr.workers.dev/"
    private static let lock = NSLock()
    private static var installed: String?

    public static func install(_ json: String) {
        lock.lock(); defer { lock.unlock() }
        installed = json
    }

    static var json: String? {
        lock.lock(); defer { lock.unlock() }
        return installed
    }

    public static func displayVersion(info: [String: Any]) -> String {
        let release = ((info["MindwtrReleaseVersion"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !release.isEmpty, !release.contains("$(") {
            return release.hasPrefix("v") ? String(release.dropFirst()) : release
        }
        return ((info["CFBundleShortVersionString"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func encode(info: [String: Any], bundleIdentifier: String?, systemVersion: String, isPad: Bool, isDev: Bool, deviceModel: String = "") -> String {
        func text(_ key: String) -> String { ((info[key] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        let configured = text("MindwtrAnalyticsHeartbeatURL")
        let heartbeatDisabled = ["1", "true", "yes"].contains(text("MindwtrAnalyticsHeartbeatDisabled").lowercased())
        let heartbeat = heartbeatDisabled || bundleIdentifier != NativeLaunchSelection.productionNamespace ? ""
            : configured.isEmpty ? defaultAnalyticsHeartbeatURL : configured
        let object: [String: Any] = [
            "appName": text("CFBundleDisplayName"), "version": text("CFBundleShortVersionString"),
            "releaseVersion": text("MindwtrReleaseVersion"), "build": text("CFBundleVersion"),
            "packageName": bundleIdentifier ?? "", "isFossBuild": false, "isDev": isDev,
            "platform": "ios", "platformVersion": systemVersion, "osRelease": systemVersion, "isPad": isPad, "deviceModel": deviceModel,
            "feedbackEndpointUrl": text("MindwtrFeedbackEndpointURL"),
            "analyticsHeartbeatUrl": heartbeat,
            "analyticsHeartbeatChannel": "",
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }

    public static func machineIdentifier(environment: [String: String] = ProcessInfo.processInfo.environment) -> String {
        if let simulated = environment["SIMULATOR_MODEL_IDENTIFIER"], !simulated.isEmpty { return simulated }
        var system = utsname()
        uname(&system)
        return withUnsafeBytes(of: &system.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
    }
}
