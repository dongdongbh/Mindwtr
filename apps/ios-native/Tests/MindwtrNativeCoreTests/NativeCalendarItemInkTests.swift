import XCTest
@testable import MindwtrNativeCore

final class NativeCalendarItemInkTests: XCTestCase {
    private func inks(_ tones: [String: Any], timed: Bool, projected: Bool = false) -> [NativeCalendarItemInk] {
        [NativeCalendarItemInk.title(tones: tones, timed: timed, projected: projected),
         NativeCalendarItemInk.detail(tones: tones, timed: timed, projected: projected)]
    }

    func testATimedEventOnTheGrayFillUsesTheTextColorForItsTitleAndItsTime() {
        XCTAssertEqual(inks(["fill": "secondary", "accent": "source", "text": "text"], timed: true), [.tone("text"), .tone("text")])
    }

    func testATimedTaskOnTheAccentFillUsesTheOnAccentColorForItsTitleAndItsTime() {
        XCTAssertEqual(inks(["fill": "tint", "accent": "tint", "text": NSNull()], timed: true), [.onAccent, .onAccent])
    }

    func testAProjectedTaskOnThePaleFillNeverUsesTheOnAccentColor() {
        let tones: [String: Any] = ["fill": "tint", "accent": "tint", "text": "tint", "dashed": true]
        XCTAssertEqual(inks(tones, timed: true, projected: true), [.tone("tint"), .tone("secondary")])
        XCTAssertFalse(NativeCalendarItemInk.fillsWithAccent(tones: tones, timed: true, projected: true))
    }

    func testItemsOutsideTheTimelineNeverUseTheOnAccentColor() {
        for fill in ["tint", "input", "none"] {
            XCTAssertEqual(inks(["fill": fill, "text": "text"], timed: false), [.tone("text"), .tone("secondary")], fill)
        }
        XCTAssertEqual(inks(["fill": NSNull(), "text": NSNull()], timed: false), [.tone("text"), .tone("secondary")])
    }
}
