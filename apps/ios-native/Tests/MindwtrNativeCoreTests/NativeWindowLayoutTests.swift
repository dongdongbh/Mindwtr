import CoreGraphics
import XCTest
@testable import MindwtrNativeCore

final class NativeWindowLayoutTests: XCTestCase {
    private func layout(_ width: CGFloat, _ height: CGFloat, scale: CGFloat = 1, hidden: Bool = false) -> NativeWindowLayout {
        NativeWindowLayout(NativeWindow(size: CGSize(width: width, height: height), textScale: scale, sidebarHidden: hidden))
    }

    private func duo(open: Bool, landscape: Bool, bent: Bool = false, edge: NativeBarEdge = .trailing) -> NativeWindowLayout {
        let size = open ? (landscape ? CGSize(width: 951, height: 669) : CGSize(width: 669, height: 951))
            : (landscape ? CGSize(width: 678, height: 466) : CGSize(width: 466, height: 678))
        let vertical = !open || landscape
        let fold = !bent ? nil : landscape ? CGRect(x: 455.5, y: 0, width: 40, height: 669) : CGRect(x: 0, y: 455.5, width: 669, height: 40)
        return NativeWindowLayout(NativeWindow(size: size, top: vertical ? 0 : 82, leading: vertical && edge == .leading ? 84 : 0,
            bottom: 34, trailing: vertical && edge == .trailing ? 84 : 0, verticalBarEdge: vertical ? edge : nil, phone: true, bentFold: fold))
    }

    private func widths(_ panes: NativePanes) -> [CGFloat] { [panes.primary.width] + (panes.detail.map { [$0.width] } ?? []) }

    func testEveryContractSizeOnATabletOrWindow() {
        let expected: [(CGFloat, CGFloat, NativeNavigationStyle, [CGFloat])] = [
            (390, 844, .bottomBar, [390]),
            (466, 678, .bottomBar, [466]),
            (669, 951, .rail(.leading), [589]),
            (951, 669, .rail(.leading), [348.4, 522.6]),
            (750, 832, .rail(.leading), [320, 350]),
            (851, 883, .rail(.leading), [320, 451]),
            (800, 1_280, .rail(.leading), [320, 400]),
            (1_280, 800, .sidebar, [400, 640]),
            (834, 1_210, .rail(.leading), [320, 434]),
            (1_210, 834, .sidebar, [388, 582]),
        ]
        for (width, height, navigation, panes) in expected {
            let layout = layout(width, height)
            XCTAssertEqual(layout.navigation, navigation, "\(width)x\(height)")
            let actual = widths(layout.panes(.list))
            XCTAssertEqual(actual.count, panes.count, "\(width)x\(height)")
            for (a, b) in zip(actual, panes) { XCTAssertEqual(a, b, accuracy: 0.01, "\(width)x\(height)") }
            XCTAssertFalse(layout.opensTaskInSheet)
        }
    }

    func testOrdinaryPhoneKeepsTheTabBarAndTheSheetInBothOrientations() {
        for size in [CGSize(width: 390, height: 844), CGSize(width: 844, height: 390), CGSize(width: 956, height: 440)] {
            let layout = NativeWindowLayout(NativeWindow(size: size, top: 0, bottom: 21, phone: true))
            XCTAssertEqual(layout.navigation, .bottomBar)
            XCTAssertTrue(layout.opensTaskInSheet)
            XCTAssertNil(layout.panes(.list).detail)
            XCTAssertEqual(layout.content, CGRect(origin: .zero, size: size))
        }
    }

    func testDuoPutsNavigationOnTheReportedEdgeAndKeepsTheBottomBarInPortrait() {
        for edge in [NativeBarEdge.leading, .trailing] {
            let outer = duo(open: false, landscape: false, edge: edge)
            XCTAssertEqual(outer.navigation, .rail(edge))
            XCTAssertEqual(outer.content.width, 382)
            XCTAssertEqual(outer.content.minX, edge == .leading ? 84 : 0)
            XCTAssertNil(outer.panes(.list).detail)
            XCTAssertFalse(outer.opensTaskInSheet)
            XCTAssertNil(duo(open: false, landscape: true, edge: edge).panes(.list).detail)
            let inner = duo(open: true, landscape: true, edge: edge)
            XCTAssertEqual(inner.navigation, .rail(edge))
            XCTAssertEqual(widths(inner.panes(.list)), [346.8, 520.2])
        }
        let portrait = duo(open: true, landscape: false)
        XCTAssertEqual(portrait.navigation, .bottomBar)
        XCTAssertEqual(widths(portrait.panes(.list)), [320, 349])
        XCTAssertFalse(portrait.opensTaskInSheet)
    }

    func testABentFoldNeverCrossesAPaneOrADialog() {
        let upright = duo(open: true, landscape: true, bent: true)
        for kind in [NativeScreenKind.list, .wide] {
            let panes = upright.panes(kind)
            XCTAssertEqual(panes.primary.maxX, 455.5)
            XCTAssertEqual(panes.detail?.minX, 495.5)
            XCTAssertEqual(panes.detail?.maxX, 867)
        }
        XCTAssertEqual(upright.panes(.guided).primary.minX, 495.5)
        XCTAssertEqual(upright.dialogArea.minX, 495.5)
        let propped = duo(open: true, landscape: false, bent: true)
        XCTAssertFalse(propped.splits)
        XCTAssertNil(propped.panes(.list).detail)
        XCTAssertEqual(propped.content, CGRect(x: 0, y: 0, width: 669, height: 455.5))
        XCTAssertEqual(propped.dialogArea.maxY, 455.5)
        XCTAssertFalse(propped.opensTaskInSheet)
    }

    func testANarrowWindowKeepsItsHeightAcrossABentHorizontalFold() {
        func bent(_ width: CGFloat, _ height: CGFloat, foldY: CGFloat) -> NativeWindowLayout {
            NativeWindowLayout(NativeWindow(size: CGSize(width: width, height: height), top: 50, bottom: 34,
                                            bentFold: CGRect(x: 0, y: foldY, width: width, height: 40)))
        }
        let narrow = bent(466, 951, foldY: 455.5)
        XCTAssertEqual(narrow.panes(.list), NativePanes(primary: CGRect(x: 0, y: 0, width: 466, height: 951)))
        XCTAssertEqual(narrow.dialogArea, CGRect(x: 0, y: 0, width: 466, height: 455.5))
        XCTAssertEqual(narrow.outsideDialogArea, CGRect(x: 0, y: 455.5, width: 466, height: 495.5))
        XCTAssertEqual(bent(599, 951, foldY: 455.5).content.height, 951)
        XCTAssertEqual(bent(600, 951, foldY: 455.5).content.height, 455.5)
        XCTAssertEqual(bent(466, 951, foldY: 309).content.height, 602)
        XCTAssertEqual(bent(466, 951, foldY: 310).content.height, 951)
        let low = bent(466, 951, foldY: 330)
        XCTAssertEqual(low.dialogArea, CGRect(x: 0, y: 370, width: 466, height: 581))
        XCTAssertEqual(low.outsideDialogArea, CGRect(x: 0, y: 0, width: 466, height: 370))
    }

    func testLargerTextNeedsMoreRoomBeforeTwoPanesUpToTheCap() {
        XCTAssertNotNil(layout(834, 1_210, scale: 1.17).panes(.list).detail)
        XCTAssertNil(layout(834, 1_210, scale: 1.2).panes(.list).detail)
        XCTAssertNotNil(layout(944, 1_210, scale: 3).panes(.list).detail)
        XCTAssertNil(layout(943, 1_210, scale: 3).panes(.list).detail)
        XCTAssertEqual(layout(1_100, 834, scale: 1.35).navigation, .rail(.leading))
        XCTAssertEqual(layout(1_104, 834, scale: 1.35).navigation, .sidebar)
    }

    func testAShortWindowIsOnePaneAndAHiddenSidebarBecomesTheRail() {
        XCTAssertEqual(layout(1_280, 479).navigation, .bottomBar)
        XCTAssertNil(layout(1_280, 479).panes(.list).detail)
        XCTAssertEqual(layout(1_280, 480).navigation, .sidebar)
        let hidden = layout(1_280, 800, hidden: true)
        XCTAssertEqual(hidden.navigation, .rail(.leading))
        XCTAssertTrue(hidden.sidebarFits)
        XCTAssertEqual(widths(hidden.panes(.list)), [400, 800])
        XCTAssertFalse(layout(1_099, 800).sidebarFits)
    }

    func testWideScreensGiveTheTaskFourHundredPointsOrTheWholeContent() {
        XCTAssertEqual(widths(layout(1_280, 800).panes(.wide)), [640, 400])
        XCTAssertEqual(widths(layout(1_210, 834).panes(.wide)), [570, 400])
        XCTAssertEqual(widths(layout(960, 800).panes(.wide)), [480, 400])
        XCTAssertEqual(widths(layout(959, 800).panes(.wide)), [879])
        XCTAssertEqual(widths(layout(834, 1_210).panes(.wide)), [754])
        XCTAssertEqual(widths(layout(1_280, 800).panes(.guided)), [1_040])
    }

    func testPanesNeverOverlapAndAlwaysFillTheContent() {
        for width in stride(from: CGFloat(320), through: 1_400, by: 7) {
            for height in [CGFloat(400), 700, 1_100] {
                let layout = layout(width, height)
                for kind in [NativeScreenKind.list, .wide, .guided] {
                    let panes = layout.panes(kind)
                    XCTAssertEqual(panes.primary.minX, layout.content.minX)
                    XCTAssertEqual((panes.detail ?? panes.primary).maxX, layout.content.maxX, accuracy: 0.01)
                    if let detail = panes.detail {
                        XCTAssertEqual(panes.primary.maxX, detail.minX, accuracy: 0.01)
                        XCTAssertGreaterThanOrEqual(panes.primary.width, 320)
                        XCTAssertGreaterThanOrEqual(detail.width, 320)
                    }
                }
            }
        }
    }

    func testTheHeightWithoutKeyboardEndsAtTheBarTheHomeIndicatorOrTheFold() {
        func height(_ width: CGFloat, _ height: CGFloat, below top: CGFloat) -> CGFloat {
            NativeWindowLayout(NativeWindow(size: CGSize(width: width, height: height), top: 24, bottom: 20)).heightWithoutKeyboard(below: top)
        }
        XCTAssertEqual(height(1_210, 834, below: 68), 746)
        XCTAssertEqual(height(834, 1_210, below: 68), 1_122)
        XCTAssertEqual(height(1_000, 440, below: 68), 298)
        XCTAssertEqual(height(500, 60, below: 68), 0)
        XCTAssertEqual(duo(open: false, landscape: false).heightWithoutKeyboard(below: 44), 600)
        XCTAssertEqual(duo(open: false, landscape: true).heightWithoutKeyboard(below: 44), 388)
        XCTAssertEqual(duo(open: true, landscape: true).heightWithoutKeyboard(below: 44), 591)
        XCTAssertEqual(duo(open: true, landscape: false, bent: true).heightWithoutKeyboard(below: 126), 329.5)
    }

    func testOnlyAKeyboardNarrowerThanTheScreenAndEveryDockedKeyboardFloats() {
        let expected: [(String, CGRect, CGFloat, Bool)] = [
            ("wrong frame of the keyboard button", CGRect(x: 846.57, y: 257.36, width: 25.07, height: 17.2), 1_376, true),
            ("keyboard button", CGRect(x: 1_231, y: 951, width: 92, height: 56.5), 1_376, true),
            ("floating", CGRect(x: 521, y: 535, width: 334, height: 333.5), 1_376, true),
            ("floating in the left corner", CGRect(x: 0, y: 558, width: 334, height: 333.5), 1_376, true),
            ("docked on iPad", CGRect(x: 0, y: 534, width: 1_376, height: 498), 1_376, false),
            ("minimized bar on iPad", CGRect(x: 0, y: 951, width: 1_376, height: 81), 1_376, false),
            ("docked on iPad while the screen still has its old width", CGRect(x: 0, y: 900, width: 1_032, height: 476), 1_376, false),
            ("docked on the open iPhone Duo", CGRect(x: 0, y: 442, width: 951, height: 227), 951, false),
            ("docked on the closed iPhone Duo", CGRect(x: 0, y: 413, width: 466, height: 265), 466, false),
            ("docked on a 320 point wide iPhone", CGRect(x: 0, y: 315, width: 320, height: 253), 320, false),
            ("hidden", .zero, 1_376, false),
        ]
        for (name, frame, screenWidth, floats) in expected {
            XCTAssertEqual(NativeKeyboard.floats(frame, screenWidth: screenWidth), floats, name)
        }
    }
}
