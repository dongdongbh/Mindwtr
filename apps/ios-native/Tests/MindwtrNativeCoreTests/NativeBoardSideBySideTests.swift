import CoreGraphics
import XCTest
@testable import MindwtrNativeCore

final class NativeBoardSideBySideTests: XCTestCase {
    private typealias Geometry = NativeBoardDragGeometry
    private typealias Placement = NativeBoardDragGeometry.ColumnPlacement

    private let viewport = CGRect(x: 0, y: 120, width: 1000, height: 700)

    private func clip(_ index: Int, scrolled dx: CGFloat = 0) -> CGRect {
        CGRect(x: 16 + CGFloat(index) * 312 + dx, y: 180, width: 300, height: 624)
    }

    private func sideBySide(scrolledX dx: CGFloat = 0, columnY: [CGFloat] = [0, 0, 0, 0, 0]) -> [Placement] {
        (0..<5).map { index in
            let visible = clip(index, scrolled: dx)
            return Placement(frame: CGRect(x: visible.minX, y: visible.minY - columnY[index], width: 300, height: 1400),
                             clip: visible)
        }
    }

    private func rejection(_ original: [Placement], _ current: [Placement]) -> (Geometry.RebaseRejection, Int?)? {
        var reason: (Geometry.RebaseRejection, Int?)?
        let accepted = Geometry.matchesScroll(original, current) { reason = ($0, $1) }
        XCTAssertEqual(accepted, reason == nil)
        return reason
    }

    func testBoardColumnsSitSideBySideOnlyInARegularByRegularWindow() {
        XCTAssertTrue(Geometry.columnsSideBySide(horizontalRegular: true, verticalRegular: true), "iPad full screen")
        XCTAssertFalse(Geometry.columnsSideBySide(horizontalRegular: true, verticalRegular: false), "large iPhone in landscape")
        XCTAssertFalse(Geometry.columnsSideBySide(horizontalRegular: false, verticalRegular: true), "iPad Slide Over or narrow Split View")
        XCTAssertFalse(Geometry.columnsSideBySide(horizontalRegular: false, verticalRegular: false), "iPhone in landscape")
    }

    func testSideBySideColumnsShareTheWidthOrKeepAReadableMinimum() {
        let metrics = { (width: CGFloat) in Geometry.sideBySideMetrics(board: CGSize(width: width, height: 900), columns: 5, fold: nil, foldActive: false) }
        XCTAssertEqual(metrics(1032), Geometry.SideBySideMetrics(columnWidth: 260, gap: 16, inset: 16), "iPad portrait scrolls sideways")
        XCTAssertEqual(metrics(1376), Geometry.SideBySideMetrics(columnWidth: 256, gap: 16, inset: 16), "iPad landscape shrinks a little so all five fit")
        XCTAssertEqual(metrics(1250).columnWidth, 260, "More than 10% short keeps 260 pt and scrolls")
        XCTAssertEqual(metrics(1600).columnWidth, 300.8, accuracy: 0.0001, "All five columns share a width that fits")
        XCTAssertEqual(metrics(1600).gap, 16)
        for broken in [CGSize(width: 0, height: 900), CGSize(width: CGFloat.nan, height: 900), CGSize(width: 1000, height: -1)] {
            XCTAssertEqual(Geometry.sideBySideMetrics(board: broken, columns: 5, fold: nil, foldActive: false).columnWidth, 260)
        }
        XCTAssertEqual(Geometry.sideBySideMetrics(board: CGSize(width: 1600, height: 900), columns: 0, fold: nil, foldActive: false).columnWidth, 260)
    }

    func testUnfoldedPhoneGivesEachPaneOneColumnWithTheHingeInTheGap() {
        let board = CGSize(width: 951, height: 600)
        for fold in [CGRect(x: 475.5, y: 0, width: 0, height: 600), CGRect(x: 455.5, y: -20, width: 40, height: 640)] {
            for active in [false, true] {
                let metrics = Geometry.sideBySideMetrics(board: board, columns: 5, fold: fold, foldActive: active)
                let firstEnd = metrics.inset + metrics.columnWidth, secondStart = firstEnd + metrics.gap
                XCTAssertLessThanOrEqual(firstEnd, fold.minX, "The leading column ends before the hinge")
                XCTAssertGreaterThanOrEqual(secondStart, fold.maxX, "The next column starts after the hinge")
                XCTAssertEqual(secondStart + metrics.columnWidth, board.width - metrics.inset, accuracy: 0.0001, "One column fills each pane")
                XCTAssertEqual([metrics.top, metrics.bottom], [0, 0])
            }
        }
        XCTAssertEqual(Geometry.sideBySideMetrics(board: board, columns: 5, fold: CGRect(x: 2000, y: 0, width: 0, height: 600),
                                                  foldActive: true).columnWidth, 260, "A hinge outside the Board is ignored")
        XCTAssertEqual(Geometry.sideBySideMetrics(board: board, columns: 5, fold: CGRect(x: 120, y: 0, width: 0, height: 600),
                                                  foldActive: true).columnWidth, 260, "A pane too narrow for a column is ignored")
    }

    func testTabletopFoldKeepsTheBoardInTheLargerHalf() {
        let board = CGSize(width: 669, height: 640)
        let lowFold = Geometry.sideBySideMetrics(board: board, columns: 5, fold: CGRect(x: 0, y: 245, width: 669, height: 30), foldActive: true)
        XCTAssertEqual([lowFold.top, lowFold.bottom], [275, 0], "The Board moves below the fold")
        let highFold = Geometry.sideBySideMetrics(board: board, columns: 5, fold: CGRect(x: 0, y: 400, width: 669, height: 30), foldActive: true)
        XCTAssertEqual([highFold.top, highFold.bottom], [0, 240], "The Board stays above the fold")
        let flat = Geometry.sideBySideMetrics(board: board, columns: 5, fold: CGRect(x: 0, y: 245, width: 669, height: 0), foldActive: false)
        XCTAssertEqual([flat.top, flat.bottom], [0, 0], "A flat open phone uses the whole Board")
        XCTAssertEqual(lowFold.columnWidth, 260)
    }

    func testEdgeScrollStartsOnlyNearTheEdges() {
        XCTAssertEqual(Geometry.edgeScrollDirection(20, low: 0, high: 1000), -1)
        XCTAssertEqual(Geometry.edgeScrollDirection(71.9, low: 0, high: 1000), -1)
        XCTAssertEqual(Geometry.edgeScrollDirection(72, low: 0, high: 1000), 0)
        XCTAssertEqual(Geometry.edgeScrollDirection(500, low: 0, high: 1000), 0)
        XCTAssertEqual(Geometry.edgeScrollDirection(928.1, low: 0, high: 1000), 1)
        XCTAssertEqual(Geometry.edgeScrollDirection(990, low: 0, high: 1000), 1)
        XCTAssertEqual(Geometry.edgeScrollDirection(CGFloat.nan, low: 0, high: 1000), 0)
        XCTAssertEqual(Geometry.edgeScrollDirection(10, low: 0, high: 140), 0, "A view too small for two edge zones never scrolls")
    }

    func testASourceColumnScrolledOutOfViewIsHiddenNotInvalid() {
        let columns = sideBySide(scrolledX: -700)
        XCTAssertEqual(Geometry.visibility(viewport: viewport, clip: columns[0].clip), .hidden, "Inbox left the screen during the drag")
        XCTAssertEqual(Geometry.visibility(viewport: viewport, clip: columns[3].clip), .visible(columns[3].clip!))
        XCTAssertEqual(Geometry.visibility(viewport: viewport, clip: nil), .visible(viewport))
        XCTAssertEqual(Geometry.visibility(viewport: viewport, clip: .null), .invalid)
        XCTAssertEqual(Geometry.visibility(viewport: viewport, clip: CGRect(x: 0, y: 0, width: CGFloat.nan, height: 10)), .invalid)
        XCTAssertEqual(Geometry.visibility(viewport: .zero, clip: columns[3].clip), .invalid)
        XCTAssertNil(Geometry.visibleRegion(viewport: viewport, clip: columns[0].clip))
        let target = columns[3]
        XCTAssertTrue(Geometry.dropPointVisible(CGPoint(x: 150, y: 100), area: target.frame, clip: target.clip, viewport: viewport),
                      "A visible target still accepts the card while the source is hidden")
        XCTAssertFalse(Geometry.dropPointVisible(CGPoint(x: 150, y: 1000), area: target.frame, clip: target.clip, viewport: viewport),
                       "A target point below the column's own clip is still refused")
    }

    func testTheColumnUnderTheFingerIsTheOnlyVisibleColumnThatHoldsThePoint() {
        let columns = sideBySide(scrolledX: -300, columnY: [0, 400, 0, 0, 0])
        XCTAssertEqual(Geometry.columnUnder(CGPoint(x: 100, y: 400), columns: columns, viewport: viewport), 1)
        XCTAssertEqual(Geometry.columnUnder(CGPoint(x: 340, y: 400), columns: columns, viewport: viewport), 2)
        XCTAssertNil(Geometry.columnUnder(CGPoint(x: 334, y: 400), columns: columns, viewport: viewport), "The gap holds no column")
        XCTAssertNil(Geometry.columnUnder(CGPoint(x: 100, y: 150), columns: columns, viewport: viewport), "Above the column clip")
        XCTAssertNil(Geometry.columnUnder(CGPoint(x: 1010, y: 400), columns: columns, viewport: viewport), "Past the Board edge")
        XCTAssertNil(Geometry.columnUnder(CGPoint(x: CGFloat.nan, y: 400), columns: columns, viewport: viewport))
        let stacked = [Placement(frame: CGRect(x: 16, y: 100, width: 968, height: 300)),
                       Placement(frame: CGRect(x: 16, y: 416, width: 968, height: 300))]
        XCTAssertEqual(Geometry.columnUnder(CGPoint(x: 500, y: 500), columns: stacked, viewport: viewport), 1)
    }

    func testSideBySideDropTargetFollowsTheColumnUnderTheFinger() {
        let columns = sideBySide()
        let next = columns[1], someday = columns[3]
        let fingerX = CGFloat(478), fingerY = CGFloat(400)
        let local = CGPoint(x: fingerX - next.frame.minX, y: fingerY - next.frame.minY)
        XCTAssertTrue(Geometry.dropPointVisible(local, area: next.frame, clip: next.clip, viewport: viewport))
        for other in [columns[0], columns[2], columns[3], columns[4]] {
            let shifted = CGPoint(x: fingerX - other.frame.minX, y: fingerY - other.frame.minY)
            XCTAssertFalse(Geometry.dropPointVisible(shifted, area: other.frame, clip: other.clip, viewport: viewport))
        }
        XCTAssertTrue(Geometry.dropPointVisible(CGPoint(x: 20, y: 300), area: someday.frame, clip: someday.clip, viewport: viewport),
                      "The visible left edge of a column that runs past the screen accepts a drop")
        XCTAssertFalse(Geometry.dropPointVisible(CGPoint(x: 100, y: 300), area: someday.frame, clip: someday.clip, viewport: viewport),
                       "The part of a column past the right screen edge refuses a drop")
        XCTAssertFalse(Geometry.dropPointVisible(CGPoint(x: 150, y: 300), area: columns[4].frame, clip: columns[4].clip, viewport: viewport))
    }

    func testSideBySideDropTargetHonorsTheColumnsOwnScrollClip() {
        let scrolled = sideBySide(columnY: [0, 200, 0, 0, 0])[1]
        let underHeader = CGPoint(x: 150, y: 150)
        XCTAssertTrue(viewport.contains(CGPoint(x: scrolled.frame.minX + underHeader.x, y: scrolled.frame.minY + underHeader.y)))
        XCTAssertFalse(Geometry.dropPointVisible(underHeader, area: scrolled.frame, clip: scrolled.clip, viewport: viewport),
                       "A point scrolled under the column header is hidden even though the board viewport contains it")
        XCTAssertTrue(Geometry.dropPointVisible(underHeader, area: scrolled.frame, clip: nil, viewport: viewport),
                      "Stacked columns share the board viewport, as before")
        XCTAssertTrue(Geometry.dropPointVisible(CGPoint(x: 150, y: 300), area: scrolled.frame, clip: scrolled.clip, viewport: viewport))
        XCTAssertFalse(Geometry.dropPointVisible(CGPoint(x: 150, y: 300), area: scrolled.frame, clip: .null, viewport: viewport))
        XCTAssertFalse(Geometry.dropPointVisible(CGPoint(x: 150, y: 300), area: scrolled.frame,
                                                 clip: CGRect(x: 2000, y: 180, width: 300, height: 624), viewport: viewport))
        XCTAssertFalse(Geometry.dropPointVisible(CGPoint(x: CGFloat.nan, y: 300), area: scrolled.frame, clip: scrolled.clip, viewport: viewport))
        XCTAssertNil(Geometry.visibleRegion(viewport: viewport, clip: CGRect(x: 0, y: CGFloat.infinity, width: 300, height: 600)))
        XCTAssertEqual(Geometry.visibleRegion(viewport: viewport, clip: clip(3)), CGRect(x: 952, y: 180, width: 48, height: 624))
    }

    func testSideBySideRebaseFollowsBoardAndColumnScrolls() {
        let original = sideBySide()
        XCTAssertNil(rejection(original, sideBySide(scrolledX: -120)), "The board scrolls left to right")
        XCTAssertNil(rejection(original, sideBySide(scrolledX: 7.5)))
        XCTAssertNil(rejection(original, sideBySide(columnY: [0, 80, 0, 0, 0])), "One column scrolls on its own")
        XCTAssertNil(rejection(original, sideBySide(columnY: [0, 80, 0, 0, -12])))
        XCTAssertNil(rejection(original, sideBySide(scrolledX: -40, columnY: [0, 0, 30, 0, 0])))
        XCTAssertNil(rejection(sideBySide(columnY: [0, 80, 0, 0, 0]), sideBySide(columnY: [0, 80, 0, 0, 0]).enumerated().map { index, column in
            Placement(frame: column.frame.offsetBy(dx: 0, dy: index == 1 ? 80 : 0), clip: column.clip)
        }))

        XCTAssertEqual(rejection(original, original)?.0, .translationZero)
        XCTAssertEqual(rejection(original, Array(original.dropLast()))?.0, .columnCount)
        XCTAssertEqual(rejection([], [])?.0, .columnsUnavailable)

        var clipMovedDown = original
        clipMovedDown[2] = Placement(frame: original[2].frame.offsetBy(dx: 0, dy: 10), clip: original[2].clip?.offsetBy(dx: 0, dy: 10))
        XCTAssertEqual(rejection(original, clipMovedDown).map { [$0.0.rawValue, String($0.1 ?? -1)] }, ["column-y", "2"])

        var columnShifted = sideBySide(scrolledX: -120)
        columnShifted[3] = Placement(frame: columnShifted[3].frame.offsetBy(dx: 1, dy: 0), clip: columnShifted[3].clip)
        XCTAssertEqual(rejection(original, columnShifted).map { [$0.0.rawValue, String($0.1 ?? -1)] }, ["column-x", "3"])

        var clipShifted = sideBySide(scrolledX: -120)
        clipShifted[4] = Placement(frame: clipShifted[4].frame, clip: clipShifted[4].clip?.offsetBy(dx: 2, dy: 0))
        XCTAssertEqual(rejection(original, clipShifted).map { [$0.0.rawValue, String($0.1 ?? -1)] }, ["column-x", "4"])

        var grown = sideBySide(columnY: [0, 80, 0, 0, 0])
        grown[1] = Placement(frame: CGRect(origin: grown[1].frame.origin, size: CGSize(width: 300, height: 1460)), clip: grown[1].clip)
        XCTAssertEqual(rejection(original, grown).map { [$0.0.rawValue, String($0.1 ?? -1)] }, ["column-size", "1"])

        var clipResized = original
        clipResized[0] = Placement(frame: original[0].frame, clip: original[0].clip.map { CGRect(origin: $0.origin, size: CGSize(width: 300, height: 500)) })
        XCTAssertEqual(rejection(original, clipResized)?.0, .columnSize)

        var mixed = sideBySide(scrolledX: -120)
        mixed[2] = Placement(frame: mixed[2].frame, clip: nil)
        XCTAssertEqual(rejection(original, mixed).map { [$0.0.rawValue, String($0.1 ?? -1)] }, ["column-invalid", "2"])

        var nonfinite = sideBySide(scrolledX: -120)
        nonfinite[0] = Placement(frame: nonfinite[0].frame, clip: CGRect(x: CGFloat.nan, y: 180, width: 300, height: 624))
        XCTAssertEqual(rejection(original, nonfinite)?.0, .translationNonfinite)
    }

    func testSideBySideRebaseAcceptsWidthRoundoffOnlyWhileTheBoardMovesSideways() {
        let before = CGRect(x: 761.5, y: 254.5, width: 260, height: 1031.5)
        let roundoff = CGRect(x: 764, y: 254.5, width: 259.9999999999999, height: 1031.5)
        XCTAssertTrue(Geometry.matchesTranslation(before, roundoff, dx: 2.5, dy: 0), "Seen on the iPad simulator during an edge scroll")
        var reason: Geometry.RebaseRejection?
        XCTAssertFalse(Geometry.matchesTranslation(before, CGRect(x: 764, y: 254.5, width: 259, height: 1031.5), dx: 2.5, dy: 0,
                                                   rejected: { reason = $0 }))
        XCTAssertEqual(reason, .columnSize)
        reason = nil
        XCTAssertFalse(Geometry.matchesTranslation(before, CGRect(x: 761.5, y: 260, width: 259.9999999999999, height: 1031.5), dx: 0, dy: 5.5,
                                                   rejected: { reason = $0 }), "A vertical scroll keeps the exact width rule")
        XCTAssertEqual(reason, .columnSize)
    }

    func testStackedRebaseStillNeedsOneCommonVerticalDelta() {
        let original = (0..<5).map { index in
            Placement(frame: CGRect(x: 16, y: 200 + CGFloat(index) * 220, width: 358, height: 200))
        }
        let delta = CGFloat(41) / 3
        XCTAssertNil(rejection(original, original.map { Placement(frame: $0.frame.offsetBy(dx: 0, dy: delta)) }))
        XCTAssertEqual(rejection(original, original)?.0, .translationZero)
        var uneven = original.map { Placement(frame: $0.frame.offsetBy(dx: 0, dy: delta)) }
        uneven[3] = Placement(frame: original[3].frame.offsetBy(dx: 0, dy: delta + 6))
        XCTAssertEqual(rejection(original, uneven).map { [$0.0.rawValue, String($0.1 ?? -1)] }, ["column-y", "3"],
                       "Stacked columns share one scroll view, so they cannot move apart")
        XCTAssertEqual(rejection(original, original.map { Placement(frame: $0.frame.offsetBy(dx: 4, dy: delta)) })?.0, .columnX)
    }

    func testTranslationMatchesTheOldVerticalRuleWhenTheBoardDoesNotMoveSideways() {
        let column = CGRect(x: 16, y: 301.66666666666663, width: 358, height: 64)
        let delta = CGFloat(41) / 3
        XCTAssertTrue(Geometry.matchesTranslation(column, column.offsetBy(dx: 0, dy: delta), dx: 0, dy: delta))
        var nudged = column.offsetBy(dx: 0, dy: delta); nudged.origin.x += 0.000000000001
        XCTAssertFalse(Geometry.matchesTranslation(column, nudged, dx: 0, dy: delta), "No sideways scroll means exact X, as before")
        XCTAssertTrue(Geometry.matchesTranslation(column, column.offsetBy(dx: -120.33333333333333, dy: 0), dx: -120.33333333333333, dy: 0))
        XCTAssertFalse(Geometry.matchesTranslation(column, column.offsetBy(dx: -120, dy: 0), dx: -121, dy: 0))
        XCTAssertFalse(Geometry.matchesTranslation(column, column, dx: .infinity, dy: 0))
    }
}
