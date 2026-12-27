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

    func testLettersTypedBeforeTheClearedFieldIsRedrawnStartTheNextItem() {
        var field = SingleLineReturnField()
        XCTAssertEqual(field.classify("Passport\n", current: "Passport"), .returnKey)
        field.submitted("Passport\n", current: "")
        XCTAssertEqual(field.classify("Passport\n", current: ""), .text(""), "SwiftUI reports every key twice")
        XCTAssertEqual(field.classify("Passport\nC", current: ""), .text("C"))
        XCTAssertEqual(field.classify("Passport\nCh", current: "C"), .text("Ch"))
        XCTAssertEqual(field.classify("Passport\nCh\n", current: "Ch"), .returnKey)
        field.submitted("Passport\nCh\n", current: "")
        XCTAssertEqual(field.classify("T", current: ""), .text("T"))
        XCTAssertEqual(field.classify("Passport\nCh\nT", current: "T"), .text("Passport Ch T"), "A redrawn field is read as it is")
    }

    func testAFieldThatKeepsItsTextAfterReturnIsReadAsItIs() {
        var field = SingleLineReturnField()
        XCTAssertEqual(field.classify("Book\n", current: "Book"), .returnKey)
        field.submitted("Book\n", current: "Book")
        XCTAssertEqual(field.classify("Book\nX", current: "Book"), .text("Book X"))
    }

    func testPastedLinesBecomeOneLineWithoutReturn() {
        XCTAssertEqual(SingleLineReturnKey.classify("Line one\nLine two", current: ""), .text("Line one Line two"))
        XCTAssertEqual(SingleLineReturnKey.classify("A\n\nB\r\n", current: "A"), .text("A B"))
    }
}
