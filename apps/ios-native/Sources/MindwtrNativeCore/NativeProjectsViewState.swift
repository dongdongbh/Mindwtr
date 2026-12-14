import Foundation

public struct NativeProjectsViewState: Equatable {
    public var collapsedAreas: Set<String>
    public var expandedSections: Set<String>

    public init(collapsedAreas: Set<String>, expandedSections: Set<String>) {
        self.collapsedAreas = collapsedAreas
        self.expandedSections = expandedSections
    }

    public init(raw: String?) {
        let object = raw.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String: Any] ?? [:]
        let areas = object["collapsedAreas"] as? [String: Any] ?? [:]
        collapsedAreas = Set(areas.keys.filter {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && Self.isTrue(areas[$0])
        })
        expandedSections = Set(Self.sectionFlags.compactMap { Self.isTrue(object[$0.flag]) ? $0.section : nil })
    }

    public var raw: String {
        var object: [String: Any] = ["collapsedAreas": Dictionary(uniqueKeysWithValues: collapsedAreas.map { ($0, true) })]
        for (section, flag) in Self.sectionFlags { object[flag] = expandedSections.contains(section) }
        let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{}".utf8)
        return String(decoding: data, as: UTF8.self)
    }

    private static let sectionFlags = [(section: "deferred", flag: "showDeferredProjects"), (section: "archived", flag: "showArchivedProjects")]

    private static func isTrue(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return false }
        return number.boolValue
    }
}
