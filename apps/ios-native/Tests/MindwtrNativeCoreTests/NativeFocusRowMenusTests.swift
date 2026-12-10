import XCTest
@testable import MindwtrNativeCore

final class NativeFocusRowMenusTests: XCTestCase {
    private func action(_ id: String, advance: Bool) -> [String: Any] {
        ["type": "markTaskReviewed", "taskId": id, "advance": advance, "taskRevision": "3:device:2026-12-10T12:00:00.000Z"]
    }

    private func reviewMenu(_ id: String) -> [String: Any] {
        ["title": "Call the bank", "cancel": "Cancel", "options": [
            ["label": "Mark reviewed", "action": action(id, advance: false)],
            ["label": "Review in 1 week", "action": action(id, advance: true)],
        ]]
    }

    private func reply(review: [String: Any]) -> [String: Any] {
        ["defer": [String: Any](), "review": review, "pick": NSNull()]
    }

    func testAValidReplyKeepsEachRequestedReviewMenu() {
        let menus = NativeFocusRowMenus.reviewMenus(reply(review: ["a": reviewMenu("a")]), requested: ["a", "b"])
        XCTAssertEqual(menus?.keys.sorted(), ["a"])
    }

    func testAReplyWithAnExtraKeyIsRefused() {
        var extra = reply(review: ["a": reviewMenu("a")])
        extra["more"] = true
        XCTAssertNil(NativeFocusRowMenus.reviewMenus(extra, requested: ["a"]))
        var menu = reviewMenu("a")
        menu["message"] = "x"
        XCTAssertNil(NativeFocusRowMenus.reviewMenus(reply(review: ["a": menu]), requested: ["a"]))
        var option = ["label": "Mark reviewed", "action": action("a", advance: false)] as [String: Any]
        option["id"] = "mark"
        XCTAssertNil(NativeFocusRowMenus.reviewMenus(reply(review: ["a": ["title": "t", "cancel": "Cancel",
            "options": [option, ["label": "Review in 1 week", "action": action("a", advance: true)]]]]), requested: ["a"]))
    }

    func testAMenuForAnotherTaskOrAnUnrequestedRowIsRefused() {
        XCTAssertNil(NativeFocusRowMenus.reviewMenus(reply(review: ["a": reviewMenu("b")]), requested: ["a"]))
        XCTAssertNil(NativeFocusRowMenus.reviewMenus(reply(review: ["c": reviewMenu("c")]), requested: ["a"]))
    }
}
