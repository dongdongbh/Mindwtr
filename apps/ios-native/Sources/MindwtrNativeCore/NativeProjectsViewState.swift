import Foundation

public struct NativeProjectsViewState: Equatable {
    public var collapsedAreas: [String: Set<String>]
    public var expandedSections: Set<String>

    public init(collapsedAreas: [String: Set<String>], expandedSections: Set<String>) {
        self.collapsedAreas = collapsedAreas
        self.expandedSections = expandedSections
    }

    public init(raw: String?) {
        let object = raw.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String: Any] ?? [:]
        let sharedByOlderVersions = object["collapsedAreas"]
        collapsedAreas = Dictionary(uniqueKeysWithValues: Self.areaFields.map { section, field in
            (section, Self.areaIDs(object[field] ?? sharedByOlderVersions))
        })
        expandedSections = Set(Self.sectionFlags.compactMap { Self.isTrue(object[$0.flag]) ? $0.section : nil })
    }

    public var raw: String {
        var object: [String: Any] = [:]
        for (section, field) in Self.areaFields {
            object[field] = Dictionary(uniqueKeysWithValues: (collapsedAreas[section] ?? []).map { ($0, true) })
        }
        for (section, flag) in Self.sectionFlags { object[flag] = expandedSections.contains(section) }
        let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{}".utf8)
        return String(decoding: data, as: UTF8.self)
    }

    private static let areaFields = [(section: "active", field: "collapsedAreas"), (section: "deferred", field: "collapsedDeferredAreas"),
                                     (section: "archived", field: "collapsedArchivedAreas")]
    private static let sectionFlags = [(section: "deferred", flag: "showDeferredProjects"), (section: "archived", flag: "showArchivedProjects")]

    private static func areaIDs(_ value: Any?) -> Set<String> {
        let areas = value as? [String: Any] ?? [:]
        return Set(areas.keys.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && isTrue(areas[$0]) })
    }

    private static func isTrue(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return false }
        return number.boolValue
    }
}
