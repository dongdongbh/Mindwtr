import XCTest
@testable import MindwtrNativeCore

final class NativeTextSizeTests: XCTestCase {
    func testTaskTitleDescriptionAndDetailsMatchApplesBodySubheadlineAndFootnote() {
        XCTAssertEqual(NativeTextSize.drawn(16), 17)
        XCTAssertEqual(NativeTextSize.drawn(14), 15)
        XCTAssertEqual(NativeTextSize.drawn(12), 13)
    }

    func testNoTextIsSmallerThanApplesSmallestSizeExceptTheNinePointMark() {
        XCTAssertGreaterThanOrEqual(NativeTextSize.drawn(10), 11)
    }

    func testALargerAskedSizeAlwaysDrawsLarger() {
        let drawn = stride(from: 9.0, through: 40.0, by: 1).map(NativeTextSize.drawn)
        XCTAssertTrue(zip(drawn, drawn.dropFirst()).allSatisfy { $0 < $1 })
    }
}
