import Foundation
import XCTest
@testable import MindwtrNativeCore

final class NativeRNStartupPreferencesTests: XCTestCase {
    private var root: URL!
    private var defaults: UserDefaults!
    private var suite: String!
    private var manifest: URL { root.appendingPathComponent("Library/Application Support/tech.dongdongbh.mindwtr/RCTAsyncLocalStorage_V1/manifest.json") }

    override func setUpWithError() throws {
        let id = UUID().uuidString.lowercased()
        root = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
            .appendingPathComponent(".mindwtr-native-tests/rn-startup/" + id, isDirectory: true)
        suite = "mindwtr.rn-startup-tests." + id
        defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        try seed()
    }
    override func tearDownWithError() throws {
        if let suite { defaults?.removePersistentDomain(forName: suite) }
        if let root, FileManager.default.fileExists(atPath: root.path) { try FileManager.default.removeItem(at: root) }
    }
    private func seed(_ changes: [String: String] = [:]) throws {
        var values = [
            "mindwtr-language": "de", "@mindwtr_theme": "dark", "mindwtr:view:taskOpenMode:v1": "view",
            "mindwtr:quickCapture:addAnother": "true", "mindwtr:view:project-detail:show-completed:v1": "true",
            "@mindwtr_pomodoro_collapsed": "true", "mindwtr:settings:manage:openSections": "[\"people\"]",
            "mindwtr:view:focus:v1": "{\"showDetails\":true,\"expandedSections\":{\"nextActions\":false,\"reviewDue\":true,\"focus\":1}}",
            "mindwtr:view:reference:groupBy:v1": "project",
            "mindwtr:view:group-collapse:reference:v1": "{\"project\":[\"legacy-project\"],\"area\":[]}",
            "mindwtr:view:group-collapse:inbox:v1": "{\"project\":[\"legacy-project\"]}",
            "mindwtr:view:group-collapse:all:v1": "{\"project:legacy-project\":[\"legacy-section\"]}",
            "mindwtr:view:done:v1": "{\"groupBy\":\"completedDate\",\"sortBy\":\"title\"}",
            "mindwtr:view:group-collapse:done:v1": "{\"completedDate\":[\"legacy-day\"]}",
            "mindwtr:view:archived:v1": "{\"groupBy\":\"project\",\"sortBy\":\"due\"}",
            "mindwtr:view:group-collapse:archived:v1": "{\"project\":[\"legacy-project\"]}",
            "mindwtr:view:inboxProcessingMode:v1": "quick",
            "mindwtr:view:group-collapse:focus-next:v1": "{\"context\":[\"context:@home\"],\"project\":[\"project:p1\",\"context:@home\",7],\"area\":[]}",
            "mindwtr:view:group-collapse:focus-schedule:v1": "{\"schedule\":[\"focus:schedule:later-today\"]}",
            "mindwtr:weeklyReview:currentStep": "{\"step\":\"projects\",\"startedAt\":\"2026-12-14T08:00:00.000Z\"}",
            "mindwtr:dailyReview:currentStep": "{\"step\":\"focus\",\"startedAt\":\"2026-12-14T08:00:00.000Z\"}",
            "mindwtr:view:projects:v1": "{\"collapsedAreas\":{\"legacy-area\":true},\"showDeferredProjects\":true}",
            "unknown-rn-cell": "é e\u{0301} 🧭"
        ]
        for (key, value) in changes { values[key] = value }
        try FileManager.default.createDirectory(at: manifest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: values, options: [.sortedKeys]).write(to: manifest)
    }
    private func load(_ selection: NativeLaunchSelection? = nil) throws -> NativeRNStartupPreferences {
        let source = try Data(contentsOf: manifest)
        let before = NSDictionary(dictionary: defaults.dictionaryRepresentation())
        let result = try NativeRNStartupPreferences(selection: selection ?? .production(containerURL: root), defaults: defaults)
        XCTAssertEqual(try Data(contentsOf: manifest), source)
        XCTAssertEqual(NSDictionary(dictionary: defaults.dictionaryRepresentation()), before)
        return result
    }

    func testProductionImportsStrictRNChoicesUsingRealNativeNamesWithoutWriting() throws {
        let result = try load()
        XCTAssertEqual(result.names.devicePrefix, "")
        XCTAssertEqual(result.names.addAnother, "nativeFoundation.capture.addAnother")
        XCTAssertEqual(result.names.manageOpenSections, "mindwtr:settings:manage:openSections")
        XCTAssertEqual(result.names.language, "mindwtr-language")
        XCTAssertEqual(result.language, "de"); XCTAssertEqual(result.theme, "dark")
        XCTAssertEqual(result.taskOpenMode, "view")
        XCTAssertTrue(result.addAnother); XCTAssertTrue(result.projectShowCompleted)
        XCTAssertTrue(result.pomodoroCollapsed); XCTAssertTrue(result.focusShowDetails)
        XCTAssertEqual(result.focusExpandedSections, ["next": false, "reviewDue": true])
        XCTAssertEqual(result.referenceGroupBy, "project")
        XCTAssertEqual(result.referenceCollapsedGroups, ["project": ["legacy-project"]])
        XCTAssertEqual(result.manageOpenSectionsFallback, "[\"people\"]")
        XCTAssertEqual(result.historyViews["done"]?["sortBy"] as? String, "title")
        XCTAssertEqual(result.historyViews["done"]?["collapsedGroups"] as? [String: [String]], ["completedDate": ["legacy-day"]])
        XCTAssertEqual(result.names.projectFolds, "mindwtr:view:group-collapse:all:v1")
        XCTAssertEqual(result.projectCollapsedGroupsRaw, "{\"project:legacy-project\":[\"legacy-section\"]}")
        XCTAssertEqual(result.names.inboxProcessingMode, "mindwtr:view:inboxProcessingMode:v1")
        XCTAssertEqual(result.inboxProcessingMode, "quick")
        XCTAssertEqual(result.names.projectsView, "mindwtr:view:projects:v1")
        XCTAssertEqual(result.names.inboxGroupBy, "mindwtr:view:inbox:groupBy:v1")
        XCTAssertEqual(result.names.focusGroups, "nativeFoundation.focus.expandedSections.groups")
        XCTAssertEqual(result.focusCollapsedGroups, ["next": ["context:@home", "project:p1"], "schedule": ["focus:schedule:later-today"]])
        XCTAssertEqual(result.names.reviewPrefix, "nativeFoundation.review.")
        XCTAssertEqual(result.reviewCheckpoints, [
            "weekly": "{\"step\":\"projects\",\"startedAt\":\"2026-12-14T08:00:00.000Z\"}",
            "daily": "{\"step\":\"focus\",\"startedAt\":\"2026-12-14T08:00:00.000Z\"}"])
        XCTAssertEqual(NativeProjectsViewState(raw: result.projectsViewRaw),
                       NativeProjectsViewState(collapsedAreas: ["legacy-area"], expandedSections: ["deferred"]))
    }

    func testInboxProcessingModeKeepsOnlyGuidedOrQuick() {
        XCTAssertEqual(NativeRNStartupPreferences.inboxProcessingMode("quick"), "quick")
        XCTAssertEqual(NativeRNStartupPreferences.inboxProcessingMode("guided"), "guided")
        for raw in [nil, "", "Quick", "fast"] { XCTAssertEqual(NativeRNStartupPreferences.inboxProcessingMode(raw), "guided") }
    }

    func testNativeInboxProcessingModeWinsOverRN() throws {
        let names = try load().names
        defaults.set("guided", forKey: names.inboxProcessingMode)
        XCTAssertEqual(try load().inboxProcessingMode, "guided")
        defaults.set(7, forKey: names.inboxProcessingMode)
        XCTAssertNil(try load().inboxProcessingMode)
    }

    func testNativeFocusGroupFoldsWinOverRN() throws {
        let names = try load().names
        defaults.set(["next": ["project:native"], "bogus": ["x"], "schedule": 7] as [String: Any], forKey: names.focusGroups)
        XCTAssertEqual(try load().focusCollapsedGroups, ["next": ["project:native"]])
        defaults.set([String: [String]](), forKey: names.focusGroups)
        XCTAssertEqual(try load().focusCollapsedGroups, [:])
        defaults.set("malformed", forKey: names.focusGroups)
        XCTAssertEqual(try load().focusCollapsedGroups, [:])
    }

    func testRNReviewStepImportsOnceAndNeverReturnsAfterTheReviewEnds() throws {
        let names = try load().names
        defaults.set("native", forKey: names.reviewPrefix + "weekly")
        XCTAssertEqual(try load().reviewCheckpoints.keys.sorted(), ["daily"])
        defaults.set(true, forKey: names.reviewImported)
        defaults.removeObject(forKey: names.reviewPrefix + "weekly")
        XCTAssertEqual(try load().reviewCheckpoints, [:])
    }

    func testNativeProjectsViewWinsOverRN() throws {
        let names = try load().names
        defaults.set("{}", forKey: names.projectsView)
        XCTAssertEqual(try load().projectsViewRaw, "{}")
        defaults.set(7, forKey: names.projectsView)
        XCTAssertNil(try load().projectsViewRaw)
    }

    func testNativeProjectFoldsWinOverRNAndEmptyOrMalformedPresenceSuppressesThem() throws {
        let names = try load().names
        defaults.set("{\"project:native\":[\"kept\"]}", forKey: names.projectFolds)
        XCTAssertEqual(try load().projectCollapsedGroupsRaw, "{\"project:native\":[\"kept\"]}")
        defaults.set("{}", forKey: names.projectFolds)
        XCTAssertEqual(try load().projectCollapsedGroupsRaw, "{}")
        defaults.set(7, forKey: names.projectFolds)
        XCTAssertNil(try load().projectCollapsedGroupsRaw)
    }

    func testRehearsalKeepsItsNamesAndNeverUsesProductionNativeOverrides() throws {
        defaults.set(false, forKey: "nativeFoundation.focus.showDetails")
        defaults.set("fr", forKey: "mindwtr-language")
        defaults.set("production", forKey: "nativeFoundation.review.weekly")
        defaults.set(true, forKey: "nativeFoundation.review.rnImported")
        let selected = NativeLaunchSelection.rehearsal(containerURL: root,
            databaseURL: root.appendingPathComponent("Documents/SQLite/mindwtr.db"), bundleIdentifier: NativeLaunchSelection.productionNamespace)
        let result = try load(selected)
        XCTAssertEqual(result.names.devicePrefix, "nativeRNRehearsal.")
        XCTAssertEqual(result.names.focusShowDetails, "nativeRNRehearsal.focus.showDetails")
        XCTAssertEqual(result.names.historyViews["archive"], "nativeRNRehearsal.history.archived.view")
        XCTAssertEqual(result.names.manageOpenSections, "nativeRNRehearsal.manage.openSections")
        XCTAssertEqual(result.names.inboxProcessingMode, "nativeRNRehearsal.mindwtr:view:inboxProcessingMode:v1")
        XCTAssertEqual(result.names.projectsView, "nativeRNRehearsal.mindwtr:view:projects:v1")
        XCTAssertEqual(result.names.inboxGroupBy, "nativeRNRehearsal.mindwtr:view:inbox:groupBy:v1")
        XCTAssertEqual(result.names.focusGroups, "nativeRNRehearsal.focus.expandedSections.groups")
        XCTAssertEqual(result.names.reviewPrefix, "nativeRNRehearsal.review.")
        XCTAssertEqual(result.names.reviewImported, "nativeRNRehearsal.review.rnImported")
        XCTAssertEqual(result.reviewCheckpoints.keys.sorted(), ["daily", "weekly"])
        XCTAssertEqual(result.language, "de"); XCTAssertTrue(result.focusShowDetails)
        defaults.set(false, forKey: result.names.focusShowDetails)
        defaults.set("ar", forKey: result.names.language)
        let cold = try load(selected)
        XCTAssertFalse(cold.focusShowDetails); XCTAssertEqual(cold.language, "ar")
    }

    func testExplicitFalseAndEmptyNativePresenceSuppressesLegacyFallback() throws {
        let names = try load().names
        for name in [names.addAnother, names.projectShowCompleted, names.pomodoroCollapsed, names.focusShowDetails] {
            defaults.set(false, forKey: name)
        }
        for name in [names.language, names.theme, names.taskOpenMode, names.manageOpenSections] { defaults.set("", forKey: name) }
        defaults.set([String: Bool](), forKey: names.focusExpandedSections)
        defaults.set([String: String](), forKey: names.referenceView)
        defaults.set([String: String](), forKey: try XCTUnwrap(names.historyViews["done"]))
        defaults.set("{}", forKey: names.inboxFolds)
        let result = try load()
        XCTAssertFalse(result.addAnother); XCTAssertFalse(result.projectShowCompleted)
        XCTAssertFalse(result.pomodoroCollapsed); XCTAssertFalse(result.focusShowDetails)
        XCTAssertEqual(result.language, ""); XCTAssertEqual(result.theme, ""); XCTAssertEqual(result.taskOpenMode, "")
        XCTAssertEqual(result.focusExpandedSections, [:]); XCTAssertEqual(result.referenceCollapsedGroups, [:])
        XCTAssertNil(result.referenceGroupBy); XCTAssertNil(result.manageOpenSectionsFallback)
        XCTAssertTrue(try XCTUnwrap(result.historyViews["done"]).isEmpty)
        XCTAssertEqual(result.inboxCollapsedGroupsRaw, "{}")
    }

    func testMalformedNativePresenceSuppressesRNScalarsFoldsViewsAndSort() throws {
        let names = try load().names
        for name in [names.addAnother, names.projectShowCompleted, names.pomodoroCollapsed, names.focusShowDetails,
                     names.focusExpandedSections, names.referenceView] { defaults.set("malformed", forKey: name) }
        for name in [names.language, names.theme, names.taskOpenMode, names.inboxFolds, names.manageOpenSections] {
            defaults.set(7, forKey: name)
        }
        defaults.set("malformed", forKey: try XCTUnwrap(names.historyViews["archive"]))
        let result = try load()
        XCTAssertFalse(result.addAnother); XCTAssertFalse(result.projectShowCompleted)
        XCTAssertFalse(result.pomodoroCollapsed); XCTAssertFalse(result.focusShowDetails)
        XCTAssertEqual(result.language, ""); XCTAssertEqual(result.theme, "")
        XCTAssertNil(result.taskOpenMode); XCTAssertNil(result.inboxCollapsedGroupsRaw)
        XCTAssertNil(result.manageOpenSectionsFallback); XCTAssertNil(result.referenceGroupBy)
        XCTAssertEqual(result.focusExpandedSections, [:]); XCTAssertEqual(result.referenceCollapsedGroups, [:])
        XCTAssertTrue(try XCTUnwrap(result.historyViews["archive"]).isEmpty)
    }

    func testRNBooleanNumbersAreRejectedAndCanonicalFocusSectionWinsAlias() throws {
        try seed(["mindwtr:quickCapture:addAnother": "1",
            "mindwtr:view:focus:v1": "{\"showDetails\":1,\"expandedSections\":{\"next\":true,\"nextActions\":false,\"focus\":0,\"schedule\":\"false\"}}"])
        let result = try load()
        XCTAssertFalse(result.addAnother); XCTAssertFalse(result.focusShowDetails)
        XCTAssertEqual(result.focusExpandedSections, ["next": true])
        defaults.set(["next": 0, "reviewDue": true] as [String: Any], forKey: result.names.focusExpandedSections)
        XCTAssertEqual(try load().focusExpandedSections, ["reviewDue": true])
    }

    func testWrongSelectionAndRehearsalSourceNamespaceRefuseWithoutWriting() throws {
        let before = try Data(contentsOf: manifest)
        let native = NSDictionary(dictionary: defaults.dictionaryRepresentation())
        for selected in [NativeLaunchSelection.standard(databaseURL: root, containerURL: root, namespace: NativeLaunchSelection.productionNamespace),
                         .rehearsal(containerURL: root, databaseURL: root, bundleIdentifier: "tech.dongdongbh.mindwtr.native.dev")] {
            XCTAssertThrowsError(try NativeRNStartupPreferences(selection: selected, defaults: defaults))
        }
        XCTAssertEqual(try Data(contentsOf: manifest), before)
        XCTAssertEqual(NSDictionary(dictionary: defaults.dictionaryRepresentation()), native)
    }
}
