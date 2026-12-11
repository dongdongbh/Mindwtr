import Foundation
import CoreFoundation
import CoreGraphics

public enum NativeBoardDragGeometry {
    public static let message = "Native iOS Board drag geometry"
    public static let releaseCheck = "v1.3.9/ios-board-drag-geometry"
    private static let rectangles = ["originalViewport", "currentViewport", "originalArea", "currentArea", "originalRow", "currentRow", "originalColumn", "currentColumn"]
    public enum RebaseRejection: String, CaseIterable {
        case claimed = "claimed", captureUnavailable = "capture-unavailable"
        case viewportCount = "viewport-count", viewportChanged = "viewport-changed", viewportInvalid = "viewport-invalid"
        case columnCount = "column-count", columnsUnavailable = "columns-unavailable"
        case translationNonfinite = "translation-nonfinite", translationZero = "translation-zero"
        case columnIdentity = "column-identity", columnInvalid = "column-invalid"
        case columnX = "column-x", columnSize = "column-size", columnArithmetic = "column-arithmetic-nonfinite", columnY = "column-y"
        case rowCount = "row-count", rowStatus = "row-status", rowIdentity = "row-identity", rowFrame = "row-frame"
        case sourceIneligible = "source-ineligible"
    }
    private static let columnRejections: [RebaseRejection] = [.columnIdentity, .columnInvalid, .columnX, .columnSize, .columnArithmetic, .columnY]
    private static let reasons = ["geometry-missing", "geometry-viewport", "geometry-area", "geometry-rows", "geometry-other", "geometry-scroll-rebased", "geometry-scroll-roundoff-rebased", "geometry-scroll-height-roundoff-rebased"]

    public struct ColumnPlacement: Equatable {
        public let frame: CGRect
        public let clip: CGRect?
        public init(frame: CGRect, clip: CGRect? = nil) { self.frame = frame; self.clip = clip }
    }

    public static func columnsSideBySide(horizontalRegular: Bool, verticalRegular: Bool) -> Bool {
        horizontalRegular && verticalRegular
    }

    public struct SideBySideMetrics: Equatable {
        public let columnWidth: CGFloat
        public let gap: CGFloat
        public let inset: CGFloat
        public let top: CGFloat
        public let bottom: CGFloat
        public init(columnWidth: CGFloat, gap: CGFloat, inset: CGFloat, top: CGFloat = 0, bottom: CGFloat = 0) {
            self.columnWidth = columnWidth; self.gap = gap; self.inset = inset; self.top = top; self.bottom = bottom
        }
    }

    public static let sideBySideMinimumColumnWidth: CGFloat = 260
    public static let sideBySideSpacing: CGFloat = 16
    public static let edgeScrollZone: CGFloat = 72

    public static func sideBySideMetrics(board: CGSize, columns: Int, fold: CGRect?, foldActive: Bool) -> SideBySideMetrics {
        let spacing = sideBySideSpacing
        let shared = SideBySideMetrics(columnWidth: sideBySideMinimumColumnWidth, gap: spacing, inset: spacing)
        guard [board.width, board.height].allSatisfy({ $0.isFinite && $0 > 0 }), columns > 0 else { return shared }
        if let fold, [fold.minX, fold.minY, fold.width, fold.height].allSatisfy(\.isFinite), fold.width >= 0, fold.height >= 0 {
            if fold.height > fold.width, fold.midX > spacing, fold.midX < board.width - spacing {
                let gap = max(spacing, fold.width)
                let width = fold.midX - spacing - gap / 2
                if width >= sideBySideMinimumColumnWidth * 0.75 { return SideBySideMetrics(columnWidth: width, gap: gap, inset: spacing) }
            }
            if foldActive, fold.width > fold.height, fold.maxY > 0, fold.minY < board.height {
                let above = max(0, fold.minY), below = max(0, board.height - fold.maxY)
                return below >= above
                    ? SideBySideMetrics(columnWidth: sideBySideMinimumColumnWidth, gap: spacing, inset: spacing, top: board.height - below)
                    : SideBySideMetrics(columnWidth: sideBySideMinimumColumnWidth, gap: spacing, inset: spacing, bottom: board.height - above)
            }
        }
        let fill = (board.width - 2 * spacing - spacing * CGFloat(columns - 1)) / CGFloat(columns)
        let fits = fill >= sideBySideMinimumColumnWidth * 0.9
        return SideBySideMetrics(columnWidth: fits ? fill : sideBySideMinimumColumnWidth, gap: spacing, inset: spacing)
    }

    public static func edgeScrollDirection(_ position: CGFloat, low: CGFloat, high: CGFloat) -> Int {
        guard position.isFinite, low.isFinite, high.isFinite, high - low > 2 * edgeScrollZone else { return 0 }
        if position < low + edgeScrollZone { return -1 }
        if position > high - edgeScrollZone { return 1 }
        return 0
    }

    public static func valid(_ frame: CGRect) -> Bool {
        [frame.minX, frame.minY, frame.width, frame.height, frame.maxX, frame.maxY].allSatisfy { $0.isFinite }
            && frame.size.width > 0 && frame.size.height > 0
    }

    public enum Visibility: Equatable {
        case invalid
        case hidden
        case visible(CGRect)
    }

    public static func visibility(viewport: CGRect, clip: CGRect?) -> Visibility {
        guard valid(viewport), clip.map(valid) != false else { return .invalid }
        let region = clip.map(viewport.intersection) ?? viewport
        return valid(region) ? .visible(region) : .hidden
    }

    public static func visibleRegion(viewport: CGRect, clip: CGRect?) -> CGRect? {
        guard case .visible(let region) = visibility(viewport: viewport, clip: clip) else { return nil }
        return region
    }

    public static func columnUnder(_ point: CGPoint, columns: [ColumnPlacement], viewport: CGRect) -> Int? {
        guard point.x.isFinite, point.y.isFinite else { return nil }
        let hits = columns.indices.filter { index in
            guard valid(columns[index].frame), let region = visibleRegion(viewport: viewport, clip: columns[index].clip) else { return false }
            return region.contains(point) && columns[index].frame.contains(point)
        }
        return hits.count == 1 ? hits[0] : nil
    }

    public static func dropPointVisible(_ point: CGPoint, area: CGRect, clip: CGRect?, viewport: CGRect) -> Bool {
        guard point.x.isFinite, point.y.isFinite, valid(area),
              let region = visibleRegion(viewport: viewport, clip: clip) else { return false }
        return CGRect(origin: .zero, size: area.size).contains(point)
            && region.contains(CGPoint(x: area.minX + point.x, y: area.minY + point.y))
    }

    public static func matchesScroll(_ original: [ColumnPlacement], _ current: [ColumnPlacement],
        rejected: (RebaseRejection, Int?) -> Void = { _, _ in }) -> Bool {
        func refuse(_ reason: RebaseRejection, _ column: Int? = nil) -> Bool { rejected(reason, column); return false }
        guard original.count == current.count else { return refuse(.columnCount) }
        guard let first = original.first, let next = current.first else { return refuse(.columnsUnavailable) }
        let sideBySide = first.clip != nil
        for (ordinal, pair) in zip(original, current).enumerated()
        where (pair.0.clip != nil) != sideBySide || (pair.1.clip != nil) != sideBySide {
            return refuse(.columnInvalid, ordinal)
        }
        let dx = (next.clip?.minX ?? 0) - (first.clip?.minX ?? 0)
        let delta = next.frame.minY - first.frame.minY
        guard dx.isFinite, delta.isFinite else { return refuse(.translationNonfinite) }
        guard sideBySide || delta != 0 else { return refuse(.translationZero) }
        var moved = dx != 0
        for (ordinal, pair) in zip(original, current).enumerated() {
            let (prior, now) = pair
            if let priorClip = prior.clip, let nowClip = now.clip {
                guard valid(priorClip), valid(nowClip) else { return refuse(.columnInvalid, ordinal) }
                guard matchesTranslation(priorClip, nowClip, dx: dx, dy: 0, rejected: { _ = refuse($0, ordinal) })
                else { return false }
            }
            let dy = sideBySide ? now.frame.minY - prior.frame.minY : delta
            moved = moved || dy != 0
            guard matchesTranslation(prior.frame, now.frame, dx: dx, dy: dy, rejected: { _ = refuse($0, ordinal) })
            else { return false }
        }
        return moved || refuse(.translationZero)
    }

    public static func matchesVerticalTranslation(_ original: CGRect, _ current: CGRect, delta: CGFloat,
        rejected: (RebaseRejection) -> Void = { _ in }) -> Bool {
        matchesTranslation(original, current, dx: 0, dy: delta, rejected: rejected)
    }

    public static func matchesTranslation(_ original: CGRect, _ current: CGRect, dx: CGFloat, dy delta: CGFloat,
        rejected: (RebaseRejection) -> Void = { _ in }) -> Bool {
        func refuse(_ reason: RebaseRejection) -> Bool { rejected(reason); return false }
        guard [original.minX, original.minY, original.width, original.height, original.maxX, original.maxY,
               current.minX, current.minY, current.width, current.height, current.maxX, current.maxY, dx, delta]
            .allSatisfy({ $0.isFinite }), original.width > 0, original.height > 0 else { return refuse(.columnInvalid) }
        let expectedX = original.origin.x + dx
        guard expectedX.isFinite else { return refuse(.columnArithmetic) }
        guard dx == 0 ? current.origin.x == original.origin.x : abs(current.origin.x - expectedX) <= 0.000000001
        else { return refuse(.columnX) }
        let sideULP = max(max(original.minX.ulp, original.maxX.ulp), max(current.minX.ulp, current.maxX.ulp))
        let widthResidual = current.size.width - original.size.width
        guard dx == 0 ? widthResidual == 0 : widthResidual.isFinite && abs(widthResidual) <= min(CGFloat(0.000000001), 2 * sideULP)
        else { return refuse(.columnSize) }
        let endpointULP = max(max(original.minY.ulp, original.maxY.ulp), max(current.minY.ulp, current.maxY.ulp))
        let heightRoundoff = min(CGFloat(0.000000001), 2 * endpointULP)
        let heightResidual = current.size.height - original.size.height
        guard original.size.height > 0, current.size.height > 0, heightResidual.isFinite,
              abs(heightResidual) <= heightRoundoff else { return refuse(.columnSize) }
        let expectedY = original.origin.y + delta
        let residual = current.origin.y - expectedY
        guard expectedY.isFinite, residual.isFinite else { return refuse(.columnArithmetic) }
        guard abs(residual) <= 0.000000001 else { return refuse(.columnY) }
        return true
    }

    public static func payload(reason: String, originalViewport: CGRect?, currentViewport: CGRect?,
                               originalArea: CGRect?, currentArea: CGRect?, originalRow: CGRect?, currentRow: CGRect?,
                               rebaseReason: RebaseRejection? = nil, columnOrdinal: Int? = nil,
                               originalColumn: CGRect? = nil, currentColumn: CGRect? = nil) -> [String: Any]? {
        guard reasons.contains(reason) else { return nil }
        let column = rebaseReason.map { columnRejections.contains($0) } ?? false
        guard column ? (columnOrdinal.map { (0...4).contains($0) } == true && originalColumn != nil && currentColumn != nil)
            : (columnOrdinal == nil && originalColumn == nil && currentColumn == nil) else { return nil }
        func record(_ rect: CGRect?) -> [String: Any] {
            let values = rect.map { [Double($0.origin.x), Double($0.origin.y), Double($0.width), Double($0.height)] }
            let validity = values == nil ? "missing" : (values!.allSatisfy { $0.isFinite } ? "finite" : "nonfinite")
            let numbers = validity == "finite" ? values! : [0, 0, 0, 0]
            return ["validity": validity, "x": numbers[0], "y": numbers[1], "width": numbers[2], "height": numbers[3]]
        }
        var value: [String: Any] = ["releaseCheck": releaseCheck, "reason": reason,
            "rebaseReason": rebaseReason?.rawValue ?? "not-recorded", "columnOrdinal": columnOrdinal ?? -1]
        for (name, rect) in zip(rectangles, [originalViewport, currentViewport, originalArea, currentArea, originalRow, currentRow, originalColumn, currentColumn]) {
            value[name] = record(rect)
        }
        return value
    }

    public static func accepts(_ value: [String: Any]) -> Bool {
        guard Set(value.keys) == Set(rectangles + ["releaseCheck", "reason", "rebaseReason", "columnOrdinal"]),
              value["releaseCheck"] as? String == releaseCheck,
              reasons.contains(value["reason"] as? String ?? ""),
              let rejection = value["rebaseReason"] as? String,
              rejection == "not-recorded" || RebaseRejection(rawValue: rejection) != nil,
              let ordinal = value["columnOrdinal"] as? NSNumber, CFGetTypeID(ordinal) != CFBooleanGetTypeID(),
              ordinal.doubleValue.isFinite, ordinal.doubleValue.rounded(.towardZero) == ordinal.doubleValue,
              (-1.0...4.0).contains(ordinal.doubleValue) else { return false }
        let column = RebaseRejection(rawValue: rejection).map { columnRejections.contains($0) } ?? false
        guard column == (ordinal.intValue >= 0) else { return false }
        for name in ["originalColumn", "currentColumn"] {
            guard let record = value[name] as? [String: Any],
                  (record["validity"] as? String == "missing") == !column else { return false }
        }
        return rectangles.allSatisfy { name in
            guard let rect = value[name] as? [String: Any],
                  Set(rect.keys) == Set(["validity", "x", "y", "width", "height"]),
                  let validity = rect["validity"] as? String,
                  ["finite", "missing", "nonfinite"].contains(validity) else { return false }
            return ["x", "y", "width", "height"].allSatisfy { component in
                guard let number = rect[component] as? NSNumber,
                      CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite else { return false }
                return validity == "finite" || number.doubleValue == 0
            }
        }
    }
}
