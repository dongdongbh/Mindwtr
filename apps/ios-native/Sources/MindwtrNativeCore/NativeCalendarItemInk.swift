import Foundation

public enum NativeCalendarItemInk: Equatable {
    case onAccent
    case tone(String)

    public static func fillsWithAccent(tones: [String: Any], timed: Bool, projected: Bool) -> Bool {
        timed && !projected && tones["fill"] as? String == "tint"
    }

    public static func title(tones: [String: Any], timed: Bool, projected: Bool) -> Self {
        fillsWithAccent(tones: tones, timed: timed, projected: projected) ? .onAccent : .tone(tones["text"] as? String ?? "text")
    }

    public static func detail(tones: [String: Any], timed: Bool, projected: Bool) -> Self {
        if fillsWithAccent(tones: tones, timed: timed, projected: projected) { return .onAccent }
        return .tone(tones["fill"] as? String == "secondary" ? "text" : "secondary")
    }
}
