import CoreFoundation
import Foundation

public enum NativeBackupResultModel {
    private static let textKeys: Set<String> = ["title", "message", "undoLabel", "doneLabel"]

    public static func accepts(_ model: [String: Any]) -> Bool {
        Set(model.keys) == textKeys.union(["durationMs"])
            && textKeys.allSatisfy({ model[$0] is String })
            && ["title", "message", "doneLabel"].allSatisfy({ !((model[$0] as? String) ?? "").isEmpty })
            && validDuration(model["durationMs"])
    }

    private static func validDuration(_ value: Any?) -> Bool {
        if value is NSNull { return true }
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return false }
        let milliseconds = number.doubleValue
        return milliseconds.isFinite && milliseconds >= 0 && milliseconds <= 9_007_199_254_740_991
            && milliseconds.rounded() == milliseconds
    }
}
