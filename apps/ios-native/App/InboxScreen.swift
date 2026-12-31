import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass
import MindwtrNativeCore

private struct OptionalMoveAccessibilityAction: ViewModifier {
    let enabled: Bool
    let label: String
    let action: () -> Void
    func body(content: Content) -> some View {
        if enabled { content.accessibilityAction(named: label, action) }
        else { content }
    }
}

struct NavigationReplayContentEntry: View {
    let model: CoreModel
    let ticket: CoreModel.NavigationReplayTicket
    let uncovered: () -> Bool
    var body: some View {
        Color.clear.frame(width: 1, height: 1).allowsHitTesting(false).accessibilityHidden(true)
            .onAppear { model.navigationReplayContentEntered(ticket, uncovered: uncovered) }
            .onDisappear { model.navigationReplayContentExited(ticket) }
            .id(ticket.id)
    }
}

struct InboxScreen: View {
    let model: CoreModel
    @Environment(\.colorScheme) private var systemScheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var bottomSafeInset: CGFloat = 0
    @State private var keptTabAccessibilityProbe = ""
    @State private var window = NativeWindow.phone
    @State private var keyboardHeight: CGFloat = 0
    @AppStorage("mindwtr:view:sidebarHidden:v1") private var sidebarHidden = false
    private var palette: AppPalette { AppPalette(theme: model.theme, system: systemScheme) }
    private var menuListPrefix: String {
        model.selectedSurface == .savedSearch ? "saved-search" : model.selectedSurface == .widgetList ? "widget-list" : model.selectedSurface == .person ? "person" : model.selectedSurface == .contexts ? "contexts" : model.selectedSurface == .trash ? "trash" : model.selectedSurface == .history ? "history" : model.selectedSurface == .reference ? "reference" : model.selectedSurface == .someday ? "someday" : "waiting"
    }

    private var fullScreenSurfaceShown: Bool {
        switch model.selectedSurface {
        case .search, .project, .contexts, .waiting, .someday, .settings, .savedSearch, .widgetList, .person, .trash, .history, .reference: return true
        case .focus: return model.focusOrderPresented
        default: return false
        }
    }

    @ViewBuilder private var fullScreenSurfaceContent: some View {
        if model.selectedSurface == .search {
            SearchScreen(model: model, palette: palette)
        } else if model.selectedSurface == .project && model.projectRowAreaOverList {
            ZStack {
                VStack(spacing: 0) {
                    InboxHeader(model: model, palette: palette)
                    ProjectsScreen(model: model, palette: palette)
                }
                .disabled(true)
                ProjectDetailScreen(model: model, palette: palette).opacity(0).allowsHitTesting(false).accessibilityHidden(true)
            }
            .onChange(of: model.projectRowAreaReturnReady) { ready in
                if ready { Task { await model.returnFromProjectRowArea() } }
            }
        } else if model.selectedSurface == .project {
            ProjectDetailScreen(model: model, palette: palette)
        } else if [.contexts, .person].contains(model.selectedSurface) && model.focusOrderPresented {
            focusOrderContent
        } else if model.selectedSurface == .contexts {
            menuListHeader
            ContextsScreen(model: model, palette: palette)
                .accessibilityAction(.escape) {
                    model.endContextsInput()
                    if model.quickAccessView != "contexts" { Task { await model.closeContexts() } }
                }
        } else if model.selectedSurface == .someday {
            menuListHeader
            SomedayScreen(model: model, palette: palette)
                .accessibilityAction(.escape) { Task { await model.closeSomeday() } }
        } else if model.selectedSurface == .settings {
            SettingsScreen(model: model, palette: palette)
        } else if model.selectedSurface == .savedSearch {
            menuListHeader
            SavedSearchScreen(model: model, palette: palette)
                .accessibilityAction(.escape) { Task { await model.closeSavedSearch() } }
        } else if model.selectedSurface == .widgetList {
            menuListHeader
            WidgetListScreen(model: model, palette: palette)
                .accessibilityAction(.escape) { Task { await model.closeWidgetList() } }
        } else if model.selectedSurface == .trash {
            menuListHeader
            TrashScreen(model: model, palette: palette)
                .accessibilityAction(.escape) { Task { await model.closeTrash() } }
        } else if model.selectedSurface == .history {
            menuListHeader
            HistoryScreen(model: model, palette: palette)
                .accessibilityAction(.escape) { Task { await model.closeHistory() } }
        } else if model.selectedSurface == .reference {
            menuListHeader
            ReferenceScreen(model: model, palette: palette)
                .accessibilityAction(.escape) { Task { await model.closeReference() } }
        } else if model.selectedSurface == .focus && model.focusOrderPresented {
            focusOrderContent
        }
    }

    private var keptLists: some View {
        let shown = model.selectedSurface, behind = model.surfacesWaitingForBack
        let personMounted = shown == .person || behind.contains(.person)
        let waitingMounted = shown == .waiting || personMounted && behind.contains(.waiting)
        let personShown = shown == .person && !model.focusOrderPresented
        return VStack(spacing: 0) {
            if shown == .waiting || personShown { menuListHeader }
            else if personMounted { Color.clear.frame(height: 52) }
            ZStack(alignment: .top) {
                if waitingMounted {
                    keptList(.waiting, id: "waiting-scroll", shown: shown == .waiting) {
                        WaitingScreen(model: model, palette: palette)
                            .accessibilityAction(.escape) { Task { await model.closeWaiting() } }
                    }
                }
                if personMounted {
                    keptList(.person, id: "person-page", shown: personShown) {
                        PersonScreen(model: model, palette: palette)
                            .accessibilityAction(.escape) { Task { await model.closePerson() } }
                    }
                }
            }
        }
        .allowsHitTesting(shown == .waiting || personShown)
    }

    private func keptList<Content: View>(_ surface: CoreModel.Surface, id: String, shown: Bool, @ViewBuilder content: () -> Content) -> some View {
        TaskCardListValuesProvider(model: model, surface: surface, content: content())
        .background(KeptTabListAccessibility(listID: id, covered: !shown))
        .opacity(shown ? 1 : 0).allowsHitTesting(shown)
        .accessibilityElement(children: shown ? .contain : .ignore)
        .accessibilityHidden(!shown)
        .environment(\.listRowsShown, shown)
    }

    private var primarySurfaceContent: AnyView {
        let fullScreen = fullScreenSurfaceShown
        let keptTabSelected: CoreModel.Surface = fullScreen ? .calendar : model.selectedSurface
        return AnyView(ZStack(alignment: .top) {
            VStack(spacing: 0) {
                if !fullScreen { InboxHeader(model: model, palette: palette) }
                if model.ready {
                    ZStack(alignment: .top) {
                        KeptTabSurfaces(model: model, palette: palette, selected: keptTabSelected)
                            .id(model.hostIdentity)
                        if !fullScreen {
                            if model.selectedSurface == .calendar { CalendarScreen(model: model, palette: palette) }
                            else if model.selectedSurface == .board { BoardScreen(model: model, palette: palette) }
                            else if model.selectedSurface == .projects { ProjectsScreen(model: model, palette: palette) }
                        }
                    }
                } else {
                    Spacer()
                    ModelShown { model.busyShown } content: { ProgressView().accessibilityLabel(model.label("common.loading")) }
                    Spacer()
                }
            }
            .accessibilityHidden(fullScreen)
            .allowsHitTesting(!fullScreen)
            if fullScreen {
                ZStack(alignment: .top) {
                    VStack(spacing: 0) { fullScreenSurfaceContent }
                    keptLists
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(palette.bg)
                .edgeSwipeBack(allowed: { menuListBackSwipeAllowed }) { model.endContextsInput(); await menuListGoBack() }
            }
            if KeptTabAccessibilityProbe.enabled {
                Text(keptTabAccessibilityProbe).font(.system(size: 1)).frame(width: 1, height: 1).clipped()
                    .accessibilityIdentifier("kept-tab-accessibility-probe")
                    .frame(maxWidth: .infinity, alignment: .leading).allowsHitTesting(false)
                    .task(id: "\(keptTabSelected) \(model.menuPanelPresented)") {
                        while true {
                            do { try await Task.sleep(nanoseconds: 1_000_000_000) } catch { return }
                            let next = "shown=\(keptTabSelected) reachable=" + KeptTabAccessibilityProbe.reachable().joined(separator: ",")
                            if next != keptTabAccessibilityProbe { keptTabAccessibilityProbe = next }
                        }
                    }
            }
            #if DEBUG || NATIVE_DEVICE_TEST
            if VisibleBusyProbe.enabled {
                Text("ready=\(model.ready ? 1 : 0) visible-busy-after-ready=\(model.visibleBusyAfterReadyCount)").font(.system(size: 1)).frame(width: 1, height: 1).clipped()
                    .accessibilityIdentifier("visible-busy-probe")
                    .frame(maxWidth: .infinity, alignment: .trailing).allowsHitTesting(false)
            }
            if let element = SpokenActionProbe.element {
                SpokenActionProbe(element: element).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            }
            #endif
        })
    }

    private var surfaceNotices: AnyView {
        AnyView(Group {
            if model.selectedSurface != .settings, let waiting = model.syncWaitingNotice { SyncWaitingNoticeRow(text: waiting, palette: palette) }
            if !model.referenceProjectNextActionShown { taskActionNoticeView }
            if let notice = model.taskReferenceCopyNotice, !model.taskCoversList {
                Text(notice).rnFont(14).padding(12).frame(maxWidth: .infinity, alignment: .leading)
                    .foregroundStyle(palette.text).background(palette.filter)
                    .accessibilityIdentifier("task-copy-notice")
            }
            if !model.projectDeleteNotice.isEmpty && !model.taskCoversList && !model.processInboxPresented {
                ProjectDeleteNoticeRow(model: model, palette: palette)
            }
            if !model.linkNotice.isEmpty && !model.taskCoversList {
                VStack(alignment: .leading, spacing: 2) {
                    if !model.linkNotice.text("title").isEmpty {
                        Text(model.linkNotice.text("title")).rnFont(14, .semibold)
                    }
                    Text(model.linkNotice.text("message")).rnFont(14)
                }
                .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .foregroundStyle(palette.text).background(palette.filter)
                .accessibilityElement(children: .combine).accessibilityIdentifier("link-notice")
            }
            if !model.projectDuplicateNotice.isEmpty && !model.taskCoversList {
                Text(model.projectDuplicateNotice.text("message")).rnFont(14)
                    .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                    .foregroundStyle(palette.text).background(palette.filter)
                    .accessibilityIdentifier("project-duplicate-notice")
            }
            if !model.taskFocusNotice.isEmpty && !model.reviewGuidePresented {
                TaskFocusNotice(model: model, palette: palette)
            }
            if (model.error ?? model.inboxBulkRetryError) != nil && !model.capturePresented && !model.areaPickerPresented && !model.morePresented && !model.mindSweepPresented && !model.processInboxPresented && !model.calendarItemPresented
                && !(model.somedayPanel == "newSection" && model.somedaySectionCreateError != nil)
                && !(model.somedayPanel == "newSectionTask" && model.somedaySectionTaskError != nil)
                && !(model.somedayPanel == "moveSection" && model.somedayMoveError != nil)
                && !(model.selectedSurface == .someday && model.somedayMoveUndoError != nil)
                && !(model.selectedSurface == .settings && model.somedaySectionRenameError != nil)
                && !(model.selectedSurface == .settings && model.somedaySectionDeleteError != nil)
                && !(model.selectedSurface == .settings && model.settingsAreaDeleteError != nil)
                && !(model.selectedSurface == .settings && model.settingsAreaEditActive && model.areaRenameError != nil) {
                FailureBanner(model: model, palette: palette)
            }
            if !model.reviewGuidePresented { TaskRowMutationRetryBanners(model: model, palette: palette) }
        })
    }

    private func recordBottomSafeInset(_ inset: CGFloat) {
        let pull = min(12, max(0, inset))
        if pull != bottomSafeInset { bottomSafeInset = pull }
    }

    private var layout: NativeWindowLayout {
        var current = window
        current.sidebarHidden = sidebarHidden
        return NativeWindowLayout(current)
    }

    private var keyboardShown: Bool { keyboardHeight > 0 }
    private var windowNavigationShown: Bool { !layout.opensTaskInSheet }
    private var bottomBarInset: CGFloat {
        windowNavigationShown && layout.navigation == .bottomBar && !keyboardShown ? NativeWindowLayout.bottomBarHeight : 0
    }
    private var modalPresented: Bool {
        model.capturePresented || model.areaPickerPresented || model.menuPanelPresented || model.rowTaskDatesPresented
            || model.rowTaskDestinationPresented || model.taskChecklistMovePresented || model.rowTaskBackdatePresented
            || model.referenceProjectNextActionShown || model.savedSearchWritePresented || model.focusSavedFilterPresented
            || !model.focusPanel.isEmpty || (model.selectedSurface == .board && model.boardFiltersPresented)
            || (model.selectedSurface == .calendar && (model.calendarItemPresented || model.calendarComposerPresented))
            || (model.selectedSurface == .review && model.reviewPickerPresented)
    }
    private var primaryDisabled: Bool {
        model.rowTaskDatesPresented || model.rowTaskDestinationPresented || model.taskChecklistMovePresented || model.rowTaskBackdatePresented || (model.inboxBulkTagPresented || model.inboxBulkRemovePresented || model.inboxBulkOrganizePresented) || model.referenceProjectNextActionShown || model.savedSearchWritePresented || model.focusSavedFilterPresented || model.boardFiltersPresented || model.calendarItemPresented || model.calendarComposerPresented || model.mindSweepPresented || model.processInboxPresented || !model.focusPanel.isEmpty || (model.selectedSurface == .review
                && (model.reviewGuidePresented || model.reviewPickerPresented))
    }
    private var primaryHidden: Bool {
        model.rowTaskDatesPresented || model.rowTaskDestinationPresented || model.taskChecklistMovePresented || model.rowTaskBackdatePresented || (model.inboxBulkTagPresented || model.inboxBulkRemovePresented || model.inboxBulkOrganizePresented) || model.referenceProjectNextActionShown || model.savedSearchWritePresented || model.focusSavedFilterPresented || model.boardFiltersPresented || model.calendarItemPresented || model.calendarComposerPresented || model.mindSweepPresented || model.processInboxPresented || model.capturePresented || model.areaPickerPresented || !model.focusPanel.isEmpty
                || (model.selectedSurface == .review && (model.reviewGuidePresented || model.reviewPickerPresented))
            || (model.taskPresented && model.taskHidesList)
    }

    private func recordWindow(_ measured: NativeWindow) {
        recordBottomSafeInset(measured.bottom)
        let next = NativeWindowLayout(measured).opensTaskInSheet ? .phone : measured
        if next != window { window = next }
        settleTaskPlacement()
    }

    private func shownPanes(_ layout: NativeWindowLayout) -> NativePanes {
        let kind = model.windowScreenKind
        return kind == .wide && !model.taskPresented ? NativePanes(primary: layout.content) : layout.panes(kind)
    }

    private func settleTaskPlacement() {
        let layout = layout
        if !model.taskPresented, model.taskPaneAvailable == layout.opensTaskInSheet { model.taskPaneAvailable = !layout.opensTaskInSheet }
        let hidesList = model.taskPaneAvailable && layout.panes(model.windowScreenKind).detail == nil
        if model.taskHidesList != hidesList { model.taskHidesList = hidesList }
    }

    var body: some View {
        let layout = layout, panes = shownPanes(layout)
        ZStack(alignment: .bottom) {
            palette.bg.ignoresSafeArea()
            WindowReader(phone: UIDevice.current.userInterfaceIdiom == .phone, changed: recordWindow)
            primaryPane.modifier(WindowArea(area: panes.primary, window: window, bottomBar: bottomBarInset))
            guidedFlows.modifier(WindowArea(area: layout.panes(.guided).primary, window: window, bottomBar: bottomBarInset))
            if model.taskPaneAvailable { detailPane(panes).modifier(WindowArea(area: panes.detail ?? layout.content, window: window, bottomBar: bottomBarInset)) }
            if windowNavigationShown {
                windowNavigation
                ListKeys(model: model, enabled: !modalPresented && !model.guidedFlowPresented && !(model.taskPresented && model.taskHidesList))
            }
            if modalPresented, let uncovered = layout.outsideDialogArea {
                Color.black.opacity(0.35).ignoresSafeArea().contentShape(Rectangle()).accessibilityHidden(true)
                    .modifier(WindowArea(area: uncovered, window: window))
            }
            dialogs.modifier(WindowArea(area: layout.dialogArea, window: window))
        }
        .environment(\.windowLayout, layout)
        .onChange(of: model.taskPresented) { _, presented in
            settleTaskPlacement()
            if !presented, model.taskPaneAvailable { model.navigationReplayTaskSheetDismissed() }
        }
        .onChange(of: layout) { _, _ in settleTaskPlacement() }
        .onChange(of: model.windowScreenKind) { _, _ in settleTaskPlacement() }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)
            .merge(with: NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification))) { note in
            guard !layout.opensTaskInSheet, let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            let height = frame.height > 100 ? max(0, window.size.height - frame.minY) : 0
            if height != keyboardHeight { keyboardHeight = height }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            if keyboardShown { keyboardHeight = 0 }
        }
        .foregroundStyle(palette.text)
        .tint(palette.tint)
        .preferredColorScheme(model.theme.text("scheme").isEmpty ? nil : palette.dark ? .dark : .light)
        .sheet(isPresented: Binding(get: { model.taskPresented && !model.taskPaneAvailable }, set: { if !$0 && !model.appLock.concealed { model.closeTask() } }),
               onDismiss: { model.navigationReplayTaskSheetDismissed() }) {
            TaskViewSheet(model: model, palette: palette)
                .presentationDetents([.large])
        }
        .sheet(isPresented: Binding(get: { model.inboxFiltersPresented }, set: { if !$0 && !model.appLock.concealed { model.closeInboxFilters() } })) {
            InboxFiltersModalContent(model: model, lock: model.appLock, palette: palette)
                .presentationDetents([.large])
                .interactiveDismissDisabled()
        }
        .onChange(of: model.selectedSurface) { _ in model.referenceProjectNextActionOwnerChanged() }
        .onChange(of: model.taskPresented) { _ in model.referenceProjectNextActionOwnerChanged() }
        .onChange(of: model.appLock.concealed) { _ in model.referenceProjectNextActionOwnerChanged() }
        .onChange(of: model.rowTaskDatesPresentationCurrent) { current in
            if !current && model.rowTaskDatesPresented { model.retireRowTaskDatesPresentation() }
        }
        .onChange(of: model.rowTaskDestinationPresentationCurrent) { current in
            if !current && model.rowTaskDestinationPresented { model.retireRowTaskDestinationPresentation() }
        }
        .onChange(of: model.taskChecklistMovePresentationCurrent) { current in
            if !current && model.taskChecklistMovePresented { model.retireTaskChecklistMovePresentation() }
        }
        .onChange(of: model.rowTaskBackdatePresentationCurrent) { current in
            if !current && model.rowTaskBackdatePresented { model.retireRowTaskBackdatePresentation() }
        }
        .onChange(of: model.taskStatusMenuPresented) { active in
            if !active { model.presentQueuedReferenceProjectNextAction() }
        }
        .task(id: (model.selectedSurface == .focus || model.selectedSurface == .review || model.selectedSurface == .calendar || model.selectedSurface == .board) && scenePhase == .active) {
            guard model.selectedSurface == .focus || model.selectedSurface == .review || model.selectedSurface == .calendar || model.selectedSurface == .board, scenePhase == .active else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: 60_000_000_000) } catch { return }
                guard model.selectedSurface == .focus || model.selectedSurface == .review || model.selectedSurface == .calendar || model.selectedSurface == .board, scenePhase == .active else { return }
                await model.refresh()
            }
        }
    }

    private func detailPane(_ panes: NativePanes) -> AnyView {
        AnyView(PanelStack {
            if model.taskPresented {
                TaskViewSheet(model: model, palette: palette)
                    .id(model.taskPresentationID)
                    .background(palette.bg.ignoresSafeArea())
            } else if panes.detail != nil && model.ready {
                TaskPanePlaceholder(model: model, palette: palette).background(palette.bg.ignoresSafeArea())
            }
        }
        .overlay(alignment: .leading) { if panes.detail != nil { palette.border.frame(width: 0.5).ignoresSafeArea() } }
        .accessibilityElement(children: .contain)
        .accessibilityHidden(modalPresented)
        .allowsHitTesting(model.taskPresented || panes.detail != nil))
    }

    private var windowNavigation: AnyView {
        AnyView(WindowNavigationFrame(layout: layout, window: window, palette: palette, keyboardHeight: keyboardHeight) {
            if layout.navigation == .sidebar {
                WindowSidebar(model: model, palette: palette) { sidebarHidden = true }
            } else {
                InboxTabBar(model: model, palette: palette, bottomSafeInset: bottomSafeInset, vertical: layout.navigation != .bottomBar,
                            showSidebar: layout.sidebarFits ? { sidebarHidden = false } : nil)
            }
        }
        .accessibilityHidden(modalPresented))
    }

    private var primaryPane: AnyView {
        AnyView(Group {
            VStack(spacing: 0) {
                ZStack(alignment: .bottom) {
                    VStack(spacing: 0) {
                        TaskCardListValuesProvider(model: model, content: primarySurfaceContent)
                        surfaceNotices
                    }
                    .allowsHitTesting(!model.morePresented && !model.inboxGroupPresented && !model.inboxFiltersPresented && !(model.inboxBulkTagPresented || model.inboxBulkRemovePresented || model.inboxBulkOrganizePresented))
                    .accessibilityElement(children: model.menuPanelPresented ? .ignore : .contain)
                    .accessibilityHidden(model.menuPanelPresented)
                    .environment(\.edgeSwipeBackBlocked, model.morePresented || !model.somedayPanel.isEmpty || !model.referencePanel.isEmpty || model.inboxSortPresented || model.contextsSortPresented || model.inboxGroupPresented || !model.historyPanel.isEmpty || model.capturePresented || model.areaPickerPresented || model.taskCoversList || model.taskHidesList || model.inboxFiltersPresented)
                    if layout.opensTaskInSheet { listPanels }
                }
                if layout.opensTaskInSheet && model.selectedSurface != .search && model.selectedSurface != .project && model.selectedSurface != .waiting
                    && model.selectedSurface != .someday && model.selectedSurface != .reference && model.selectedSurface != .history
                    && model.selectedSurface != .trash && model.selectedSurface != .savedSearch && model.selectedSurface != .widgetList && model.selectedSurface != .person
                    && (model.selectedSurface != .contexts || model.quickAccessView == "contexts")
                    && model.selectedSurface != .settings {
                    InboxTabBar(model: model, palette: palette, bottomSafeInset: bottomSafeInset).disabled(model.inboxSortPresented || model.contextsSortPresented || model.inboxGroupPresented || model.inboxFiltersPresented)
                        .accessibilityHidden(model.inboxSortPresented || model.contextsSortPresented || model.inboxGroupPresented || model.inboxFiltersPresented)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityAddTraits(model.morePresented || model.inboxSortPresented || model.contextsSortPresented || model.inboxGroupPresented ? .isModal : [])
            .overlay(alignment: .bottom) {
                if !model.settingsSyncPresented { SyncErrorToastOverlay(model: model, palette: palette).padding(.bottom, 64) }
            }
            .disabled(primaryDisabled)
            .accessibilityHidden(primaryHidden)
        })
    }

    private var guidedFlows: AnyView {
        AnyView(PanelStack {
            if model.selectedSurface == .review && model.reviewGuidePresented {
                ReviewGuideScreen(model: model, palette: palette)
                    .safeAreaInset(edge: .top) {
                        VStack(spacing: 0) {
                            TaskRowMutationRetryBanners(model: model, palette: palette)
                            if ["rowDelete", "rowDates"].contains(model.taskActionNotice.text("source")) { taskActionNoticeView }
                        }
                    }
                    .disabled(model.rowTaskDatesPresented || model.rowTaskDestinationPresented || model.taskChecklistMovePresented || model.rowTaskBackdatePresented || model.mindSweepPresented || model.processInboxPresented)
                    .accessibilityHidden(model.rowTaskDatesPresented || model.rowTaskDestinationPresented || model.taskChecklistMovePresented || model.rowTaskBackdatePresented || model.areaPickerPresented || model.taskPresented || model.mindSweepPresented || model.processInboxPresented)
                    .environment(\.edgeSwipeBackBlocked, model.reviewPickerPresented || model.capturePresented || model.areaPickerPresented || model.taskPresented || model.inboxFiltersPresented)
            }
            if model.mindSweepPresented {
                MindSweepSheet(model: model, palette: palette)
            }
            if model.processInboxPresented {
                ProcessInboxSheet(model: model, palette: palette)
                    .disabled(model.taskPresented).accessibilityHidden(model.taskPresented)
            }
        })
    }

    private var listPanels: AnyView {
        AnyView(PanelStack(alignment: .bottom) {
            if model.morePresented { MoreMenuSheet(model: model, palette: palette) }
            if !model.somedayPanel.isEmpty { SomedayPanel(model: model, palette: palette) }
            if !model.referencePanel.isEmpty { ReferencePanel(model: model, palette: palette) }
            if model.inboxSortPresented { TaskListSortPanel(model: model, palette: palette, caller: .inbox) }
            if model.contextsSortPresented { TaskListSortPanel(model: model, palette: palette, caller: .contexts) }
            if model.inboxGroupPresented { InboxGroupPanel(model: model, palette: palette) }
            if !model.historyPanel.isEmpty { HistoryPanel(model: model, palette: palette) }
        })
    }

    private var dialogs: AnyView {
        AnyView(PanelStack(alignment: .bottom) {
            if !layout.opensTaskInSheet { listPanels }
            if model.inboxBulkTagPresented && model.selectedSurface == .inbox && !model.appLockConcealed {
                InboxBulkTagDialog(model: model, palette: palette)
            }
            if model.inboxBulkRemovePresented && model.selectedSurface == .inbox && !model.appLockConcealed {
                InboxBulkRemoveTagDialog(model: model, palette: palette)
            }
            if model.bulkOrganizeVisible {
                AnyView(InboxBulkOrganizeDialog(model: model, palette: palette))
            }
            if model.selectedSurface == .board && model.boardFiltersPresented {
                BoardFiltersSheet(model: model, palette: palette)
            }
            if !model.focusPanel.isEmpty {
                FocusControlsPanel(model: model, palette: palette)
                    .disabled(model.focusSavedFilterPresented).accessibilityHidden(model.focusSavedFilterPresented)
            }
            if model.focusSavedFilterPresented { FocusSavedFilterDialog(model: model, palette: palette) }
            if model.savedSearchWritePresented { SavedSearchWriteDialog(model: model, palette: palette) }
            if model.selectedSurface == .review && model.reviewPicker == .start {
                ReviewStartPicker(model: model, palette: palette)
            }
            if model.selectedSurface == .review && model.reviewPicker == .scope {
                ReviewScopePicker(model: model, palette: palette)
            }
            if model.selectedSurface == .calendar && model.calendarItemPresented {
                CalendarItemSheet(model: model, palette: palette)
            }
            if model.selectedSurface == .calendar && model.calendarComposerPresented {
                CalendarComposerSheet(model: model, palette: palette)
            }
            RefreshControlSettlerHost(model: model)
            if model.capturePresented {
                Color.black.opacity(0.35).ignoresSafeArea()
                    .onTapGesture { model.requestCaptureClose() }
                CaptureSheet(model: model, palette: palette)
                    .frame(maxWidth: layout.panelWidth)
                    .frame(maxHeight: layout.compact ? nil : .infinity)
            }
            if model.areaPickerPresented {
                GeometryReader { geometry in
                    ZStack(alignment: layout.panelAlignment) {
                        Button { model.closeAreaPicker() } label: {
                            Color.black.opacity(0.35).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).ignoresSafeArea().modifier(ModelDisabled { model.busy || model.retryNeeded })
                        .accessibilityLabel(model.label("common.close")).accessibilityIdentifier("area-dismiss")
                        areaSheet(maxHeight: geometry.size.height * 0.7, bottomInset: layout.compact ? geometry.safeAreaInsets.bottom : 0)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: layout.panelAlignment)
                }
            }
            if model.rowTaskDatesPresented { AnyView(TaskRowDatesDialog(model: model, palette: palette).id(model.rowTaskDatesPresentationID)) }
            if model.rowTaskDestinationPresented { AnyView(rowTaskDestinationContent) }
            if model.taskChecklistMovePresented { AnyView(TaskChecklistMoveDialog(model: model, palette: palette)) }
            if model.rowTaskBackdatePresented { AnyView(rowTaskBackdateContent) }
            if model.referenceProjectNextActionShown {
                VStack(spacing: 0) {
                    ReferenceProjectNextActionPrompt(model: model, palette: palette)
                    taskActionNoticeView
                }
                .accessibilityElement(children: .contain)
                .accessibilityAddTraits(.isModal)
            }
        })
    }

    private var rowTaskDestinationContent: some View {
        TaskRowDestinationDialog(model: model, palette: palette,
                                 pending: model.rowTaskDestinationPending, error: { model.rowTaskDestinationError },
                                 identifierPrefix: "row-destination", retryIdentifier: "row-destination-retry",
                                 retry: { await model.retry() }, close: model.cancelRowTaskDestination,
                                 read: { query, offset in await model.rowTaskDestinationOptions(query: query, offset: offset) },
                                 choose: { destination in await model.moveRowTaskDestination(destination) })
            .id(model.rowTaskDestinationPresentationID)
    }

    @ViewBuilder private var rowTaskBackdateContent: some View {
        if !model.rowTaskBackdateOptions.isEmpty {
            TaskRowBackdateDialog(model: model, palette: palette, options: model.rowTaskBackdateOptions,
                                  initialDate: model.rowTaskBackdateInitialDate,
                                  pending: model.rowTaskBackdatePending, error: model.rowTaskBackdateError,
                                  identifierPrefix: "row-backdate", retryIdentifier: "row-backdate-retry",
                                  retry: { await model.retry() }, close: model.cancelRowTaskBackdate,
                                  save: { instant, minutes in
                await model.saveRowTaskBackdate(completedAt: instant, timeSpentText: minutes)
            })
            .id(model.rowTaskBackdatePresentationID)
        } else {
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea().onTapGesture { model.cancelRowTaskBackdate() }.accessibilityHidden(true)
                VStack(spacing: 12) {
                    if model.rowTaskBackdateReading { ProgressView() }
                    if let message = model.rowTaskBackdateError {
                        Text(message).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                            .accessibilityIdentifier("row-backdate-error")
                        Button(model.label("common.retry")) { model.readRowTaskBackdateOptions() }
                            .frame(minHeight: 44).modifier(ModelDisabled { model.rowTaskBackdateReading || model.busy || model.retryNeeded })
                            .accessibilityIdentifier("row-backdate-retry")
                    }
                    Button(model.label("common.cancel")) { model.cancelRowTaskBackdate() }
                        .frame(minHeight: 44).modifier(ModelDisabled { model.busy || model.retryNeeded })
                        .accessibilityIdentifier("row-backdate-cancel")
                }
                .padding(24).background(palette.card, in: RoundedRectangle(cornerRadius: 12))
            }
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { model.cancelRowTaskBackdate() }
        }
    }

    @ViewBuilder private var taskActionNoticeView: some View {
        if !model.taskActionNotice.isEmpty && !model.taskCoversList {
                            VStack(alignment: .leading, spacing: 8) {
                                if model.taskActionNotice.text("operation").hasSuffix("BulkDelete") {
                                    Text(model.label("common.done")).rnFont(14, .semibold)
                                        .accessibilityIdentifier("task-" + model.taskActionNotice.text("operation") + "-title")
                                }
                                Text(model.taskActionNotice.text("message")).rnFont(14)
                                    .accessibilityAction(named: model.label("common.close")) { model.closeTaskActionNotice() }
                                    .accessibilityIdentifier("task-" + model.taskActionNotice.text("operation") + "-notice")
                                if model.taskActionNotice.flag("undoEnabled") {
                                    Button {
                                        Task { await model.undoTaskAction() }
                                    } label: {
                                        Text(model.taskActionNotice.text("undoLabel"))
                                            .frame(minWidth: 44, minHeight: 44)
                                            .contentShape(Rectangle())
                                    }.modifier(ModelDisabled { model.busy || model.retryNeeded || model.referenceProjectNextActionPending || !model.projectTaskActionUndoEnabled || !model.taskChecklistMoveUndoEnabled || !model.rowTaskDeleteUndoEnabled || !model.rowTaskDatesUndoEnabled })
                                        .accessibilityIdentifier("task-" + model.taskActionNotice.text("operation") + "-undo")
                                }
                            }.padding(12).frame(maxWidth: .infinity, alignment: .leading)
                                .foregroundStyle(palette.text).background(palette.filter)
                                .accessibilityElement(children: .contain).accessibilityAction(.escape) { model.closeTaskActionNotice() }
                        }
    }

    private func areaSheet(maxHeight: CGFloat, bottomInset: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(model.label("projects.areaFilter")).rnFont(16, .bold).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("area-title")
                .padding(.bottom, model.defaultAreaScope ? 12 : 4)
            if !model.defaultAreaScope {
                Text(model.area.text("summary")).rnFont(13).foregroundStyle(palette.secondary).lineLimit(2)
                    .padding(.bottom, 12).accessibilityIdentifier("area-summary")
            }
            ViewThatFits(in: .vertical) {
                areaOptions.fixedSize(horizontal: false, vertical: true)
                ScrollView { areaOptions }
            }
            if model.error != nil {


                FailureBanner(model: model, palette: palette)
            }
        }
        .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, max(20, bottomInset + 12))
        .frame(maxHeight: maxHeight, alignment: .bottom)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: layout.panelWidth, alignment: .leading)
        .background(palette.card, in: RoundedRectangle(cornerRadius: 24))
        .overlay(RoundedRectangle(cornerRadius: 24).stroke(palette.border, lineWidth: 1))
        .background(alignment: .bottom) { if layout.compact { palette.card.frame(height: 24).ignoresSafeArea(edges: .bottom) } }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { model.closeAreaPicker() }
    }

    private var areaOptions: some View {
        VStack(spacing: 10) {
            ForEach(Array(model.area.objects("options").enumerated()), id: \.offset) { _, option in
                AreaOptionRow(model: model, palette: palette, option: option)
            }
        }
        .padding(.bottom, 8)
    }

    private var focusOrderContent: some View {
        let labels = model.focusOrderLabels
        return VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text(model.focusOrderMovesOneTask ? labels.text("title") : labels.text("title").uppercased())
                    .rnFont(13, .bold, maxScale: 1.2).tracking(model.focusOrderMovesOneTask ? 0 : 1).lineLimit(1)
                    .foregroundStyle(palette.text).accessibilityAddTraits(.isHeader).accessibilityIdentifier("focus-reorder-title")
                Spacer(minLength: 4)
                Button { model.closeFocusOrder() } label: {
                    Text(model.label("common.done")).rnFont(14, .bold)
                        .foregroundStyle(palette.onTint).padding(.horizontal, 18).frame(minHeight: 44)
                        .background(palette.tint).clipShape(RoundedRectangle(cornerRadius: 20))
                }
                .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
                .accessibilityIdentifier("focus-reorder-done")
            }
            .padding(.horizontal, 12).padding(.vertical, 12)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.border).frame(height: 1) }
            if let error = model.focusOrderError {
                VStack(alignment: .leading, spacing: 4) {
                    Text(error).rnFont(13).foregroundStyle(palette.danger)
                        .accessibilityIdentifier("focus-reorder-error")
                    Button { Task { await model.retryFocusOrder() } } label: {
                        Text(model.label("common.retry")).rnFont(14, .semibold)
                            .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).foregroundStyle(palette.tint).modifier(ModelDisabled { model.busy })
                    .accessibilityIdentifier("focus-reorder-retry")
                }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16)
            }
            List {
                ForEach(model.focusOrderView.objects("rows").map { FocusOrderItem(row: $0) }) { item in
                    let row = item.row
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.text("title")).rnFont(15, .semibold).foregroundStyle(palette.text)
                            .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                        if !row.text("secondaryLabel").isEmpty {
                            Text(row.text("secondaryLabel")).rnFont(12).foregroundStyle(palette.secondary)
                                .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
                    .listRowInsets(EdgeInsets(top: 4, leading: 14, bottom: 4, trailing: 14))
                    .listRowSeparator(.hidden)
                    .listRowBackground(RoundedRectangle(cornerRadius: 12).fill(palette.card)
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 0.5))
                        .padding(.vertical, 4))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(row.text("positionLabel"))
                    .accessibilityHint(labels.text("hint"))
                    .accessibilityIdentifier("focus-reorder-row-" + row.text("id"))
                    .accessibilityActions {
                        if row["moveUp"] is [String] || row.flag("moveUp") {
                            Button(labels.text("moveUpLabel")) { Task { await model.moveFocusTask(row, up: true) } }
                        }
                        if row["moveDown"] is [String] || row.flag("moveDown") {
                            Button(labels.text("moveDownLabel")) { Task { await model.moveFocusTask(row, up: false) } }
                        }
                    }
                    .moveDisabled(!model.focusOrderInputEnabled)
                }
                .onMove { source, destination in Task { await model.moveFocusTask(from: source, to: destination) } }
                if model.focusOrderShowHint {
                    Text(labels.text("hint")).rnFont(12).foregroundStyle(palette.secondary)
                        .listRowBackground(Color.clear).listRowSeparator(.hidden)
                }
            }
            .listStyle(.plain).scrollContentBackground(.hidden).padding(.horizontal, 12)
            .environment(\.editMode, .constant(.active))
            .accessibilityIdentifier("focus-reorder-list")
            .modifier(ModelDisabled { !model.focusOrderInputEnabled })
        }
        .accessibilityAction(.escape) { model.closeFocusOrder() }
    }

    private var menuListHeader: some View {
        VStack(spacing: 0) {
            if model.selectedSurface == .widgetList {
                HStack(spacing: 8) { menuListBack; menuListTitle }
            } else if model.selectedSurface == .person {
                HStack(spacing: 8) { menuListBack; menuListTitle; personAllTasks }
            } else if dynamicTypeSize.isAccessibilitySize {
                HStack(spacing: 8) { menuListBack; menuListTitle }
                HStack(spacing: 8) { Spacer(minLength: 0); menuListTools }
            } else {
                HStack(spacing: 8) { menuListBack; menuListTitle; menuListTools }
            }
        }
        .padding(.horizontal, 8).frame(minHeight: 52)
        .background(palette.card.ignoresSafeArea(edges: .top))
        .overlay(alignment: .bottom) { palette.border.frame(height: 0.5) }
    }

    private var menuListBackShown: Bool {
        model.selectedSurface != .contexts || model.quickAccessView != "contexts"
    }

    private var menuListBackSwipeAllowed: Bool {
        let menuList: [CoreModel.Surface] = [.contexts, .waiting, .someday, .savedSearch, .widgetList, .person, .trash, .history, .reference]
        return menuList.contains(model.selectedSurface) && menuListBackShown && !model.busy && !model.retryNeeded
    }

    private func menuListGoBack() async {
        if model.heldWhileBusy(navigates: true, { await menuListGoBack() }) { return }
        if model.selectedSurface == .contexts { await model.closeContexts() }
        else if model.selectedSurface == .savedSearch { await model.closeSavedSearch() }
        else if model.selectedSurface == .widgetList { await model.closeWidgetList() }
        else if model.selectedSurface == .person { await model.closePerson() }
        else if model.selectedSurface == .trash { await model.closeTrash() }
        else if model.selectedSurface == .history { await model.closeHistory() }
        else if model.selectedSurface == .reference { await model.closeReference() }
        else if model.selectedSurface == .someday { await model.closeSomeday() }
        else { await model.closeWaiting() }
    }

    @ViewBuilder private var menuListBack: some View {
        if menuListBackShown {
            Button {
                model.endContextsInput()
                Task { await menuListGoBack() }
            } label: {
                AppIcon(name: "chevron", size: 24).rotationEffect(.degrees(90)).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).modifier(ModelDisabled { model.busyShown || model.retryNeeded })
            .accessibilityLabel(model.label("common.back"))
            .accessibilityIdentifier(menuListPrefix + "-back")
        }
    }

    private var menuListTitleText: String {
        switch model.selectedSurface {
        case .savedSearch: return model.savedSearch.text("title").isEmpty ? model.label("search.savedSearches") : model.savedSearch.text("title")
        case .widgetList: return model.widgetList.text("title").isEmpty ? model.label("search.noResults") : model.widgetList.text("title")
        case .person: return model.personName
        case .reference where !model.reference.text("title").isEmpty: return model.reference.text("title")
        default: return model.label(["history", "trash", "contexts"].contains(menuListPrefix) ? "nav." + menuListPrefix : menuListPrefix + ".title")
        }
    }

    private var menuListTitle: some View {
        Group {
            if [.savedSearch, .widgetList, .person].contains(model.selectedSurface) { Text(menuListTitleText) }
            else { Text(menuListTitleText).keepsWordWhole(menuListTitleText) }
        }
        .rnFont(17, .bold)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(menuListPrefix + "-title")
    }

    private var personAllTasks: some View {
        Button { model.openPersonTasks() } label: {
            AppIcon(name: "search", size: 22).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { !model.personActionsShown })
        .accessibilityLabel(model.label("people.page.allTasks")).accessibilityIdentifier("person-all-tasks")
    }

    @ViewBuilder private var menuListTools: some View {
        Button {
            model.endContextsInput()
            Task { await model.openAreaPicker() }
        } label: {
            HStack(spacing: 4) {
                Text(model.area.text("label")).rnFont(12, .semibold).lineLimit(1)
                AppIcon(name: "chevron", size: 12)
            }
            .foregroundStyle(model.defaultAreaScope ? palette.secondary : palette.tint)
            .frame(minHeight: 44).frame(maxWidth: 90).contentShape(Rectangle())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { model.busyShown || model.retryNeeded })
        .accessibilityLabel(model.label("projects.areaFilter") + ": " + model.area.text("summary"))
        .accessibilityValue(model.area.text("label")).accessibilityIdentifier("area-open")
        Button { model.endContextsInput(); model.openSearch() } label: {
            AppIcon(name: "search", size: 22).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { model.busyShown || model.retryNeeded })
        .accessibilityLabel(model.label("search.title")).accessibilityIdentifier("search-open")
        if model.selectedSurface == .reference {
            Button { model.referencePanel = "menu" } label: {
                Image(systemName: "ellipsis").font(.system(size: 20)).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).modifier(ModelDisabled { !model.referenceActionsEnabled })
            .accessibilityLabel(model.label("taskEdit.moreOptions")).accessibilityIdentifier("reference-overflow-button")
        } else if model.selectedSurface == .history && !model.historyArchived {
            Button { model.setHistoryPanel("menu") } label: {
                Image(systemName: "ellipsis").font(.system(size: 20)).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).modifier(ModelDisabled { !model.historyActionsShown })
            .accessibilityLabel(model.label("taskEdit.moreOptions")).accessibilityIdentifier("done-overflow-button")
        }
    }

    private func disabledIcon(_ icon: String, label: String, size: CGFloat) -> some View {
        Button {} label: { AppIcon(name: icon, size: size).frame(width: 44, height: 44) }
            .buttonStyle(.plain).disabled(true).accessibilityLabel(label)
    }

}

private struct KeptTabSurfaces: View {
    let model: CoreModel
    let palette: AppPalette
    let selected: CoreModel.Surface
    @State private var visited: Set<CoreModel.Surface> = []
    private static let kept: [CoreModel.Surface] = [.inbox, .review, .focus]

    var body: some View {
        ZStack {
            tab(.inbox) { InboxSurface(model: model, palette: palette) }
            tab(.review) { ReviewScreen(model: model, palette: palette) }
            tab(.focus) { FocusSurface(model: model, palette: palette) }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
            visited = [selected]
        }
        .onChange(of: selected, initial: true) { previous, surface in
            if !visited.contains(surface) { visited.insert(surface) }
            if previous != surface, Self.kept.contains(surface) {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            if surface == .inbox { Task { await model.recordInboxViewBoundaryRendered() } }
        }
    }

    private func tab<Content: View>(_ surface: CoreModel.Surface, @ViewBuilder content: () -> Content) -> some View {
        Group {
            if Self.kept.contains(surface) && (surface == selected || visited.contains(surface)) {
                TaskCardListValuesProvider(model: model, surface: surface, content: content())
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(palette.bg)
        .background(KeptTabListAccessibility(listID: "\(surface)-scroll", covered: surface != selected || model.morePresented || (model.taskPresented && model.taskHidesList)))
        .opacity(surface == selected ? 1 : 0)
        .zIndex(surface == selected ? 1 : 0)
        .accessibilityElement(children: surface != selected ? .ignore : .contain)
        .accessibilityHidden(surface != selected)
        .allowsHitTesting(surface == selected)
        .environment(\.listRowsShown, surface == selected)
    }
}

private struct KeptTabListAccessibility: UIViewRepresentable {
    let listID: String
    let covered: Bool

    func makeUIView(context: Context) -> KeptTabListAccessibilityView { KeptTabListAccessibilityView(frame: .zero) }
    func updateUIView(_ view: KeptTabListAccessibilityView, context: Context) { view.update(listID: listID, covered: covered) }
}

final class KeptTabListAccessibilityView: UIView {
    private var listID = ""
    private var covered = false
    private weak var coveredList: UIScrollView?
    private var listScrollsToTop = true
    private var listInteraction = true

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        accessibilityElementsHidden = true
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func update(listID: String, covered: Bool) {
        self.listID = listID
        self.covered = covered
        DispatchQueue.main.async { [weak self] in self?.apply() }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { DispatchQueue.main.async { [weak self] in self?.apply() } }
    }

    private func apply() {
        guard let window else { return }
        if !covered {
            if let list = coveredList { uncover(list) }
            return
        }
        guard let list = Self.list(listID, in: window), list !== coveredList else { return }
        if let previous = coveredList { uncover(previous) }
        listScrollsToTop = list.scrollsToTop
        listInteraction = list.isUserInteractionEnabled
        list.scrollsToTop = false
        list.isUserInteractionEnabled = false
        list.accessibilityElementsHidden = true
        coveredList = list
    }

    private func uncover(_ list: UIScrollView) {
        list.scrollsToTop = listScrollsToTop
        list.isUserInteractionEnabled = listInteraction
        list.accessibilityElementsHidden = false
        coveredList = nil
    }

    private static func list(_ identifier: String, in window: UIWindow) -> UIScrollView? {
        var stack: [UIView] = [window]
        while let view = stack.popLast() {
            if let scroll = view as? UIScrollView, scroll.accessibilityIdentifier == identifier { return scroll }
            stack.append(contentsOf: view.subviews)
        }
        return nil
    }
}

#if DEBUG || NATIVE_DEVICE_TEST
enum VisibleBusyProbe {
    static let enabled = ProcessInfo.processInfo.arguments.contains("--native-ui-test-visible-busy-probe")
}

private struct SpokenActionProbe: View {
    static let element: String? = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let flag = arguments.firstIndex(of: "--native-ui-test-spoken-actions"), flag + 1 < arguments.count else { return nil }
        return arguments[flag + 1]
    }()

    let element: String
    @State private var names: [String] = []

    var body: some View {
        HStack(spacing: 12) {
            Text("spoken=" + names.joined(separator: ",")).accessibilityIdentifier("spoken-actions-probe")
            ForEach(names, id: \.self) { name in
                Button(name) { perform(name) }.frame(minWidth: 44, minHeight: 44).accessibilityIdentifier("spoken-action-" + name)
            }
        }
        .task {
            while true {
                let next = KeptTabAccessibilityProbe.spokenActions(of: element).map(\.name).sorted()
                if next != names { names = next }
                do { try await Task.sleep(nanoseconds: 500_000_000) } catch { return }
            }
        }
    }

    private func perform(_ name: String) {
        guard let action = KeptTabAccessibilityProbe.spokenActions(of: element).first(where: { $0.name == name }) else { return }
        if let handler = action.actionHandler { _ = handler(action) }
        else { UIApplication.shared.sendAction(action.selector, to: action.target, from: action, for: nil) }
    }
}
#endif

@MainActor enum KeptTabAccessibilityProbe {
    #if DEBUG || NATIVE_DEVICE_TEST
    static let enabled = ProcessInfo.processInfo.arguments.contains("--native-ui-test-kept-tab-accessibility")
    #else
    static let enabled = false
    #endif

    static func reachable() -> [String] {
        var found = Set<String>()
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            if let window = scene.keyWindow { visit(window, into: &found, depth: 0) }
        }
        return found.sorted()
    }

    private static func visit(_ node: NSObject, into found: inout Set<String>, depth: Int) {
        guard depth < 400, !node.accessibilityElementsHidden else { return }
        if let view = node as? UIView, view.isHidden { return }
        if let identifier = identifier(of: node) { found.insert(identifier) }
        if node.isAccessibilityElement { return }
        for child in children(of: node) { visit(child, into: &found, depth: depth + 1) }
    }

    #if DEBUG || NATIVE_DEVICE_TEST
    static func spokenActions(of identifier: String) -> [UIAccessibilityCustomAction] {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            if let window = scene.keyWindow, let actions = spokenActions(of: identifier, under: window, depth: 0) { return actions }
        }
        return []
    }

    private static func spokenActions(of identifier: String, under node: NSObject, depth: Int) -> [UIAccessibilityCustomAction]? {
        guard depth < 400, !node.accessibilityElementsHidden else { return nil }
        if let view = node as? UIView, view.isHidden { return nil }
        if self.identifier(of: node) == identifier, node.isAccessibilityElement { return node.accessibilityCustomActions ?? [] }
        for child in children(of: node) {
            if let actions = spokenActions(of: identifier, under: child, depth: depth + 1) { return actions }
        }
        return nil
    }
    #endif

    static func identifier(of node: NSObject) -> String? {
        guard node.responds(to: #selector(getter: UIAccessibilityIdentification.accessibilityIdentifier)),
              let identifier = node.value(forKey: "accessibilityIdentifier") as? String, !identifier.isEmpty else { return nil }
        return identifier
    }

    static func children(of node: NSObject) -> [NSObject] {
        if let elements = node.accessibilityElements, !elements.isEmpty { return elements.compactMap { $0 as? NSObject } }
        let count = node.accessibilityElementCount()
        if count > 0 && count != NSNotFound { return (0..<count).compactMap { node.accessibilityElement(at: $0) as? NSObject } }
        return (node as? UIView)?.subviews ?? []
    }
}

private struct InboxSurface: View {
    let model: CoreModel
    let palette: AppPalette
    @Environment(\.scenePhase) private var scenePhase
    @State private var inboxBulkDeletePresented = false

    var body: some View { inboxContent }

    private var inboxRows: [(id: [String], item: CoreObject)] {
        model.items.map { (id: model.inboxItemIdentity($0), item: $0) }
    }

    private var inboxContent: some View {
        VStack(spacing: 0) {
            InboxToolbar(model: model, palette: palette)
            inboxFilterChips
            if model.inboxSelectionMode { AnyView(inboxBulkDeleteBar) }
            primaryAction.modifier(ModelDisabled { !model.inboxActionsShown || model.inboxSelectionMode })

            List {
                Group {
                    Text(model.inbox.text("scopeLabel"))
                        .rnFont(13, .semibold).foregroundStyle(palette.secondary)
                        .padding(.horizontal, 16).padding(.bottom, 2)
                    if model.items.isEmpty { emptyState }
                    if let error = model.inboxReadError {
                        Text(error).rnFont(13).foregroundStyle(palette.danger)
                            .accessibilityIdentifier("inbox-group-error")
                        Button(model.label("common.retry")) { Task { await model.retryInboxGrouping() } }
                            .frame(minHeight: 44).modifier(ModelDisabled { model.busyShown || model.retryNeeded || model.menuPanelPresented })
                            .accessibilityIdentifier("inbox-group-retry")
                    }
                    let rows = inboxRows
                    let pagingRows = Set(rows.suffix(5).map(\.id))
                    ForEach(rows, id: \.id) { entry in
                        InboxListRow(model: model, item: entry.item, palette: palette).equatable()
                            .modifier(InboxAutomaticPage(model: model, identity: entry.id, pages: pagingRows.contains(entry.id)))
                    }
                    if model.items.count < model.inbox.number("total") {
                        Button { Task { await model.loadMore() } } label: {
                            Text(model.label("common.more")).rnFont(12, .semibold)
                                .padding(.horizontal, 12).frame(minHeight: 44)
                                .background(palette.filter, in: Capsule()).contentShape(Capsule())
                        }
                        .buttonStyle(.plain).modifier(ModelDisabled { model.busyShown || model.retryNeeded || model.menuPanelPresented })
                        .accessibilityIdentifier("inbox-more")
                    }
                }
                .listRowInsets(EdgeInsets(top: 3, leading: 12, bottom: 3, trailing: 12))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .accessibilityIdentifier("inbox-scroll")
            .refreshable { await model.pullToRefresh() }
            .overlay(alignment: .bottom) {
                ModelShown { model.busyShown && !model.capturePresented } content: {
                    ProgressView().frame(maxWidth: .infinity).padding(12).allowsHitTesting(false)
                }
            }
            .background { InboxAutomaticPageReplay(model: model) }
        }
        .background {
            if let ticket = model.navigationReplayTicket(for: "inbox"), !model.menuPanelPresented, !inboxBulkDeletePresented {
                NavigationReplayContentEntry(model: model, ticket: ticket,
                    uncovered: { !model.menuPanelPresented && !inboxBulkDeletePresented })
            }
        }
        .alert(model.archiveBulkDeleteConfirmation.text("title"), isPresented: $inboxBulkDeletePresented) {
            Button(model.archiveBulkDeleteConfirmation.text("cancelLabel"), role: .cancel) {
                model.cancelArchiveBulkDeleteConfirmation()
            }.accessibilityIdentifier("inbox-bulk-cancel")
            Button(model.archiveBulkDeleteConfirmation.text("confirmLabel"), role: .destructive) {
                Task { await model.confirmDeleteSelectedArchiveTasks() }
            }.accessibilityIdentifier("inbox-bulk-confirm")
        } message: { Text(model.archiveBulkDeleteConfirmation.text("message")) }
        .onChange(of: model.archiveBulkDeleteConfirmation.isEmpty) { if $0 { inboxBulkDeletePresented = false } }
        .onChange(of: scenePhase) { model.inboxSelectionOwnerChanged(active: $0 == .active) }
        .onDisappear { model.inboxSelectionOwnerChanged(active: false) }
    }

    private var inboxBulkDeleteBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(model.inboxBulk.object("bar").text("countLabel"))
                    .rnFont(13).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("inbox-bulk-count")
                Spacer(minLength: 0)
                Button { model.leaveInboxTaskSelection() } label: {
                    AppIcon(name: "x", size: 16).frame(width: 45, height: 45).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(palette.secondary).modifier(ModelDisabled { !model.inboxSelectionExitEnabled })
                .accessibilityLabel(model.inboxBulk.object("bar").object("exit").text("accessibilityLabel"))
                .accessibilityIdentifier("inbox-bulk-exit")
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    let statuses = model.inboxBulk.object("bar").objects("statuses")
                    ForEach(statuses.indices, id: \.self) { index in
                        let option = statuses[index]
                        Button { Task { await model.moveSelectedInboxTasks(status: option.text("status")) } } label: {
                            inboxBulkActionLabel(option.text("label"))
                        }
                        .buttonStyle(.plain).foregroundStyle(palette.tint)
                        .modifier(ModelDisabled { !model.inboxBulkStatusEnabled(option.text("status")) })
                        .accessibilityLabel(option.text("accessibilityLabel"))
                        .accessibilityIdentifier("inbox-bulk-status-" + option.text("status"))
                    }
                    Button { model.openInboxBulkOrganize() } label: {
                        inboxBulkActionLabel(model.inboxBulk.object("bar").object("organize").text("label"))
                    }
                    .buttonStyle(.plain).foregroundStyle(palette.tint).modifier(ModelDisabled { !model.inboxBulkOrganizeEnabled })
                    .accessibilityLabel(model.inboxBulk.object("bar").object("organize").text("label"))
                    .accessibilityIdentifier("inbox-bulk-organize-open")
                    Button { model.openInboxBulkTag() } label: {
                        inboxBulkActionLabel(model.inboxBulk.object("bar").object("addTag").text("label"))
                    }
                    .buttonStyle(.plain).foregroundStyle(palette.tint).modifier(ModelDisabled { !model.inboxBulkTagEnabled })
                    .accessibilityLabel(model.inboxBulk.object("bar").object("addTag").text("label"))
                    .accessibilityIdentifier("inbox-bulk-tag-open")
                    Button { model.openInboxBulkRemove() } label: {
                        inboxBulkActionLabel(model.inboxBulk.object("bar").object("removeTag").text("label"))
                    }
                    .buttonStyle(.plain).foregroundStyle(palette.tint).modifier(ModelDisabled { !model.inboxBulkRemoveEnabled })
                    .accessibilityLabel(model.inboxBulk.object("bar").object("removeTag").text("label"))
                    .accessibilityIdentifier("inbox-bulk-remove-tag-open")
                    Button { Task { await model.toggleInboxTaskRange() } } label: {
                        inboxBulkActionLabel(model.inboxBulk.object("bar").object("range").text("label"))
                    }
                    .buttonStyle(.plain).modifier(ModelDisabled { !model.inboxBulkDeleteEnabled })
                    .accessibilityAddTraits(model.inboxBulk.object("bar").object("range").flag("active") ? .isSelected : [])
                    .accessibilityIdentifier("inbox-bulk-range")
                    Button {
                        model.requestDeleteSelectedInboxTasks()
                        inboxBulkDeletePresented = !model.archiveBulkDeleteConfirmation.isEmpty
                    } label: { inboxBulkActionLabel(model.inboxBulk.object("bar").object("delete").text("label")) }
                    .buttonStyle(.plain).foregroundStyle(palette.danger).modifier(ModelDisabled { !model.inboxBulkDeleteEnabled })
                    .accessibilityIdentifier("inbox-bulk-delete")
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("inbox-bulk-actions-scroll")
        }
        .padding(12).background(palette.card, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border).allowsHitTesting(false))
        .padding(.horizontal, 16).padding(.vertical, 8)
    }

    private func inboxBulkActionLabel(_ text: String) -> some View {
        Text(text).rnFont(13, .semibold).fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 12).frame(minWidth: 45, minHeight: 45)
            .background(palette.card, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border).allowsHitTesting(false))
            .contentShape(Rectangle())
    }

    @ViewBuilder private var inboxFilterChips: some View {
        let chips = model.inbox.objects("chips")
        if !chips.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                ForEach(chips.indices, id: \.self) { index in
                    let chip = chips[index]
                    let tone = chip.flag("excluded") ? palette.danger : palette.tint
                    Button { Task { await model.applyInboxChipAction(chip.object("action")) } } label: {
                        HStack(spacing: 4) {
                            Text(chip.text("label")).rnFont(12, .semibold).strikethrough(chip.flag("excluded"))
                            AppIcon(name: "x", size: 12)
                        }
                        .foregroundStyle(tone).padding(.horizontal, 12).frame(minHeight: 44)
                        .background(palette.filter, in: Capsule()).overlay(Capsule().stroke(tone, lineWidth: 1))
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain).modifier(ModelDisabled { !model.inboxActionsShown })
                    .accessibilityLabel(chip.text("accessibilityLabel")).accessibilityAddTraits(.isSelected)
                    .accessibilityValue(chip.flag("excluded") ? model.label("filters.excluded") : "")
                    .accessibilityIdentifier("inbox-chip-" + chip.text("id"))
                }
                Button { Task { await model.editInboxFilter(model.inbox.object("filters").object("clearEdit")) } } label: {
                    Text(model.inbox.text("clearLabel")).rnFont(12, .semibold).padding(.horizontal, 12)
                        .frame(minHeight: 44).contentShape(Capsule())
                }
                .buttonStyle(.plain).foregroundStyle(palette.tint).modifier(ModelDisabled { !model.inboxActionsShown })
                .accessibilityIdentifier("inbox-chips-clear")
                }
                .padding(.horizontal, 16)
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("inbox-chips-scroll")
        }
    }

    private var primaryAction: some View {
        let process = model.inbox.object("process")
        let mindSweep = model.inbox.object("mindSweep")
        let isMindSweep = process.isEmpty && mindSweep.text("placement") == "primary" && !mindSweep.text("label").isEmpty
        let label = process.isEmpty ? mindSweep.text("label") : process.text("label")
        return Button {
            Task {
                if isMindSweep { await model.openMindSweep() }
                else { await model.openProcessInbox() }
            }
        } label: {
            InboxActionLabel(label: label, icon: process.isEmpty ? "brain" : "checks", color: palette.tint, palette: palette)
                .rnFont(15, .semibold).frame(maxWidth: .infinity, minHeight: 44)
                .padding(.horizontal, 16)
                .background(palette.material ? palette.captureBackground : palette.tint.opacity(0.16), in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.material ? .clear : palette.tint, lineWidth: 0.7))
        }
        .buttonStyle(.plain).modifier(ModelDisabled { label.isEmpty || !model.ready || model.busyShown || model.retryNeeded })
        .accessibilityIdentifier(isMindSweep ? "inbox-mind-sweep-primary" : "inbox-process-primary")
        .modifier(ButtonWidthLimit())
        .padding(.horizontal, 16).padding(.top, 6)
    }

    private var emptyState: some View {
        VStack(spacing: 8) {
            Text(model.inbox.object("empty").text("message")).rnFont(15, .semibold)
            Text(model.inbox.object("empty").text("hint")).rnFont(13).foregroundStyle(palette.secondary.opacity(0.8))
            Button {
                Task {
                    let edit = model.inbox.object("empty").object("action").object("filterEdit")
                    if !edit.isEmpty { await model.editInboxFilter(edit) }
                    else { await model.openCapture() }
                }
            } label: {
                Text(model.inbox.object("empty").text("actionLabel"))
                    .rnFont(13, .bold).padding(.horizontal, 16).padding(.vertical, 9)
                    .frame(minHeight: 44).contentShape(Capsule())
                    .overlay(Capsule().stroke(palette.text, lineWidth: 1))
            }
            .buttonStyle(.plain).padding(.top, 8)
            .modifier(ModelDisabled { !model.inboxActionsShown })
            .accessibilityIdentifier(model.inbox.object("empty").object("action").object("filterEdit").isEmpty
                ? "inbox-empty-capture" : "inbox-empty-clear")
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity).padding(.horizontal, 20).padding(.vertical, 36)
        .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1))
    }

}

private struct FocusSurface: View {
    let model: CoreModel
    let palette: AppPalette
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var focusSavedActions: (id: String, label: String, canEarlier: Bool, canLater: Bool)? = nil
    @State private var focusReviewMenuTaskID: String? = nil

    var body: some View { focusContent.modifier(FocusReviewMenuAlert(model: model, taskID: $focusReviewMenuTaskID)) }

    private var focusSections: [CoreObject] { model.focus.objects("sections").filter { $0.number("total") > 0 } }
    private var reviewProjects: [CoreObject] { model.focus.objects("reviewProjects") }
    private var otherFocusKeys: Set<String> {
        Set(focusSections.map { $0.text("key") }.filter { ["schedule", "next", "upcoming", "reviewDue"].contains($0) })
            .union(reviewProjects.isEmpty ? [] : ["reviewProjects"])
    }
    private var otherFocusSectionsOpen: Bool { !model.focusOnlyFold }
    private var focusContent: some View {
        let sections = focusSections, projects = reviewProjects
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if let error = model.focusError {
                    Text(error).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                        .accessibilityIdentifier("focus-error")
                    Button(model.label("common.retry")) { model.retryFocus() }
                        .rnFont(14, .semibold).frame(minHeight: 44).modifier(ModelDisabled { model.busyShown || model.retryNeeded })
                        .accessibilityIdentifier("focus-retry")
                }
                PomodoroTimerPanel(model: model, palette: palette)
                if !model.focus.isEmpty {
                    focusToolbar
                    focusFilterRows
                    let empty = model.focus.object("controls").object("empty")
                    if model.focusCurrentShown && !empty.isEmpty {
                        VStack(spacing: 4) {
                            Text(empty.text("title")).rnFont(16, .bold)
                                .accessibilityIdentifier("focus-empty-title")
                            Text(empty.text("subtitle")).rnFont(12, .semibold).foregroundStyle(palette.secondary)
                        }
                        .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, 40)
                    }
                    ForEach(Array(zip(sections.indices, sections.map { $0.text("key") })), id: \.1) { sectionEntry in
                        let index = sectionEntry.0
                        let section = sections[index]
                        let key = sectionEntry.1
                        focusSectionHeader(key: key, title: section.text("title"), count: section.number("total"), first: index == 0, countLabel: section.text("countLabel"))
                        if !section.text("hiddenByAreaLabel").isEmpty {
                            Text(section.text("hiddenByAreaLabel")).rnFont(12).foregroundStyle(palette.secondary)
                                .padding(.bottom, 10)
                        }
                        if model.focusSectionShown(section) {
                            let rows = section.objects("rows")
                            ForEach(Array(zip(rows.indices, rows.map { $0.text("id") })), id: \.1) { entry in
                                let rowIndex = entry.0
                                let row = rows[rowIndex]
                                VStack(alignment: .leading, spacing: 0) {
                                    let groups = section.objects("groups").filter { $0.number("start") == rowIndex }
                                    ForEach(groups.indices, id: \.self) { groupIndex in
                                        focusGroupHeader(groups[groupIndex], section: key).id(key + ":" + groups[groupIndex].text("id"))
                                    }
                                    let rowGroup = section.objects("groups").first { group in
                                        rowIndex >= group.number("start") &&
                                            rowIndex - group.number("start") < group.number("count")
                                    }
                                    let laterToday = key == "schedule" && row.flag("laterToday")
                                    if laterToday && (rowIndex == 0 || !rows[rowIndex - 1].flag("laterToday")) {
                                        focusLaterTodayHeader
                                    }
                                    let groupID = laterToday ? "focus:schedule:later-today" : rowGroup?.text("id")
                                    let collapsed = groupID.map { (model.collapsedFocusGroups[key] ?? []).contains($0) } ?? false
                                    if !collapsed {
                                        FocusTaskRow(model: model, row: row, palette: palette, showDetails: model.focusShowDetails, focusHighlight: NativeFocusRowEmphasis.highlights(row: row, sectionKey: key),
                                                     reviewMenuLabel: key == "reviewDue" ? model.focusReviewMenus[row.text("id")]?.objects("options").first?.text("label") ?? "" : "",
                                                     openReviewMenu: { focusReviewMenuTaskID = row.text("id") }).equatable()
                                            .padding(.leading, section.objects("groups").isEmpty ? 0 : 25)
                                            .overlay(alignment: .leading) {
                                                if !section.objects("groups").isEmpty { palette.border.frame(width: 2).padding(.leading, 13) }
                                            }
                                            .accessibilityIdentifier("focus-group-item-" + (groupID ?? "none") + "-" + row.text("id"))
                                            .padding(.bottom, 8).modifier(ModelDisabled { !model.focusActionsShown })
                                    }
                                }
                                .id(key + ":" + row.text("id"))
                            }
                            if rows.count < section.number("rowTotal") {
                                Button { Task { await model.loadMoreFocus(key) } } label: {
                                    Text(model.label("common.more")).rnFont(13, .semibold)
                                        .padding(.horizontal, 16).frame(minHeight: 44)
                                        .background(palette.filter, in: Capsule())
                                }
                                .buttonStyle(.plain).modifier(ModelDisabled { !model.focusActionsShown })
                                .accessibilityLabel(model.label("common.more") + " " + section.text("title"))
                                .accessibilityIdentifier("focus-more-" + key)
                                .frame(maxWidth: .infinity).padding(.vertical, 8)
                            }
                        }
                    }
                    if !projects.isEmpty {
                        focusSectionHeader(key: "reviewProjects", title: model.label("agenda.reviewDueProjects"),
                                           count: projects.count, first: sections.isEmpty)
                        if !model.collapsedFocusSections.contains("reviewProjects") {
                            ForEach(projects.indices, id: \.self) { index in
                                focusReviewProject(projects[index])
                            }
                        }
                    }
                }
                ModelShown { (model.busyShown || model.focusLoadingShown) && !model.capturePresented } content: {
                    ProgressView().frame(maxWidth: .infinity).padding(12)
                }
            }
            .padding(.horizontal, 12).padding(.bottom, 12)
        }
        .accessibilityIdentifier("focus-scroll")
        .refreshable { await model.pullToRefresh() }
    }

    private var focusFilterRows: some View {
        let controls = model.focus.object("controls")
        return VStack(alignment: .leading, spacing: 0) {
            let saved = controls.object("savedFilters")
            if !saved.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        let all = saved.object("all")
                        focusFilterChip(all.text("label"), selected: all.flag("selected"), id: "focus-saved-all") {
                            model.editFocusControl(all.object("edit"))
                        }
                        let entries = saved.object("chips").objects("items")
                        let total = saved.object("chips").number("total")
                        ForEach(entries.indices, id: \.self) { index in
                            let item = entries[index]
                            focusSavedFilterChip(item, canEarlier: index > 0, canLater: index < total - 1)
                        }
                        if entries.count < total {
                            focusFilterChip(model.label("common.more"), selected: false, id: "focus-saved-more") {
                                model.loadMoreFocusControls(saved: true)
                            }
                        }
                    }.padding(.vertical, 8)
                }.fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("focus-saved-strip")
                .confirmationDialog(focusSavedActions?.label ?? "", isPresented: Binding(
                    get: { focusSavedActions != nil },
                    set: { if !$0 { focusSavedActions = nil } }
                ), titleVisibility: .visible) {
                    if let target = focusSavedActions {
                        if target.canEarlier {
                            Button(model.label("savedFilters.moveEarlier")) {
                                focusSavedActions = nil
                                Task { await model.moveFocusSavedFilter(target.id, direction: "earlier") }
                            }
                        }
                        if target.canLater {
                            Button(model.label("savedFilters.moveLater")) {
                                focusSavedActions = nil
                                Task { await model.moveFocusSavedFilter(target.id, direction: "later") }
                            }
                        }
                        Button(saved.object("deleteConfirm").text("confirmLabel"), role: .destructive) {
                            focusSavedActions = nil
                            Task { await model.openFocusSavedFilter(["type": "delete", "id": target.id], message: target.label) }
                        }
                        Button(model.label("common.cancel"), role: .cancel) { focusSavedActions = nil }
                    }
                }
            }
            let active = controls.object("activeChips")
            if !active.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        let chips = active.objects("chips")
                        ForEach(chips.indices, id: \.self) { index in
                            let chip = chips[index]
                            focusFilterChip(chip.text("label"), selected: true, excluded: chip.flag("excluded"), removable: true,
                                            id: "focus-active-chip-" + chip.text("id")) { model.editFocusControl(chip.object("edit")) }
                        }
                        let clear = active.object("clear")
                        focusFilterChip(clear.text("label"), selected: false, id: "focus-active-clear") { model.editFocusControl(clear.object("edit")) }
                    }.padding(.vertical, 8)
                }.fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func focusSavedFilterChip(_ item: CoreObject, canEarlier: Bool, canLater: Bool) -> some View {
        let selected = item.flag("selected")
        let id = item.text("id")
        let title = item.text("label")
        let remove = { Task { await model.openFocusSavedFilter(["type": "delete", "id": id], message: title) } }
        let moveEarlier = { Task { await model.moveFocusSavedFilter(id, direction: "earlier") } }
        let moveLater = { Task { await model.moveFocusSavedFilter(id, direction: "later") } }
        return HStack(spacing: 0) {
            LongPressButton(identity: id, action: { model.selectFocusSavedFilter(id) },
                            longPress: {
                                if canEarlier || canLater {
                                    focusSavedActions = (id: id, label: title, canEarlier: canEarlier, canLater: canLater)
                                } else { _ = remove() }
                            }) {
                Text(title).rnFont(12, .semibold).fixedSize()
                    .padding(.leading, 12).padding(.trailing, 8).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityIdentifier("focus-saved-" + id)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityAction(named: item.text("deleteLabel")) { _ = remove() }
            .modifier(OptionalMoveAccessibilityAction(enabled: canEarlier, label: model.label("savedFilters.moveEarlier"), action: { _ = moveEarlier() }))
            .modifier(OptionalMoveAccessibilityAction(enabled: canLater, label: model.label("savedFilters.moveLater"), action: { _ = moveLater() }))
            Button { _ = remove() } label: {
                AppIcon(name: "x", size: 12).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel(item.text("deleteLabel"))
            .accessibilityIdentifier("focus-saved-delete-" + id)
        }
        .foregroundStyle(selected ? palette.onTint : palette.text)
        .background(selected ? palette.tint : palette.filter, in: Capsule())
        .overlay(Capsule().stroke(selected ? palette.tint : palette.border, lineWidth: 1))
        .modifier(ModelDisabled { !model.focusControlsShown })
    }

    private func focusFilterChip(_ title: String, selected: Bool, excluded: Bool = false, removable: Bool = false,
                                 id: String, action: @escaping () -> Void) -> some View {
        let tone = excluded ? palette.danger : palette.tint
        return Button(action: action) {
            HStack(spacing: 6) {
                Text(title).rnFont(12, .semibold).strikethrough(excluded).fixedSize()
                if removable { AppIcon(name: "x", size: 12) }
            }
            .foregroundStyle(selected ? palette.onTint : palette.text).padding(.horizontal, 12).padding(.vertical, 6)
            .frame(minHeight: 44).background(selected ? tone : palette.filter, in: Capsule())
            .overlay(Capsule().stroke(selected ? tone : palette.border, lineWidth: 1)).contentShape(Capsule())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { !model.focusControlsShown }).accessibilityIdentifier(id)
        .accessibilityLabel(removable ? model.label("filters.remove") + ": " + title : title)
        .accessibilityAddTraits(selected ? .isSelected : []).accessibilityValue(excluded ? model.label("filters.excluded") : "")
    }

    private var focusLaterTodayHeader: some View {
        let id = "focus:schedule:later-today"
        let collapsed = (model.collapsedFocusGroups["schedule"] ?? []).contains(id)
        return Button { model.toggleFocusGroup(section: "schedule", id: id) } label: {
            HStack(spacing: 8) {
                AppIcon(name: "chevron", size: 15).rotationEffect(.degrees(collapsed ? -90 : 0))
                    .accessibilityHidden(true)
                Text(model.label("agenda.laterToday")).rnFont(13, .bold)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .foregroundStyle(palette.secondary).frame(minHeight: 44).contentShape(Rectangle())
            .padding(.top, 10).padding(.bottom, 6)
        }
        .buttonStyle(.plain).modifier(ModelDisabled { !model.focusControlsShown })
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
        .accessibilityValue(model.label(collapsed ? "markdown.expand" : "markdown.collapse"))
        .accessibilityIdentifier("focus-group-header-" + id)
    }

    private func focusGroupHeader(_ group: CoreObject, section: String) -> some View {
        let collapsed = (model.collapsedFocusGroups[section] ?? []).contains(group.text("id"))
        let description = group.text("description")
        return Button { model.toggleFocusGroup(section: section, id: group.text("id")) } label: {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 8) {
                    AppIcon(name: "chevron", size: 15).rotationEffect(.degrees(collapsed ? -90 : 0))
                        .foregroundStyle(palette.secondary).accessibilityHidden(true)
                    Circle().fill(group.flag("muted") ? palette.secondary : palette.einkSafe(group.text("dotColor").isEmpty ? palette.tint : Color(hex: group.text("dotColor"))))
                        .frame(width: 8, height: 8).accessibilityHidden(true)
                    Text(group.text("title").uppercased()).rnFont(13, .bold).tracking(0.6).foregroundStyle(group.flag("muted") ? palette.secondary : palette.text)
                        .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                    Text(String(group.number("count"))).rnFont(12, .semibold).foregroundStyle(palette.secondary)
                }
                .frame(minHeight: 44)
                if !description.isEmpty && !collapsed {
                    Text(description).rnFont(12, .regular).foregroundStyle(palette.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                        .padding(.leading, 39)
                }
            }
            .contentShape(Rectangle())
            .padding(.horizontal, 4).padding(.top, 10).padding(.bottom, 8)
        }
        .buttonStyle(.plain).modifier(ModelDisabled { !model.focusControlsShown })
        .accessibilityValue(model.label(collapsed ? "markdown.expand" : "markdown.collapse"))
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("focus-group-header-" + group.text("id"))
    }

    private var focusToolbar: some View {
        let controls = model.focus.object("controls").object("header")
        return HStack(spacing: 12) {
            Text(model.focus.text("dateLabel").uppercased()).rnFont(12, .semibold).tracking(0.6)
                .foregroundStyle(palette.secondary).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("focus-date")
            HStack(spacing: 8) {
                Button { model.openFocusPanel("view") } label: {
                    Settings2Glyph()
                        .foregroundStyle(controls.object("viewOptions").flag("active") || model.focusShowDetails ? palette.tint : palette.secondary)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                        .accessibilityHidden(true)
                }
                .buttonStyle(.plain).modifier(ModelDisabled { !model.focusControlsShown }).accessibilityLabel(controls.object("viewOptions").text("label"))
                .accessibilityValue(model.label(model.focusPanel == "view" ? "markdown.collapse" : "markdown.expand"))
                .accessibilityIdentifier("focus-view-options")
                Button { model.openFocusPanel("filters") } label: {
                    AppIcon(name: "sliders", size: 20)
                        .foregroundStyle(controls.object("filters").flag("active") ? palette.tint : palette.secondary)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                        .overlay(alignment: .topTrailing) {
                            if !controls.object("filters").text("badge").isEmpty {
                                Text(controls.object("filters").text("badge")).rnFont(9, .bold).foregroundStyle(palette.onTint)
                                    .padding(.horizontal, 4).frame(minWidth: 14, minHeight: 14).background(palette.tint, in: Capsule())
                            }
                        }
                }
                .buttonStyle(.plain).modifier(ModelDisabled { !model.focusControlsShown })
                .accessibilityLabel(controls.object("filters").text("label"))
                .accessibilityValue(controls.object("filters").text("badge")).accessibilityIdentifier("focus-filters-open")
                Button { model.toggleOtherFocusSections() } label: {

                    Path { path in
                        path.move(to: CGPoint(x: 17, y: 11)); path.addLine(to: CGPoint(x: 12, y: 6)); path.addLine(to: CGPoint(x: 7, y: 11))
                        path.move(to: CGPoint(x: 17, y: 18)); path.addLine(to: CGPoint(x: 12, y: 13)); path.addLine(to: CGPoint(x: 7, y: 18))
                    }
                        .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                        .frame(width: 24, height: 24).scaleEffect(20.0 / 24).frame(width: 20, height: 20)
                        .rotationEffect(.degrees(otherFocusSectionsOpen ? 0 : 180))
                        .foregroundStyle(otherFocusSectionsOpen ? palette.secondary : palette.tint)
                        .frame(width: 44, height: 44).contentShape(Rectangle()).opacity(otherFocusKeys.isEmpty ? 0.4 : 1)
                        .accessibilityHidden(true)
                }
                .buttonStyle(.plain).modifier(ModelDisabled { otherFocusKeys.isEmpty || !model.focusControlsShown })
                .accessibilityLabel(model.label(otherFocusSectionsOpen ? "agenda.collapseOtherSections" : "agenda.expandOtherSections"))
                .accessibilityIdentifier("focus-toggle-sections")
            }
        }
        .padding(.top, 6)
    }

    private func focusSectionHeader(key: String, title: String, count: Int, first: Bool, countLabel: String = "") -> some View {
        let open = model.focusSectionShown(model.focus.objects("sections").first { $0.text("key") == key } ?? ["key": key])
        let countText = countLabel.isEmpty ? String(count) : countLabel
        return HStack(spacing: 8) {
            Button { model.toggleFocusSection(key) } label: {
                HStack(spacing: 10) {
                    Text(open ? "▾" : "▸").rnFont(12).frame(width: 14)
                    Text(title.uppercased()).rnFont(12, .bold, maxScale: 1.2).tracking(1).lineLimit(2)
                    Text("(\(countText))").rnFont(12, .semibold, maxScale: 1.2)
                    Spacer(minLength: 0)
                }
                .foregroundStyle(palette.secondary).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).modifier(ModelDisabled { !model.focusControlsShown })
            .accessibilityLabel(title + " · " + countText)
            .accessibilityValue(model.label(open ? "markdown.collapse" : "markdown.expand"))
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("focus-section-" + key)
            let taskOrder = model.focus.object("controls").object("taskOrder")
            let reorder = taskOrder.isEmpty ? model.focus.object("controls").object("reorder") : taskOrder
            if (taskOrder.isEmpty ? key == "focus" : first) && !reorder.isEmpty {
                ReorderToggle(palette: palette, labels: reorder, identifier: "focus-reorder-toggle") { Task { await model.openFocusOrder() } }
                    .modifier(ModelDisabled { !model.focusActionsShown })
            }
        }
        .padding(.top, first ? 8 : 18).padding(.bottom, 10)
    }

    private func focusReviewProject(_ project: CoreObject) -> some View {
        Button { Task { await model.openProject(project) } } label: {
            HStack(spacing: 12) {
                HStack(spacing: 10) {
                    AppIcon(name: "folder", size: 18).frame(width: 36, height: 36)
                        .background(palette.filter, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(
                            project.text("color").isEmpty ? palette.border : palette.einkSafe(Color(hex: project.text("color"))), lineWidth: 1))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(project.text("title")).rnFont(16, .bold).lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                        Text(project.text("statusLabel")).rnFont(12, .semibold).foregroundStyle(palette.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !project.text("reviewDateLabel").isEmpty {
                    Text(project.text("reviewDateLabel")).rnFont(12, .bold).foregroundStyle(palette.secondary)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 12).frame(minHeight: 72)
            .background(palette.card, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(palette.border, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { !model.focusActionsShown })
        .padding(.bottom, 8)
        .accessibilityIdentifier("focus-project-" + project.text("id"))
    }

}

private struct AreaOptionRow: View {
    let model: CoreModel
    let palette: AppPalette
    let option: CoreObject
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let included = option.text("state") == "included"
        let excluded = option.text("state") == "excluded"
        let tone = excluded ? palette.danger : included ? palette.tint : palette.text
        PickerRowButton { Task { await model.selectArea(option.object("next")) } } label: {
            HStack(spacing: 12) {
                if !option.text("color").isEmpty {
                    Circle().fill(palette.einkSafe(Color(hex: option.text("color")))).frame(width: 8, height: 8)
                        .accessibilityHidden(true)
                }
                Text(option.text("label")).rnFont(15, .semibold).lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1).strikethrough(excluded)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if excluded { AppIcon(name: "x", size: 16) }
                else if included {

                    Path { path in
                        path.move(to: CGPoint(x: 20, y: 6))
                        path.addLine(to: CGPoint(x: 9, y: 17))
                        path.addLine(to: CGPoint(x: 4, y: 12))
                    }
                    .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                    .frame(width: 24, height: 24).scaleEffect(16.0 / 24).frame(width: 16, height: 16)
                    .accessibilityHidden(true)
                }
            }
            .foregroundStyle(tone).padding(.horizontal, 14).frame(minHeight: 48)
            .background(included || excluded ? tone.opacity(0.094) : palette.card, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(included || excluded ? tone : palette.border, lineWidth: 1))
        }
        .modifier(ModelDisabled { model.busy || model.retryNeeded })
        .accessibilityLabel(excluded ? option.text("label") + " (" + model.label("filters.excluded") + ")" : option.text("label"))
        .accessibilityAddTraits(included ? .isSelected : [])
        .accessibilityValue(excluded ? model.label("filters.excluded") : "")
        .accessibilityIdentifier("area-option-" + option.text("id"))
    }
}

private struct TaskRowMutationRetryBanners: View {
    let model: CoreModel
    let palette: AppPalette

    var body: some View {
        VStack(spacing: 0) { rowTaskBackdateRetryBanner; taskChecklistMoveRetryBanner; rowTaskDestinationRetryBanner; rowTaskDatesRetryBanner; rowSwipeMutationRetryBanner }
    }

    @ViewBuilder private var rowTaskBackdateRetryBanner: some View {
        if let message = model.rowTaskBackdateRetryError {
            HStack {
                Text(message).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                Spacer()
                Button(model.label("common.retry")) { Task { await model.retry() } }
                    .frame(minWidth: 44, minHeight: 44).modifier(ModelDisabled { model.busy })
                    .accessibilityIdentifier("row-backdate-retry")
            }
            .padding(12).accessibilityIdentifier("row-backdate-retry-error")
        }
    }

    @ViewBuilder private var taskChecklistMoveRetryBanner: some View {
        if let message = model.taskChecklistMoveRetryError {
            HStack {
                Text(message).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                Spacer()
                Button(model.label("common.retry")) { Task { await model.retryTaskChecklistMoveUI() } }
                    .frame(minWidth: 44, minHeight: 44).modifier(ModelDisabled { model.busy })
                    .accessibilityIdentifier("checklist-move-retry")
            }
            .padding(12).accessibilityIdentifier("checklist-move-retry-error")
        }
    }
    @ViewBuilder private var rowTaskDestinationRetryBanner: some View {
        if let message = model.rowTaskDestinationRetryError {
            HStack {
                Text(message).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                Spacer()
                Button(model.label("common.retry")) { Task { await model.retryRowTaskDestinationUI() } }
                    .frame(minWidth: 44, minHeight: 44).modifier(ModelDisabled { model.busy })
                    .accessibilityIdentifier("row-destination-retry")
            }
            .padding(12).accessibilityIdentifier("row-destination-retry-error")
        }
    }
    @ViewBuilder private var rowTaskDatesRetryBanner: some View {
        if let message = model.rowTaskDatesRetryError {
            HStack {
                Text(message).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                Spacer()
                Button(model.label("common.retry")) { Task { await model.retryRowTaskDatesUI() } }
                    .frame(minWidth: 44, minHeight: 44).modifier(ModelDisabled { model.busy })
                    .accessibilityIdentifier("row-dates-retry")
            }
            .padding(12).accessibilityIdentifier("row-dates-retry-error")
        }
    }
    @ViewBuilder private var rowSwipeMutationRetryBanner: some View {
        if let message = model.rowSwipeMutationRetryError {
            HStack {
                Text(message).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                Spacer()
                Button(model.label("common.retry")) { Task { await model.retryRowSwipeMutationUI() } }
                    .frame(minWidth: 44, minHeight: 44).modifier(ModelDisabled { model.busy })
                    .accessibilityIdentifier("row-swipe-retry")
            }
            .padding(12).accessibilityIdentifier("row-swipe-retry-error")
        }
    }
}

private struct WholePointHeight: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let size = subviews[0].sizeThatFits(proposal)
        return CGSize(width: size.width, height: size.height.rounded(.up))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

private struct InboxHeader: View {
    let model: CoreModel
    let palette: AppPalette
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                WholePointHeight {
                    VStack(spacing: 0) {
                        headerTitle.padding(.horizontal, 16)
                        headerTools
                    }
                }
            } else {
                ZStack { headerTitle; headerTools }.frame(height: 44)
            }
        }
        .background(palette.card.ignoresSafeArea(edges: .top))
        .overlay(alignment: .bottom) { palette.border.frame(height: 0.5) }
    }

    private var headerTitle: some View {
            Text(model.ready ? (model.selectedSurface == .focus ? model.label("tab.next")
                : model.selectedSurface == .review ? model.label("tab.review")
                : model.selectedSurface == .calendar ? model.label("nav.calendar")
                : model.selectedSurface == .board ? model.label("nav.board")
                : model.selectedSurface == .projects || model.projectRowAreaOverList ? model.label("projects.title")
                : model.inbox.text("title")) : "Mindwtr")
                .rnFont(17, .bold).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier(model.selectedSurface == .focus ? "focus-title"
                    : model.selectedSurface == .review ? "review-title"
                    : model.selectedSurface == .calendar ? "calendar-title"
                    : model.selectedSurface == .board ? "board-title"
                    : model.selectedSurface == .projects || model.projectRowAreaOverList ? "projects-title" : "inbox-title")
    }

    private var headerTools: some View {
            HStack {
                Button { Task { await model.openAreaPicker() } } label: {
                    HStack(spacing: 4) {
                        Text(model.area.text("label")).rnFont(13, .semibold).lineLimit(1)
                        AppIcon(name: "chevron", size: 13)
                    }
                    .foregroundStyle(model.defaultAreaScope ? palette.secondary : palette.tint)
                    .frame(minHeight: 48).padding(.horizontal, 6).frame(maxWidth: 160, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { !model.ready || model.busyShown || model.retryNeeded })
                .accessibilityLabel(model.label("projects.areaFilter") + ": " + model.area.text("summary"))
                .accessibilityValue(model.area.text("label"))
                .accessibilityIdentifier("area-open")
                Spacer()
                Button { model.openSearch() } label: {
                    AppIcon(name: "search", size: 22).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { !model.ready || model.busyShown || model.retryNeeded })
                .accessibilityLabel(model.label("search.title")).accessibilityIdentifier("search-open")
            }
            .padding(.horizontal, 16)
    }
}

private struct InboxToolbar: View {
    let model: CoreModel
    let palette: AppPalette

    var body: some View {
        HStack(spacing: 0) {
            ForEach([("sort", "sort"), ("folder", "group"), ("sliders", "filters")], id: \.0) { icon, field in
                Button {
                    if field == "sort" { Task { await model.openInboxSort() } }
                    else if field == "group" { Task { await model.openInboxGroup() } }
                    else { model.openInboxFilters() }
                } label: {
                    let selected = field == "filters" && model.inbox.object("toolbar").object(field).flag("selected")
                    let count = model.inbox.object("toolbar").object(field).text("countLabel")

                    let counted = field == "filters" && !count.isEmpty
                    HStack(spacing: 5) {
                        AppIcon(name: icon, size: 16)
                        if counted { Text(count).rnFont(13, .bold) }
                    }
                    .foregroundStyle(selected ? palette.tint : palette.secondary)
                    .padding(.horizontal, counted ? 9 : 0)
                    .frame(minWidth: 32, minHeight: 32)
                    .background(palette.filter, in: Capsule())
                    .overlay(Capsule().stroke(selected ? palette.tint : palette.border, lineWidth: 1))
                    .padding(.horizontal, counted ? 6 : 0)
                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { field == "sort" ? !model.inboxSortShown : field == "group" ? !model.inboxGroupShown : !model.inboxFiltersShown })
                .accessibilityLabel(model.inbox.object("toolbar").object(field).text("accessibilityLabel"))
                .accessibilityIdentifier("inbox-" + field + "-open")
                .accessibilityAddTraits(field == "filters" && model.inbox.object("toolbar").object(field).flag("selected") ? .isSelected : [])
                .accessibilityValue(field == "filters" ? model.inbox.object("toolbar").object(field).text("countLabel") : "")
            }
            Spacer(minLength: 8)
            if model.inbox.object("mindSweep").text("placement") == "accessory" {
                Button { Task { await model.openMindSweep() } } label: {
                    InboxActionLabel(label: model.inbox.object("mindSweep").text("label"), icon: "brain", color: palette.secondary, palette: palette)
                        .rnFont(14, .semibold).padding(.horizontal, 12).frame(minHeight: 44)
                        .background(palette.filter, in: Capsule())
                        .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                }
                .buttonStyle(.plain).modifier(ModelDisabled { !model.inboxActionsShown || model.inboxSelectionMode || model.inbox.object("mindSweep").text("label").isEmpty })
                .accessibilityIdentifier("inbox-mind-sweep-accessory")
            }
        }
        .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 6)
    }
}

private struct InboxTabBar: View {
    let model: CoreModel
    let palette: AppPalette
    let bottomSafeInset: CGFloat
    var vertical = false
    var showSidebar: (() -> Void)?

    var body: some View {
        let axis = vertical ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        axis {
            if let showSidebar { SidebarToggle(model: model, palette: palette, action: showSidebar) }
            tab("target", label: model.label("tab.next"), surface: .focus)
            tab("inbox", label: model.label("tab.inbox"), surface: .inbox)
            Button { Task { await model.openCapture() } } label: {
                AppIcon(name: "plus", size: 28).foregroundStyle(palette.captureForeground)
                    .frame(width: 48, height: 38)
                    .background(palette.captureBackground, in: RoundedRectangle(cornerRadius: 10))
                    .shadow(color: .black.opacity(0.10), radius: 4, y: 2)
                    .offset(y: -4)
                    .frame(maxWidth: .infinity, minHeight: 56).contentShape(Rectangle())
            }
            .buttonStyle(.plain).modifier(ModelDisabled { !model.captureOffered })
            .accessibilityLabel(model.label("nav.addTask"))
            .accessibilityIdentifier("capture-open")
            quickAccessTab
            Button { model.endContextsInput(); model.navigate { await $0.toggleMore() } } label: {
                VStack(spacing: 2) {
                    AppIcon(name: "menu", size: model.morePresented ? 26 : 24).opacity(model.morePresented ? 1 : 0.65)
                        .overlay(alignment: .topTrailing) { menuSyncBadge }
                    Text(model.label("tab.menu")).rnFont(10, model.morePresented ? .bold : .semibold, maxScale: 1.15).lineLimit(1)
                }
                .foregroundStyle(model.morePresented ? palette.tint : palette.secondary)
                .frame(maxWidth: .infinity, minHeight: 56).contentShape(Rectangle())
            }
            .buttonStyle(.plain).modifier(ModelDisabled { !model.ready || model.retryNeeded })
            .accessibilityLabel(model.syncBadge.isEmpty ? model.label("tab.menu")
                : model.label("tab.menu") + ", " + model.syncBadge.text("accessibilityLabel"))
            .accessibilityIdentifier("tab-menu")
            .accessibilityAddTraits(model.morePresented ? .isSelected : [])
        }
        .frame(minHeight: vertical ? nil : 66)
        .disabled(model.unassignedAreaColorActive || model.settingsAreaCreatePresented)
        .padding(.bottom, vertical ? 0 : -min(12, bottomSafeInset))
        .background { if !vertical { palette.card.ignoresSafeArea(edges: .bottom) } }
        .overlay(alignment: .top) { if !vertical { palette.border.frame(height: 0.5) } }
    }

    @ViewBuilder private var menuSyncBadge: some View {
        let badge = model.syncBadge
        if !badge.isEmpty {
            let color = Color(hex: badge.text("color"))
            Group {
                if let symbol = ["refresh": "arrow.triangle.2.circlepath", "check": "checkmark", "warning": "exclamationmark.triangle"][badge.text("icon")] {
                    Image(systemName: symbol).font(.system(size: 9, weight: .semibold)).foregroundStyle(color)
                        .frame(width: 16, height: 16).background(palette.card, in: Circle())
                } else {
                    Circle().fill(color).frame(width: 7, height: 7)
                        .overlay(Circle().stroke(palette.card, lineWidth: 1.5)).opacity(0.85)
                }
            }
            .offset(x: 7, y: -2).accessibilityHidden(true)
            .accessibilityIdentifier("menu-sync-" + badge.text("state"))
        }
    }

    private func tab(_ icon: String, label: String, surface: CoreModel.Surface? = nil) -> some View {
        let selected = surface == model.selectedSurface
        return Button { if let surface { model.navigate { await $0.selectSurface(surface) } } } label: {
            VStack(spacing: 2) {
                AppIcon(name: icon, size: selected ? 26 : 24).opacity(selected ? 1 : 0.65)
                Text(label).rnFont(10, selected ? .bold : .semibold, maxScale: 1.15).lineLimit(1)
            }
            .foregroundStyle(selected ? palette.tint : palette.secondary)
            .frame(maxWidth: .infinity, minHeight: 56).contentShape(Rectangle())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { surface == nil || !model.ready || model.retryNeeded })
        .accessibilityLabel(label)
        .accessibilityIdentifier(surface == .focus ? "tab-focus" : surface == .inbox ? "tab-inbox" : "tab-" + icon)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var quickAccessTab: some View {
        let selected = (model.quickAccessView == "projects" && model.selectedSurface == .projects)
            || (model.quickAccessView == "review" && model.selectedSurface == .review)
            || (model.quickAccessView == "calendar" && model.selectedSurface == .calendar)
            || (model.quickAccessView == "board" && model.selectedSurface == .board)
            || (model.quickAccessView == "contexts" && model.selectedSurface == .contexts)
        return Button { model.navigate {
            if $0.quickAccessView == "review" { await $0.openReview() }
            else if $0.quickAccessView == "calendar" { await $0.openCalendar() }
            else if $0.quickAccessView == "board" { await $0.openBoard() }
            else if $0.quickAccessView == "contexts" { await $0.openContexts() }
            else { await $0.openProjects() }
        } } label: {
            VStack(spacing: 2) {
                quickAccessIcon(selected: selected).opacity(selected ? 1 : 0.65)
                Text(model.quickAccessLabel).rnFont(10, selected ? .bold : .semibold, maxScale: 1.15).lineLimit(1)
            }
            .foregroundStyle(selected ? palette.tint : palette.secondary)
            .frame(maxWidth: .infinity, minHeight: 56).contentShape(Rectangle())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { !["projects", "review", "calendar", "board", "contexts"].contains(model.quickAccessView) || !model.ready || model.retryNeeded })
        .accessibilityLabel(model.quickAccessLabel).accessibilityIdentifier("tab-" + model.quickAccessView)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder private func quickAccessIcon(selected: Bool) -> some View {
        if model.quickAccessView == "projects" {
            AppIcon(name: "folder", size: selected ? 26 : 24)
        } else if model.quickAccessView == "board" {
            Image(systemName: "rectangle.split.3x1").font(.system(size: 24)).frame(width: 24, height: 24).accessibilityHidden(true)
        } else if model.quickAccessView == "calendar" || model.quickAccessView == "contexts" {

            Path { path in
                if model.quickAccessView == "contexts" { path.addEllipse(in: CGRect(x: 2, y: 2, width: 20, height: 20)) }
                else {
                    path.addRoundedRect(in: CGRect(x: 3, y: 4, width: 18, height: 18), cornerSize: CGSize(width: 2, height: 2))
                    path.move(to: CGPoint(x: 8, y: 2)); path.addLine(to: CGPoint(x: 8, y: 6))
                    path.move(to: CGPoint(x: 16, y: 2)); path.addLine(to: CGPoint(x: 16, y: 6))
                    path.move(to: CGPoint(x: 3, y: 10)); path.addLine(to: CGPoint(x: 21, y: 10))
                }
            }
            .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            .frame(width: 24, height: 24).accessibilityHidden(true)
        } else { AppIcon(name: "review", size: 24) }
    }
}

private struct InboxActionLabel: View {
    let label: String
    let icon: String
    let color: Color
    let palette: AppPalette

    var body: some View {
        HStack(spacing: 8) {
            AppIcon(name: icon, size: 18).foregroundStyle(color)
            Text(label).foregroundStyle(palette.text).multilineTextAlignment(.center)
        }
    }
}

struct ModelShown<Content: View>: View {
    let shown: () -> Bool
    @ViewBuilder let content: () -> Content

    var body: some View {
        if shown() { content() }
    }
}

private extension CoreModel {
    var menuPanelPresented: Bool {
        inboxSortPresented || contextsSortPresented || inboxGroupPresented || inboxFiltersPresented || (inboxBulkTagPresented || inboxBulkRemovePresented || inboxBulkOrganizePresented) || morePresented || !somedayPanel.isEmpty || !referencePanel.isEmpty || !historyPanel.isEmpty
    }

    var defaultAreaScope: Bool {
        area.objects("options").first(where: { $0.text("id") == "__all__" })?.text("state") == "included"
    }

    func endContextsInput() {
        if selectedSurface == .contexts {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
    }
}

private struct InboxListRow: View, Equatable {
    let model: CoreModel
    let item: CoreObject
    let palette: AppPalette

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.model === rhs.model && lhs.palette == rhs.palette && NativeValueEquality.same(lhs.item, rhs.item)
    }

    var body: some View {
        if item.text("type") == "section" { section }
        else if item.text("type") == "task" { taskRow(item.object("row")) }
    }

    @ViewBuilder private var section: some View {
        if item.flag("collapsible") {
            Button { Task { await model.toggleInboxSection(item.text("id")) } } label: { sectionLabel }
                .buttonStyle(.plain).modifier(ModelDisabled { !model.inboxActionsShown })
                .accessibilityValue(model.label(item.flag("collapsed") ? "markdown.expand" : "markdown.collapse"))
                .accessibilityIdentifier("inbox-section-" + item.text("id"))
        } else { sectionLabel.accessibilityAddTraits(.isHeader) }
    }

    private var sectionLabel: some View {
        HStack(spacing: 6) {
            if item.flag("collapsible") {
                AppIcon(name: "chevron", size: 15).rotationEffect(.degrees(item.flag("collapsed") ? -90 : 0))
                    .foregroundStyle(palette.secondary)
            }
            Text(item.text("title")).rnFont(13, .bold).foregroundStyle(item.flag("muted") ? palette.secondary : palette.text)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(String(item.number("count"))).rnFont(12, .semibold).foregroundStyle(palette.secondary)
        }
        .frame(minHeight: 44).contentShape(Rectangle()).padding(.top, 4)
    }

    private func taskRow(_ row: CoreObject) -> some View {
        let selected = model.inboxTaskSelected(row.text("id"))
        return HStack(spacing: 8) {
            if model.inboxSelectionMode, !row.flag("readOnly") {
                Button { Task { await model.selectInboxTask(row) } } label: {
                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 22)).foregroundStyle(palette.tint)
                        .frame(width: 45, height: 45).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityLabel(row.text("title"))
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("inbox-select-" + (item.text("groupId").isEmpty ? "none" : item.text("groupId")) + "-" + row.text("id"))
            }
            TaskCard(row: row, model: model, palette: palette,
                     readOnly: model.inboxSelectionMode || row.flag("readOnly"),
                     hideStatusBadge: model.inboxSelectionMode,
                     onSelection: model.inboxSelectionMode && !row.flag("readOnly") ? { row in Task { await model.selectInboxTask(row) } } : nil,
                     onSelectionStart: !row.flag("readOnly") ? { row in Task { await model.selectInboxTask(row) } } : nil,
                     swipeHost: .list)
                .accessibilityIdentifier("inbox-item-" + item.text("groupId") + "-" + row.text("id"))
        }
        .modifier(ModelDisabled { !model.inboxActionsShown })
    }
}

private struct FocusTaskRow: View, Equatable {
    let model: CoreModel
    let row: CoreObject
    let palette: AppPalette
    let showDetails: Bool
    var focusHighlight = false
    var reviewMenuLabel = ""
    var openReviewMenu: () -> Void = {}

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.model === rhs.model && lhs.palette == rhs.palette && lhs.showDetails == rhs.showDetails
            && lhs.focusHighlight == rhs.focusHighlight && lhs.reviewMenuLabel == rhs.reviewMenuLabel
            && NativeValueEquality.same(lhs.row, rhs.row)
    }

    var body: some View {
        TaskCard(row: row, model: model, palette: palette,
                 footer: NativeFocusRowFooter.text(row: row),
                 showDetails: showDetails, showFocusToggle: true, focusHighlight: focusHighlight,
                 onProject: { project in Task { await model.openProject(project) } },
                 onSelectionStart: reviewMenuLabel.isEmpty ? nil : { _ in openReviewMenu() })
            .modifier(OptionalMoveAccessibilityAction(enabled: !reviewMenuLabel.isEmpty, label: reviewMenuLabel, action: openReviewMenu))
    }
}

private struct FocusReviewMenuAlert: ViewModifier {
    let model: CoreModel
    @Binding var taskID: String?

    func body(content: Content) -> some View {
        let id = taskID ?? ""
        let menu = model.focusReviewMenus[id] ?? [:]
        let options = menu.objects("options")
        return content.alert(menu.text("title"), isPresented: Binding(get: { taskID != nil }, set: { if !$0 { taskID = nil } })) {
            ForEach(options.indices, id: \.self) { index in
                Button(options[index].text("label")) {
                    Task { await model.performFocusReviewMenuAction(taskID: id, option: options[index]) }
                }
                .accessibilityIdentifier("focus-review-menu-" + (options[index].object("action").flag("advance") ? "advance" : "mark"))
            }
            Button(menu.text("cancel"), role: .cancel) {}
                .accessibilityIdentifier("focus-review-menu-cancel")
        }
    }
}

private struct InboxAutomaticPage: ViewModifier {
    let model: CoreModel
    let identity: [String]
    let pages: Bool
    func body(content: Content) -> some View {
        content.onAppear { if pages { Task { await model.loadMore(automaticRow: identity) } } }
    }
}

private struct RefreshControlSettlerHost: View {
    let model: CoreModel
    var body: some View {
        RefreshControlSettler(token: "\(model.busy) \(model.selectedSurface) \(model.items.count) \(model.focusLoading) \(model.processInboxPresented)")
            .frame(width: 0, height: 0).allowsHitTesting(false).accessibilityHidden(true)
    }
}

struct RefreshControlSettler: UIViewRepresentable {
    let token: String

    final class Coordinator {
        var token = ""
        var generation = 0
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let view = UIView(frame: .zero)
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        let coordinator = context.coordinator
        guard coordinator.token != token else { return }
        coordinator.token = token
        coordinator.generation &+= 1
        let generation = coordinator.generation
        func check(_ remaining: ArraySlice<Double>, after elapsed: Double) {
            guard let delay = remaining.first else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + delay - elapsed) { [weak view, weak coordinator] in
                guard let coordinator, coordinator.generation == generation, let window = view?.window else { return }
                Self.settle(window)
                check(remaining.dropFirst(), after: delay)
            }
        }
        check([0.3, 1.0, 2.5], after: 0)
    }

    private static func settle(_ view: UIView) {
        if let scroll = view as? UIScrollView, let control = scroll.refreshControl, !control.isRefreshing,
           !scroll.isDragging, !scroll.isDecelerating, scroll.contentOffset.y >= -scroll.adjustedContentInset.top {
            removeAnimations(control.layer)
        }
        view.subviews.forEach(settle)
    }

    private static func removeAnimations(_ layer: CALayer) {
        layer.removeAllAnimations()
        layer.sublayers?.forEach(removeAnimations)
    }
}

private struct InboxAutomaticPageReplay: View {
    let model: CoreModel
    var body: some View {
        Color.clear.frame(width: 0, height: 0).accessibilityHidden(true)
            .onChange(of: model.inboxActionsEnabled) { _, enabled in
                if enabled { Task { await model.replayInboxAutomaticPage() } }
            }
    }
}

private struct TaskCardSelectionLongPress: ViewModifier {
    @Environment(\.isEnabled) private var interactionEnabled
    let identity: String
    let host: TaskRowSwipeHost
    let enabled: Bool
    let action: () -> Void

    @ViewBuilder func body(content: Content) -> some View {
        if host == .list {
            content.background(TaskCardLongPressRegistrar(identity: identity, enabled: enabled && interactionEnabled, action: action)
                .allowsHitTesting(false))
        } else {
            content.modifier(TaskCardStackLongPress(identity: identity, enabled: enabled && interactionEnabled, action: action))
        }
    }
}

private struct TaskCardStackLongPress: ViewModifier {
    let identity: String
    let enabled: Bool
    let action: () -> Void

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.gesture(TaskCardStackLongPressGesture(identity: identity, enabled: enabled, action: action))
        } else {
            content.simultaneousGesture(LongPressGesture(minimumDuration: 0.5, maximumDistance: 10).onEnded { _ in
                if enabled { action() }
            }, including: enabled ? .all : .subviews)
        }
    }
}

@available(iOS 18.0, *)
private struct TaskCardStackLongPressGesture: UIGestureRecognizerRepresentable {
    let identity: String
    let enabled: Bool
    let action: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }
    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let press = UILongPressGestureRecognizer()
        press.minimumPressDuration = 0.5
        press.allowableMovement = 10
        press.delegate = context.coordinator
        press.isEnabled = enabled
        context.coordinator.adopt(self)
        return press
    }
    func updateUIGestureRecognizer(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        context.coordinator.adopt(self)
        if recognizer.state != .began && recognizer.state != .changed { recognizer.isEnabled = enabled }
    }
    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        let current = context.coordinator
        guard recognizer.state == .began, current.enabled,
              current.pressedIdentity.utf8.elementsEqual(current.identity.utf8) else { return }
        current.action()
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var identity = ""
        var pressedIdentity = ""
        var enabled = false
        var action: () -> Void = {}

        func adopt(_ gesture: TaskCardStackLongPressGesture) {
            identity = gesture.identity; enabled = gesture.enabled; action = gesture.action
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            if gestureRecognizer.state == .possible { pressedIdentity = identity }
            return true
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            other === (other.view as? UIScrollView)?.panGestureRecognizer
        }
    }
}

private struct TaskCardLongPressRegistrar: UIViewRepresentable {
    let identity: String
    let enabled: Bool
    let action: () -> Void

    func makeUIView(context: Context) -> RegistrarView { RegistrarView(frame: .zero) }
    func updateUIView(_ view: RegistrarView, context: Context) {
        view.configure(identity: identity, enabled: enabled, action: action)
    }
    static func dismantleUIView(_ view: RegistrarView, coordinator: ()) { view.stop() }

    final class RegistrarView: UIView {
        private var identity = ""
        private var enabled = false
        private var press = CardLongPress()

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        func configure(identity: String, enabled: Bool, action: @escaping () -> Void) {
            if !self.identity.utf8.elementsEqual(identity.utf8) {
                press.retire()
                press = CardLongPress()
                self.identity = identity
            }
            self.enabled = enabled
            press.marker = self
            press.reattach = { [weak self] in self?.attach() }
            press.configure(enabled: enabled, action: action)
            attach()
        }
        override func didMoveToSuperview() { super.didMoveToSuperview(); attach() }
        override func didMoveToWindow() { super.didMoveToWindow(); attach() }
        override func layoutSubviews() { super.layoutSubviews(); attach() }
        func stop() { enabled = false; press.retire() }

        private func attach() {
            guard enabled, window != nil else { press.detach(); return }


            var ancestor = superview
            var host: UIView?
            while let candidate = ancestor {
                if let cell = candidate as? UICollectionViewCell { host = cell.contentView; break }
                if let cell = candidate as? UITableViewCell { host = cell.contentView; break }
                if candidate is UIScrollView || candidate is UIWindow { break }
                ancestor = candidate.superview
            }
            guard let host, isDescendant(of: host) else { press.detach(); return }
            var parent = host.superview
            while let candidate = parent, !(candidate is UIScrollView), !(candidate is UIWindow) {
                parent = candidate.superview
            }
            guard let scroll = parent as? UIScrollView else { press.detach(); return }
            press.attach(to: host, scroll: scroll)
        }
    }

    final class CardLongPress: UILongPressGestureRecognizer, UIGestureRecognizerDelegate {
        weak var marker: UIView?
        private weak var enclosingScroll: UIScrollView?
        var reattach: (() -> Void)?
        private var requestedEnabled = false
        private var retired = false
        private var fired = false
        private var touching = false
        private var waitingForEnable = false
        private var action: (() -> Void)?
        private var recognizing: Bool { state == .began || state == .changed }

        init(marker: UIView? = nil) {
            super.init(target: nil, action: nil)
            self.marker = marker
            minimumPressDuration = 0.5
            allowableMovement = 10
            cancelsTouchesInView = true
            delegate = self
            addTarget(self, action: #selector(handlePress))
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
        func configure(enabled: Bool, action: (() -> Void)?) {
            requestedEnabled = enabled && !retired
            self.action = requestedEnabled ? action : nil
            if requestedEnabled, waitingForEnable, recognizing, !fired {
                waitingForEnable = false
                fired = true
                self.action?()
            }
            if !requestedEnabled && !recognizing { detach() }
        }
        func attach(to host: UIView, scroll: UIScrollView) {
            guard requestedEnabled, !retired else { return }
            if view !== host {
                guard !recognizing, !touching else { return }
                detach()
                host.addGestureRecognizer(self)
            }
            enclosingScroll = scroll
            isEnabled = true
        }
        func detach() {
            guard !recognizing, !touching else { return }
            view?.removeGestureRecognizer(self)
            enclosingScroll = nil
            isEnabled = false
        }
        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            if state == .possible { touching = true }
            super.touchesBegan(touches, with: event)
        }
        override func reset() {
            touching = false
            waitingForEnable = false
            fired = false
            super.reset()
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                if self.retired || !self.requestedEnabled { self.detach() } else { self.reattach?() }
            }
        }
        func retire() {
            retired = true
            requestedEnabled = false
            action = nil
            marker = nil
            detach()
        }
        @objc private func handlePress() {
            if state == .began, !retired, !fired {
                if requestedEnabled {
                    fired = true
                    action?()
                } else {
                    waitingForEnable = true
                }
            } else if state == .ended || state == .cancelled || state == .failed {
                fired = false
                if !requestedEnabled || retired || marker?.window == nil { detach() }
            }
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard requestedEnabled, !retired, let marker, let host = view, let touched = touch.view,
                  marker.window != nil, marker.window === host.window,
                  marker.isDescendant(of: host), (touched === host || touched.isDescendant(of: host)),
                  marker.bounds.width > 0, marker.bounds.height > 0 else { return false }
            let point = touch.location(in: marker)
            return point.x.isFinite && point.y.isFinite && marker.bounds.contains(point)
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            other === enclosingScroll?.panGestureRecognizer
        }
    }
}

enum TaskRowSwipeHost { case local, list }

private struct TaskCardPresentationContextKey: EnvironmentKey { static let defaultValue: String? = nil }
private struct TaskCardSurfaceKey: EnvironmentKey { static let defaultValue: CoreModel.Surface? = nil }
extension EnvironmentValues {
    var taskCardPresentationContext: String? {
        get { self[TaskCardPresentationContextKey.self] }
        set { self[TaskCardPresentationContextKey.self] = newValue }
    }
    var taskCardSurface: CoreModel.Surface? {
        get { self[TaskCardSurfaceKey.self] }
        set { self[TaskCardSurfaceKey.self] = newValue }
    }
}

struct TaskCardListValuesProvider<Content: View>: View {
    let model: CoreModel
    var surface: CoreModel.Surface? = nil
    let content: Content
    var body: some View {
        content
            .environment(\.taskCardPresentationContext, surface.map { model.taskCardListContext($0) } ?? model.taskCardPresentationContext)
            .environment(\.taskCardSurface, surface)
    }
}

struct ModelDisabled: ViewModifier {
    let disabled: () -> Bool
    func body(content: Content) -> some View { content.disabled(disabled()) }
}

private struct TaskRowSwipeButton: View {
    let action: CoreObject
    let palette: AppPalette
    let rowID: String
    let native: Bool
    let activate: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    private var symbol: String {
        switch action.text("id") {
        case "done": return "circle"
        case "focus": return action.flag("focused") ? "star.fill" : "star"
        case "organize": return "folder"
        case "dates": return "calendar"
        case "delete": return "trash"
        case "duplicate": return "square.on.square"
        case "restore": return "arrow.uturn.backward"
        default: return "arrow.right"
        }
    }
    private var color: Color {
        switch action.text("id") {
        case "delete": return palette.danger
        case "focus": return palette.focusStar
        case "done": return palette.success
        case "dates": return palette.secondary
        default: return palette.tint
        }
    }
    @ViewBuilder var body: some View {
        if native { actionButton.buttonStyle(.automatic) }
        else { actionButton.buttonStyle(.plain) }
    }
    private var actionButton: some View {
        Button(action: activate) {
            VStack(spacing: 4) {
                Image(uiImage: UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 20)) ?? UIImage())
                    .renderingMode(.template).accessibilityHidden(true)
                if !dynamicTypeSize.isAccessibilitySize {
                    Text(action.text("label")).rnFont(12, .semibold).multilineTextAlignment(.center).lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
            .foregroundStyle(palette.swipeActionForeground(action.text("id")))
            .background(native ? Color.clear : color)
        }
        .tint(color).disabled(!action.flag("enabled"))
        .accessibilityLabel(action.text("label"))
        .accessibilityIdentifier("task-swipe-" + action.text("id") + "-" + rowID)
    }
}

private struct TaskRowSwipeTray: ViewModifier {
    let host: TaskRowSwipeHost
    let actions: CoreObject
    let identity: String
    let rowID: String
    let palette: AppPalette
    let enabled: Bool
    let closeGeneration: Int
    let layoutDirection: LayoutDirection
    let activate: (CoreObject, String) -> Void
    var cornerRadius: CGFloat = 14
    var admission: CoreModel? = nil
    var admissionSurface: CoreModel.Surface? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isEnabled) private var interactionEnabled
    @State private var offset: CGFloat = 0
    @State private var openingOffset: CGFloat = 0
    @State private var dragAxis = 0
    @State private var width: CGFloat = 320
    private var active: Bool {
        guard let admission else { return enabled }
        return enabled && interactionEnabled && admission.taskRowSwipeActionsShown(admissionSurface)
    }
    private var left: [CoreObject] { active ? actions.objects("swipeRight").filter { $0.flag("enabled") } : [] }
    private var right: [CoreObject] { active ? actions.objects("swipeLeft").filter { $0.flag("enabled") } : [] }
    private var buttonWidth: CGFloat { min(64, max(44, width / CGFloat(max(1, max(left.count, right.count))))) }
    private var leftWidth: CGFloat { CGFloat(left.count) * buttonWidth }
    private var rightWidth: CGFloat { CGFloat(right.count) * buttonWidth }

    @ViewBuilder func body(content: Content) -> some View {
        let left = self.left, right = self.right
        if host == .list {
            content
                .swipeActions(edge: layoutDirection == .leftToRight ? .leading : .trailing, allowsFullSwipe: false) {
                    ForEach(left.indices, id: \.self) { index in button(left[index], native: true) }
                }
                .swipeActions(edge: layoutDirection == .leftToRight ? .trailing : .leading, allowsFullSwipe: false) {
                    ForEach(right.indices.reversed(), id: \.self) { index in button(right[index], native: true) }
                }
        } else {
            ZStack {
                if offset > 0 {
                    HStack(spacing: 0) {
                        ForEach(left.indices, id: \.self) { index in button(left[index], native: false).frame(width: buttonWidth) }
                        Spacer(minLength: 0)
                    }
                    .environment(\.layoutDirection, .leftToRight)
                }
                if offset < 0 {
                    HStack(spacing: 0) {
                        Spacer(minLength: 0)
                        ForEach(right.indices, id: \.self) { index in button(right[index], native: false).frame(width: buttonWidth) }
                    }
                    .environment(\.layoutDirection, .leftToRight)
                }
                content
                    .overlay {
                        if offset != 0 {
                            Color.clear.contentShape(Rectangle()).onTapGesture { close() }
                        }
                    }
                    .offset(x: offset)
            }
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
            .background(GeometryReader { geometry in
                Color.clear.onAppear { if width != geometry.size.width { width = geometry.size.width } }
                    .onChange(of: geometry.size.width) { width = $0; close() }
            })
            .modifier(TaskRowSwipeDrag(active: !left.isEmpty || !right.isEmpty, began: dragBegan, changed: dragChanged, ended: dragEnded))
            .accessibilityElement(children: .contain)
            .accessibilityActions {
                ForEach((left + right).indices, id: \.self) { index in
                    let action = (left + right)[index]
                    Button(action.text("label")) { activate(action, identity) }
                }
            }
            .onChange(of: identity) { _ in close() }
            .onChange(of: closeGeneration) { _ in close() }
            .onChange(of: active) { if !$0 { close() } }
            .onChange(of: scenePhase) { if $0 != .active { close() } }
            .onDisappear {
                if offset != 0 { offset = 0 }
                if dragAxis != 0 { dragAxis = 0 }
                if openingOffset != 0 { openingOffset = 0 }
            }
        }
    }
    private func button(_ action: CoreObject, native: Bool) -> some View {
        TaskRowSwipeButton(action: action, palette: palette, rowID: rowID, native: native) {
            close(); activate(action, identity)
        }
    }
    private func close() {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) { offset = 0 }
        dragAxis = 0; openingOffset = 0
    }
    static func isHorizontalIntent(_ translation: CGSize) -> Bool {
        translation.width.isFinite && translation.height.isFinite
            && abs(translation.width) > abs(translation.height) * 1.25
    }
    private func dragBegan() {
        guard active, !left.isEmpty || !right.isEmpty else { return }
        dragAxis = 1; openingOffset = offset
    }
    private func dragChanged(_ translation: CGSize) {
        guard active, !left.isEmpty || !right.isEmpty else { return }
        if dragAxis == 0 {
            if Self.isHorizontalIntent(translation) {
                dragAxis = 1; openingOffset = offset
            } else { dragAxis = -1 }
        }
        guard dragAxis == 1 else { return }
        offset = min(leftWidth, max(-rightWidth, openingOffset + translation.width))
    }
    private func dragEnded() {
        defer { dragAxis = 0; openingOffset = 0 }
        guard dragAxis == 1 else { return }
        let target: CGFloat = offset > min(72, leftWidth / 2) ? leftWidth
            : offset < -min(72, rightWidth / 2) ? -rightWidth : 0
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) { offset = target }
    }
}

extension View {
    func projectRowSwipeTray(actions: CoreObject, identity: String, rowID: String, palette: AppPalette, enabled: Bool,
                             layoutDirection: LayoutDirection, activate: @escaping (CoreObject, String) -> Void) -> some View {
        modifier(TaskRowSwipeTray(host: .local, actions: actions, identity: identity, rowID: rowID, palette: palette,
                                  enabled: enabled, closeGeneration: 0, layoutDirection: layoutDirection,
                                  activate: activate, cornerRadius: 8))
    }

    func projectRowLongPress(identity: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        modifier(TaskCardStackLongPress(identity: identity, enabled: enabled, action: action))
    }
}

struct LongPressButton<Label: View>: View {
    let identity: String
    let action: () -> Void
    let longPress: () -> Void
    @ViewBuilder let label: () -> Label
    @Environment(\.isEnabled) private var enabled

    @ViewBuilder var body: some View {
        if #available(iOS 18.0, *) {
            label()
                .onTapGesture(perform: action)
                .modifier(TaskCardStackLongPress(identity: identity, enabled: enabled, action: longPress))
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { action() }
        } else {
            label()
                .onTapGesture(perform: action)
                .onLongPressGesture(minimumDuration: 0.5, perform: longPress)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { action() }
        }
    }
}

private struct TaskRowSwipeDrag: ViewModifier {
    let active: Bool
    let began: () -> Void
    let changed: (CGSize) -> Void
    let ended: () -> Void

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.gesture(TaskRowSwipePan(active: active, began: began, changed: changed, ended: ended))
        } else {
            content.simultaneousGesture(DragGesture(minimumDistance: 12).onChanged { value in
                changed(value.translation)
            }.onEnded { _ in
                ended()
            })
        }
    }
}

@available(iOS 18.0, *)
private struct TaskRowSwipePan: UIGestureRecognizerRepresentable {
    let active: Bool
    let began: () -> Void
    let changed: (CGSize) -> Void
    let ended: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }
    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = TaskRowSwipePanRecognizer()
        pan.delegate = context.coordinator
        pan.isEnabled = active
        return pan
    }
    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        recognizer.isEnabled = active
    }
    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .began:
            began()
        case .changed:
            guard let translation = context.converter.localTranslation else { return }
            changed(CGSize(width: translation.x, height: translation.y))
        case .ended, .cancelled:
            ended()
        default:
            break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
            let translation = pan.translation(in: pan.view)
            return TaskRowSwipeTray.isHorizontalIntent(CGSize(width: translation.x, height: translation.y))
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other === (other.view as? UIScrollView)?.panGestureRecognizer
        }
    }
}

private final class TaskRowSwipePanRecognizer: UIPanGestureRecognizer {
    private var origin: CGPoint?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if origin == nil { origin = touches.first?.location(in: view) }
        super.touchesBegan(touches, with: event)
    }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        if state == .possible, let origin, let point = touches.first?.location(in: view),
           hypot(point.x - origin.x, point.y - origin.y) < 12 { return }
        super.touchesMoved(touches, with: event)
    }
    override func reset() {
        origin = nil
        super.reset()
    }
}

private struct EdgeSwipeBackBlockedKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var edgeSwipeBackBlocked: Bool {
        get { self[EdgeSwipeBackBlockedKey.self] }
        set { self[EdgeSwipeBackBlockedKey.self] = newValue }
    }
}

extension View {
    func edgeSwipeBack(allowed: @escaping () -> Bool, back: @escaping () async -> Void) -> some View {
        modifier(EdgeSwipeBack(allowed: allowed, back: back))
    }
}

private enum EdgeSwipeBackMath {
    static func clampedOffset(translationX: CGFloat, isRightToLeft: Bool) -> CGFloat {
        let away: CGFloat = isRightToLeft ? -1 : 1
        return away * max(0, away * translationX)
    }

    static func shouldCommit(translationX: CGFloat, velocityX: CGFloat, width: CGFloat, isRightToLeft: Bool) -> Bool {
        guard width > 0 else { return false }
        let away: CGFloat = isRightToLeft ? -1 : 1
        let distance = away * translationX
        let speed = away * velocityX
        return distance > width / 3 || (speed > 500 && distance > 0)
    }

    static func relativeVelocity(_ velocityX: CGFloat, from offset: CGFloat, to target: CGFloat) -> Double {
        let remaining = target - offset
        return abs(remaining) < 1 ? 0 : max(0, velocityX / remaining)
    }
}

private struct EdgeSwipeBack: ViewModifier {
    let allowed: () -> Bool
    let back: () async -> Void
    @Environment(\.layoutDirection) private var layoutDirection
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.edgeSwipeBackBlocked) private var blocked
    @State private var offset: CGFloat = 0
    @State private var leaving = false

    private var isRightToLeft: Bool { layoutDirection == .rightToLeft }
    private var edge: UIRectEdge { isRightToLeft ? .right : .left }

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.offset(x: offset)
                .gesture(EdgeSwipeBackPan(edge: edge, allowed: canGoBack,
                                          changed: { offset = EdgeSwipeBackMath.clampedOffset(translationX: $0, isRightToLeft: isRightToLeft) },
                                          ended: { finish($0, width: $1, velocityX: $2) }))
        } else {
            content
                .background(EdgeSwipeBackHost(edge: edge, allowed: canGoBack,
                                              changed: { offset = EdgeSwipeBackMath.clampedOffset(translationX: $0, isRightToLeft: isRightToLeft) },
                                              ended: { finish($0, width: $1, velocityX: $2) })
                    .allowsHitTesting(false))
                .offset(x: offset)
        }
    }

    private func canGoBack() -> Bool { !leaving && isEnabled && !blocked && allowed() }

    private func finish(_ commit: Bool, width: CGFloat, velocityX: CGFloat) {
        guard commit else { return returnToPlace() }
        leaving = true
        let target = isRightToLeft ? -width : width
        guard !reduceMotion else { offset = target; return changePage() }
        let slide = Animation.interpolatingSpring(
            duration: 0.25, bounce: 0,
            initialVelocity: EdgeSwipeBackMath.relativeVelocity(velocityX, from: offset, to: target))
        withAnimation(slide, completionCriteria: .logicallyComplete) { offset = target } completion: { changePage() }
    }

    private func returnToPlace() {
        guard offset != 0 else { return }
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) { offset = 0 }
    }

    private func changePage() {
        Task { @MainActor in
            defer { leaving = false }
            guard allowed() else { return returnToPlace() }
            await back()
            var settle = Transaction()
            settle.disablesAnimations = true
            withTransaction(settle) { offset = 0 }
        }
    }
}

@available(iOS 18.0, *)
private struct EdgeSwipeBackPan: UIGestureRecognizerRepresentable {
    let edge: UIRectEdge
    let allowed: () -> Bool
    let changed: (CGFloat) -> Void
    let ended: (Bool, CGFloat, CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator(allowed: allowed) }
    func makeUIGestureRecognizer(context: Context) -> UIScreenEdgePanGestureRecognizer {
        let pan = UIScreenEdgePanGestureRecognizer()
        pan.edges = edge
        pan.delegate = context.coordinator
        return pan
    }
    func updateUIGestureRecognizer(_ recognizer: UIScreenEdgePanGestureRecognizer, context: Context) {
        if recognizer.edges != edge { recognizer.edges = edge }
        context.coordinator.allowed = allowed
    }
    func handleUIGestureRecognizerAction(_ recognizer: UIScreenEdgePanGestureRecognizer, context: Context) {
        let isRightToLeft = edge == .right
        switch recognizer.state {
        case .began, .changed:
            if let translation = context.converter.localTranslation { changed(translation.x) }
        case .ended:
            let width = recognizer.view?.bounds.width ?? 0
            let translationX = recognizer.translation(in: recognizer.view).x
            let velocityX = recognizer.velocity(in: recognizer.view).x
            ended(EdgeSwipeBackMath.shouldCommit(translationX: translationX, velocityX: velocityX,
                                                 width: width, isRightToLeft: isRightToLeft), width, velocityX)
        case .cancelled, .failed:
            ended(false, 0, 0)
        default:
            break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var allowed: () -> Bool
        init(allowed: @escaping () -> Bool) { self.allowed = allowed }
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool { allowed() }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer && !(other is UIScreenEdgePanGestureRecognizer)
        }
    }
}

private struct EdgeSwipeBackHost: UIViewRepresentable {
    let edge: UIRectEdge
    let allowed: () -> Bool
    let changed: (CGFloat) -> Void
    let ended: (Bool, CGFloat, CGFloat) -> Void

    func makeUIView(context: Context) -> AnchorView { AnchorView(frame: .zero) }
    func updateUIView(_ view: AnchorView, context: Context) {
        view.configure(edge: edge, allowed: allowed, changed: changed, ended: ended)
    }
    static func dismantleUIView(_ view: AnchorView, coordinator: ()) { view.detach() }

    final class AnchorView: UIView, UIGestureRecognizerDelegate {
        private weak var hostView: UIView?
        private var recognizer: UIScreenEdgePanGestureRecognizer?
        private var edge: UIRectEdge = .left
        private var allowed: () -> Bool = { false }
        private var changed: (CGFloat) -> Void = { _ in }
        private var ended: (Bool, CGFloat, CGFloat) -> Void = { _, _, _ in }
        private var detached = false
        private var tracking = false

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            backgroundColor = .clear
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        func configure(edge: UIRectEdge, allowed: @escaping () -> Bool,
                       changed: @escaping (CGFloat) -> Void, ended: @escaping (Bool, CGFloat, CGFloat) -> Void) {
            detached = false
            self.edge = edge
            self.allowed = allowed
            self.changed = changed
            self.ended = ended
            if let existing = recognizer, existing.edges != edge { existing.edges = edge }
            attachIfNeeded()
        }

        override func didMoveToSuperview() { super.didMoveToSuperview(); attachIfNeeded() }
        override func didMoveToWindow() { super.didMoveToWindow(); attachIfNeeded() }

        func detach() {
            detached = true
            tracking = false
            removeRecognizer()
        }

        private func owningViewController() -> UIViewController? {
            var responder: UIResponder? = next
            while let current = responder {
                if let controller = current as? UIViewController { return controller }
                responder = current.next
            }
            return nil
        }

        private func resolveHostView() -> UIView? {
            if let view = owningViewController()?.view { return view }
            var ancestor = superview
            var top: UIView?
            while let candidate = ancestor {
                if candidate is UIWindow { break }
                top = candidate
                ancestor = candidate.superview
            }
            return top
        }

        private func attachIfNeeded() {
            guard !detached, window != nil, let target = resolveHostView() else {
                removeRecognizer()
                return
            }
            if hostView === target, let existing = recognizer {
                if existing.edges != edge { existing.edges = edge }
                return
            }
            removeRecognizer()
            let pan = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
            pan.edges = edge
            pan.delegate = self
            target.addGestureRecognizer(pan)
            hostView = target
            recognizer = pan
        }

        private func removeRecognizer() {
            if let pan = recognizer {
                pan.delegate = nil
                pan.removeTarget(self, action: nil)
                pan.view?.removeGestureRecognizer(pan)
            }
            recognizer = nil
            hostView = nil
        }

        private func canRecognize() -> Bool {
            !detached && window != nil && owningViewController()?.presentedViewController == nil && allowed()
        }

        @objc private func handlePan(_ recognizer: UIScreenEdgePanGestureRecognizer) {
            let view = recognizer.view
            let rawX = recognizer.translation(in: view).x
            switch recognizer.state {
            case .began, .changed:
                tracking = true
                changed(rawX)
            case .ended:
                guard tracking else { return }
                tracking = false
                let width = view?.bounds.width ?? 0
                let velocityX = recognizer.velocity(in: view).x
                let commit = EdgeSwipeBackMath.shouldCommit(
                    translationX: rawX, velocityX: velocityX, width: width, isRightToLeft: edge == .right
                )
                ended(commit, width, velocityX)
            case .cancelled, .failed:
                guard tracking else { return }
                tracking = false
                ended(false, 0, 0)
            default:
                break
            }
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            canRecognize()
        }

        override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            if gestureRecognizer === recognizer { return canRecognize() }
            return super.gestureRecognizerShouldBegin(gestureRecognizer)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            guard canRecognize() else { return false }
            return other is UIPanGestureRecognizer && !(other is UIScreenEdgePanGestureRecognizer)
        }
    }
}

struct TaskCard: View {
    let row: CoreObject
    let model: CoreModel
    let palette: AppPalette
    var footer: String = ""
    var footerAction: (() -> Void)? = nil
    var footerActionLabel: String = ""
    var footerActionDisabled = false
    var readOnly: Bool = false
    var hideStatusBadge: Bool = false
    var showDetails: Bool = false
    var showFocusToggle: Bool = false
    var focusHighlight: Bool = false
    var sequenceAvailable: Bool = false
    var onProject: ((CoreObject) -> Void)? = nil
    var onToken: ((String) -> Void)? = nil
    var beforeAction: (() -> Void)? = nil
    var onMoveToSection: (() -> Void)? = nil
    var moveToSectionLabel: String = ""
    var onStatusOptions: ((CoreObject) async -> CoreObject?)? = nil
    var onStatusChange: ((CoreObject, String) -> Void)? = nil
    var onCompletedAt: ((CoreObject) -> Void)? = nil
    var onSelection: ((CoreObject) -> Void)? = nil
    var onSelectionStart: ((CoreObject) -> Void)? = nil
    var swipeHost: TaskRowSwipeHost = .local
    var onSwipeDelete: ((CoreObject) -> Void)? = nil
    var onSwipeNext: ((CoreObject) -> Void)? = nil
    var onSwipeOrganize: ((CoreObject) -> Void)? = nil
    var swipeInteractionDisabled = false
    @ScaledMetric(relativeTo: .body) private var assignedToFontSize: CGFloat = NativeTextSize.drawn(12)
    @Environment(\.taskCardPresentationContext) private var listPresentationContext
    @Environment(\.taskCardSurface) private var listSurface
    @Environment(\.layoutDirection) private var hostLayoutDirection
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @State private var swipeCloseGeneration = 0
    @State private var selectionPressStartedAt = Date.distantPast
    @State private var statusMenu = false
    @State private var navigationReplayCoverID = UUID()
    @State private var statusRow: CoreObject = [:]
    @State private var statusOptions: CoreObject = [:]
    @State private var statusOptionsTask: Task<Void, Never>?
    @State private var defaultStatusMenu = false
    @State private var checklistMoveEntry: CoreObject = [:]
    @State private var defaultStatusReadID = UUID()
    @State private var checklistExpanded = false
    @State private var checklistView: CoreObject = [:]
    @State private var checklistInput = ""
    @State private var checklistError: String?
    @State private var checklistReadTask: Task<Void, Never>?
    @State private var checklistReadID = UUID()
    @FocusState private var checklistInputFocused: Bool
    @State private var checklistRefocus = false
    private var checklistIdentity: String { model.taskCardPresentationContext + ":" + row.text("id") }
    private var displayedContext: String { listPresentationContext ?? model.taskCardPresentationContext }
    private var hasInlineChecklist: Bool {
        row.text("status") != "reference" && meta.objects("parts").contains { $0.text("kind") == "checklist" }
    }
    private var checklistSection: CoreObject {
        checklistView.objects("rows").first { $0.text("type") == "checklist" } ?? [:]
    }
    private var checklistWritable: Bool {
        !readOnly && onSelection == nil && !checklistView.isEmpty && !checklistView.flag("readOnly")
            && checklistView.text("taskRevision").utf8.elementsEqual(row.text("taskRevision").utf8)
            && model.inlineChecklistEnabled(row, writing: true, surface: listSurface)
    }
    private var checklistTicksSaving: Bool { model.inlineChecklistTicks[row.text("id")]?.isEmpty == false }
    private var checklistAcceptsNextTick: Bool {
        !readOnly && onSelection == nil && !checklistView.isEmpty && !checklistView.flag("readOnly")
            && model.inlineChecklistNextTickAccepted(row, surface: listSurface)
    }
    private var meta: CoreObject { row.object("meta") }
    private var swipeCandidate: Bool {
        !readOnly && onSelection == nil && !swipeInteractionDisabled && model.taskRowSwipeRowEligible(row, surface: listSurface)
    }
    private var swipeEnabled: Bool { model.taskRowSwipeActionsAdmitted && swipeCandidate }
    private var swipeActions: CoreObject { swipeCandidate ? model.taskRowSwipeActions(row, rowShowsFocusStar: focusStarShown) : [:] }
    private var focusStarShown: Bool { showFocusToggle && meta.flag("canFocus") && !readOnly && !row.flag("readOnly") }
    private var swipeReadIdentity: String { swipeIdentity(context: listSurface.map { model.taskCardListContext($0) } ?? model.taskCardPresentationContext) }
    private var displayedSwipeIdentity: String { swipeIdentity(context: displayedContext) }
    private func swipeIdentity(context: String) -> String {
        NativeTaskRowSwipeRead.identity(context: context, taskID: row.text("id"),
            taskRevision: row.text("taskRevision"), status: row.text("status"), focusedToday: row.flag("isFocusedToday"),
            selectionMode: onSelection != nil, readOnly: readOnly || row.flag("readOnly"), interactionDisabled: swipeInteractionDisabled,
            rowShowsFocusStar: focusStarShown, languageGeneration: model.taskRowSwipeLanguageGeneration, ready: model.ready)
    }
    private var statusColor: Color {
        Color(hex: model.theme.object("status").object(palette.dark ? "dark" : "light").object(row.text("status")).text("text"))
    }

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                titleContent
                if showDetails && !meta.text("descriptionPreview").isEmpty {
                    Text(NativeMarkdownInline.attributedText(meta.object("description").objects("inline"),
                         labels: meta.object("description").object("labels"), palette: palette, referenceLinks: true, askLinks: true)).rnFont(14)
                        .foregroundStyle(palette.secondary).lineLimit(row.text("status") == "reference" ? 3 : 1)
                        .accessibilityIdentifier("task-description-" + row.text("id"))
                        .onTapGesture { openTask() }
                        .environment(\.openURL, OpenURLAction { openDescriptionURL($0) })
                        .accessibilityAction { openTask() }
                }
                let parts = meta.objects("parts").filter { showDetails || !$0.flag("detail") }
                if !parts.isEmpty {
                    if onProject != nil || onToken != nil || onCompletedAt != nil || hasInlineChecklist
                        || (meta.flag("relativeScheduleDates") && parts.contains { ["start", "due"].contains($0.text("kind")) }) {
                        AppChipFlow {
                            ForEach(parts.indices, id: \.self) { index in
                                let part = parts[index]
                                if meta.flag("relativeScheduleDates"), ["start", "due"].contains(part.text("kind")) {
                                    HStack(spacing: 4) {
                                        Image(systemName: part.text("kind") == "start" ? "arrow.right" : "calendar")
                                            .font(.system(size: 12)).foregroundStyle(scheduleIconColor(part)).accessibilityHidden(true)
                                        Text(metadata([part])).rnFont(12, .medium)
                                    }
                                    .accessibilityElement(children: .ignore)
                                    .accessibilityLabel(part.text("accessibilityLabel"))
                                } else if part.text("kind") == "checklist", hasInlineChecklist {
                                    Button {
                                        beforeAction?()
                                        checklistInputFocused = false
                                        checklistExpanded.toggle()
                                        if checklistExpanded { loadInlineChecklist() }
                                        else { cancelInlineChecklistRead() }
                                    } label: {
                                        HStack(spacing: 4) {
                                            Image(systemName: "checklist").font(.system(size: 13)).accessibilityHidden(true)
                                            Text(metadata([part])).rnFont(12, .medium)
                                            Image(systemName: checklistExpanded ? "chevron.up" : "chevron.down").font(.system(size: 10))
                                        }
                                        .frame(minHeight: 44).contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain).modifier(ModelDisabled { onSelection != nil || !model.inlineChecklistEnabled(row, shown: true, surface: listSurface) })
                                    .accessibilityValue(checklistExpanded ? model.label("common.close") : model.label("common.open"))
                                    .accessibilityIdentifier("task-inline-checklist-" + row.text("id"))
                                } else if part.text("kind") == "completed", row.text("status") == "done", let onCompletedAt {
                                    Button {
                                        beforeAction?()
                                        onCompletedAt(row)
                                    } label: {
                                        Text(metadata([part])).rnFont(12, .medium).frame(minHeight: 44).contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain).modifier(ModelDisabled { model.busyShown || model.retryNeeded || readOnly || row.flag("readOnly") })
                                    .accessibilityLabel(model.label("task.editCompletedAt"))
                                    .accessibilityIdentifier("task-completed-at-" + row.text("id"))
                                } else if part.text("kind") == "project", !part.text("projectId").isEmpty, let onProject {
                                    Button {
                                        beforeAction?()
                                        onProject(["id": part.text("projectId"),
                                                   "title": row.text("projectTitle").isEmpty ? part.text("text") : row.text("projectTitle")])
                                    } label: {
                                        Text(metadata([part])).rnFont(12, .medium).frame(minHeight: 44).contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain).modifier(ModelDisabled { model.busyShown || model.retryNeeded })
                                    .accessibilityIdentifier("task-project-" + row.text("id") + "-" + part.text("projectId"))
                                } else if ["context", "tag"].contains(part.text("kind")), let onToken {
                                    Button {
                                        beforeAction?()
                                        onToken(part.text("text"))
                                    } label: {
                                        Text(metadata([part])).rnFont(12, .medium).frame(minHeight: 44).contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
                                    .accessibilityLabel(model.label(part.text("kind") == "context" ? "task.aria.openContext" : "task.aria.openTag")
                                        .replacingOccurrences(of: "{{name}}", with: part.text("text"))
                                        .replacingOccurrences(of: "{name}", with: part.text("text")))
                                    .accessibilityIdentifier("task-token-" + row.text("id") + "-" + part.text("text"))
                                } else {
                                    Text(metadata([part])).rnFont(12, .medium).fixedSize(horizontal: false, vertical: true)
                                        .onTapGesture { openTask() }
                                }
                            }
                        }
                    } else {
                        Text(metadata(parts)).rnFont(12, .medium).fixedSize(horizontal: false, vertical: true)
                            .contentShape(Rectangle()).onTapGesture { openTask() }
                    }
                }
                if checklistExpanded && hasInlineChecklist && onSelection == nil { inlineChecklistContent }
                if !footer.isEmpty, let footerAction {
                    Button(action: footerAction) {
                        HStack(spacing: 6) {
                            AppIcon(name: "clock", size: 13)
                            Text(footer).rnFont(11, .bold)
                        }
                        .foregroundStyle(footerActionDisabled ? palette.secondary : palette.tint)
                        .padding(.horizontal, 9).padding(.vertical, 6).frame(minHeight: 32)
                        .background(palette.filter, in: RoundedRectangle(cornerRadius: 8))
                        .opacity(footerActionDisabled ? 0.7 : 1)
                    }
                    .buttonStyle(.plain).disabled(footerActionDisabled).padding(.top, 4)
                    .accessibilityLabel(footerActionLabel)
                    .accessibilityIdentifier("task-footer-action-" + row.text("id"))
                } else if !footer.isEmpty {
                    Text(footer).rnFont(12, .semibold).foregroundStyle(palette.secondary).padding(.top, 4)
                        .contentShape(Rectangle()).onTapGesture { openTask() }
                }
                if showDetails && !meta.text("ageLabel").isEmpty {
                    HStack(spacing: 4) {
                        Image(systemName: "hourglass").font(.system(size: 11)).accessibilityHidden(true)
                        Text(meta.text("ageLabel")).rnFont(12)
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(meta.text("ageLabel"))
                    .accessibilityIdentifier("task-age-" + row.text("id"))
                    .foregroundStyle(palette.secondary)
                    .onTapGesture { openTask() }
                    .accessibilityAction { openTask() }
                }
            }
            .frame(minHeight: 44).contentShape(Rectangle())
            if !hideStatusBadge && !meta.text("statusLabel").isEmpty {
                Button {
                    model.withSettledRow(row) { openRowStatusMenu($0) }
                } label: {
                    AppIcon(name: statusIconName(row.text("status")), size: 20).foregroundStyle(statusColor).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { [statusBlocked = row.flag("readOnly") || readOnly || onSelection != nil || statusOptionsTask != nil] in
                    model.busyShown || model.retryNeeded || model.taskStatusMenuPresented || statusBlocked
                })
                .accessibilityLabel(model.label("task.aria.changeStatus").replacingOccurrences(of: "{{status}}", with: meta.text("statusLabel")))
                .accessibilityHint(model.label("task.aria.changeStatusHint"))
                .accessibilityIdentifier("task-status-" + row.text("id"))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 10).padding(.horizontal, 16)
        .modifier(OpenTaskFill(model: model, palette: palette, id: row.text("id"), radius: 14))
        .background(focusHighlight ? palette.focusRowFill(increasedContrast: colorSchemeContrast == .increased) : .clear,
                    in: RoundedRectangle(cornerRadius: 14))
        .background(sequenceAvailable && !focusHighlight ? palette.sequenceCueFill : palette.row, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(focusHighlight ? palette.tint : sequenceAvailable ? palette.sequenceCueBorder : palette.border,
                                                           lineWidth: focusHighlight ? palette.focusRowBorderWidth(increasedContrast: colorSchemeContrast == .increased) : 1))
        .modifier(OpenTaskMark(model: model, palette: palette, id: row.text("id"), radius: 14, open: openTask))
        .modifier(TaskRowSwipeTray(host: swipeHost, actions: swipeActions, identity: displayedSwipeIdentity,
            rowID: row.text("id"), palette: palette, enabled: swipeCandidate,
            closeGeneration: swipeCloseGeneration, layoutDirection: hostLayoutDirection, activate: activateSwipe,
            admission: model, admissionSurface: listSurface))
        .overlay(alignment: .leading) {
            if !meta.text("priority").isEmpty {
                RoundedRectangle(cornerRadius: 2)
                    .fill(palette.priorityColor(model.theme, meta.text("priority")))
                    .frame(width: 3).padding(.vertical, 8).padding(.leading, 6)
            }
        }
        .environment(\.layoutDirection, meta.text("textDirection") == "rtl" ? .rightToLeft : .leftToRight)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(meta.text("accessibilityLabel"))
        .modifier(TaskCardSelectionLongPress(identity: row.text("id"), host: swipeHost, enabled: onSelectionStart != nil, action: {
            recordStackSelectionPress()
            onSelectionStart?(row)
        }))
        .confirmationDialog(defaultStatusMenu ? statusOptions.text("title") : (onStatusOptions == nil ? meta.text("statusLabel") : statusOptions.text("title")),
                            isPresented: Binding(get: { statusMenu }, set: {
                                statusMenu = $0; model.navigationReplayLocalCover(navigationReplayCoverID, presented: $0)
                            }), titleVisibility: .visible) {
            if let onStatusChange {
                let statusRows = statusOptions.objects("options")
                ForEach(statusRows.indices, id: \.self) { index in
                    let option = statusRows[index]
                    Button((option.flag("selected") ? "✓ " : "") + option.text("label")) {
                        onStatusChange(statusRow, option.text("status"))
                    }
                        .disabled(model.busy || model.retryNeeded || readOnly || statusRow.flag("readOnly"))
                        .accessibilityAddTraits(option.flag("selected") ? .isSelected : [])
                        .accessibilityIdentifier("done-status-" + option.text("status"))
                }
            } else {
                let statusRows = statusOptions.objects("options")
                ForEach(statusRows.indices, id: \.self) { index in
                    let option = statusRows[index]
                    Button((option.flag("selected") ? "✓ " : "") + option.text("label")) {
                        selectDefaultStatus(option)
                    }
                    .disabled(model.busy || model.retryNeeded || readOnly || onSelection != nil || statusRow.flag("readOnly")
                              || option.flag("selected") || !model.rowQuickStatusMenuCurrent(navigationReplayCoverID, row: statusRow))
                    .accessibilityAddTraits(option.flag("selected") ? .isSelected : [])
                    .accessibilityIdentifier(option.text("status") == "done" ? "task-complete" : "task-status-" + option.text("status"))
                }
                if !checklistMoveEntry.isEmpty {
                    Button(checklistMoveEntry.text("title")) {
                        beforeAction?()
                        model.openTaskChecklistMove(statusRow, entry: checklistMoveEntry, presentation: navigationReplayCoverID)
                    }
                    .disabled(model.busy || model.retryNeeded || readOnly || onSelection != nil || statusRow.flag("readOnly")
                              || !model.rowQuickStatusMenuCurrent(navigationReplayCoverID, row: statusRow))
                    .accessibilityIdentifier("task-add-to-checklist")
                }
                if model.rowTaskBackdateAvailable(statusRow, presentation: navigationReplayCoverID) {
                    Button(model.label("task.completedAtPromptTitle")) {
                        beforeAction?()
                        model.openRowTaskBackdate(statusRow, presentation: navigationReplayCoverID)
                    }
                    .disabled(model.busy || model.retryNeeded || readOnly || onSelection != nil || statusRow.flag("readOnly")
                              || !model.rowTaskBackdateAvailable(statusRow, presentation: navigationReplayCoverID))
                    .accessibilityIdentifier("task-status-completion-time")
                }
                if let onMoveToSection, !moveToSectionLabel.isEmpty {
                    Button(moveToSectionLabel) { onMoveToSection() }
                        .disabled(model.busy || model.retryNeeded || readOnly || row.flag("readOnly")
                                  || model.somedayMoveUndoAwaitingRefresh || model.somedayMoveUndoError != nil)
                        .accessibilityIdentifier("task-move-section-" + row.text("id"))
                }
            }
            if model.rowTaskDatesAvailable(statusRow, presentation: navigationReplayCoverID) {
                Button(model.label("filters.taskDates")) {
                    beforeAction?()
                    model.openRowTaskDates(statusRow, presentation: navigationReplayCoverID)
                }
                .disabled(model.busy || model.retryNeeded || readOnly || onSelection != nil || statusRow.flag("readOnly")
                          || !model.rowTaskDatesAvailable(statusRow, presentation: navigationReplayCoverID))
                .accessibilityIdentifier("task-status-dates")
            }
            if model.rowTaskDestinationAvailable(statusRow, presentation: navigationReplayCoverID) {
                Button(model.label("task.moveToProjectOrArea")) {
                    beforeAction?()
                    model.openRowTaskDestination(statusRow, presentation: navigationReplayCoverID)
                }
                .disabled(model.busy || model.retryNeeded || readOnly || onSelection != nil || statusRow.flag("readOnly")
                          || !model.rowTaskDestinationAvailable(statusRow, presentation: navigationReplayCoverID))
                .accessibilityIdentifier("task-status-destination")
            }
            Button(model.label("task.copyTaskLink")) { model.copyTaskReference(row.text("id"), link: true) }
                .accessibilityIdentifier("task-copy-link-" + row.text("id"))
            Button(model.label("task.copyTaskId")) { model.copyTaskReference(row.text("id"), link: false) }
                .accessibilityIdentifier("task-copy-id-" + row.text("id"))
            Button(model.label("common.cancel"), role: .cancel) {}
        }
        .onChange(of: statusMenu) {
            model.taskStatusMenuPresented = $0
            model.navigationReplayLocalCover(navigationReplayCoverID, presented: $0)
            if !$0 {
                model.retireRowTaskDestinationMenu(navigationReplayCoverID)
                model.retireRowTaskDatesMenu(navigationReplayCoverID)
                if defaultStatusMenu { model.retireRowQuickStatusOptions(navigationReplayCoverID) }
            }
        }
        .onChange(of: displayedContext + ":" + row.text("id")) { _ in resetInlineChecklist(); retireDefaultStatusMenu() }
        .onChange(of: InlineChecklistRevision(row: row)) { current in
            retireDefaultStatusMenu()
            if checklistInputFocused { checklistRefocus = true }
            if checklistExpanded { loadInlineChecklist(displayed: current.row) }
        }
        .onChange(of: onSelection != nil) { selecting in
            if selecting { resetInlineChecklist(); retireDefaultStatusMenu() }
        }
        .onDisappear {
            resetInlineChecklist()
            retireDefaultStatusMenu()
            model.retireRowTaskDestinationMenu(navigationReplayCoverID)
            model.retireRowTaskDatesMenu(navigationReplayCoverID)
            model.navigationReplayLocalCover(navigationReplayCoverID, presented: false)
            let ownsMenu = statusMenu || statusOptionsTask != nil
            statusOptionsTask?.cancel()
            if ownsMenu { model.taskStatusMenuPresented = false }
        }
    }

    private func activateSwipe(_ action: CoreObject, identity: String) {
        if model.heldWhileBusy({ activateSwipe(action, identity: identity) }) { return }
        if model.heldForOpenTask(reopeningFirst: true, { model in performSwipe(action, displayed: model.settledRow(row)) }) { return }
        let actions = swipeActions
        guard identity == swipeReadIdentity, swipeEnabled, action.flag("enabled"),
              (actions.objects("swipeRight") + actions.objects("swipeLeft")).contains(where: {
                  NSDictionary(dictionary: $0).isEqual(to: action)
              }) else { return }
        performSwipe(action, displayed: row)
    }

    private func performSwipe(_ action: CoreObject, displayed: CoreObject) {
        guard let activation = model.captureTaskRowSwipeActivation(displayed) else { return }
        swipeCloseGeneration += 1
        if action.text("id") == "organize" {
            if let onSwipeOrganize {
                beforeAction?()
                guard model.taskRowSwipeActivationCurrent(activation, row: displayed) else { return }
                onSwipeOrganize(displayed)
            }
            else { openRowStatusMenu(displayed, activation: activation) }
            return
        }
        beforeAction?()
        guard model.taskRowSwipeActivationCurrent(activation, row: displayed) else { return }
        switch action.text("id") {
        case "done": Task { await model.completeTaskRowSwipe(displayed, activation: activation) }
        case "focus": Task { await model.focusRowTask(displayed, focused: !action.flag("focused"), activation: activation) }
        case "dates": model.openRowTaskDatesFromSwipe(displayed)
        case "delete":
            resetInlineChecklist()
            if let onSwipeDelete { onSwipeDelete(displayed) }
            else { Task { await model.deleteRowTask(displayed, activation: activation) } }
        case "restore", "next":
            guard !action.text("status").isEmpty else { return }
            if let onSwipeNext { onSwipeNext(displayed) }
            else if let onStatusChange { onStatusChange(displayed, action.text("status")) }
            else { Task { await model.changeTaskRowSwipeStatus(displayed, status: action.text("status"), activation: activation) } }
        default: break
        }
    }

    private func openRowStatusMenu(_ displayed: CoreObject, activation: CoreModel.TaskRowSwipeActivation? = nil) {
        guard !model.taskStatusMenuPresented, onSelection == nil, !readOnly, !displayed.flag("readOnly"),
              model.taskRowSwipeRowCurrent(displayed) else { return }
        beforeAction?()
        if let activation, !model.taskRowSwipeActivationCurrent(activation, row: displayed) { return }
        model.taskStatusMenuPresented = true
        model.retainRowTaskDestinationMenu(displayed, presentation: navigationReplayCoverID)
        model.retainRowTaskDatesMenu(displayed, presentation: navigationReplayCoverID)
        if let onStatusOptions {
            let identity = checklistIdentity, readID = UUID()
            defaultStatusReadID = readID; statusRow = displayed
            statusOptionsTask = Task {
                defer { if defaultStatusReadID == readID { statusOptionsTask = nil } }
                if let options = await onStatusOptions(displayed) {
                    guard !Task.isCancelled, defaultStatusReadID == readID, identity == checklistIdentity,
                          onSelection == nil, !readOnly, model.taskRowSwipeRowCurrent(displayed) else { return }
                    statusOptions = options
                    statusMenu = true; model.navigationReplayLocalCover(navigationReplayCoverID, presented: true)
                } else if defaultStatusReadID == readID, identity == checklistIdentity {
                    model.retireRowTaskDestinationMenu(navigationReplayCoverID)
                    model.retireRowTaskDatesMenu(navigationReplayCoverID)
                    model.taskStatusMenuPresented = false
                }
            }
        } else { readDefaultStatusOptions(displayed) }
    }

    private func readDefaultStatusOptions(_ displayed: CoreObject) {
        let identity = checklistIdentity, readID = UUID()
        defaultStatusReadID = readID; defaultStatusMenu = true
        statusRow = displayed; statusOptions = [:]; checklistMoveEntry = [:]
        statusOptionsTask = Task {
            var presented = false
            defer {
                if defaultStatusReadID == readID {
                    statusOptionsTask = nil
                    if !presented {
                        model.retireRowQuickStatusOptions(navigationReplayCoverID)
                        model.retireRowTaskDestinationMenu(navigationReplayCoverID)
                        model.retireRowTaskDatesMenu(navigationReplayCoverID)
                        model.taskStatusMenuPresented = false
                    }
                }
            }
            if let options = await model.readRowQuickStatusOptions(displayed, presentation: navigationReplayCoverID) {
                guard !Task.isCancelled, defaultStatusReadID == readID, identity == checklistIdentity,
                      onSelection == nil, !readOnly, model.rowQuickStatusMenuCurrent(navigationReplayCoverID, row: displayed) else { return }
                guard let entry = await model.readTaskChecklistMoveEntry(displayed, presentation: navigationReplayCoverID),
                      !Task.isCancelled, defaultStatusReadID == readID, identity == checklistIdentity,
                      onSelection == nil, !readOnly, model.rowQuickStatusMenuCurrent(navigationReplayCoverID, row: displayed) else { return }
                checklistMoveEntry = entry
                statusOptions = options; presented = true
                statusMenu = true; model.navigationReplayLocalCover(navigationReplayCoverID, presented: true)
            }
        }
    }

    private func selectDefaultStatus(_ option: CoreObject) {
        guard !option.flag("selected"), onSelection == nil, !readOnly, !statusRow.flag("readOnly"),
              model.rowQuickStatusMenuCurrent(navigationReplayCoverID, row: statusRow) else { return }
        beforeAction?()
        let displayed = statusRow
        if option.text("status") == "done" {
            model.retireRowQuickStatusOptions(navigationReplayCoverID)
            model.taskStatusMenuPresented = false
            Task { await model.complete(displayed.text("id"), taskRevision: displayed.text("taskRevision")) }
        } else {
            model.changeRowQuickStatus(displayed, options: statusOptions, status: option.text("status"), presentation: navigationReplayCoverID)
        }
    }

    private func retireDefaultStatusMenu() {
        guard defaultStatusMenu else { return }
        let ownsMenu = statusMenu || statusOptionsTask != nil
        defaultStatusReadID = UUID(); statusOptionsTask?.cancel(); statusOptionsTask = nil
        model.retireRowQuickStatusOptions(navigationReplayCoverID)
        model.retireRowTaskDestinationMenu(navigationReplayCoverID)
        model.retireRowTaskDatesMenu(navigationReplayCoverID)
        statusMenu = false; defaultStatusMenu = false; statusOptions = [:]; checklistMoveEntry = [:]
        if ownsMenu { model.taskStatusMenuPresented = false }
    }

    private struct InlineChecklistEntry: Identifiable {
        let value: CoreObject
        var id: Data { Data(value.text("id").utf8) }
    }

    private struct InlineChecklistRevision: Equatable {
        let row: CoreObject
        static func == (lhs: Self, rhs: Self) -> Bool { lhs.row.text("taskRevision") == rhs.row.text("taskRevision") }
    }

    private var inlineChecklistContent: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(NativeChecklistHideDone.visible(checklistSection.objects("items"), hideDone: model.checklistHideDone).map { InlineChecklistEntry(value: $0) }) { item in
                let entry = item.value
                let completed = model.inlineChecklistTicks[row.text("id")]?.completed(entry.text("id")) ?? entry.flag("completed")
                Button {
                    beforeAction?(); checklistInputFocused = false
                    model.queueInlineChecklistTick(entry.text("id"), completed: !completed, taskID: row.text("id"))
                } label: {
                    HStack(alignment: .top, spacing: 8) {
                        NativeMarkdownChecklistMarker(bullet: false, completed: completed, palette: palette)
                            .frame(width: 44, height: 44)
                        Text(NativeMarkdownInline.attributedText(entry.objects("inline"), labels: checklistView.object("markdownLabels"), palette: palette))
                            .rnFont(14).fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .transformEnvironment(\.isEnabled) { enabled in
                    enabled = checklistTicksSaving ? checklistAcceptsNextTick : enabled && checklistWritable
                }
                .accessibilityLabel(entry.text("title"))
                .accessibilityValue(model.label(completed ? "status.done" : "status.active"))
                .accessibilityAddTraits(completed ? .isSelected : [])
                .accessibilityIdentifier("task-inline-checklist-toggle-" + row.text("id") + "-" + entry.text("id"))
            }
            if !checklistSection.objects("items").isEmpty {
                ChecklistDoneToggle(model: model, palette: palette,
                                    done: meta.objects("parts").first { $0.text("kind") == "checklist" }?.number("completed") ?? 0,
                                    size: 11, identifier: "task-inline-checklist-hide-done-" + row.text("id"))
            }
            if checklistReadTask != nil && checklistView.isEmpty {
                Text(model.label("common.loading")).rnFont(14).foregroundStyle(palette.secondary)
            }
            if let checklistError {
                Text(checklistError).rnFont(14).foregroundStyle(palette.secondary)
                Button(model.label("common.retry")) { beforeAction?(); loadInlineChecklist() }
                    .buttonStyle(.plain).frame(minHeight: 44).disabled(!model.inlineChecklistEnabled(row, surface: listSurface))
            }
            if checklistSection.objects("items").count < checklistSection.number("total") {
                Button(model.label("common.more")) {
                    beforeAction?(); checklistInputFocused = false
                    loadInlineChecklist(more: true)
                }
                .buttonStyle(.plain).frame(minHeight: 44).disabled(checklistReadTask != nil || !model.inlineChecklistEnabled(row, surface: listSurface))
            }
            if !readOnly && !row.flag("readOnly") && !checklistView.flag("readOnly"), !checklistSection.object("add").isEmpty {
                let add = checklistSection.object("add")
                TextField("+ " + add.text("label"), text: ReturnKeySubmit.binding(
                    get: { checklistInput }, set: { checklistInput = $0 }, submit: submitInlineChecklistInput), axis: .vertical)
                    .rnFont(14).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .focused($checklistInputFocused).submitLabel(.done)
                    .accessibilityLabel(add.text("label"))
                    .onChange(of: checklistInputFocused) { focused in if focused { checklistRefocus = false } }
                    .onAppear {
                        showRefusedChecklistItem()
                        if checklistRefocus { Task { checklistInputFocused = true } }
                    }
                    .onChange(of: model.inlineChecklistQueues[row.text("id")]?.refused) { showRefusedChecklistItem() }
                    .accessibilityIdentifier("task-inline-checklist-input-" + row.text("id"))
                    .disabled(!(checklistTicksSaving ? checklistAcceptsNextTick : checklistWritable) && !checklistInputFocused && !checklistRefocus)
            }
        }
        .padding(.top, 4)
        .onChange(of: model.busy) { busy in
            if !busy && checklistExpanded && checklistReadTask == nil
                && checklistView.text("taskRevision") != row.text("taskRevision") && model.inlineChecklistEnabled(row) {
                loadInlineChecklist()
            }
        }
    }

    private func submitInlineChecklistInput() {
        let typed = checklistInput
        guard !typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        checklistRefocus = true
        beforeAction?()
        checklistInput = ""
        model.queueInlineChecklistItem(typed, taskID: row.text("id"))
        showRefusedChecklistItem()
        Task { checklistInputFocused = true }
    }

    private func showRefusedChecklistItem() {
        checklistInput = model.inlineChecklistField(checklistInput, taskID: row.text("id"))
    }

    private func loadInlineChecklist(more: Bool = false, displayed current: CoreObject? = nil) {
        cancelInlineChecklistRead()
        let readID = UUID(), identity = checklistIdentity, context = model.taskCardPresentationContext, displayed = current ?? row
        let previous = more ? checklistView : nil
        checklistReadID = readID; checklistError = nil
        checklistReadTask = Task {
            defer { if checklistReadID == readID { checklistReadTask = nil } }
            do {
                let view = try await model.readInlineChecklist(displayed, context: context, previous: previous)
                guard !Task.isCancelled, checklistReadID == readID, checklistExpanded, identity == checklistIdentity else { return }
                checklistView = view
                model.inlineChecklistShown(taskID: row.text("id"))
            } catch is CancellationError {} catch {
                guard !Task.isCancelled, checklistReadID == readID, checklistExpanded, identity == checklistIdentity else { return }
                checklistError = model.userMessage(error)
            }
        }
    }

    private func cancelInlineChecklistRead() {
        checklistReadID = UUID(); checklistReadTask?.cancel(); checklistReadTask = nil
    }

    private func resetInlineChecklist() {
        cancelInlineChecklistRead(); checklistExpanded = false; checklistView = [:]
        checklistInput = ""; checklistError = nil; checklistInputFocused = false; checklistRefocus = false
    }

    private var selectionPressJustStarted: Bool { Date().timeIntervalSince(selectionPressStartedAt) < 1.5 }

    private func recordStackSelectionPress() {
        guard swipeHost == .local else { return }
        if #available(iOS 18.0, *) { return }
        selectionPressStartedAt = Date()
    }

    private func openTask() {
        if selectionPressJustStarted { return }
        if let onSelection { onSelection(row); return }
        beforeAction?()
        Task { await model.openTask(row.text("id")) }
    }

    private func openDescriptionURL(_ url: URL) -> OpenURLAction.Result {
        guard model.workspaceAdmissionsOpen else { return .discarded }
        if let asked = NativeMarkdownInline.askedTarget(url, runs: meta.object("description").objects("inline")) {
            model.askExternalLink(asked.text("href"), type: asked.text("linkType"), surface: "markdown")
            return .handled
        }
        if url.scheme == "mindwtr-native-row", url.host == "reference",
           let index = Int(url.lastPathComponent),
           url.absoluteString == "mindwtr-native-row://reference/\(index)" {
            let runs = meta.object("description").objects("inline")
            guard runs.indices.contains(index), runs[index].text("type") == "link" else { return .discarded }
            let target = runs[index].object("target")
            beforeAction?()
            if target.text("kind") == "task" {
                Task { await model.openTask(target.text("id"), descriptionSourceID: row.text("id")) }
            } else if target.text("kind") == "project" {
                Task { await model.openProject(["id": target.text("id")],
                                               descriptionSourceID: row.text("id")) }
            } else { return .discarded }
            return .handled
        }
        if let scheme = url.scheme?.lowercased(), NativeMarkdownLinkURL.appSchemes.contains(scheme),
           let original = NativeMarkdownLinkURL.originalHref(url, runs: meta.object("description").objects("inline")) {
            Task {
                await NativeNoteAppLink.open(original, surface: "markdown", admission: { model.workspaceAdmissionsOpen }) { opened in
                    await model.recordNoteAppHandoff(opened ? "opened" : "failed", surface: "markdown", scheme: scheme)
                    if !opened { NativeNoteAppLink.showFailure(original, labels: model.strings, admission: { model.workspaceAdmissionsOpen }) }
                }
            }
            return .handled
        }
        return NativeMarkdownLinkURL.systemSchemes.contains(url.scheme?.lowercased() ?? "") ? .systemAction : .discarded
    }

    private var focusBlockedReason: String {
        row.flag("isFocusedToday") ? "" : row.text("focusBlockedLabel")
    }

    private var titleContent: some View {
        HStack(spacing: 8) {
            Text(row.text("title")).rnFont(16, .medium)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading).layoutPriority(1)
                .frame(minHeight: 44).contentShape(Rectangle()).onTapGesture { openTask() }
                .accessibilityIdentifier("task-title-" + row.text("id"))
                .modifier(OpenTaskTrait(model: model, id: row.text("id")))
                .accessibilityAction { openTask() }
            if !showDetails && !meta.text("descriptionPreview").isEmpty {
                Image(systemName: "text.alignleft").font(.system(size: 12)).foregroundStyle(palette.secondary)
                    .accessibilityLabel(model.label("taskEdit.descriptionLabel"))
                    .accessibilityIdentifier("task-description-cue-" + row.text("id"))
            }
            if !showDetails, let recurrence = meta.objects("parts").first(where: { $0.text("kind") == "recurrence" }) {
                Image(systemName: "repeat").font(.system(size: 12)).foregroundStyle(palette.secondary)
                    .accessibilityLabel(model.label("taskEdit.recurrenceLabel")).accessibilityValue(recurrence.text("text"))
                    .accessibilityIdentifier("task-recurrence-cue-" + row.text("id"))
            }
            if focusStarShown {
                Button {
                    beforeAction?()
                    model.withSettledRow(row) { settled in Task { await model.setTaskFocus(settled) } }
                } label: {
                    AppFocusStar(focused: row.flag("isFocusedToday"), palette: palette, size: 20)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { [blocked = !focusBlockedReason.isEmpty] in
                    blocked || !model.taskFocusInputEnabled(row, shown: true, surface: listSurface)
                })
                .accessibilityLabel(focusBlockedReason.isEmpty
                    ? model.label(row.flag("isFocusedToday") ? "agenda.removeFromFocus" : "agenda.addToFocus")
                    : focusBlockedReason)
                .accessibilityIdentifier("task-focus-" + row.text("id"))
            }
        }
    }

    private func scheduleIconColor(_ part: CoreObject) -> Color {
        if part.text("kind") == "due" && part.text("tone") == "overdue" { return palette.danger }
        if part.text("kind") == "due" && part.text("tone") == "dueSoon" { return palette.warning }
        return palette.secondary
    }

    private func metadata(_ parts: [CoreObject]) -> AttributedString {
        var result = AttributedString()
        for (index, part) in parts.enumerated() {
            if index > 0 { result += AttributedString("   ") }
            let kind = part.text("kind")
            if kind == "project" || kind == "area" {
                var dot = AttributedString("● ")
                dot.foregroundColor = palette.einkSafe(part.text("dotColor").isEmpty ? palette.tint : Color(hex: part.text("dotColor")))
                result += dot
            }
            var text = AttributedString(part.text("text") + (part.number("overflowCount") > 0 ? " +\(part.number("overflowCount"))" : ""))
            if kind == "context" { text.foregroundColor = palette.contextText }
            else if kind == "assignedTo" {
                text.foregroundColor = palette.text
                text.swiftUI.font = .system(size: assignedToFontSize, weight: .semibold)
            }
            else if kind == "due" && part.text("tone") == "overdue" { text.foregroundColor = palette.danger }
            else if kind == "dateIssue" || kind == "projectDeadline" || (kind == "due" && part.text("tone") == "dueSoon") { text.foregroundColor = palette.warning }
            else { text.foregroundColor = palette.secondary }
            result += text
        }
        return result
    }
}

struct TaskFocusNotice: View {
    let model: CoreModel
    let palette: AppPalette

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                Text(model.taskFocusNotice.text("title")).rnFont(14, .semibold)
                Text(model.taskFocusNotice.text("message")).rnFont(13)
                    .accessibilityIdentifier("task-focus-blocked")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button { model.dismissTaskFocusNotice() } label: {
                Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel(model.label("common.close"))
        }
        .foregroundStyle(palette.warning).padding(.horizontal, 16).padding(.vertical, 8)
        .background(palette.card)
    }
}

struct FailureBanner: View {
    let model: CoreModel
    let palette: AppPalette

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(model.error ?? model.inboxBulkRetryError ?? "").rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                .accessibilityIdentifier("persistence-error")
            Button { Task { await model.retry() } } label: {
                Text(model.label("common.retry").isEmpty ? "Retry" : model.label("common.retry"))
                    .rnFont(14, .semibold).frame(minHeight: 44).contentShape(Rectangle())
            }
            .modifier(ModelDisabled { model.busyShown })
            .accessibilityIdentifier("persistence-retry")
            #if DEBUG && (targetEnvironment(simulator) || NATIVE_DEVICE_TEST)
            .accessibilityValue(model.settingsAIGeminiRetryFixtureValue)
            #endif
            DiagnosticsFailureAction(model: model, palette: palette)
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(16)
        .background(palette.card)
    }
}


struct DiagnosticsFailureAction: View {
    let model: CoreModel
    let palette: AppPalette
    @State private var diagnosticsOwner = UUID()
    @State private var diagnosticsPresented = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if model.cachedFailureDiagnosticsAvailable {
                Button {
                    diagnosticsPresented = model.openCachedFailureDiagnostics(owner: diagnosticsOwner)
                } label: {
                    Text(model.diagnosticsLabels.text("title")).rnFont(14, .semibold)
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("persistence-diagnostics")
            }
        }
        .sheet(isPresented: $diagnosticsPresented, onDismiss: {
            model.closeDiagnostics(owner: diagnosticsOwner)
        }) {
            VStack(spacing: 0) {
                HStack {
                    Text(model.diagnosticsLabels.text("title")).rnFont(20, .bold)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button(model.label("common.close")) {
                        model.closeDiagnostics(owner: diagnosticsOwner)
                        diagnosticsPresented = false
                    }
                    .frame(minWidth: 44, minHeight: 44).accessibilityIdentifier("diagnostics-close")
                }
                .padding(.horizontal, 16).foregroundStyle(palette.text).background(palette.card)
                DiagnosticsCard(model: model, palette: palette, owner: diagnosticsOwner)
            }
            .accessibilityAction(.escape) {
                model.closeDiagnostics(owner: diagnosticsOwner)
                diagnosticsPresented = false
            }
        }
        .onChange(of: model.diagnosticsSession) { session in
            if session == nil || model.diagnosticsOwner != diagnosticsOwner { diagnosticsPresented = false }
        }
    }
}

struct ReorderToggle: View {
    let palette: AppPalette
    let labels: CoreObject
    let identifier: String
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 4) {
                Path { path in
                    for x in [9.0, 15.0] {
                        for y in [5.0, 12.0, 19.0] {
                            path.addEllipse(in: CGRect(x: x - 1, y: y - 1, width: 2, height: 2))
                        }
                    }
                }
                .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                .frame(width: 24, height: 24).scaleEffect(15.0 / 24).frame(width: 15, height: 15)
                .accessibilityHidden(true)
                Text(labels.text("label")).rnFont(11, .bold, maxScale: 1.2)
            }
            .foregroundStyle(palette.secondary).frame(minHeight: 44).padding(.horizontal, 6).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(labels.text("screenHint"))
        .accessibilityIdentifier(identifier)
    }
}

private struct FocusOrderItem: Identifiable {
    let row: CoreObject
    var id: String { row.text("id") }
}


private struct ReferenceProjectNextActionPrompt: View {
    let model: CoreModel
    let palette: AppPalette
    @Environment(\.windowLayout) private var windowLayout
    private let prefix = "reference-project-next-action"
    private var options: CoreObject { model.referenceProjectNextActionOptions }

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: windowLayout.panelAlignment) {
                Color.black.opacity(0.35).ignoresSafeArea()
                    .onTapGesture { model.dismissReferenceProjectNextAction() }
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 12) {
                    if !options.isEmpty {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 12) {
                                Text(options.text("title")).rnFont(18, .bold).accessibilityAddTraits(.isHeader)
                                    .accessibilityIdentifier(prefix + "-title")
                                Text(options.text("description")).rnFont(14).fixedSize(horizontal: false, vertical: true)
                                    .accessibilityIdentifier(prefix + "-description")
                                if !model.referenceProjectNextActionCandidates.isEmpty {
                                    Text(model.label("projects.nextActionPromptChooseExisting")).rnFont(14, .semibold)
                                    ForEach(Array(model.referenceProjectNextActionCandidates.enumerated()), id: \.offset) { index, candidate in
                                        Button {
                                            Task { await model.performReferenceProjectNextAction("choose", candidate: candidate) }
                                        } label: {
                                            VStack(alignment: .leading, spacing: 4) {
                                                Text(candidate.text("title")).fixedSize(horizontal: false, vertical: true)
                                                Text(candidate.text("statusLabel")).rnFont(12).foregroundStyle(palette.secondary)
                                            }
                                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain).disabled(!model.referenceProjectNextActionControlsEnabled)
                                        .accessibilityIdentifier(prefix + "-candidate-" + String(index))
                                    }
                                }
                                if options.object("candidates").flag("hasMore") {
                                    Button {
                                        Task { await model.readReferenceProjectNextAction(more: true) }
                                    } label: {
                                        Text(model.label("common.more")).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                                    }
                                    .disabled(!model.referenceProjectNextActionControlsEnabled).accessibilityIdentifier(prefix + "-more")
                                }
                                Text(model.label("projects.nextActionPromptAddNew")).rnFont(14, .semibold)
                                TextField(options.object("input").text("placeholder"), text: Binding(
                                    get: { model.referenceProjectNextActionText }, set: model.updateReferenceProjectNextActionText))
                                    .textFieldStyle(.roundedBorder).frame(minHeight: 44)
                                    .disabled(model.referenceProjectNextActionPending || model.busy)
                                    .accessibilityIdentifier(prefix + "-input")
                                actionButton(options.object("input").text("addLabel"), suffix: "add", enabled: model.referenceProjectNextActionCanSave) {
                                    await model.performReferenceProjectNextAction("add")
                                }
                                actionButton(options.object("input").text("saveAndEditLabel"), suffix: "save-edit", enabled: model.referenceProjectNextActionCanSave) {
                                    await model.performReferenceProjectNextAction("add", openAfterSave: true)
                                }
                                if !options.object("completeProject").isEmpty {
                                    actionButton(options.object("completeProject").text("label"), suffix: "complete-project") {
                                        await model.performReferenceProjectNextAction("completeProject")
                                    }
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .scrollDismissesKeyboard(.interactively)
                        .accessibilityIdentifier(prefix + "-scroll")
                    }
                    if model.referenceProjectNextActionReading { ProgressView().accessibilityLabel(model.label("common.loading")) }
                    if let error = model.referenceProjectNextActionError {
                        Text(error).rnFont(13).foregroundStyle(palette.danger).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier(prefix + "-error")
                        Button {
                            Task {
                                if model.referenceProjectNextActionPending { await model.retry() }
                                else { await model.readReferenceProjectNextAction() }
                            }
                        } label: {
                            Text(model.label("common.retry")).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                        }
                        .disabled(model.busy || model.referenceProjectNextActionReading)
                        .accessibilityIdentifier(prefix + (model.referenceProjectNextActionPending ? "-retry" : "-read-retry"))
                    }
                    Button { model.dismissReferenceProjectNextAction() } label: {
                        Text(options.object("skip").text("label").isEmpty ? model.label("common.cancel") : options.object("skip").text("label"))
                            .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                    }
                    .disabled(model.busy || model.referenceProjectNextActionPending).accessibilityIdentifier(prefix + "-skip")
                }
                .rnFont(14).padding(16)
                .frame(maxWidth: windowLayout.panelWidth, maxHeight: geometry.size.height * 0.94, alignment: .topLeading)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 20))
                .overlay(RoundedRectangle(cornerRadius: 20).stroke(palette.border)
                    .allowsHitTesting(false).accessibilityHidden(true))
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(prefix + "-prompt")
        .accessibilityAction(.escape) { model.dismissReferenceProjectNextAction() }
    }

    private func actionButton(_ title: String, suffix: String, enabled: Bool = true, action: @escaping () async -> Void) -> some View {
        Button { Task { await action() } } label: {
            Text(title).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        .disabled(!model.referenceProjectNextActionControlsEnabled || !enabled)
        .accessibilityIdentifier(prefix + "-" + suffix)
    }
}

private struct TaskListSortPanel: View {
    let model: CoreModel
    let palette: AppPalette
    let caller: CoreModel.TaskListSortCaller
    private var prefix: String { caller.rawValue }

    private func close() {
        switch caller {
        case .inbox: model.closeInboxSort()
        case .reference: model.closeReferencePanel()
        case .contexts: model.closeContextsSort()
        }
    }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Button { close() } label: { Color.black.opacity(0.28).contentShape(Rectangle()) }
                    .buttonStyle(.plain).ignoresSafeArea().accessibilityLabel(model.label("common.close"))
                    .accessibilityIdentifier(prefix + "-sort-dismiss").disabled(model.busy || model.retryNeeded)
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 8) {
                        Text(model.label("sort.label")).rnFont(17, .bold).frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityAddTraits(.isHeader)
                        Button { close() } label: { AppIcon(name: "x", size: 20).frame(width: 44, height: 44).contentShape(Rectangle()) }
                            .buttonStyle(.plain).accessibilityLabel(model.label("common.close"))
                            .accessibilityIdentifier(prefix + "-sort-close").disabled(model.busy || model.retryNeeded)
                    }
                    .frame(minHeight: 44).padding(.bottom, 12)
                    ViewThatFits(in: .vertical) {
                        TaskListSortChoices(model: model, palette: palette, caller: caller).fixedSize(horizontal: false, vertical: true)
                        ScrollView { TaskListSortChoices(model: model, palette: palette, caller: caller) }
                            .scrollIndicatorsFlash(onAppear: true).accessibilityIdentifier(prefix + "-sort-scroll")
                    }
                }
                .padding(12).frame(maxWidth: 440, maxHeight: geometry.size.height * 0.9, alignment: .top)
                .fixedSize(horizontal: false, vertical: true)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(palette.border, lineWidth: 1))
                .padding(.horizontal, 12)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { close() }
        }
    }
}

private struct InboxGroupPanel: View {
    let model: CoreModel
    let palette: AppPalette

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Button { model.closeInboxGroup() } label: { Color.black.opacity(0.28).contentShape(Rectangle()) }
                    .buttonStyle(.plain).ignoresSafeArea().accessibilityLabel(model.label("common.close"))
                    .accessibilityIdentifier("inbox-group-dismiss").disabled(model.busy || model.retryNeeded)
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 8) {
                        Text(model.inbox.object("toolbar").object("group").text("title"))
                            .rnFont(17, .bold).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                        Button { model.closeInboxGroup() } label: {
                            AppIcon(name: "x", size: 20).frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityLabel(model.label("common.close"))
                        .accessibilityIdentifier("inbox-group-close").disabled(model.busy || model.retryNeeded)
                    }
                    .frame(minHeight: 44).padding(.bottom, 12)
                    ViewThatFits(in: .vertical) {
                        choices.fixedSize(horizontal: false, vertical: true)
                        ScrollView { choices }.accessibilityIdentifier("inbox-group-scroll")
                    }
                }
                .padding(12).frame(maxWidth: 440, maxHeight: geometry.size.height * 0.82, alignment: .top)
                .fixedSize(horizontal: false, vertical: true)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(palette.border, lineWidth: 1))
                .padding(.horizontal, 12)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { model.closeInboxGroup() }
        }
    }

    private var choices: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let error = model.inboxReadError {
                Text(error).rnFont(13).foregroundStyle(palette.danger).accessibilityIdentifier("inbox-group-error")
                Button(model.label("common.retry")) { Task { await model.retryInboxGrouping() } }
                    .frame(minHeight: 44).disabled(model.busy || model.retryNeeded)
                    .accessibilityIdentifier("inbox-group-retry")
            }
            let options = model.inbox.object("toolbar").object("group").objects("options")
            ForEach(options.indices, id: \.self) { index in
                let choice = options[index]
                Button { Task { await model.setInboxGroup(choice.text("value")) } } label: {
                    HStack(spacing: 8) {
                        Text(choice.text("label")).rnFont(15).frame(maxWidth: .infinity, alignment: .leading)
                        if choice.flag("selected") { AppIcon(name: "check", size: 16) }
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(!model.inboxGroupActionsEnabled)
                .accessibilityAddTraits(choice.flag("selected") ? .isSelected : [])
                .accessibilityIdentifier("inbox-group-" + choice.text("value"))
            }
            if model.busy { ProgressView().frame(maxWidth: .infinity).padding(12) }
        }
    }
}

private struct InboxFiltersModalContent: View {
    let model: CoreModel
    @ObservedObject var lock: AppLockController
    let palette: AppPalette

    var body: some View {
        Group {
            if lock.concealed {
                palette.bg.ignoresSafeArea().accessibilityHidden(true)
            } else {
                InboxFiltersPanel(model: model, palette: palette).id(model.inboxFilterPresentation)
            }
        }
    }
}

private struct InboxFiltersPanel: View {
    let model: CoreModel
    let palette: AppPalette
    @FocusState private var focusedField: String?

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Button { close() } label: { Color.black.opacity(0.28).contentShape(Rectangle()) }
                    .buttonStyle(.plain).ignoresSafeArea().accessibilityLabel(model.label("common.close"))
                    .accessibilityIdentifier("inbox-filters-dismiss")
                ListFilterControls(
                    data: model.inbox, strings: model.strings, palette: palette, prefix: "inbox",
                    enabled: model.inboxFilterControlsEnabled, busy: model.busy, frozen: model.retryNeeded,
                    error: model.inboxReadError,
                    searchText: Binding(get: { model.inboxSearchText }, set: { model.setInboxFilterText($0) }),
                    locationText: Binding(get: { model.inboxLocationText }, set: { model.setInboxFilterText($0, location: true) }),
                    pickerName: model.inboxFilterPickerName, picker: model.inboxFilterPicker,
                    pickerCurrent: model.inboxFilterPickerCurrent, pickerEnabled: model.inboxFilterPickerActionsEnabled,
                    pickerError: model.inboxFilterPickerError,
                    pickerQuery: Binding(get: { model.inboxFilterPickerQuery }, set: model.setInboxFilterPickerQuery),
                    onEdit: { edit in Task { await model.editInboxFilter(edit) } },
                    onChipAction: { action in Task { await model.applyInboxChipAction(action) } },
                    onArchived: { _ in }, onOpenPicker: model.openInboxFilterPicker, onBack: model.closeInboxFilterPicker,
                    onMore: model.loadMoreInboxFilterPicker, onRetry: model.retryInboxFilters,
                    onRetryPicker: model.retryInboxFilterPicker, onClose: close, focusedField: $focusedField)
                    .padding(12).frame(maxWidth: 440, maxHeight: geometry.size.height * 0.9, alignment: .top)
                    .background(palette.card, in: RoundedRectangle(cornerRadius: 16))
                    .overlay(RoundedRectangle(cornerRadius: 16).stroke(palette.border, lineWidth: 1))
                    .padding(.horizontal, 12)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
        }
    }

    private func close() { focusedField = nil; model.closeInboxFilters() }
}

private struct InboxBulkTagDialog: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let model: CoreModel
    let palette: AppPalette

    private var fields: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(model.inboxBulkTagOptions.text("title")).rnFont(18, .bold).accessibilityAddTraits(.isHeader)
            TextField(model.inboxBulkTagOptions.text("placeholder"), text: Binding(
                get: { model.inboxBulkTagText }, set: { model.setInboxBulkTagText($0) }))
                .rnFont(16).textInputAutocapitalization(.never).autocorrectionDisabled()
                .padding(12).frame(minHeight: 44).background(palette.input, in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
                .disabled(model.busy || model.retryNeeded)
                .accessibilityLabel(model.inboxBulkTagOptions.text("placeholder"))
                .accessibilityIdentifier("inbox-bulk-tag-input")
            if let error = model.inboxBulkTagReadError {
                Text(error).rnFont(13).foregroundStyle(palette.danger).accessibilityIdentifier("inbox-bulk-tag-read-error")
                Button { model.setInboxBulkTagText(model.inboxBulkTagText) } label: {
                    Text(model.label("common.retry")).rnFont(14, .semibold).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(palette.tint).disabled(model.busy || model.retryNeeded)
                .accessibilityIdentifier("inbox-bulk-tag-read-retry")
            }
        }
    }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea().onTapGesture {
                    if !model.busy && !model.retryNeeded { model.closeInboxBulkTag() }
                }.accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 12) {
                    if dynamicTypeSize.isAccessibilitySize {
                        ScrollView { fields }
                            .frame(maxHeight: min(420, max(120, geometry.size.height - 132)))
                            .accessibilityIdentifier("inbox-bulk-tag-scroll")
                    } else { fields }
                    HStack {
                        Spacer()
                        Button { model.closeInboxBulkTag() } label: {
                            Text(model.inboxBulkTagOptions.text("cancelLabel")).rnFont(14, .semibold)
                                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(palette.secondary).disabled(model.busy || model.retryNeeded)
                        .accessibilityIdentifier("inbox-bulk-tag-cancel")
                        Button { Task { await model.saveInboxBulkTag() } } label: {
                            Text(model.inboxBulkTagOptions.text("saveLabel")).rnFont(14, .semibold)
                                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(palette.tint).disabled(!model.inboxBulkTagSaveEnabled)
                        .accessibilityIdentifier("inbox-bulk-tag-save")
                    }
                }
                .padding(16).frame(maxWidth: 420)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).padding(16)
            }
            .foregroundStyle(palette.text).accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityIdentifier("inbox-bulk-tag-dialog").accessibilityAction(.escape) {
                if !model.busy && !model.retryNeeded { model.closeInboxBulkTag() }
            }
        }
    }
}

private struct InboxBulkRemoveTagDialog: View {
    let model: CoreModel
    let palette: AppPalette
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @FocusState private var focused: Bool

    private var heading: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(model.inboxBulkRemoveOptions.text("title")).rnFont(18, .bold).accessibilityAddTraits(.isHeader)
            Text(model.inboxBulkRemoveOptions.text("description")).rnFont(13).foregroundStyle(palette.secondary)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var queryInput: some View {
        TextField(model.inboxBulkRemoveOptions.text("placeholder"), text: Binding(get: { model.inboxBulkRemoveQuery }, set: { model.setInboxBulkRemoveQuery($0) }))
            .rnFont(16).textInputAutocapitalization(.never).autocorrectionDisabled().focused($focused)
            .submitLabel(.done).onSubmit { focused = false }
            .padding(12).frame(minHeight: 44).background(palette.input, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
            .accessibilityLabel(model.inboxBulkRemoveOptions.text("placeholder"))
            .disabled(model.busy || model.retryNeeded)
            .accessibilityIdentifier("inbox-bulk-remove-tag-input")
            .fixedSize(horizontal: false, vertical: true).layoutPriority(1)
    }

    private var options: some View {
        VStack(alignment: .leading, spacing: 12) {
            AppChipFlow {
                let removeItems = model.inboxBulkRemoveItems
                ForEach(removeItems.indices, id: \.self) { index in
                    let item = removeItems[index]
                    let picked = model.inboxBulkRemovePicked(item.text("value"))
                    Button { model.toggleInboxBulkRemove(item.text("value")) } label: {
                        Text(item.text("label")).rnFont(14).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 12).padding(.vertical, 8).frame(minWidth: 44, minHeight: 44)
                            .background(picked ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: 8))
                            .overlay(RoundedRectangle(cornerRadius: 8).stroke(picked ? palette.tint : palette.border, lineWidth: 1))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).foregroundStyle(picked ? palette.onTint : palette.text)
                    .disabled(model.busy || model.retryNeeded || !model.inboxBulkRemoveCurrent || model.inboxBulkRemoveReading)
                    .accessibilityLabel(item.text("label")).accessibilityAddTraits(picked ? .isSelected : [])
                    .accessibilityIdentifier("inbox-bulk-remove-tag-option-\(index)")
                }
            }
            if model.inboxBulkRemoveReading { ProgressView().accessibilityLabel(model.label("common.loading")) }
            if model.inboxBulkRemoveCurrent && model.inboxBulkRemoveTotal == 0 {
                Text(model.label("common.noMatches")).rnFont(14).foregroundStyle(palette.secondary)
                    .accessibilityIdentifier("inbox-bulk-remove-tag-no-matches")
            }
            if model.inboxBulkRemoveItems.count < model.inboxBulkRemoveTotal {
                Button { model.loadMoreInboxBulkRemove() } label: {
                    Text(model.label("common.more")).rnFont(14, .semibold).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(palette.tint).disabled(!model.inboxBulkRemoveCanLoadMore)
                .accessibilityIdentifier("inbox-bulk-remove-tag-more")
            }
            if let error = model.inboxBulkRemoveReadError {
                Text(error).rnFont(13).foregroundStyle(palette.danger).accessibilityIdentifier("inbox-bulk-remove-tag-read-error")
                Button { model.retryInboxBulkRemoveRead() } label: {
                    Text(model.label("common.retry")).rnFont(14, .semibold).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(palette.tint).disabled(model.busy || model.retryNeeded || model.inboxBulkRemoveReading)
                .accessibilityIdentifier("inbox-bulk-remove-tag-read-retry")
            }
        }
    }

    private var actions: some View {
        HStack {
            Spacer()
            Button { model.closeInboxBulkRemove() } label: {
                Text(model.inboxBulkRemoveOptions.text("cancelLabel")).rnFont(14, .semibold).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(palette.secondary).disabled(model.busy || model.retryNeeded).accessibilityIdentifier("inbox-bulk-remove-tag-cancel")
            Button { Task { await model.saveInboxBulkRemove() } } label: {
                Text(model.inboxBulkRemoveOptions.text("saveLabel")).rnFont(14, .semibold).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(palette.tint).disabled(!model.inboxBulkRemoveSaveEnabled)
            .accessibilityIdentifier("inbox-bulk-remove-tag-save")
        }
        .fixedSize(horizontal: false, vertical: true).layoutPriority(1)
    }

    private func contents(scrollingHeading: Bool) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if !scrollingHeading { heading }
            queryInput
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if scrollingHeading { heading }
                    options
                }
            }
            .scrollDismissesKeyboard(.never).frame(minHeight: 44, maxHeight: 480)
            .accessibilityIdentifier("inbox-bulk-remove-tag-scroll")
            actions
        }
    }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea().onTapGesture { if !model.busy && !model.retryNeeded { model.closeInboxBulkRemove() } }.accessibilityHidden(true)


                contents(scrollingHeading: dynamicTypeSize.isAccessibilitySize || geometry.size.height < 500)
                .padding(16).frame(maxWidth: 420, maxHeight: max(0, geometry.size.height - 32))
                .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).padding(16)
            }
            .foregroundStyle(palette.text).accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityIdentifier("inbox-bulk-remove-tag-dialog").accessibilityAction(.escape) { if !model.busy && !model.retryNeeded { model.closeInboxBulkRemove() } }
            .onAppear { focused = true }
        }
    }
}


private struct InboxBulkOrganizeDialog: View {
    let model: CoreModel
    let palette: AppPalette
    @State private var dateField: String?
    @State private var pickerDate = Date()
    @FocusState private var editingField: String?
    private var view: CoreObject { model.inboxBulkOrganizeView }
    private var prefix: String { model.bulkOrganizeSource + "-organize" }
    private var locked: Bool { !model.inboxBulkOrganizeControlsEnabled }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea()
                    .onTapGesture { model.closeInboxBulkOrganize() }.accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        Text(view.text("title").isEmpty ? model.label("bulk.organize") : view.text("title"))
                            .rnFont(18, .bold).accessibilityAddTraits(.isHeader)
                        Spacer(minLength: 0)
                        Button { model.closeInboxBulkOrganize() } label: {
                            AppIcon(name: "x", size: 16).frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).disabled(!model.inboxBulkOrganizeCloseEnabled)
                        .accessibilityLabel(view.text("closeLabel").isEmpty ? model.label("common.close") : view.text("closeLabel"))
                        .accessibilityIdentifier(prefix + "-close")
                    }
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            if !view.text("subtitle").isEmpty {
                                Text(view.text("subtitle")).rnFont(13).foregroundStyle(palette.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if model.inboxBulkOrganizePickerKind != nil { AnyView(picker) }
                            else { AnyView(fields) }
                        }
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .accessibilityIdentifier(prefix + "-scroll")
                    if model.inboxBulkOrganizeReading || model.busy { ProgressView().frame(maxWidth: .infinity) }
                    if let error = model.inboxBulkOrganizeReadError {
                        Text(error).rnFont(13).foregroundStyle(palette.danger).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier(prefix + "-error")
                        Button {
                            if model.retryNeeded { Task { await model.retry() } }
                            else { model.retryInboxBulkOrganizeRead() }
                        } label: { Text(model.label("common.retry")).frame(minHeight: 44).contentShape(Rectangle()) }
                        .buttonStyle(.plain).disabled(model.busy).accessibilityIdentifier(prefix + "-retry")
                    }
                    HStack(spacing: 10) {
                        Spacer(minLength: 0)
                        Button {
                            if model.inboxBulkOrganizePickerKind != nil { model.closeInboxOrganizePicker() }
                            else { model.closeInboxBulkOrganize() }
                        } label: {
                            Text(view.text("cancelLabel").isEmpty ? model.label("common.cancel") : view.text("cancelLabel"))
                                .rnFont(14, .bold).foregroundStyle(palette.secondary).fixedSize()
                                .padding(.horizontal, 12).frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).disabled(!model.inboxBulkOrganizeCloseEnabled).layoutPriority(1)
                        .accessibilityIdentifier(prefix + "-cancel")
                        if model.inboxBulkOrganizePickerKind == nil {
                            Button { Task { await model.applyInboxBulkOrganize() } } label: {
                                Text(view.text("applyLabel")).rnFont(14, .bold).fixedSize(horizontal: false, vertical: true)
                                    .padding(.horizontal, 14).frame(minHeight: 44).foregroundStyle(palette.onTint)
                                    .background(palette.tint, in: RoundedRectangle(cornerRadius: 8)).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).disabled(!model.inboxBulkOrganizeApplyEnabled)
                            .accessibilityIdentifier(prefix + "-apply")
                        }
                    }
                }
                .padding(16).frame(maxWidth: 440).frame(maxHeight: geometry.size.height * 0.86)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).padding(16)
            }
            .foregroundStyle(palette.text).accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { model.closeInboxBulkOrganize() }
        }
        .onChange(of: model.inboxBulkOrganizePickerKind) { _ in dateField = nil }
    }

    private var fields: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(view.text("statusLabel")).rnFont(14, .semibold)
            AppChipFlow {
                let statusRows = view.objects("statuses")
                ForEach(statusRows.indices, id: \.self) { index in
                    let item = statusRows[index]
                    PickerRowButton { model.editInboxBulkOrganize(item.object("edit")) } label: {
                        Text(item.text("label")).rnFont(14).padding(.horizontal, 12).padding(.vertical, 10)
                            .frame(minHeight: 44).foregroundStyle(item.flag("selected") ? palette.onTint : palette.text)
                            .background(item.flag("selected") ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: 12))
                            .contentShape(Rectangle())
                    }
                    .disabled(locked)
                    .accessibilityAddTraits(item.flag("selected") ? .isSelected : [])
                    .accessibilityIdentifier(prefix + "-status-" + item.text("value"))
                }
            }
            if view["priority"] is CoreObject {
                let priority = view.object("priority")
                Text(priority.text("label")).rnFont(14, .semibold)
                organizeChoices(priority.objects("options"), field: "priority")
            }
            if view["estimate"] is CoreObject { estimate(view.object("estimate")) }
            destination("project"); destination("area")
            if view["person"] is CoreObject {
                let person = view.object("person")
                input("delegateWho", part: person, maxLength: 500)
                organizeChoices(person.objects("options"), field: "person")
                AppChipFlow {
                    ForEach(Array(person.objects("suggestions").enumerated()), id: \.offset) { index, suggestion in
                        organizeChip(suggestion.text("name"), selected: false, id: "person-suggestion-\(index)",
                                     edit: suggestion.object("edit"))
                    }
                }
            }
            ForEach(Array(view.objects("dates").enumerated()), id: \.offset) { _, dateField in
                AnyView(date(dateField))
            }
            input("contexts", part: view.object("contexts"))
            input("tags", part: view.object("tags"))
            if !view.isEmpty && !view.flag("canApply") {
                Text(view.text("validationMessage")).rnFont(13).foregroundStyle(palette.danger)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(prefix + "-validation")
            }
        }
        .padding(.bottom, 8)
    }
    private func estimate(_ part: CoreObject) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(part.text("label")).rnFont(14, .semibold)
            organizeChoices(part.objects("options"), field: "estimate")
            if part["custom"] is CoreObject { input("estimateText", part: part.object("custom"), maxLength: 100) }
        }
    }
    private func organizeChoices(_ options: [CoreObject], field: String) -> some View {
        AppChipFlow {
            ForEach(options.indices, id: \.self) { index in
                let option = options[index]
                organizeChip(option.text("label"), selected: option.flag("selected"),
                             id: field + "-" + option.text("value"), edit: option.object("edit"))
            }
        }
    }
    private func organizeChip(_ label: String, selected: Bool, id: String, edit: CoreObject) -> some View {
        PickerRowButton { model.editInboxBulkOrganize(edit) } label: {
            Text(label).rnFont(14).padding(.horizontal, 12).padding(.vertical, 10)
                .frame(minHeight: 44).foregroundStyle(selected ? palette.onTint : palette.text)
                .background(selected ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
        }
        .disabled(locked)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(prefix + "-" + id)
    }
    private func destination(_ kind: String) -> some View {
        let part = view.object(kind)
        return Button { model.openInboxOrganizePicker(kind) } label: {
            VStack(alignment: .leading, spacing: 6) {
                Text(part.text("label")).rnFont(13, .semibold).foregroundStyle(palette.secondary)
                HStack {
                    Text(part.text("value")).rnFont(16).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0); AppIcon(name: "chevron", size: 16)
                }
            }
            .padding(12).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(palette.input, in: RoundedRectangle(cornerRadius: 10)).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(locked || !model.inboxBulkOrganizeCurrent || part.flag("disabled"))
        .accessibilityLabel(part.text("accessibilityLabel")).accessibilityIdentifier(prefix + "-" + kind)
    }
    private func input(_ field: String, part: CoreObject, maxLength: Int? = nil) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(part.text("label")).rnFont(13, .semibold).foregroundStyle(palette.secondary)
            inputField(field, part: part, maxLength: maxLength)
        }
    }
    private func inputField(_ field: String, part: CoreObject, maxLength: Int? = nil) -> some View {
        TextField(part.text("placeholder"), text: Binding(
            get: { shownText(field, part: part) },
            set: { value in
                let bounded = maxLength.map { String(decoding: value.utf16.prefix($0), as: UTF16.self) } ?? value
                if !isDisplayEcho(field, bounded, part: part) { model.setInboxBulkOrganizeText(field, value: bounded) }
            }))
            .focused($editingField, equals: field)
            .rnFont(16).textInputAutocapitalization(.never).autocorrectionDisabled()
            .padding(12).frame(minHeight: 44).background(palette.input, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1)).disabled(locked)
            .accessibilityLabel(part.text("label")).accessibilityIdentifier(prefix + "-" + field)
    }
    private func shownText(_ field: String, part: CoreObject) -> String {
        let typed = model.inboxBulkOrganizeInputs[field] ?? part.text("value")
        guard editingField != field, typed == part.text("value"), let display = part["displayValue"] as? String else { return typed }
        return display
    }
    private func isDisplayEcho(_ field: String, _ value: String, part: CoreObject) -> Bool {
        guard let display = part["displayValue"] as? String, !display.isEmpty, display != part.text("value") else { return false }
        return value == display && (model.inboxBulkOrganizeInputs[field] ?? part.text("value")) == part.text("value")
    }
    private func date(_ part: CoreObject) -> some View {
        let field = part.text("field")
        let quickDates = part.objects("quickDates")
        return VStack(alignment: .leading, spacing: 8) {
            Text(part.text("label")).rnFont(13, .semibold).foregroundStyle(palette.secondary)
            HStack(spacing: 8) {
                inputField(field, part: part)
                Button {
                    guard let date = TaskDatePickerComponents.date(["date": part.text("pickerStart"), "time": "12:00"]) else { return }
                    pickerDate = date; dateField = field
                } label: {
                    AppIcon(name: "calendar", size: 18).foregroundStyle(palette.secondary).frame(width: 44, height: 44)
                        .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1)).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(locked).accessibilityLabel(part.text("calendarAccessibilityLabel"))
                .accessibilityIdentifier(prefix + "-" + field + "-calendar")
            }
            HStack(spacing: 6) {
                ForEach(Array(quickDates.enumerated()), id: \.offset) { _, quick in
                    let selected = quick.flag("selected")
                    PickerRowButton { model.editInboxBulkOrganize(quick.object("edit")) } label: {
                        Text(quick.text("label")).rnFont(12, .semibold).multilineTextAlignment(.center).lineLimit(2)
                            .foregroundStyle(selected ? palette.onTint : palette.secondary)
                            .padding(.horizontal, 10).padding(.vertical, 7)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(selected ? palette.tint : palette.filter, in: Capsule())
                            .overlay(Capsule().stroke(selected ? palette.tint : palette.border, lineWidth: 1))
                            .contentShape(Capsule())
                    }
                    .disabled(locked).accessibilityLabel(quick.text("accessibilityLabel"))
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier(prefix + "-" + field + "-" + quick.text("preset"))
                }
            }
            .padding(.trailing, 4)
            if dateField == field {
                DatePicker(part.text("label"), selection: Binding(get: { pickerDate }, set: { value in
                    let next = TaskDatePickerComponents.string(value, time: false)
                    let previous = TaskDatePickerComponents.string(pickerDate, time: false)
                    pickerDate = value
                    if next != previous { model.setInboxBulkOrganizeText(field, value: next) }
                }), displayedComponents: .date)
                    .datePickerStyle(.graphical).labelsHidden().disabled(locked)
                    .accessibilityIdentifier(prefix + "-" + field + "-picker")
                    .persianCalendar(firstWeekday: model.persianCalendarFirstWeekday)
                Button { dateField = nil } label: { Text(part.text("doneText")).frame(minHeight: 44).contentShape(Rectangle()) }
                    .buttonStyle(.plain).disabled(locked).accessibilityLabel(part.text("doneLabel"))
                    .accessibilityIdentifier(prefix + "-" + field + "-done")
            }
        }
    }
    private var picker: some View {
        let items = model.inboxBulkOrganizePickerItems
        return VStack(alignment: .leading, spacing: 8) {
            TextField(model.label("common.search"), text: Binding(
                get: { model.inboxBulkOrganizePickerQuery }, set: { model.setInboxOrganizePickerQuery($0) }))
                .rnFont(16).textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.done)
                .onSubmit { Task { await model.submitInboxOrganizePicker() } }
                .padding(12).frame(minHeight: 44).background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                .disabled(locked).accessibilityLabel(model.label("common.search"))
                .accessibilityIdentifier(prefix + "-picker-search")
            LazyVStack(alignment: .leading, spacing: 4) {
                ForEach(items.indices, id: \.self) { index in
                    let item = items[index]
                    PickerRowButton { model.chooseInboxOrganizePicker(item) } label: {
                        HStack {
                            Text(item.text("label")).rnFont(16).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            if item.flag("selected") { Image(systemName: "checkmark").foregroundStyle(palette.tint) }
                        }
                        .padding(10).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .disabled(locked || !model.inboxBulkOrganizePickerCurrent || model.inboxBulkOrganizePickerReading)
                    .accessibilityAddTraits(item.flag("selected") ? .isSelected : [])
                    .accessibilityIdentifier(prefix + "-picker-choice-" + String(index))
                }
            }
            if !model.inboxBulkOrganizePicker.object("create").isEmpty {
                Button { Task { await model.createInboxOrganizePickerChoice() } } label: {
                    Text(model.inboxBulkOrganizePicker.object("create").text("label")).rnFont(16)
                        .fixedSize(horizontal: false, vertical: true).padding(10).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(locked || !model.inboxBulkOrganizePickerCurrent || model.inboxBulkOrganizePickerReading)
                .accessibilityLabel(model.inboxBulkOrganizePicker.object("create").text("accessibilityLabel"))
                .accessibilityIdentifier(prefix + "-picker-create")
            }
            if model.inboxBulkOrganizePickerReading { ProgressView().frame(maxWidth: .infinity) }
            if let error = model.inboxBulkOrganizePickerError {
                Text(error).rnFont(13).foregroundStyle(palette.danger).fixedSize(horizontal: false, vertical: true)
                Button { model.retryInboxOrganizePicker() } label: { Text(model.label("common.retry")).frame(minHeight: 44).contentShape(Rectangle()) }
                    .buttonStyle(.plain).disabled(locked || model.inboxBulkOrganizePickerReading)
                    .accessibilityIdentifier(prefix + "-picker-retry")
            } else if model.inboxOrganizePickerCanLoadMore {
                Button { model.loadMoreInboxOrganizePicker() } label: { Text(model.label("common.more")).frame(minHeight: 44).contentShape(Rectangle()) }
                    .buttonStyle(.plain).accessibilityIdentifier(prefix + "-picker-more")
            }
        }
    }
}

private struct TaskChecklistMoveDialog: View {
    let model: CoreModel
    let palette: AppPalette
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @FocusState private var searchFocused: Bool
    private var frozen: Bool { model.busy || model.retryNeeded || model.taskChecklistMovePending }
    private var options: CoreObject { model.taskChecklistMoveOptions }
    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea().onTapGesture { cancel() }.accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 12) {
                    Text(options.text("title")).rnFont(18, .bold).accessibilityAddTraits(.isHeader)
                    TextField(options.text("searchPlaceholder"), text: Binding(
                        get: { model.taskChecklistMoveQuery }, set: model.setTaskChecklistMoveQuery))
                        .rnFont(16).textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.search)
                        .focused($searchFocused).padding(12).frame(minHeight: 44)
                        .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                        .accessibilityLabel(options.text("searchPlaceholder"))
                        .accessibilityIdentifier("checklist-move-search").disabled(frozen)
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 4) {
                            ForEach(Array(model.taskChecklistMoveItems.enumerated()), id: \.offset) { _, target in
                                Button {
                                    guard !frozen, model.taskChecklistMovePickerCurrent else { return }
                                    searchFocused = false
                                    Task { await model.chooseTaskChecklistMoveTarget(target) }
                                } label: {
                                    HStack {
                                        Text(target.text("title")).rnFont(16).multilineTextAlignment(.leading)
                                        Spacer()
                                        if target.number("totalCount") > 0 {
                                            Text(String(target.number("completedCount")) + "/" + String(target.number("totalCount")))
                                                .rnFont(13).foregroundStyle(palette.secondary)
                                        }
                                    }
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.horizontal, 8).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain).disabled(frozen || model.taskChecklistMoveReading || !model.taskChecklistMovePickerCurrent)
                                .accessibilityIdentifier("checklist-move-target-" + target.text("id"))
                            }
                            if model.taskChecklistMoveReading { ProgressView() }
                            if model.taskChecklistMovePickerCurrent, model.taskChecklistMoveItems.isEmpty, !model.taskChecklistMoveReading {
                                Text(options.text("noMatchesLabel")).rnFont(14).foregroundStyle(palette.secondary)
                                    .accessibilityIdentifier("checklist-move-empty")
                            }
                            if options.flag("hasMore"), model.taskChecklistMovePickerCurrent {
                                Button(model.label("common.more")) { model.readTaskChecklistMoveOptions(more: true) }
                                    .frame(minHeight: 44).disabled(frozen || model.taskChecklistMoveReading)
                                    .accessibilityIdentifier("checklist-move-more")
                            }
                            if let message = model.taskChecklistMoveError {
                                Text(message).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                                    .accessibilityIdentifier("checklist-move-error")
                                Button(model.label("common.retry")) {
                                    if model.taskChecklistMovePending { Task { await model.retry() } }
                                    else { model.readTaskChecklistMoveOptions() }
                                }
                                .frame(minHeight: 44).disabled(model.busy || model.taskChecklistMoveReading)
                                .accessibilityIdentifier("checklist-move-retry")
                            }
                        }
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .frame(maxHeight: max(120, min(dynamicTypeSize.isAccessibilitySize ? .infinity : 420, geometry.size.height - 180)))
                    .accessibilityIdentifier("checklist-move-scroll")
                    HStack {
                        Spacer()
                        Button(action: cancel) { Text(options.text("cancelLabel")).frame(minWidth: 48, minHeight: 48).contentShape(Rectangle()) }
                            .buttonStyle(.plain).foregroundStyle(palette.secondary).disabled(frozen)
                            .accessibilityIdentifier("checklist-move-cancel")
                    }
                }
                .padding(16).frame(maxWidth: 480).foregroundStyle(palette.text)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).padding(16)
            }
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { cancel() }
        }
    }
    private func cancel() {
        guard !frozen else { return }
        searchFocused = false; model.cancelTaskChecklistMove()
    }
}
struct Settings2Glyph: View {
    var body: some View {
        // Lucide Settings2 paths from RN; license: App/Lucide-LICENSE.
        Path { path in
            path.move(to: CGPoint(x: 14, y: 17)); path.addLine(to: CGPoint(x: 5, y: 17))
            path.move(to: CGPoint(x: 19, y: 7)); path.addLine(to: CGPoint(x: 10, y: 7))
            path.addEllipse(in: CGRect(x: 14, y: 14, width: 6, height: 6))
            path.addEllipse(in: CGRect(x: 4, y: 4, width: 6, height: 6))
        }
            .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            .frame(width: 24, height: 24).scaleEffect(20.0 / 24).frame(width: 20, height: 20)
    }
}

struct ProjectDeleteNoticeRow: View {
    let model: CoreModel
    let palette: AppPalette

    var body: some View {
        HStack(spacing: 12) {
            Text(model.projectDeleteNotice.text("message")).rnFont(14)
                .accessibilityAction(named: model.label("common.close")) { model.closeProjectDeleteNotice() }
                .accessibilityIdentifier("project-delete-notice")
            Spacer(minLength: 0)
            if model.projectDeleteNotice.flag("undoEnabled") {
                Button {
                    Task { await model.undoProjectDelete() }
                } label: {
                    Text(model.projectDeleteNotice.text("undoLabel"))
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .modifier(ModelDisabled { model.busy || model.retryNeeded })
                .accessibilityIdentifier("project-delete-undo")
            }
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(palette.text).background(palette.filter)
        .accessibilityElement(children: .contain).accessibilityAction(.escape) { model.closeProjectDeleteNotice() }
    }
}
