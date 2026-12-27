import XCTest
@testable import MindwtrNativeCore

final class NativeFocusRowFooterTests: XCTestCase {
    private func row(_ label: String?, parts: [[String: Any]], reveal: String? = nil) -> [String: Any] {
        ["laterTodayLabel": label as Any? ?? NSNull(), "revealLabel": reveal as Any? ?? NSNull(), "meta": ["parts": parts]]
    }

    func testTheTimeIsNotRepeatedWhenTheStartDateAlreadyShowsIt() {
        XCTAssertEqual(NativeFocusRowFooter.text(row: row("10:00\u{202F}AM", parts: [["kind": "start", "text": "Start Date: Today · 10:00\u{202F}AM"]])), "")
    }

    func testTheTimeStaysWhenTheRowDoesNotShowThatStartTime() {
        for parts: [[String: Any]] in [[], [["kind": "start", "text": "Start Date: Today"]], [["kind": "due", "text": "Today · 10:00 AM"]]] {
            XCTAssertEqual(NativeFocusRowFooter.text(row: row("10:00 AM", parts: parts)), "10:00 AM")
        }
    }

    func testTheRevealDateStaysAndARowWithoutLabelsHasNoFooter() {
        XCTAssertEqual(NativeFocusRowFooter.text(row: row("10:00 AM", parts: [["kind": "start", "text": "Start Date: Today · 10:00 AM"]], reveal: "1/20/27")), "1/20/27")
        XCTAssertEqual(NativeFocusRowFooter.text(row: row(nil, parts: [])), "")
    }
}
