import Foundation
import XCTest
@testable import MindwtrNativeCore

final class NativeProjectsViewStateTests: XCTestCase {
    func testReadsTheRNShape() {
        let state = NativeProjectsViewState(raw: #"{"collapsedAreas":{"area-1":true,"no-area":true,"open":false," ":true,"num":1},"showArchivedProjects":true,"showDeferredProjects":false}"#)
        XCTAssertEqual(state.collapsedAreas, ["area-1", "no-area"])
        XCTAssertEqual(state.expandedSections, ["archived"])
    }

    func testMissingOrMalformedInputKeepsEverythingClosed() {
        for raw in [nil, "", "[]", "not json", #"{"collapsedAreas":[],"showDeferredProjects":1}"#] {
            let state = NativeProjectsViewState(raw: raw)
            XCTAssertTrue(state.collapsedAreas.isEmpty)
            XCTAssertTrue(state.expandedSections.isEmpty)
        }
    }

    func testWritesTheRNShapeAndReadsItBack() throws {
        let state = NativeProjectsViewState(collapsedAreas: ["no-area", "a"], expandedSections: ["deferred"])
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(state.raw.utf8)) as? [String: Any])
        XCTAssertEqual(object["collapsedAreas"] as? [String: Bool], ["a": true, "no-area": true])
        XCTAssertEqual(object["showDeferredProjects"] as? Bool, true)
        XCTAssertEqual(object["showArchivedProjects"] as? Bool, false)
        XCTAssertEqual(NativeProjectsViewState(raw: state.raw), state)
    }
}
