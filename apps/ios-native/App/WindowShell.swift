import MindwtrNativeCore
import SwiftUI
import UIKit

private struct WindowLayoutKey: EnvironmentKey {
    static let defaultValue = NativeWindowLayout(.phone)
}

extension EnvironmentValues {
    var windowLayout: NativeWindowLayout {
        get { self[WindowLayoutKey.self] }
        set { self[WindowLayoutKey.self] = newValue }
    }
}

extension NativeWindowLayout {
    static let hardwareStripTop: CGFloat = 124
    static let stripEntriesHeight: CGFloat = 272
    var panelAlignment: Alignment { compact ? .bottom : .center }
    var guidedColumn: CGFloat { opensTaskInSheet ? .infinity : Self.guidedWidth }
    var readingColumn: CGFloat { opensTaskInSheet ? .infinity : Self.readingWidth }
    var panelWidth: CGFloat { compact ? 860 : Self.dialogWidth }
}

struct WindowReader: View {
    let phone: Bool
    let changed: (NativeWindow) -> Void

    var body: some View {
        if #available(iOS 27.1, *) { FoldingWindowReader(phone: phone, changed: changed) }
        else { WindowMeasure(phone: phone, edge: nil, fold: { _ in nil }, changed: changed) }
    }
}

@available(iOS 27.1, *)
private struct FoldingWindowReader: View {
    let phone: Bool
    let changed: (NativeWindow) -> Void
    @Environment(\.toolbarVerticalEdge) private var edge

    var body: some View {
        WindowMeasure(phone: phone, edge: edge.map { $0 == .leading ? .leading : .trailing },
                      fold: { proxy in
                          proxy.reservedRegions(kind: .division).first { $0.isActive }?.frame
                              .offsetBy(dx: proxy.safeAreaInsets.leading, dy: proxy.safeAreaInsets.top)
                      }, changed: changed)
    }
}

private struct WindowMeasure: View {
    let phone: Bool
    let edge: NativeBarEdge?
    let fold: (GeometryProxy) -> CGRect?
    let changed: (NativeWindow) -> Void
    @ScaledMetric(relativeTo: .body) private var textScale: CGFloat = 1

    var body: some View {
        GeometryReader { proxy in
            let window = measured(proxy)
            Color.clear
                .onAppear { changed(window) }
                .onChange(of: window) { _, next in changed(next) }
        }
        .ignoresSafeArea(.keyboard)
        .accessibilityHidden(true)
    }

    private func measured(_ proxy: GeometryProxy) -> NativeWindow {
        let safe = proxy.safeAreaInsets
        return NativeWindow(size: CGSize(width: proxy.size.width + safe.leading + safe.trailing, height: proxy.size.height + safe.top + safe.bottom),
                            top: safe.top, leading: safe.leading, bottom: safe.bottom, trailing: safe.trailing,
                            textScale: textScale, verticalBarEdge: edge, phone: phone, bentFold: fold(proxy))
    }
}

extension Notification {
    var keyboardFloats: Bool {
        guard let frame = userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect, let screen = object as? UIScreen else { return false }
        return NativeKeyboard.floats(frame, screenWidth: screen.bounds.width)
    }
}

struct WindowArea: ViewModifier {
    let area: CGRect
    let window: NativeWindow
    var bottomBar: CGFloat = 0
    @State private var keyboardFloats = false

    private var bottomBarLayout: Bool { NativeWindowLayout(window).navigation == .bottomBar }
    private var bottomEdge: CGFloat { window.size.height - window.bottom - bottomBar }
    private var aboveFold: Bool { area.maxY < bottomEdge - 1 }

    func body(content: Content) -> some View {
        content
            .modifier(WindowButtonClearance(atWindowCorner: window != .phone && bottomBarLayout && area.minX - window.leading < 1))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipShape(FoldClip(aboveFold: aboveFold))
            .padding(EdgeInsets(top: max(0, area.minY - window.top), leading: max(0, area.minX - window.leading),
                                bottom: bottomBar + max(0, bottomEdge - area.maxY),
                                trailing: max(0, window.size.width - window.trailing - area.maxX)))
            .modifier(WindowLayer())
            .safeAreaPadding(.bottom, keyboardFloats ? window.bottom : 0)
            .ignoresSafeArea(keyboardFloats ? .all : aboveFold ? .keyboard : [], edges: .bottom)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)
                .merge(with: NotificationCenter.default.publisher(for: UIResponder.keyboardDidChangeFrameNotification))) { note in
                keyboardFloats = note.keyboardFloats
            }
    }
}

struct PanelStack<Content: View>: View {
    var alignment = Alignment.center
    @ViewBuilder let content: Content

    var body: some View {
        ZStack(alignment: alignment) { Group { content }.transition(.identity) }
    }
}

private struct FoldClip: Shape {
    let aboveFold: Bool

    func path(in rect: CGRect) -> Path {
        let reach: CGFloat = 10_000
        return Path(CGRect(x: rect.minX - reach, y: rect.minY - reach, width: rect.width + 2 * reach,
                           height: rect.height + (aboveFold ? reach : 2 * reach)))
    }
}

private struct WindowLayer: ViewModifier {
    func body(content: Content) -> some View {
        content.frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity, alignment: .top)
    }
}

struct WindowNavigationFrame<Content: View>: View {
    let layout: NativeWindowLayout
    let window: NativeWindow
    let palette: AppPalette
    let keyboardHeight: CGFloat
    @ViewBuilder let content: Content
    @State private var occluded = EdgeInsets()

    private var stripTop: CGFloat { occluded.bottom > 0 ? 0 : max(NativeWindowLayout.hardwareStripTop, occluded.top) }
    private var edge: Edge.Set { layout.navigation == .rail(.trailing) ? .trailing : .leading }
    private var raisedAboveKeyboard: Bool {
        keyboardHeight > 0 && window.size.height - keyboardHeight - stripTop >= NativeWindowLayout.stripEntriesHeight
    }

    var body: some View {
        if layout.navigation == .bottomBar {
            VStack(spacing: 0) {
                Spacer(minLength: 0)
                content
            }
            .modifier(WindowLayer())
            .ignoresSafeArea(.keyboard)
        } else {
            HStack(spacing: 0) {
                if edge == .trailing { Spacer(minLength: 0) }
                content
                    .padding(.leading, window.verticalBarEdge == nil ? window.leading : 0)
                    .modifier(WindowControlClearance(strip: window.verticalBarEdge == nil ? nil : raisedAboveKeyboard ? stripTop : min(stripTop, NativeWindowLayout.hardwareStripTop)))
                    .padding(.bottom, occluded.bottom)
                    .frame(width: layout.navigationWidth)
                    .frame(maxHeight: .infinity, alignment: window.verticalBarEdge == nil || raisedAboveKeyboard ? .top : .center)
                    .background(palette.card.ignoresSafeArea())
                    .overlay(alignment: edge == .leading ? .trailing : .leading) { palette.border.frame(width: 0.5).ignoresSafeArea() }
                    .accessibilityElement(children: .contain)
                if edge == .leading { Spacer(minLength: 0) }
            }
            .modifier(WindowLayer())
            .modifier(RailOcclusionReader(edge: edge, width: layout.navigationWidth, occluded: $occluded))
            .ignoresSafeArea(.container, edges: edge)
            .ignoresSafeArea(.keyboard)
        }
    }
}

private struct WindowButtonClearance: ViewModifier {
    let atWindowCorner: Bool
    @State private var buttons: CGFloat = 0

    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content.safeAreaPadding(.top, atWindowCorner ? buttons : 0)
                .onGeometryChange(for: CGFloat.self, of: { $0.containerCornerInsets.topLeading.height }) { buttons = $0 }
        } else {
            content
        }
    }
}

private struct RailOcclusionReader: ViewModifier {
    let edge: Edge.Set
    let width: CGFloat
    @Binding var occluded: EdgeInsets

    func body(content: Content) -> some View {
        if #available(iOS 27.1, *) {
            content.onGeometryChange(for: EdgeInsets.self, of: { proxy in
                let size = proxy.size
                let regions = proxy.reservedRegions(kind: .occlusion).map(\.frame)
                    .filter { edge == .leading ? $0.minX < width : $0.maxX > size.width - width }
                return EdgeInsets(top: regions.filter { $0.midY <= size.height / 2 }.map(\.maxY).max() ?? 0, leading: 0,
                                  bottom: regions.filter { $0.midY > size.height / 2 }.map { size.height - $0.minY }.max() ?? 0, trailing: 0)
            }) { occluded = $0 }
        } else {
            content
        }
    }
}

private struct WindowControlClearance: ViewModifier {
    let strip: CGFloat?
    @State private var controls: CGFloat = 0

    func body(content: Content) -> some View {
        if let strip {
            content.padding(.top, strip)
        } else if #available(iOS 26.0, *) {
            content.padding(.top, controls)
                .onGeometryChange(for: CGFloat.self, of: { $0.containerCornerInsets.topLeading.height }) { controls = $0 }
        } else {
            content
        }
    }
}

private struct ListRowsShownKey: EnvironmentKey {
    static let defaultValue = true
}

extension EnvironmentValues {
    var listRowsShown: Bool {
        get { self[ListRowsShownKey.self] }
        set { self[ListRowsShownKey.self] = newValue }
    }
}

@MainActor
@Observable
final class ListCursor {
    static let shared = ListCursor()
    private(set) var row: ObjectIdentifier?
    @ObservationIgnored fileprivate let anchors = NSHashTable<ListRowAnchorView>.weakObjects()

    private var rows: [ListRowAnchorView] {
        anchors.allObjects.filter { $0.shown && $0.window != nil && !$0.bounds.isEmpty }
            .sorted { a, b in
                let first = a.convert(a.bounds, to: nil), second = b.convert(b.bounds, to: nil)
                return first.minX == second.minX ? first.minY < second.minY : first.minX < second.minX
            }
    }

    func move(_ step: Int, openTask: String?) {
        let rows = rows
        guard !rows.isEmpty else { return }
        let current = rows.firstIndex { ObjectIdentifier($0) == row } ?? rows.firstIndex { $0.taskID == openTask }
        let visible = rows.firstIndex { $0.visible } ?? 0
        let next = current.map { min(max($0 + step, 0), rows.count - 1) } ?? visible
        row = ObjectIdentifier(rows[next])
        rows[next].reveal()
    }

    func open() { rows.first { ObjectIdentifier($0) == row }?.open() }
    func clear() { if row != nil { row = nil } }
}

final class ListRowAnchorView: UIView {
    var taskID = ""
    var shown = true
    var open: () -> Void = {}

    private var list: UIScrollView? {
        var parent = superview
        while let current = parent {
            if let scroll = current as? UIScrollView { return scroll }
            parent = current.superview
        }
        return nil
    }
    var visible: Bool {
        guard let list else { return true }
        return convert(bounds, to: list).midY >= list.bounds.minY + list.adjustedContentInset.top
    }

    func reveal() {
        guard let list else { return }
        list.scrollRectToVisible(convert(bounds, to: list).insetBy(dx: 0, dy: -min(120, list.bounds.height / 4)), animated: !UIAccessibility.isReduceMotionEnabled)
    }
}

private struct ListRowAnchor: UIViewRepresentable {
    let id: String
    let shown: Bool
    let open: () -> Void
    let mounted: (ObjectIdentifier) -> Void

    func makeUIView(context: Context) -> ListRowAnchorView {
        let view = ListRowAnchorView()
        view.isUserInteractionEnabled = false
        ListCursor.shared.anchors.add(view)
        let identity = ObjectIdentifier(view)
        Task { @MainActor in mounted(identity) }
        return view
    }

    func updateUIView(_ view: ListRowAnchorView, context: Context) {
        view.taskID = id
        view.shown = shown
        view.open = open
    }
}

struct ListKeys: View {
    let model: CoreModel
    let enabled: Bool

    var body: some View {
        ListKeyCatcher(enabled: enabled, moveTitle: model.label("keybindings.list.nextPrev"),
                       move: { ListCursor.shared.move($0, openTask: model.openTaskID) })
            .frame(width: 0, height: 0).accessibilityHidden(true)
            .onChange(of: model.selectedSurface) { _, _ in ListCursor.shared.clear() }
    }
}

private struct ListKeyCatcher: UIViewRepresentable {
    let enabled: Bool
    let moveTitle: String
    let move: (Int) -> Void

    func makeUIView(context: Context) -> ListKeyCatcherView { ListKeyCatcherView() }

    func updateUIView(_ view: ListKeyCatcherView, context: Context) {
        view.move = move
        view.moveTitle = moveTitle
        view.enabled = enabled
    }
}

private final class ListKeyCatcherView: UIView {
    var move: (Int) -> Void = { _ in }
    var moveTitle = ""
    var enabled = false {
        didSet {
            guard enabled != oldValue else { return }
            if enabled { listen() } else if isFirstResponder { resignFirstResponder() }
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        for name in [UITextField.textDidEndEditingNotification, UITextView.textDidEndEditingNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(listen), name: name, object: nil)
        }
    }

    required init?(coder: NSCoder) { nil }

    override var canBecomeFirstResponder: Bool { enabled }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        listen()
    }

    override func resignFirstResponder() -> Bool {
        defer { listen() }
        return super.resignFirstResponder()
    }

    override var keyCommands: [UIKeyCommand]? {
        guard enabled else { return nil }
        return [UIKeyCommand.inputUpArrow, UIKeyCommand.inputDownArrow].map { input in
            let command = UIKeyCommand(title: moveTitle, action: #selector(pressed(_:)), input: input)
            command.wantsPriorityOverSystemBehavior = true
            return command
        }
    }

    @objc private func pressed(_ command: UIKeyCommand) {
        move(command.input == UIKeyCommand.inputUpArrow ? -1 : 1)
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let returns = presses.contains { press in
            guard let key = press.key, key.modifierFlags.isDisjoint(with: [.command, .control, .alternate, .shift]) else { return false }
            return key.keyCode == .keyboardReturnOrEnter || key.keyCode == .keypadEnter
        }
        if enabled, returns { ListCursor.shared.open() } else { super.pressesBegan(presses, with: event) }
    }

    @objc private func listen() {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.enabled, self.window != nil, !(UIResponder.current is UIKeyInput) else { return }
            self.becomeFirstResponder()
        }
    }
}

private extension UIResponder {
    private weak static var found: UIResponder?

    static var current: UIResponder? {
        found = nil
        UIApplication.shared.sendAction(#selector(reportCurrent), to: nil, from: nil, for: nil)
        return found
    }

    @objc private func reportCurrent() { UIResponder.found = self }
}

struct OpenTaskMark: ViewModifier {
    let model: CoreModel
    let palette: AppPalette
    let id: String
    let radius: CGFloat
    let open: () -> Void
    @Environment(\.windowLayout) private var windowLayout
    @Environment(\.listRowsShown) private var shown
    @State private var row: ObjectIdentifier?

    func body(content: Content) -> some View {
        content.background {
            if !windowLayout.opensTaskInSheet { ListRowAnchor(id: id, shown: shown, open: open) { row = $0 } }
        }
        .overlay {
            if let row, ListCursor.shared.row == row {
                RoundedRectangle(cornerRadius: radius).strokeBorder(palette.tint, style: StrokeStyle(lineWidth: 2, dash: [5, 3]))
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .overlay {
            if model.taskOpenBeside(id) {
                RoundedRectangle(cornerRadius: radius).stroke(palette.tint, lineWidth: 2)
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
        }
    }
}

struct OpenTaskFill: ViewModifier {
    let model: CoreModel
    let palette: AppPalette
    let id: String
    let radius: CGFloat

    func body(content: Content) -> some View {
        content.background(model.taskOpenBeside(id) ? palette.tint.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: radius))
    }
}

struct OpenTaskTrait: ViewModifier {
    let model: CoreModel
    let id: String

    func body(content: Content) -> some View {
        content.accessibilityAddTraits(model.taskOpenBeside(id) ? .isSelected : [])
    }
}

struct ButtonWidthLimit: ViewModifier {
    @Environment(\.windowLayout) private var windowLayout

    func body(content: Content) -> some View {
        content.frame(maxWidth: windowLayout.opensTaskInSheet ? nil : NativeWindowLayout.buttonWidth)
    }
}

struct TaskPanePlaceholder: View {
    let model: CoreModel
    let palette: AppPalette

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "checklist").font(.system(size: 40)).accessibilityHidden(true)
            Text(model.label("calendar.chooseTask")).rnFont(16)
        }
        .foregroundStyle(palette.secondary)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("task-pane-placeholder")
    }
}

struct WindowSidebar: View {
    let model: CoreModel
    let palette: AppPalette
    let hide: () -> Void
    private static let order = ["projects", "review", "calendar", "board", "waiting", "someday", "reference", "contexts"]
    private static let fallbackIcons = ["projects": "folder.fill", "review": "clipboard.fill", "calendar": "calendar", "contexts": "circle"]

    private var entries: [CoreObject] { model.moreMenu.objects("primary") + model.moreMenu.objects("utilities") }
    private func entry(_ id: String) -> CoreObject {
        entries.first { $0.text("id") == id }
            ?? ["id": id, "label": model.label("nav." + id), "icon": Self.fallbackIcons[id] ?? "circle"]
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                SidebarToggle(model: model, palette: palette, action: hide)
            }
            .padding(.horizontal, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    row("target", asset: true, label: model.label("tab.next"), id: "tab-focus", selected: model.selectedSurface == .focus) { await $0.selectSurface(.focus) }
                    row("inbox", asset: true, label: model.label("tab.inbox"), id: "tab-inbox", selected: model.selectedSurface == .inbox) { await $0.selectSurface(.inbox) }
                    row("plus", label: model.label("nav.addTask"), id: "capture-open", selected: false, leaves: false) { await $0.openCapture() }
                        .modifier(ModelDisabled { !model.captureOffered })
                    palette.border.frame(height: 0.5).padding(.vertical, 8)
                    ForEach(Self.order, id: \.self) { destination(entry($0)) }
                    let saved = model.moreMenu.object("savedSearches")
                    if !saved.objects("items").isEmpty {
                        Text(model.moreMenu.text("savedSearchesTitle")).rnFont(12, .heavy).foregroundStyle(palette.secondary)
                            .padding(.horizontal, 12).padding(.top, 16).padding(.bottom, 4).accessibilityAddTraits(.isHeader)
                        ForEach(saved.objects("items"), id: \.sidebarID) { destination($0) }
                        if saved.objects("items").count < saved.number("total") {
                            row("ellipsis", label: model.label("common.more"), id: "menu-saved-search-more", selected: false, leaves: false) { await $0.loadMoreSavedSearchMenu() }
                        }
                    }
                    palette.border.frame(height: 0.5).padding(.vertical, 8)
                    ForEach(["history", "trash", "settings"], id: \.self) { destination(entry($0)) }
                }
                .padding(.horizontal, 8).padding(.bottom, 16)
            }
            .accessibilityIdentifier("window-sidebar")
        }
    }

    private func destination(_ item: CoreObject) -> some View {
        row(item.text("icon"), label: item.text("label"), id: "menu-" + item.text("id"), selected: model.shows(item),
            badge: item.text("id") == "settings" ? model.syncBadge : [:]) { await $0.openDestination(item) }
    }

    private func row(_ icon: String, asset: Bool = false, label: String, id: String, selected: Bool, leaves: Bool = true,
                     badge: CoreObject = [:], action: @escaping CoreModel.SettledAction) -> some View {
        Button { if leaves { model.navigate(action) } else { Task { await action(model) } } } label: {
            HStack(spacing: 12) {
                Group {
                    if asset { AppIcon(name: icon, size: 20) } else { Image(systemName: icon).font(.system(size: 17)).accessibilityHidden(true) }
                }
                .frame(width: 24, height: 24)
                Text(label).rnFont(15, selected ? .bold : .medium).lineLimit(2).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if !badge.isEmpty { Circle().fill(Color(hex: badge.text("color"))).frame(width: 8, height: 8).accessibilityHidden(true) }
            }
            .foregroundStyle(selected ? palette.tint : palette.text)
            .padding(.horizontal, 12).padding(.vertical, 8).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(selected ? palette.filter : .clear, in: RoundedRectangle(cornerRadius: 10))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { !model.ready || model.retryNeeded })
        .accessibilityLabel(badge.isEmpty ? label : label + ", " + badge.text("accessibilityLabel"))
        .accessibilityIdentifier(id)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct SidebarToggle: View {
    let model: CoreModel
    let palette: AppPalette
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "sidebar.leading").font(.system(size: 18)).foregroundStyle(palette.tint)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(model.label("keybindings.toggleSidebar")).accessibilityIdentifier("sidebar-toggle")
    }
}

private extension CoreObject {
    var sidebarID: String { text("id") }
}

extension CoreModel {
    var captureOffered: Bool {
        ready && !busyShown && !retryNeeded && !guidedFlowPresented && !(selectedSurface == .inbox && inboxSelectionMode)
            && !(selectedSurface == .project && projectSelectionMode)
    }

    func openDestination(_ item: CoreObject) async {
        switch item.text("id") {
        case "projects": await openProjects()
        case "review": await openReview()
        case "calendar": await openCalendar()
        case "board": await openBoard()
        case "waiting": await openWaiting()
        case "someday": await openSomeday()
        case "reference": await openReference()
        case "contexts": await openContexts()
        case "history": await openHistory()
        case "trash": await openTrash()
        case "settings": await openSettings()
        default: if item.text("route").hasPrefix("/saved-search/") { await openSavedSearch(item) }
        }
    }

    func shows(_ item: CoreObject) -> Bool {
        switch selectedSurface {
        case .projects, .project: return item.text("id") == "projects"
        case .review: return item.text("id") == "review"
        case .calendar: return item.text("id") == "calendar"
        case .board: return item.text("id") == "board"
        case .waiting: return item.text("id") == "waiting"
        case .someday: return item.text("id") == "someday"
        case .reference: return item.text("id") == "reference"
        case .contexts: return item.text("id") == "contexts"
        case .history: return item.text("id") == "history"
        case .trash: return item.text("id") == "trash"
        case .settings: return item.text("id") == "settings"
        case .savedSearch: return item.text("route").hasPrefix("/saved-search/") && item.text("id") == shownSavedSearchID
        case .person: return item.text("id") == (personCaller == .waiting ? "waiting" : "settings")
        case .inbox, .focus, .search, .widgetList: return false
        }
    }

    var windowScreenKind: NativeScreenKind {
        if guidedFlowPresented { return .guided }
        switch selectedSurface {
        case .board, .calendar, .settings: return .wide
        default: return .list
        }
    }
}
