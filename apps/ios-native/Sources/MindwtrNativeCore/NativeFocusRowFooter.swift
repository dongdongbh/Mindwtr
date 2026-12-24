import Foundation

public enum NativeFocusRowFooter {
    public static func text(row: [String: Any]) -> String {
        if let reveal = row["revealLabel"] as? String, !reveal.isEmpty { return reveal }
        guard let time = row["laterTodayLabel"] as? String, !time.isEmpty else { return "" }
        let parts = (row["meta"] as? [String: Any])?["parts"] as? [[String: Any]] ?? []
        let startShowsTime = parts.contains { $0["kind"] as? String == "start" && ($0["text"] as? String)?.contains(time) == true }
        return startShowsTime ? "" : time
    }
}
