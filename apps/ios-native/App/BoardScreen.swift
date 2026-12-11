import SwiftUI
import UIKit
import MindwtrNativeCore


struct BoardDragRowFrame: Equatable {
    let status: String
    let id: String
    let frame: CGRect
}

struct BoardDragInvalidation: Equatable {
    let viewRevision: Int
    let blocked: [Bool]

    func invalidates(after previous: BoardDragInvalidation) -> Bool {
        viewRevision != previous.viewRevision || zip(previous.blocked, blocked).contains { !$0 && $1 }
    }
}

struct BoardDragColumnFrame: Equatable {
    let status: String
    let frame: CGRect
    var clip: CGRect? = nil
    var placement: NativeBoardDragGeometry.ColumnPlacement { .init(frame: frame, clip: clip) }
}

struct BoardDragMeasurements: Equatable {
    var viewports: [CGRect] = []
    var columns: [BoardDragColumnFrame] = []
    var rows: [BoardDragRowFrame] = []

    func geometry(for capture: BoardOrderDragCapture) -> BoardDragGeometry? {
        let areas = columns.filter { $0.status == capture.status }
        guard viewports.count == 1, areas.count == 1 else { return nil }
        let viewport: CGRect?
        switch NativeBoardDragGeometry.visibility(viewport: viewports[0], clip: areas[0].clip) {
        case .invalid: return nil
        case .hidden: viewport = nil
        case .visible(let region): viewport = region
        }
        return BoardDragGeometry(viewport: viewport, area: areas[0].frame,
                                 rows: rows.filter { $0.status == capture.status })
    }

    func columnHit(_ point: CGPoint) -> (status: String, point: CGPoint)? {
        guard viewports.count == 1,
              let index = NativeBoardDragGeometry.columnUnder(point, columns: columns.map(\.placement), viewport: viewports[0])
        else { return nil }
        let frame = columns[index].frame
        return (columns[index].status, CGPoint(x: point.x - frame.minX, y: point.y - frame.minY))
    }

    func globalPoint(_ point: CGPoint, status: String) -> CGPoint? {
        let areas = columns.filter { $0.status == status }
        guard areas.count == 1 else { return nil }
        return CGPoint(x: areas[0].frame.minX + point.x, y: areas[0].frame.minY + point.y)
    }

    func moveTarget(at point: CGPoint, status: String, capture: BoardOrderDragCapture) -> BoardDropTarget? {
        guard ["inbox", "next", "waiting", "someday", "done"].contains(capture.status),
              status != capture.status,
              (status == "done" ? capture.completionAllowed : capture.moveAllowed && ["inbox", "next", "waiting", "someday"].contains(status)),
              point.x.isFinite, point.y.isFinite, viewports.count == 1,
              geometry(for: capture)?.canContinue(capture) == true else { return nil }
        let areas = columns.filter { $0.status == status }
        guard areas.count == 1, NativeBoardDragGeometry.dropPointVisible(point, area: areas[0].frame, clip: areas[0].clip,
                                                                          viewport: viewports[0]) else { return nil }
        return status == "done" ? .complete : .move(status: status)
    }
}

struct BoardDropPosition: Equatable {
    let afterID: String?
    let y: CGFloat
}

enum BoardDropTarget: Equatable {
    case order(BoardDropPosition)
    case move(status: String)
    case complete
}

struct BoardDragGeometry: Equatable {
    let viewport: CGRect?
    let area: CGRect
    let rows: [BoardDragRowFrame]

    static func valid(_ frame: CGRect) -> Bool { NativeBoardDragGeometry.valid(frame) }

    private func visibleRows(_ capture: BoardOrderDragCapture, inFlight: Bool = false) -> [BoardDragRowFrame]? {
        guard viewport.map(Self.valid) != false, Self.valid(area),
              Set(capture.ids).count == capture.ids.count, rows.count == capture.ids.count,
              Set(rows.map(\.id)).count == rows.count, Set(rows.map(\.id)) == Set(capture.ids),
              rows.allSatisfy({ $0.status == capture.status && Self.valid($0.frame)
                  && CGRect(origin: .zero, size: area.size).contains($0.frame) }) else { return nil }
        let ordered = rows.sorted { $0.frame.minY < $1.frame.minY }
        guard ordered.map(\.id) == capture.ids else { return nil }
        for pair in zip(ordered, ordered.dropFirst()) {
            guard pair.0.frame.maxY <= pair.1.frame.minY else { return nil }
        }
        let visible = viewport.map { viewport in
            ordered.filter { viewport.contains($0.frame.offsetBy(dx: area.minX, dy: area.minY)) }
        } ?? []
        guard inFlight || visible.contains(where: { $0.id == capture.taskID }) else { return nil }
        return visible
    }

    func canContinue(_ capture: BoardOrderDragCapture) -> Bool {
        visibleRows(capture, inFlight: true) != nil
    }

    func canBegin(_ capture: BoardOrderDragCapture) -> Bool {
        guard let visible = visibleRows(capture) else { return false }
        return visible.count > 1 || capture.moveAllowed || capture.completionAllowed
    }

    func position(at point: CGPoint, capture: BoardOrderDragCapture) -> BoardDropPosition? {
        guard point.x.isFinite, point.y.isFinite, let visible = visibleRows(capture, inFlight: true),
              let first = visible.first, let last = visible.last,
              point.y >= first.frame.minY, point.y <= last.frame.maxY,
              visible.allSatisfy({ point.x >= $0.frame.minX && point.x <= $0.frame.maxX }) else { return nil }
        let others = visible.filter { $0.id != capture.taskID }
        guard !others.isEmpty else { return nil }
        if let preceding = others.last(where: { point.y > $0.frame.midY }) {
            return BoardDropPosition(afterID: preceding.id, y: preceding.frame.maxY)
        }
        let remaining = capture.ids.filter { $0 != capture.taskID }
        guard capture.headID == capture.ids.first, capture.headID != nil,
              others.first?.id == remaining.first,
              let head = rows.first(where: { $0.id == capture.headID }) else { return nil }
        return BoardDropPosition(afterID: nil, y: head.frame.minY)
    }
}

struct BoardDropClaim: Equatable {
    let nonce: String
    let epoch: UUID
    let point: CGPoint
    let status: String
    let target: BoardDropTarget
}

struct BoardDragState {
    private(set) var epoch = UUID()
    private(set) var capture: BoardOrderDragCapture?
    private(set) var measurements: BoardDragMeasurements?
    private(set) var claim: BoardDropClaim?
    var geometry: BoardDragGeometry? { capture.flatMap { measurements?.geometry(for: $0) } }

    static func acceptsProviderTypes(_ providers: [[String]], type: String) -> Bool { providers == [[type]] }

    mutating func invalidate() {
        epoch = UUID(); capture = nil; measurements = nil; claim = nil
    }

    mutating func begin(_ capture: BoardOrderDragCapture, measurements: BoardDragMeasurements) {
        invalidate(); self.capture = capture; self.measurements = measurements
    }

    mutating func rebaseForScroll(_ next: BoardDragMeasurements,
        rejected: (NativeBoardDragGeometry.RebaseRejection, Int?, CGRect?, CGRect?) -> Void = { _, _, _, _ in }) -> Bool {
        func refuse(_ reason: NativeBoardDragGeometry.RebaseRejection, column: Int? = nil,
                    original: CGRect? = nil, current: CGRect? = nil) -> Bool {
            rejected(reason, column, original, current)
            return false
        }
        guard claim == nil else { return refuse(.claimed) }
        guard let capture, let original = measurements else { return refuse(.captureUnavailable) }
        guard original.viewports.count == 1, next.viewports.count == 1 else { return refuse(.viewportCount) }
        guard original.viewports[0] == next.viewports[0] else { return refuse(.viewportChanged) }
        guard BoardDragGeometry.valid(next.viewports[0]) else { return refuse(.viewportInvalid) }
        guard original.columns.count == next.columns.count else { return refuse(.columnCount) }
        for (ordinal, pair) in zip(original.columns, next.columns).enumerated()
        where !pair.0.status.utf8.elementsEqual(pair.1.status.utf8) {
            return refuse(.columnIdentity, column: ordinal, original: pair.0.frame, current: pair.1.frame)
        }
        guard NativeBoardDragGeometry.matchesScroll(original.columns.map(\.placement), next.columns.map(\.placement),
            rejected: { reason, ordinal in
                rejected(reason, ordinal, ordinal.map { original.columns[$0].frame }, ordinal.map { next.columns[$0].frame })
            }) else { return false }
        guard original.rows.count == next.rows.count else { return refuse(.rowCount) }
        for (prior, current) in zip(original.rows, next.rows) {
            guard prior.status.utf8.elementsEqual(current.status.utf8) else { return refuse(.rowStatus) }
            guard prior.id.utf8.elementsEqual(current.id.utf8) else { return refuse(.rowIdentity) }
            guard prior.frame == current.frame else { return refuse(.rowFrame) }
        }
        guard next.geometry(for: capture)?.canContinue(capture) == true else { return refuse(.sourceIneligible) }
        measurements = next
        return true
    }

    func reusableCapture(matching candidate: BoardOrderDragCapture, measurements: BoardDragMeasurements) -> BoardOrderDragCapture? {
        guard claim == nil, let capture, self.measurements == measurements,
              capture.hostID == candidate.hostID, capture.moveAllowed == candidate.moveAllowed,
              capture.completionAllowed == candidate.completionAllowed, capture.generation == candidate.generation,
              capture.taskID.utf8.elementsEqual(candidate.taskID.utf8),
              capture.status.utf8.elementsEqual(candidate.status.utf8),
              capture.displayedJSON.utf8.elementsEqual(candidate.displayedJSON.utf8),
              capture.columnJSON.utf8.elementsEqual(candidate.columnJSON.utf8),
              capture.filtersJSON.utf8.elementsEqual(candidate.filtersJSON.utf8),
              capture.ids.count == candidate.ids.count,
              zip(capture.ids, candidate.ids).allSatisfy({ $0.0.utf8.elementsEqual($0.1.utf8) }),
              capture.headID.map({ Array($0.utf8) }) == candidate.headID.map({ Array($0.utf8) }) else { return nil }
        return capture
    }

    private func resolve(at point: CGPoint, status: String) -> BoardDropTarget? {
        guard let capture else { return nil }
        if capture.status == status { return geometry?.position(at: point, capture: capture).map(BoardDropTarget.order) }
        return measurements?.moveTarget(at: point, status: status, capture: capture)
    }

    func target(at point: CGPoint, status: String) -> BoardDropTarget? {
        guard claim == nil else { return nil }
        return resolve(at: point, status: status)
    }

    mutating func claim(at point: CGPoint, status: String) -> BoardDropClaim? {
        guard let target = target(at: point, status: status), let capture else { return nil }
        let value = BoardDropClaim(nonce: capture.nonce, epoch: epoch, point: point, status: status, target: target)
        claim = value
        return value
    }

    func validatesLoad(_ value: BoardDropClaim, data: Data, current: BoardDragMeasurements) -> Bool {
        matches(value) && data.count == 36 && data == Data(value.nonce.utf8)
            && measurements == current && resolve(at: value.point, status: value.status) == value.target
    }

    func matches(_ value: BoardDropClaim) -> Bool {
        claim == value && epoch == value.epoch && capture?.nonce == value.nonce
    }

    mutating func retire(_ value: BoardDropClaim) {
        if matches(value) { invalidate() }
    }

    mutating func consume(_ value: BoardDropClaim, data: Data) -> Bool {
        guard matches(value), data.count == 36, String(data: data, encoding: .utf8) == value.nonce else { return false }
        invalidate()
        return true
    }
}


final class BoardDragDiagnostics {
    enum Stage: String, CaseIterable { case begin, cancel, validate, hover, drop, load, rebase, roundoffRebase }
    final class Attempt {
        private var emitted = Set<Stage>()
        func take(_ stage: Stage) -> Bool { emitted.insert(stage).inserted }
    }
    private(set) var attempt: Attempt?
    func begin() { attempt = Attempt() }
}


struct BoardScreen: View {
    let model: CoreModel
    let palette: AppPalette
    @FocusState private var searchFocused: Bool
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var trackingAnchor = false
    @State private var drag = BoardDragState()
    @State private var dragMeasurements = BoardDragMeasurements()
    @State private var dropIndicator: BoardDropTarget?
    @State private var dragDiagnostics = BoardDragDiagnostics()
    @State private var boardLeadingColumn: String?
    @State private var columnScroll: BoardColumnScroll?
    @State private var dragPoint: CGPoint?
    @State private var edgeScrollToken: UUID?
    private static let dragType = "tech.dongdongbh.mindwtr.board-order-drag"
    private var bar: CoreObject { model.boardView.object("bar") }
    private var columnsSideBySide: Bool {
        NativeBoardDragGeometry.columnsSideBySide(horizontalRegular: horizontalSizeClass == .regular,
                                                  verticalRegular: verticalSizeClass == .regular)
    }

    var body: some View {
        VStack(spacing: 0) {
            filterBar
            if columnsSideBySide {
                sideBySideBoard
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            Color.clear.frame(height: 0).id("board-top")
                            BoardReadFailure(model: model, palette: palette)
                            let columns = model.boardView.objects("columns")
                            ForEach(columns.indices, id: \.self) { index in column(columns[index]) }
                            if model.boardLoading || model.busy {
                                ProgressView().frame(maxWidth: .infinity).padding(12)
                                    .accessibilityLabel(model.label("common.loading"))
                            }
                        }
                        .padding(16)
                    }
                    .coordinateSpace(name: "board-scroll")
                    .accessibilityIdentifier("board-scroll")
                    .scrollDismissesKeyboard(.interactively)
                    .background {
                        GeometryReader { geometry in
                            Color.clear.preference(key: BoardDragFrames.self,
                                value: BoardDragMeasurements(viewports: [geometry.frame(in: .global)]))
                        }
                    }
                    .refreshable { endInput(); await model.pullToRefresh() }
                    .onPreferenceChange(BoardRowFrames.self) { frames in
                        guard trackingAnchor, model.boardCurrent, !model.busy, !model.boardFiltersPresented,
                              !model.taskPresented, !model.areaPickerPresented else { return }


                        if let first = frames.filter({ $0.value.minY >= 0 }).min(by: { $0.value.minY < $1.value.minY }) {
                            model.boardScrollAnchor = first.key
                        }
                    }
                    .task(id: model.boardCurrent) {
                        trackingAnchor = false
                        guard model.boardCurrent else { return }
                        let anchor = model.boardScrollAnchor
                        await Task.yield()
                        guard !Task.isCancelled else { return }
                        proxy.scrollTo(anchor, anchor: .top)
                        await Task.yield()
                        guard !Task.isCancelled else { return }
                        trackingAnchor = true
                    }
                    .onChange(of: model.boardScrollGeneration) { _ in proxy.scrollTo("board-top", anchor: .top) }
                }
            }
        }
        .onChange(of: model.boardFiltersPresented) { if $0 { endInput() } }
        .onChange(of: model.areaPickerPresented) { if $0 { endInput() } }
        .onPreferenceChange(BoardDragFrames.self) { value in
            if dragMeasurements != value {
                let original = drag.measurements
                var rebaseReason: NativeBoardDragGeometry.RebaseRejection?
                var columnOrdinal: Int?
                var originalColumn: CGRect?
                var currentColumn: CGRect?
                if drag.rebaseForScroll(value, rejected: { reason, ordinal, before, after in
                    rebaseReason = reason; columnOrdinal = ordinal
                    originalColumn = before; currentColumn = after
                }) {
                    if let attempt = dragDiagnostics.attempt, let original,
                       let before = original.columns.first, let after = value.columns.first {
                        let delta = after.frame.minY - before.frame.minY
                        let dx = (after.clip?.minX ?? 0) - (before.clip?.minX ?? 0)
                        let rounded = zip(original.columns, value.columns).contains { prior, current in
                            current.frame != prior.frame.offsetBy(dx: dx,
                                dy: prior.clip == nil ? delta : current.frame.minY - prior.frame.minY)
                        }
                        let heightRounded = zip(original.columns, value.columns).contains { $0.0.frame.height != $0.1.frame.height }
                        let rebaseReason = heightRounded ? "geometry-scroll-height-roundoff-rebased"
                            : rounded ? "geometry-scroll-roundoff-rebased" : "geometry-scroll-rebased"
                        if attempt.take(rounded ? .roundoffRebase : .rebase) {
                            logDragGeometry(reason: rebaseReason,
                                            original: original, next: value, capture: drag.capture)
                        }
                    }
                } else {
                    let reason = geometryCancellationReason(value)
                    cancelDrag(reason: reason, next: value, rebaseReason: rebaseReason,
                               columnOrdinal: columnOrdinal, originalColumn: originalColumn, currentColumn: currentColumn)
                }
                dragMeasurements = value
                if dragPoint != nil { refreshDropHover() }
            }
        }
        .onChange(of: dragInvalidation) { previous, current in
            if current.invalidates(after: previous) { cancelDrag(reason: "model") }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            cancelDrag(reason: "model")
        }
        .onChange(of: scenePhase) { if $0 != .active { cancelDrag(reason: "scene") } }
        .onDisappear { trackingAnchor = false; cancelDrag(reason: "disappear") }
    }

    private var filterBar: some View {
        VStack(spacing: 8) {
            HStack(spacing: 4) {
                TextField(bar.text("searchPlaceholder"), text: Binding(
                    get: { model.boardSearchText }, set: { model.setBoardSearch($0) }))
                    .rnFont(14).focused($searchFocused).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(.search).onSubmit { endInput() }
                    .padding(.horizontal, 12).frame(minHeight: 44)
                    .accessibilityLabel(bar.text("searchPlaceholder")).accessibilityIdentifier("board-search")
                    .disabled(model.retryNeeded || model.boardActionPending)
                    .contentShape(Rectangle()).onTapGesture {
                        if !model.retryNeeded && !model.boardActionPending { searchFocused = true }
                    }
                if !model.boardSearchText.isEmpty {
                    Button { model.setBoardSearch("") } label: {
                        AppIcon(name: "x", size: 16).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).disabled(model.retryNeeded || model.boardActionPending)
                    .accessibilityLabel(bar.text("clearLabel")).accessibilityIdentifier("board-search-clear")
                }
            }
            .background(palette.input, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(bar.flag("searchActive") ? palette.tint : palette.border, lineWidth: 1))
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                if bar.flag("active") {
                    BoardButton(title: bar.text("clearLabel"), palette: palette, enabled: model.boardControlsEnabled,
                                id: "board-clear") { endInput(); model.editBoardFilters(["type": "clear"]) }
                }
                BoardButton(title: bar.text("filterLabel"), icon: "sliders", selected: bar.flag("active"),
                            palette: palette, enabled: model.boardControlsEnabled, id: "board-filter-open") {
                    endInput(); model.presentBoardFilters(true)
                }
            }
        }
        .padding(12).background(palette.card)
        .overlay(alignment: .bottom) { palette.border.frame(height: 1) }
    }

    private var sideBySideBoard: some View {
        let columns = model.boardView.objects("columns")
        return VStack(spacing: 0) {
            if model.boardError != nil {
                BoardReadFailure(model: model, palette: palette).frame(maxWidth: .infinity, alignment: .leading)
                    .padding([.horizontal, .top], 16)
            }
            GeometryReader { board in
                let fold = foldRegion(board)
                let metrics = NativeBoardDragGeometry.sideBySideMetrics(board: board.size, columns: columns.count,
                                                                        fold: fold?.frame, foldActive: fold?.active == true)
                ScrollView(.horizontal) {
                    HStack(alignment: .top, spacing: metrics.gap) {
                        ForEach(columns.indices, id: \.self) { index in
                            sideBySideColumn(columns[index], width: metrics.columnWidth).id(columns[index].text("status"))
                        }
                    }
                    .scrollTargetLayout()
                    .padding(.vertical, metrics.inset)
                }
                .contentMargins(.horizontal, metrics.inset, for: .scrollContent)
                .scrollTargetBehavior(.viewAligned)
                .scrollPosition(id: $boardLeadingColumn)
                .accessibilityIdentifier("board-scroll")
                .background {
                    GeometryReader { geometry in
                        Color.clear.preference(key: BoardDragFrames.self,
                            value: BoardDragMeasurements(viewports: [geometry.frame(in: .global)]))
                    }
                }
                .padding(.top, metrics.top).padding(.bottom, metrics.bottom)
            }
            .overlay(alignment: .bottom) {
                if model.boardLoading || model.busy {
                    ProgressView().padding(12).background(palette.card, in: Capsule()).padding(12)
                        .accessibilityLabel(model.label("common.loading"))
                }
            }
        }
    }

    private func foldRegion(_ board: GeometryProxy) -> (frame: CGRect, active: Bool)? {
        guard #available(iOS 27.1, *),
              let region = board.reservedRegions(kind: .division, options: .includeInactive).first else { return nil }
        return (region.frame, region.isActive)
    }

    private func sideBySideColumn(_ column: CoreObject, width: CGFloat) -> some View {
        let status = column.text("status")
        let clipSpace = "board-clip-" + status
        return VStack(alignment: .leading, spacing: 0) {
            columnHeader(column)
            GeometryReader { geometry in
                ScrollViewReader { proxy in
                    ScrollView {
                        columnBody(column, clipSpace: clipSpace, minHeight: geometry.size.height)
                    }
                    .coordinateSpace(.named(clipSpace))
                    .accessibilityIdentifier("board-column-scroll-" + status)
                    .scrollDismissesKeyboard(.interactively)
                    .refreshable { endInput(); await model.pullToRefresh() }
                    .onChange(of: columnScroll) { _, request in
                        guard let request, request.status == status else { return }
                        withAnimation { proxy.scrollTo(request.id, anchor: request.down ? .bottom : .top) }
                    }
                }
                .id(model.boardScrollGeneration)
            }
        }
        .frame(width: width)
        .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
        .overlay(alignment: .top) { tone(column.text("tone")).frame(height: 4).clipShape(RoundedRectangle(cornerRadius: 2)) }
    }

    private func column(_ column: CoreObject) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            columnHeader(column)
            columnBody(column)
        }
        .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
        .overlay(alignment: .top) { tone(column.text("tone")).frame(height: 4).clipShape(RoundedRectangle(cornerRadius: 2)) }
    }

    private func columnHeader(_ column: CoreObject) -> some View {
        let status = column.text("status")
        let color = tone(column.text("tone"))
        return HStack(spacing: 8) {
            Text(column.text("label")).rnFont(15, .semibold).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader).accessibilityIdentifier("board-column-" + status)
            Text(String(column.number("count"))).rnFont(12, .semibold)
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(palette.filter, in: Capsule()).overlay(Capsule().stroke(color, lineWidth: 1))
                .accessibilityIdentifier("board-count-" + status)
        }
        .padding(12).overlay(alignment: .bottom) { palette.border.frame(height: 1) }
        .id("board-column-" + status).background(anchor("board-column-" + status))
    }

    private func columnBody(_ column: CoreObject, clipSpace: String? = nil, minHeight: CGFloat? = nil) -> some View {
        let status = column.text("status")
        return VStack(alignment: .leading, spacing: 10) {
            let cards = column.objects("cards")
            ForEach(cards.indices, id: \.self) { index in card(cards[index], column: column) }
            if cards.count < column.number("count") {
                BoardButton(title: model.label("common.more"), palette: palette, enabled: model.boardActionsEnabled,
                            id: "board-more-" + status) { endInput(); model.loadMoreBoard("cards", status: status) }
                    .frame(maxWidth: .infinity)
            }
            if !column.text("empty").isEmpty {
                Text(column.text("empty")).rnFont(13).foregroundStyle(palette.secondary)
                    .frame(maxWidth: .infinity).padding(.vertical, 16)
            }
        }.padding(10)
            .frame(minHeight: minHeight, alignment: .top)
            .contentShape(Rectangle())
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("board-drop-" + status)
            .background((dropIndicator == .move(status: status) || status == "done" && dropIndicator == .complete)
                ? palette.tint.opacity(0.12) : Color.clear)
            .overlay {
                if clipSpace != nil, dropIndicator == .move(status: status) || status == "done" && dropIndicator == .complete {
                    RoundedRectangle(cornerRadius: 8).stroke(tone(column.text("tone")), lineWidth: 2)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .coordinateSpace(name: "board-drag-" + status)
            .background {
                GeometryReader { geometry in
                    let frame = geometry.frame(in: .global)
                    Color.clear.preference(key: BoardDragFrames.self, value: BoardDragMeasurements(
                        columns: [BoardDragColumnFrame(status: status, frame: frame, clip: clipSpace.map {
                            geometry.bounds(of: .named($0))?.offsetBy(dx: frame.minX, dy: frame.minY) ?? .null
                        })]))
                }
            }
            .overlay(alignment: .topLeading) {
                if drag.capture?.status == status, case .order(let indicator)? = dropIndicator {
                    Rectangle().fill(palette.tint).frame(height: 2).offset(y: indicator.y)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .onDrop(of: [Self.dragType], delegate: BoardCardDropDelegate(
                type: Self.dragType, active: { acceptsDrag(status: status) },
                validated: { conforms, active in
                    traceDrag(.validate, reason: !active ? dragAdmissionReason(status: status)
                        : conforms ? "ready" : "provider-types")
                },
                target: { point in
                    let hit = dropHit(point, status: status)
                    trackDrag(point, status: status)
                    return dragTarget(hit.point, status: hit.status)
                },
                hover: { dropIndicator = $0 },
                exited: { point in
                    dropIndicator = nil
                    if dragMeasurements.globalPoint(point, status: status).flatMap(dragMeasurements.columnHit) == nil { stopEdgeScroll() }
                },
                updated: { traceDrag(.hover, reason: $0 ? "ready" : "position-rejected") },
                perform: { performDrop($0, status: status) }))
    }

    private func card(_ item: CoreObject, column: CoreObject) -> some View {
        let row = item.object("row")
        let card = item.object("card")
        let id = row.text("id")
        let swipes = model.boardView.object("cardActions").object("swipes")
        let moveTo = model.boardView.object("cardActions").object("moveTo")
        let complete = model.boardView.object("cardActions").object("complete")
        let filters = model.boardView.object("filters")
        let orderActions = model.boardOrderActions(item, column: column, filters: filters)
        let available = model.boardDragAvailable(item, column: column, filters: filters)
        let actionCard = SwipeActionCard(
            palette: palette, enabled: model.boardActionsEnabled, busy: model.busy, swipes: !columnsSideBySide,
            id: "board-task-" + id,
            leftLabel: model.boardSwipeAction("left") == nil ? "" : swipes.object("left").text("label"),
            rightLabel: model.boardSwipeAction("right") == nil ? "" : swipes.object("right").text("label"),
            leftSystemImage: "doc.on.doc",
            open: { endInput(); Task { await model.openTask(id) } },
            swipe: { side in endInput(); Task { await model.performBoardSwipe(side, taskID: id) } },
            moveLabel: moveTo.text("label"), moveDestinations: model.boardMoveDestinations(item),
            move: { status in endInput(); Task { await model.moveBoardCard(item, status: status) } },
            completeLabel: model.boardCardCanComplete(item) ? complete.text("label") : "",
            complete: { endInput(); Task { await model.completeBoardCard(item) } },
            orderActions: orderActions,
            order: { direction in
                endInput(); Task { await model.orderBoardCard(item, column: column, filters: filters, direction: direction) }
            },
            content: VStack(alignment: .leading, spacing: 8) {
                Text(row.text("title")).rnFont(14, .medium).lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if card.flag("showMetaRow") {
                    AppChipFlow {
                        if !card.text("projectTitle").isEmpty {
                            badge(card.text("projectTitle"), icon: "folder",
                                  color: card.text("projectColor").isEmpty ? palette.secondary : palette.einkSafe(Color(hex: card.text("projectColor"))))
                        }
                        let tokens = (card["tags"] as? [String] ?? []) + (card["contexts"] as? [String] ?? [])
                        ForEach(tokens.indices, id: \.self) { index in badge(tokens[index]) }
                        if !card.text("timeEstimateLabel").isEmpty { badge(card.text("timeEstimateLabel"), icon: "clock") }
                    }
                }
            }
            .padding(12).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(palette.row, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1)).contentShape(Rectangle())
        )
        return HStack(spacing: 0) {
            actionCard
            dragHandle(item: item, column: column, filters: filters, available: available)
        }
            .frame(maxWidth: .infinity)
            .id("board-task-" + id).background(anchor("board-task-" + id))
            .background {
                GeometryReader { geometry in
                    Color.clear.preference(key: BoardDragFrames.self, value: BoardDragMeasurements(
                        rows: [BoardDragRowFrame(status: column.text("status"), id: id,
                                                frame: geometry.frame(in: .named("board-drag-" + column.text("status"))))]))
                }
            }
    }

    @ViewBuilder private func dragHandle(item: CoreObject, column: CoreObject, filters: CoreObject, available: Bool) -> some View {
        let handle = Image(systemName: "line.3.horizontal")
            .foregroundStyle(palette.secondary)
            .frame(width: 44, height: 44).contentShape(Rectangle())
            .accessibilityLabel(model.label("board.dragTask"))
            .accessibilityIdentifier("board-drag-" + item.object("row").text("id"))
        if available {
            handle.onDrag { makeDragProvider(item: item, column: column, filters: filters) } preview: {
                Image(systemName: "arrow.up.arrow.down").padding(12)
                    .background(palette.card, in: RoundedRectangle(cornerRadius: 8))
            }
        } else { handle.disabled(true) }
    }

    private func makeDragProvider(item: CoreObject, column: CoreObject, filters: CoreObject) -> NSItemProvider {

        guard drag.claim == nil else { return NSItemProvider() }
        func refuse(_ reason: String) -> NSItemProvider {
            if drag.capture.map({ $0.taskID.utf8.elementsEqual(item.object("row").text("id").utf8) }) != true {
                cancelDrag(reason: "new-drag"); dragDiagnostics.begin()
            }
            traceDrag(.begin, reason: reason)
            return NSItemProvider()
        }
        guard scenePhase == .active else { return refuse("scene") }
        guard let candidate = model.captureBoardDrag(item, column: column, filters: filters)
        else { return refuse("admission") }
        guard let geometry = dragMeasurements.geometry(for: candidate)
        else { return refuse("geometry-missing") }
        guard geometry.canBegin(candidate) else { return refuse("geometry-ineligible") }
        let capture: BoardOrderDragCapture
        if let existing = drag.reusableCapture(matching: candidate, measurements: dragMeasurements) {
            capture = existing
        } else {
            cancelDrag(reason: "new-drag"); dragDiagnostics.begin()
            drag.begin(candidate, measurements: dragMeasurements)
            capture = candidate
        }
        let provider = NSItemProvider()
        let bytes = Data(capture.nonce.utf8)
        provider.registerDataRepresentation(forTypeIdentifier: Self.dragType, visibility: .ownProcess) { completion in
            completion(bytes, nil); return nil
        }
        traceDrag(.begin, reason: "ready")
        return provider
    }

    private var dragInvalidation: BoardDragInvalidation {
        BoardDragInvalidation(viewRevision: model.boardViewRevision, blocked: [
            !model.boardCurrent, model.boardLoading, model.busy, model.retryNeeded, !model.ready,
            model.selectedSurface != .board, model.taskPresented, model.areaPickerPresented,
            model.boardFiltersPresented, model.morePresented, model.capturePresented,
        ])
    }

    private func traceDrag(_ stage: BoardDragDiagnostics.Stage, reason: @autoclosure () -> String,
                           attempt: BoardDragDiagnostics.Attempt? = nil) {
        guard let attempt = attempt ?? dragDiagnostics.attempt, attempt.take(stage) else { return }
        model.logBoardDragStage(stage.rawValue, reason: reason())
    }

    private func geometryCancellationReason(_ next: BoardDragMeasurements) -> String {
        guard let capture = drag.capture, let original = drag.geometry,
              let current = next.geometry(for: capture) else { return "geometry-missing" }
        if current.viewport != original.viewport { return "geometry-viewport" }
        if current.area != original.area { return "geometry-area" }
        if current.rows != original.rows { return "geometry-rows" }
        return "geometry-other"
    }

    private func cancelDrag(reason: String, next: BoardDragMeasurements? = nil,
                            rebaseReason: NativeBoardDragGeometry.RebaseRejection? = nil, columnOrdinal: Int? = nil,
                            originalColumn: CGRect? = nil, currentColumn: CGRect? = nil) {
        stopEdgeScroll()
        guard drag.capture != nil || drag.claim != nil || dropIndicator != nil else { return }
        let original = drag.measurements, capture = drag.capture
        drag.invalidate(); dropIndicator = nil
        guard let attempt = dragDiagnostics.attempt, attempt.take(.cancel) else { return }
        model.logBoardDragStage("cancel", reason: reason)
        if next != nil {
            logDragGeometry(reason: reason, original: original, next: next, capture: capture,
                            rebaseReason: rebaseReason, columnOrdinal: columnOrdinal,
                            originalColumn: originalColumn, currentColumn: currentColumn)
        }
    }

    private func logDragGeometry(reason: String, original: BoardDragMeasurements?, next: BoardDragMeasurements?,
                                 capture: BoardOrderDragCapture?,
                                 rebaseReason: NativeBoardDragGeometry.RebaseRejection? = nil, columnOrdinal: Int? = nil,
                                 originalColumn: CGRect? = nil, currentColumn: CGRect? = nil) {
        func viewport(_ value: BoardDragMeasurements?) -> CGRect? {
            guard let value, value.viewports.count == 1 else { return nil }
            return value.viewports[0]
        }
        func area(_ value: BoardDragMeasurements?) -> CGRect? {
            guard let capture, let rows = value?.columns.filter({ $0.status == capture.status }), rows.count == 1 else { return nil }
            return rows[0].frame
        }
        func row(_ value: BoardDragMeasurements?) -> CGRect? {
            guard let capture, let rows = value?.rows.filter({ $0.status == capture.status && $0.id == capture.taskID }), rows.count == 1 else { return nil }
            return rows[0].frame
        }
        let originalViewport = viewport(original), currentViewport = viewport(next)
        let originalArea = area(original), currentArea = area(next), originalRow = row(original), currentRow = row(next)
        model.logBoardDragGeometry(reason: reason, originalViewport: originalViewport, currentViewport: currentViewport,
            originalArea: originalArea, currentArea: currentArea, originalRow: originalRow, currentRow: currentRow,
            rebaseReason: rebaseReason, columnOrdinal: columnOrdinal,
            originalColumn: originalColumn, currentColumn: currentColumn)
    }

    private func dragTarget(_ point: CGPoint, status: String) -> BoardDropTarget? {
        guard acceptsDrag(status: status) else { return nil }
        return drag.target(at: point, status: status)
    }

    private func sourceCurrent(_ capture: BoardOrderDragCapture, status: String) -> Bool {
        if capture.status == status { return model.boardOrderDragIsCurrent(capture) }
        if status == "done" { return model.boardCompletionDragIsCurrent(capture) }
        return model.boardMoveDragIsCurrent(capture, status: status)
    }

    private func acceptsDrag(status: String) -> Bool {
        guard scenePhase == .active, let capture = drag.capture, drag.claim == nil,
              sourceCurrent(capture, status: status), dragMeasurements == drag.measurements else { return false }
        return true
    }

    private func dragAdmissionReason(status: String) -> String {
        guard scenePhase == .active else { return "scene" }
        guard let capture = drag.capture else { return "capture" }
        guard ["inbox", "next", "waiting", "someday", "done"].contains(status) else { return "column" }
        guard drag.claim == nil else { return "claimed" }
        guard sourceCurrent(capture, status: status) else { return "stale" }
        guard dragMeasurements == drag.measurements else { return "geometry" }
        return "ready"
    }

    private func dropHit(_ point: CGPoint, status: String) -> (status: String, point: CGPoint) {
        guard columnsSideBySide, let hit = dragMeasurements.globalPoint(point, status: status).flatMap(dragMeasurements.columnHit)
        else { return (status, point) }
        return hit
    }

    private func trackDrag(_ point: CGPoint, status: String) {
        guard columnsSideBySide, let global = dragMeasurements.globalPoint(point, status: status) else { return }
        dragPoint = global
        guard edgeScrollToken == nil else { return }
        let token = UUID()
        edgeScrollToken = token
        Task { @MainActor in
            while edgeScrollToken == token {
                try? await Task.sleep(for: .milliseconds(400))
                guard edgeScrollToken == token, edgeScrollStep() else { break }
            }
            if edgeScrollToken == token { edgeScrollToken = nil }
        }
    }

    private func stopEdgeScroll() {
        edgeScrollToken = nil; dragPoint = nil
    }

    private func edgeScrollStep() -> Bool {
        guard columnsSideBySide, let point = dragPoint, drag.capture != nil, drag.claim == nil,
              dragMeasurements == drag.measurements, dragMeasurements.viewports.count == 1 else { return false }
        let viewport = dragMeasurements.viewports[0], columns = dragMeasurements.columns
        let inset = NativeBoardDragGeometry.sideBySideSpacing
        let sideways = NativeBoardDragGeometry.edgeScrollDirection(point.x, low: viewport.minX, high: viewport.maxX)
        if sideways != 0, let first = columns.first, let last = columns.last {
            guard sideways > 0 ? last.frame.maxX > viewport.maxX - inset + 1 : first.frame.minX < viewport.minX + inset - 1 else { return false }
            let leading = columns.firstIndex { $0.frame.minX >= viewport.minX + 1 } ?? columns.count - 1
            let aligned = columns[leading].frame.minX <= viewport.minX + inset + 1
            let target = sideways > 0 ? (aligned ? leading + 1 : leading) : leading - 1
            withAnimation { boardLeadingColumn = columns[max(0, min(columns.count - 1, target))].status }
            return true
        }
        guard let hit = dragMeasurements.columnHit(point),
              let column = columns.first(where: { $0.status == hit.status }), let clip = column.clip else { return false }
        let vertical = NativeBoardDragGeometry.edgeScrollDirection(point.y, low: clip.minY, high: clip.maxY)
        let rows = dragMeasurements.rows.filter { $0.status == hit.status }
            .map { (id: $0.id, frame: $0.frame.offsetBy(dx: column.frame.minX, dy: column.frame.minY)) }
            .sorted { $0.frame.minY < $1.frame.minY }
        let hidden = vertical > 0 ? rows.firstIndex(where: { $0.frame.maxY > clip.maxY + 1 })
            : vertical < 0 ? rows.lastIndex(where: { $0.frame.minY < clip.minY - 1 }) : nil
        guard let hidden else { return false }
        let next = rows[max(0, min(rows.count - 1, hidden + 2 * vertical))]
        columnScroll = BoardColumnScroll(status: hit.status, id: "board-task-" + next.id, down: vertical > 0)
        return true
    }

    private func refreshDropHover() {
        guard let point = dragPoint else { return }
        guard let hit = dragMeasurements.columnHit(point) else { dropIndicator = nil; return }
        dropIndicator = dragTarget(hit.point, status: hit.status)
    }

    private func performDrop(_ info: DropInfo, status column: String) -> Bool {
        stopEdgeScroll()
        let providers = info.itemProviders(for: [Self.dragType])
        let (status, location) = dropHit(info.location, status: column)
        guard BoardDragState.acceptsProviderTypes(providers.map(\.registeredTypeIdentifiers), type: Self.dragType),
              dragTarget(location, status: status) != nil,
              let claim = drag.claim(at: location, status: status), let capture = drag.capture else {
            traceDrag(.drop, reason: providers.count != 1 ? "provider-count"
                : providers[0].registeredTypeIdentifiers != [Self.dragType] ? "provider-types"
                : !acceptsDrag(status: status) ? dragAdmissionReason(status: status) : "position-or-claim")
            return false
        }
        let diagnosticAttempt = dragDiagnostics.attempt
        dropIndicator = nil

        providers[0].loadDataRepresentation(forTypeIdentifier: Self.dragType) { data, error in
            Task { @MainActor in
                guard error == nil, let data, data.count == 36, drag.matches(claim), scenePhase == .active,
                      dragMeasurements == drag.measurements else {
                    let reason = error != nil ? "error" : data == nil || data?.count != 36 ? "payload"
                        : !drag.matches(claim) ? "claim" : scenePhase != .active ? "scene" : "geometry"
                    drag.retire(claim)
                    traceDrag(.load, reason: reason, attempt: diagnosticAttempt)
                    return
                }
                guard data == Data(claim.nonce.utf8) else {
                    drag.retire(claim)
                    traceDrag(.load, reason: "nonce", attempt: diagnosticAttempt)
                    return
                }
                guard drag.validatesLoad(claim, data: data, current: dragMeasurements), sourceCurrent(capture, status: claim.status) else {
                    drag.retire(claim)
                    traceDrag(.load, reason: "position", attempt: diagnosticAttempt)
                    return
                }
                let submitted: Bool
                switch claim.target {
                case .order(let position):
                    submitted = model.orderBoardCard(capture, afterID: position.afterID) { drag.consume(claim, data: data) }
                case .move(let destination):
                    submitted = model.moveBoardCard(capture, status: destination) { drag.consume(claim, data: data) }
                case .complete:
                    submitted = model.completeBoardCard(capture) { drag.consume(claim, data: data) }
                }
                if submitted { endInput() } else { drag.retire(claim) }
                traceDrag(.load, reason: submitted ? "ready" : "retain-rejected", attempt: diagnosticAttempt)
            }
        }
        traceDrag(.drop, reason: "ready", attempt: diagnosticAttempt)
        return true
    }

    private func badge(_ label: String, icon: String = "", color: Color? = nil) -> some View {
        HStack(spacing: 4) {
            if !icon.isEmpty { Image(systemName: icon).font(.system(size: 12)).accessibilityHidden(true) }
            Text(label).rnFont(11).lineLimit(1)
        }
        .foregroundStyle(palette.secondary).padding(.horizontal, 6).padding(.vertical, 2)
        .background(palette.filter, in: RoundedRectangle(cornerRadius: 4))
        .overlay(RoundedRectangle(cornerRadius: 4).stroke(color ?? palette.border, lineWidth: 1))
    }

    private func tone(_ name: String) -> Color {
        switch name {
        case "tint": return palette.tint
        case "warning": return palette.warning
        case "secondaryText": return palette.secondary
        case "success": return palette.success
        default: return palette.text
        }
    }

    private func anchor(_ id: String) -> some View {
        GeometryReader { geometry in
            Color.clear.preference(key: BoardRowFrames.self, value: [id: geometry.frame(in: .named("board-scroll"))])
        }
    }

    private func endInput() {
        searchFocused = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
}


struct SwipeActionCard<Content: View>: View {
    let palette: AppPalette
    let enabled: Bool
    var busy: Bool = false
    var swipes = true
    let id: String
    let leftLabel: String
    let rightLabel: String
    let leftSystemImage: String
    let open: () -> Void
    let swipe: (String) -> Void
    var moveLabel: String = ""
    var moveDestinations: [CoreObject] = []
    var move: (String) -> Void = { _ in }
    var completeLabel: String = ""
    var complete: () -> Void = {}
    var orderActions: [CoreObject] = []
    var order: (String) -> Void = { _ in }
    var sectionMoveLabel: String = ""
    var sectionMove: () -> Void = {}
    let content: Content
    @GestureState private var offset: CGFloat = 0

    var body: some View {


        content
            .contentShape(Rectangle())
            .onTapGesture { if enabled || busy { open() } }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction(.default) { if enabled || busy { open() } }
            .disabled(!enabled && !busy)
            .accessibilityIdentifier(id)
            .accessibilityActions {
                if !completeLabel.isEmpty { Button(completeLabel) { complete() }.disabled(!enabled) }
                ForEach(orderActions.indices, id: \.self) { index in
                    let action = orderActions[index]
                    Button(action.text("label")) { order(action.text("direction")) }
                        .disabled(!enabled || !action.flag("enabled"))
                }
                if !leftLabel.isEmpty { Button(leftLabel) { swipe("left") }.disabled(!enabled) }
                if !rightLabel.isEmpty { Button(rightLabel) { swipe("right") }.disabled(!enabled) }
                if !sectionMoveLabel.isEmpty { Button(sectionMoveLabel) { sectionMove() }.disabled(!enabled) }
                ForEach(moveDestinations.indices, id: \.self) { index in
                    let destination = moveDestinations[index]
                    Button(moveLabel + " " + destination.text("label")) { move(destination.text("status")) }
                        .disabled(!enabled)
                }
            }
            .contextMenu {
                ForEach(orderActions.indices, id: \.self) { index in
                    let action = orderActions[index]
                    Button(action.text("label"), systemImage: action.text("direction") == "up" ? "arrow.up" : "arrow.down") {
                        order(action.text("direction"))
                    }
                    .accessibilityIdentifier("board-order-" + action.text("direction") + "-" + id)
                    .disabled(!enabled || !action.flag("enabled"))
                }
                if !completeLabel.isEmpty {
                    Button(completeLabel, systemImage: "checkmark") { complete() }
                        .accessibilityIdentifier("board-complete-" + id).disabled(!enabled)
                }
                if !leftLabel.isEmpty { Button(leftLabel, systemImage: leftSystemImage) { swipe("left") }.disabled(!enabled) }
                if !rightLabel.isEmpty {
                    Button(rightLabel, systemImage: "trash", role: .destructive) { swipe("right") }.disabled(!enabled)
                }
                if !sectionMoveLabel.isEmpty {
                    Button(sectionMoveLabel, systemImage: "folder") { sectionMove() }
                        .accessibilityIdentifier(id + "-move-section").disabled(!enabled)
                }
                if !moveDestinations.isEmpty {
                    Menu(moveLabel) {
                        ForEach(moveDestinations.indices, id: \.self) { index in
                            let destination = moveDestinations[index]
                            Button(destination.text("label")) { move(destination.text("status")) }
                                .accessibilityIdentifier("board-move-" + destination.text("status"))
                                .disabled(!enabled)
                        }
                    }
                    .accessibilityIdentifier("board-move-menu-" + id)
                    .disabled(!enabled)
                }
            }
            .offset(x: offset)
            .background {
                if offset != 0 {
                    HStack(spacing: 0) {
                        if offset > 0 { panel(leftLabel, color: palette.tint) }
                        Spacer(minLength: 0)
                        if offset < 0 { panel(rightLabel, color: palette.danger) }
                    }.accessibilityHidden(true)
                }
            }
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .simultaneousGesture(
            DragGesture(minimumDistance: 20)
                .updating($offset) { value, offset, _ in
                    let delta = value.translation
                    guard enabled, abs(delta.width) > abs(delta.height) * 1.5,
                          !(delta.width > 0 ? leftLabel : rightLabel).isEmpty else { return }
                    offset = max(-112, min(112, delta.width))
                }
                .onEnded { value in
                    let delta = value.translation
                    guard enabled, abs(delta.width) >= 72, abs(delta.width) > abs(delta.height) * 1.5 else { return }
                    let side = delta.width > 0 ? "left" : "right"
                    guard !(side == "left" ? leftLabel : rightLabel).isEmpty else { return }
                    swipe(side)
                },
            including: enabled && swipes ? .all : .none
        )
    }

    private func panel(_ label: String, color: Color) -> some View {
        Text(label).rnFont(14, .semibold).multilineTextAlignment(.center)
            .padding(.horizontal, 8).frame(width: 112).frame(maxHeight: .infinity)
            .foregroundStyle(palette.text).background(palette.bg)
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(color, lineWidth: 1))
    }
}

struct BoardFiltersSheet: View {
    let model: CoreModel
    let palette: AppPalette
    @State private var picker = ""
    @State private var dueExpanded = false
    @State private var datesExpanded = false
    @FocusState private var pickerSearchFocused: Bool
    private var sheet: CoreObject { model.boardView.object("sheet") }
    private var filters: CoreObject { model.boardView.object("filters") }

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .bottom) {
                Button { dismiss() } label: { Color.black.opacity(0.35).contentShape(Rectangle()) }
                    .buttonStyle(.plain).ignoresSafeArea().accessibilityLabel(model.label("common.close"))
                    .accessibilityIdentifier("board-filter-dismiss")
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 8) {
                        if !picker.isEmpty {
                            BoardButton(title: model.label("common.back"), palette: palette, id: "board-picker-back") { back() }
                        }
                        Text(model.label(picker.isEmpty ? "filters.label" : picker == "tokens" ? "filters.contexts" : "filters.projects"))
                            .rnFont(16, .bold).frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                            .accessibilityIdentifier("board-filter-title")
                    }
                    if !picker.isEmpty {
                        pickerSearch
                        BoardReadFailure(model: model, palette: palette)
                    }
                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            if picker.isEmpty { overview }
                            else { pickerOptions }
                            if picker.isEmpty { BoardReadFailure(model: model, palette: palette) }
                            if model.boardLoading { ProgressView().frame(maxWidth: .infinity) }
                        }.padding(.bottom, 12)
                    }.accessibilityIdentifier("board-filter-scroll").scrollDismissesKeyboard(.interactively)
                    HStack {
                        BoardButton(title: model.label("filters.clear"), palette: palette, enabled: model.boardControlsEnabled,
                                    id: "board-filter-clear") { model.editBoardFilters(["type": "clear"]) }
                        Spacer(minLength: 8)
                        BoardButton(title: model.label("common.done"), palette: palette, id: "board-filter-close") {
                            dismiss()
                        }
                    }
                }
                .padding(16).frame(maxWidth: 860, maxHeight: geometry.size.height * 0.82)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 24))
                .overlay(RoundedRectangle(cornerRadius: 24).stroke(palette.border, lineWidth: 1))
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) {
                if picker.isEmpty { dismiss() } else { back() }
            }
        }
        .onDisappear { pickerSearchFocused = false; model.closeBoardPicker() }
    }

    private func openPicker(_ name: String) {
        model.openBoardPicker(name)
        picker = name
    }

    private func back() {
        pickerSearchFocused = false
        model.closeBoardPicker()
        picker = ""
    }

    private func dismiss() {
        pickerSearchFocused = false
        model.presentBoardFilters(false)
    }

    private var overview: some View {
        VStack(alignment: .leading, spacing: 16) {
            let chips = sheet.object("chips").objects("items") + sheet.objects("additionalChips")
            if !chips.isEmpty {
                Text(model.label("filters.active")).rnFont(12, .semibold).foregroundStyle(palette.secondary)
                AppChipFlow {
                    ForEach(chips.indices, id: \.self) { index in
                        let chip = chips[index]
                        BoardButton(title: chip.text("label"), icon: "x", selected: true, excluded: chip.flag("excluded"),
                                    palette: palette, enabled: model.boardControlsEnabled,
                                    id: "board-filter-chip-" + chip.text("id")) { model.editBoardFilters(chip.object("edit")) }
                            .accessibilityLabel(model.label("filters.remove") + ": " + chip.text("label"))
                    }
                }
                more("chips")
            }
            let due = sheet.object("due")
            Button { dueExpanded.toggle() } label: {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(due.text("label")).rnFont(15, .medium)
                        Text(due.text("summary")).rnFont(13).foregroundStyle(palette.secondary)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    Text(dueExpanded ? "−" : "+").rnFont(20)
                }
                .padding(14).frame(minHeight: 60).background(palette.bg, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel(due.text("accessibilityLabel"))
            .accessibilityValue(dueExpanded ? "1" : "0").accessibilityIdentifier("board-filter-due")
            if dueExpanded {
                AppChipColumns {
                    let presets = due.objects("presets")
                    ForEach(presets.indices, id: \.self) { index in
                        let preset = presets[index]
                        BoardButton(title: preset.text("label"), selected: preset.flag("selected"), palette: palette,
                                    enabled: model.boardControlsEnabled, fill: true, id: "board-due-" + preset.text("preset")) {
                            model.editBoardFilters(["type": "toggleDuePreset", "preset": preset.text("preset")])
                        }
                    }
                }
            }
            taskDates
            BoardButton(title: model.label("filters.contexts"), palette: palette, enabled: model.boardControlsEnabled,
                        id: "board-picker-tokens") { openPicker("tokens") }
            BoardButton(title: model.label("filters.projects"), palette: palette, enabled: model.boardControlsEnabled,
                        id: "board-picker-projects") { openPicker("projects") }
        }
    }

    private static let datePresets = ["overdue", "today", "next_7_days", "overdue_next_7_days", "next_14_days", "next_30_days", "upcoming"]

    @ViewBuilder private var taskDates: some View {
        let chosen = filters.object("anyDateRange").text("preset")
        let anyTime = model.label("filters.anyTime")
        let summary = Self.datePresets.contains(chosen) ? model.label("filters.datePreset." + chosen) : anyTime
        Button { datesExpanded.toggle() } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(model.label("filters.taskDates")).rnFont(14, .semibold)
                    Text(summary).rnFont(12).lineLimit(2).foregroundStyle(summary == model.label("common.all") ? palette.secondary : palette.tint)
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                AppIcon(name: "chevron", size: 18).rotationEffect(.degrees(datesExpanded ? 180 : 0)).foregroundStyle(palette.secondary)
            }
            .padding(.horizontal, 12).padding(.vertical, 9).frame(minHeight: 60)
            .background(palette.bg, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityValue(model.label(datesExpanded ? "markdown.collapse" : "markdown.expand"))
        .accessibilityIdentifier("board-filter-taskDates")
        if datesExpanded {
            AppChipColumns {
                BoardButton(title: anyTime, selected: filters["anyDateRange"] == nil, palette: palette,
                            enabled: model.boardControlsEnabled, fill: true, id: "board-dates-any") {
                    model.editBoardFilters(["type": "setAnyDateRange", "value": NSNull()])
                }
                ForEach(Self.datePresets, id: \.self) { preset in
                    BoardButton(title: model.label("filters.datePreset." + preset), selected: preset == chosen, palette: palette,
                                enabled: model.boardControlsEnabled, fill: true, id: "board-dates-" + preset) {
                        model.editBoardFilters(["type": "setAnyDateRange", "value": ["preset": preset]])
                    }
                }
            }
            .padding(.horizontal, 4)
        }
    }

    private var pickerOptions: some View {
        VStack(alignment: .leading, spacing: 0) {
            let options = sheet.object(picker).objects("items")
            if model.boardCurrent && options.isEmpty {
                Text(model.label("search.noResults")).rnFont(14).foregroundStyle(palette.secondary)
                    .padding(.vertical, 28)
                    .accessibilityIdentifier("board-picker-empty")
            }
            Group {
                ForEach(options.indices, id: \.self) { index in
                    let item = options[index]
                    let token = picker == "tokens"
                    let selected = token ? item.text("state") == "included" : item.flag("selected")
                    let excluded = token && item.text("state") == "excluded"
                    let value = item.text(token ? "value" : "id")
                    PickerRowButton { model.editBoardFilters(["type": token ? "toggleToken" : "toggleProject", "value": value]) } label: {
                        HStack(spacing: 12) {
                            Text(item.text(token ? "value" : "title")).rnFont(14).strikethrough(excluded)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if selected { PickerCheckmark() }
                            if excluded { Text(model.label("filters.excluded")).rnFont(12, .semibold).accessibilityHidden(true) }
                        }
                        .foregroundStyle(excluded ? palette.danger : selected ? palette.tint : palette.text)
                        .padding(.horizontal, 4).padding(.vertical, 8).frame(minHeight: 52).contentShape(Rectangle())
                        .overlay(alignment: .bottom) { palette.border.frame(height: 0.5) }
                    }
                    .disabled(!model.boardControlsEnabled)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityValue(excluded ? model.label("filters.excluded") : selected ? "1" : "0")
                    .accessibilityIdentifier("board-filter-" + (token ? "token-" : "project-") + value)
                }
                more(picker)
                if picker == "tokens" {
                    if sheet.flag("showContextMatchMode") { matchMode("context") }
                    if sheet.flag("showTagMatchMode") { matchMode("tag") }
                }
            }.disabled(!model.boardCurrent)
        }
    }

    private var pickerSearch: some View {
        TextField(model.label("common.search"), text: Binding(
            get: { model.boardPickerQuery }, set: { model.setBoardPickerQuery($0) }))
            .rnFont(15).textInputAutocapitalization(.never).autocorrectionDisabled()
            .submitLabel(.search).focused($pickerSearchFocused).onSubmit { pickerSearchFocused = false }
            .padding(.horizontal, 12).frame(minHeight: 44)
            .background(palette.bg, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
            .disabled(model.retryNeeded || model.boardActionPending)
            .accessibilityLabel(model.label("common.search") + " " + model.label(picker == "tokens" ? "filters.contexts" : "filters.projects"))
            .accessibilityIdentifier("board-picker-search")
    }

    @ViewBuilder private func more(_ list: String) -> some View {
        let window = sheet.object(list)
        if window.objects("items").count < window.number("total") {
            BoardButton(title: model.label("common.more"), palette: palette, enabled: model.boardControlsEnabled && model.boardCurrent,
                        id: "board-more-" + list) { model.loadMoreBoard(list) }.frame(maxWidth: .infinity)
        }
    }

    private func matchMode(_ kind: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(model.label(kind == "context" ? "filters.contextMatchMode" : "filters.tagMatchMode"))
                .rnFont(12, .semibold).foregroundStyle(palette.secondary)
            AppChipFlow {
                ForEach(["any", "all"], id: \.self) { mode in
                    BoardButton(title: model.label(mode == "any" ? "filters.matchAny" : "common.all"),
                                selected: filters.text(kind + "MatchMode") == mode, palette: palette,
                                enabled: model.boardControlsEnabled, id: "board-match-" + kind + "-" + mode) {
                        model.editBoardFilters(["type": "setMatchMode", "kind": kind, "value": mode])
                    }
                }
            }
        }.padding(.vertical, 12)
    }
}

private struct BoardReadFailure: View {
    let model: CoreModel
    let palette: AppPalette
    var body: some View {
        if let error = model.boardError {
            VStack(alignment: .leading, spacing: 8) {
                Text(error).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                    .accessibilityIdentifier("board-error")
                BoardButton(title: model.label("common.retry"), palette: palette, enabled: !model.busy && !model.retryNeeded,
                            id: "board-retry") { model.retryBoard() }
            }
        }
    }
}

private struct BoardButton: View {
    let title: String
    var icon = ""
    var selected = false
    var excluded = false
    let palette: AppPalette
    var enabled = true
    var fill = false
    let id: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if !icon.isEmpty { AppIcon(name: icon, size: 14) }
                Text(title).rnFont(13, .semibold).strikethrough(excluded).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(excluded ? palette.danger : selected ? palette.onTint : palette.text)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .frame(maxWidth: fill ? .infinity : nil, minHeight: 44, maxHeight: fill ? .infinity : nil)
            .background(selected && !excluded ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(excluded ? palette.danger : selected ? palette.tint : palette.border, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(!enabled).accessibilityIdentifier(id)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct BoardColumnScroll: Equatable {
    let status: String
    let id: String
    let down: Bool
    let serial = UUID()
}

private struct BoardCardDropDelegate: DropDelegate {
    let type: String
    let active: () -> Bool
    let validated: (Bool, Bool) -> Void
    let target: (CGPoint) -> BoardDropTarget?
    let hover: (BoardDropTarget?) -> Void
    let exited: (CGPoint) -> Void
    let updated: (Bool) -> Void
    let perform: (DropInfo) -> Bool

    func validateDrop(info: DropInfo) -> Bool {

        let conforms = info.hasItemsConforming(to: [type])
        let admitted = active()
        validated(conforms, admitted)
        return admitted && conforms
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        let position = validateDrop(info: info) ? target(info.location) : nil
        hover(position)
        updated(position != nil)
        return DropProposal(operation: position == nil ? .forbidden : .move)
    }

    func dropExited(info: DropInfo) { exited(info.location) }
    func performDrop(info: DropInfo) -> Bool { perform(info) }
}

private struct BoardDragFrames: PreferenceKey {
    static var defaultValue = BoardDragMeasurements()
    static func reduce(value: inout BoardDragMeasurements, nextValue: () -> BoardDragMeasurements) {
        let next = nextValue()
        value.viewports += next.viewports; value.columns += next.columns; value.rows += next.rows
    }
}

private struct BoardRowFrames: PreferenceKey {
    static var defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { _, next in next })
    }
}
