import Foundation

public enum NativeChecklistHideDone {
    public static let preferenceKey = "mindwtr:view:checklist:hide-done:v1"

    public static func visible(_ entries: [[String: Any]], hideDone: Bool) -> [[String: Any]] {
        hideDone ? entries.filter { ($0["completed"] as? Bool) != true } : entries
    }

    public static func doneCount(_ checklist: [[String: Any]]) -> Int {
        checklist.filter { ($0["isCompleted"] as? Bool) == true }.count
    }
}
