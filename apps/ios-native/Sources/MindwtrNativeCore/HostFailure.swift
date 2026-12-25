import Foundation

struct HostFailure: LocalizedError {
    let message: String
    let userText: String?
    init(_ message: String, userText: String? = nil) { self.message = message; self.userText = userText }
    init(reply: [String: Any]) {
        self.init(reply["error"] as? String ?? "Core command failed", userText: reply["userText"] as? String)
    }
    var errorDescription: String? { message }
}

public enum CoreErrorReply {
    public static func hasExpectedKeys(_ error: [String: Any]) -> Bool {
        Set(error.keys).subtracting(["userText"]) == Set(["code", "message"])
            && (error["userText"] == nil || error["userText"] is String)
    }
}

