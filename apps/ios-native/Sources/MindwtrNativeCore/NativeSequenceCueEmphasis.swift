import Foundation

public enum NativeSequenceCueEmphasis {
    public enum Style: Equatable {
        case plain
        case tint(fill: Double, border: Double)
        case blue(fill: Double, border: Double)
    }

    public static func highlights(cue: String?, selecting: Bool) -> Bool {
        cue == "available" && !selecting
    }

    public static func style(preset: String, dark: Bool) -> Style {
        if preset == "eink" { return .plain }
        if !preset.isEmpty && preset != "default" { return .tint(fill: 20.0 / 255, border: 85.0 / 255) }
        return dark ? .blue(fill: 0.08, border: 0.34) : .blue(fill: 0.05, border: 0.24)
    }
}
