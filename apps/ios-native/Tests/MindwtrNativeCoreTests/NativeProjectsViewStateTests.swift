import Foundation
import XCTest
@testable import MindwtrNativeCore

final class NativeProjectsViewStateTests: XCTestCase {
    func testReadsTheRNShape() {
        let state = NativeProjectsViewState(raw: #"{"collapsedAreas":{"area-1":true,"no-area":true,"open":false," ":true,"num":1},"showArchivedProjects":true,"showDeferredProjects":false}"#)
        for section in ["active", "deferred", "archived"] { XCTAssertEqual(state.collapsedAreas[section], ["area-1", "no-area"]) }
        XCTAssertEqual(state.expandedSections, ["archived"])
    }

    func testMissingOrMalformedInputKeepsEverythingClosed() {
        for raw in [nil, "", "[]", "not json", #"{"collapsedAreas":[],"showDeferredProjects":1}"#] {
            let state = NativeProjectsViewState(raw: raw)
            XCTAssertTrue(state.collapsedAreas.values.allSatisfy(\.isEmpty))
            XCTAssertTrue(state.expandedSections.isEmpty)
        }
    }

    func testWritesTheRNShapeAndReadsItBack() throws {
        let state = NativeProjectsViewState(collapsedAreas: ["active": ["no-area", "a"], "deferred": ["b"], "archived": []], expandedSections: ["deferred"])
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(state.raw.utf8)) as? [String: Any])
        XCTAssertEqual(object["collapsedAreas"] as? [String: Bool], ["a": true, "no-area": true])
        XCTAssertEqual(object["collapsedDeferredAreas"] as? [String: Bool], ["b": true])
        XCTAssertEqual(object["collapsedArchivedAreas"] as? [String: Bool], [:])
        XCTAssertEqual(object["showDeferredProjects"] as? Bool, true)
        XCTAssertEqual(object["showArchivedProjects"] as? Bool, false)
        XCTAssertEqual(NativeProjectsViewState(raw: state.raw), state)
    }

    func testAnAreaFoldsOnlyInItsOwnGroupAndStaysSo() {
        var state = NativeProjectsViewState(raw: #"{"collapsedAreas":{"area-1":true},"showDeferredProjects":true}"#)
        state.collapsedAreas["deferred"] = []
        state.collapsedAreas["active"] = ["area-1", "area-2"]
        state = NativeProjectsViewState(raw: state.raw)
        XCTAssertEqual(state.collapsedAreas, ["active": ["area-1", "area-2"], "deferred": [], "archived": ["area-1"]])
    }
}
