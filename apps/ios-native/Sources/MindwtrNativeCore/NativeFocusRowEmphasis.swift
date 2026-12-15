import Foundation

public enum NativeFocusRowEmphasis {
    public static func highlights(row: [String: Any], sectionKey: String) -> Bool {
        sectionKey != "focus" && (row["isFocusedToday"] as? Bool ?? false)
    }

    public static func tintOpacity(preset: String, dark: Bool, increasedContrast: Bool) -> Double {
        if preset == "eink" || increasedContrast { return 0 }
        if preset == "catppuccin-macchiato" { return 0.06 }
        return dark ? 0.12 : 0.10
    }

    public static func borderWidth(preset: String, increasedContrast: Bool) -> Double {
        preset == "eink" || increasedContrast ? 2 : 1
    }
}
