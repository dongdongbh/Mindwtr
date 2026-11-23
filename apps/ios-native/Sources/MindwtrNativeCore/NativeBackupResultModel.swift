import Foundation

public enum NativeBackupResultModel {
    private static let textKeys: Set<String> = ["title", "message", "undoLabel", "doneLabel"]

    public static func accepts(_ model: [String: Any]) -> Bool {
        Set(model.keys) == textKeys && model.values.allSatisfy({ $0 is String })
            && ["title", "message", "doneLabel"].allSatisfy({ !((model[$0] as? String) ?? "").isEmpty })
    }
}
