import XCTest
@testable import MindwtrNativeCore

final class SingleLineReturnKeyTests: XCTestCase {
    func testTypingWithoutANewlineIsText() {
        XCTAssertEqual(SingleLineReturnKey.classify("Passpor", current: "Passpo"), .text("Passpor"))
        XCTAssertEqual(SingleLineReturnKey.classify("", current: "P"), .text(""))
    }

    func testOneNewlineAtAnyCursorPositionIsReturn() {
        XCTAssertEqual(SingleLineReturnKey.classify("Passport\n", current: "Passport"), .returnKey)
        XCTAssertEqual(SingleLineReturnKey.classify("Pass\nport", current: "Passport"), .returnKey)
        XCTAssertEqual(SingleLineReturnKey.classify("\nPassport", current: "Passport"), .returnKey)
        XCTAssertEqual(SingleLineReturnKey.classify("\n", current: ""), .returnKey)
    }

    func testPastedLinesBecomeOneLineWithoutReturn() {
        XCTAssertEqual(SingleLineReturnKey.classify("Line one\nLine two", current: ""), .text("Line one Line two"))
        XCTAssertEqual(SingleLineReturnKey.classify("A\n\nB\r\n", current: "A"), .text("A B"))
    }
}
