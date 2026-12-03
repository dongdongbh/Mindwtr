import Foundation

public enum NativeFocusOnlyFold {
    public static func shows(_ key: String, keepsOpen: Bool, collapsed: Set<String>, focusOnly: Bool) -> Bool {
        !collapsed.contains(key) || (focusOnly && keepsOpen)
    }

    public static func toggledFocusOnly(_ focusOnly: Bool) -> (collapsed: Set<String>, focusOnly: Bool) {
        focusOnly ? ([], false) : (Set(NativeRNStartupPreferences.focusSectionKeys.filter { $0 != "focus" }), true)
    }

    public static func shown(sections: [[String: Any]], collapsed: Set<String>, focusOnly: Bool) -> [String: Bool] {
        var shown = ["reviewProjects": !collapsed.contains("reviewProjects")]
        for section in sections {
            guard let key = section["key"] as? String else { continue }
            shown[key] = shows(key, keepsOpen: (section["keepsOpen"] as? Bool) ?? false, collapsed: collapsed, focusOnly: focusOnly)
        }
        return shown
    }

    public static func toggledSection(_ key: String, shown: [String: Bool], collapsed: Set<String>) -> Set<String> {
        var next = collapsed
        for (section, open) in shown {
            if open { next.remove(section) } else { next.insert(section) }
        }
        if shown[key] ?? !collapsed.contains(key) { next.insert(key) } else { next.remove(key) }
        return next
    }
}
