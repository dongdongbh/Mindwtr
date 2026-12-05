import XCTest
@testable import MindwtrNativeCore

final class NativeSyncProgressRelayTests: XCTestCase {
    private final class Box: @unchecked Sendable {
        var values: [String] = []
    }

    func testDeliversOnlyPhaseAndCounts() {
        let relay = NativeSyncProgressRelay(), box = Box()
        relay.set { phase, completed, total in box.values.append("\(phase) \(completed)/\(total)") }
        XCTAssertTrue(relay.deliver(#"{"phase":"documents","completed":5,"total":7}"#))
        XCTAssertTrue(relay.deliver(#"{"phase":"attachments","completed":0,"total":0}"#))
        XCTAssertEqual(box.values, ["documents 5/7", "attachments 0/0"])
    }

    func testRefusesAnythingBeyondCounts() {
        let relay = NativeSyncProgressRelay(), box = Box()
        relay.set { phase, completed, total in box.values.append("\(phase) \(completed)/\(total)") }
        for invalid in [
            #"{"phase":"documents","completed":5,"total":7,"name":"Private report.pdf"}"#,
            #"{"phase":"tasks","completed":1,"total":2}"#,
            #"{"phase":"documents","completed":8,"total":7}"#,
            #"{"phase":"documents","completed":-1,"total":7}"#,
            #"{"phase":"documents","completed":true,"total":7}"#,
            "not json",
        ] {
            XCTAssertFalse(relay.deliver(invalid), invalid)
        }
        XCTAssertEqual(box.values, [])
    }

}
