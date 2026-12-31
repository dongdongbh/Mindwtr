import MindwtrNativeCore
import SwiftUI
import UIKit
import LinkPresentation
import UniformTypeIdentifiers
import QuickLook
import PhotosUI

private struct TaskDraftDirection: ViewModifier {
    let direction: LayoutDirection

    @ViewBuilder func body(content: Content) -> some View {
        let view = content.multilineTextAlignment(.leading).environment(\.layoutDirection, direction)
        if #available(iOS 26.0, *) {
            view.multilineTextAlignment(strategy: .layoutBased)
                .writingDirection(strategy: .layoutBased)
        } else {
            view
        }
    }
}


struct TaskViewSheet: View {
    let model: CoreModel
    let palette: AppPalette
    @State private var noteWriting = false
    @State private var noteFocused = false
    @State private var notePasting = false
    @State private var checklistEditing = false
    @State private var layoutHelpShown = false
    @State private var referenceLeavePrompt = false
    @State private var discardConfirm = false
    @State private var fileImporterID: UUID?
    @State private var ownedMenuPromptVisible = false
    @State private var sectionHelpExpanded: Set<String> = []
    @State private var sectionGuideErrors: Set<String> = []
    @State private var sectionGuideAttempts: [String: UUID] = [:]
    @State private var sectionTaskID = ""
    @State private var datePickerID = ""
    @State private var datePickerValue = Date.distantPast
    @State private var monthlyCustom: CoreObject?
    @State private var waitingAssignment: String?
    @State private var backdatedCompletion: TaskBackdatedCompletionDraft?
    @State private var fieldSheet: TaskEditorFieldSheetItem?
    @State private var checklistReordering = false
    @State private var checklistRowSession = ChecklistRowSession()
    @State private var checklistDragRow: String?
    @State private var checklistDragTarget: String?
    @State private var checklistDragPointer: CGFloat = 0
    @State private var checklistDragStartPointer: CGFloat = 0
    @State private var checklistDragOriginY: CGFloat = 0
    @State private var checklistFrames: [String: CGRect] = [:]
    @State private var checklistScrollLoop = ChecklistScrollLoop()
    @State private var keyboardHeight: CGFloat = 0
    @State private var editorScrollBox = EnclosingScrollViewBox()
    @State private var checklistActionRow: String?
    @FocusState private var focusedChecklistIndex: Int?
    @FocusState private var checklistAppendFocused: Bool
    @State private var checklistAppendRefocus = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.displayScale) private var displayScale
    @Environment(\.windowLayout) private var windowLayout
    private var value: CoreObject { model.taskView }
    private var strings: CoreObject { model.strings }
    private var busy: Bool { model.busy || model.taskContentStale }
    private var error: String? { model.taskError }
    private var readOnly: Bool { model.taskEditor.flag("readOnly") }
    private var operationFrozen: Bool { busy || operationFrozenBeyondBusy }
    private var operationFrozenBeyondBusy: Bool { model.taskContentStale || model.taskPreviewCompleting || model.retryNeeded || model.taskChecklistReadPending || model.taskPersonCreateOwed || model.taskAttachmentOpening || model.taskReferenceOpening || model.taskSharePayload != nil || model.taskFileOpenPresentation != nil || model.taskAttachmentWorking || model.taskFileImporterPresented }
    private var attachmentRecoveryFrozen: Bool {
        model.taskAttachmentState == .interrupted || model.taskAttachmentState == .savedCleanup
            || model.taskAttachmentState == .blocked
    }
    private var closeDisabled: Bool {
        (ownedCloseDecision
            ? busy || model.taskAttachmentOpening || model.taskAttachmentWorking || model.taskFileImporterPresented || modalPresented
            : frozen && !(model.taskContentStale && !model.busy && error != nil)) || model.taskScheduleUpdating
    }

    private func requestClose() {
        if model.taskDirty || ownedCloseDecision {
            model.preserveTaskTokenInputForTransientModal()
            _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder),
                to: nil, from: nil, for: nil)
            discardConfirm = true
        } else {
            endEditingBeforeAction()
            model.closeTask()
        }
    }

    private var ownedCloseDecision: Bool {
        model.taskAttachmentState == .active || model.taskAttachmentState == .interrupted
            || model.taskAttachmentState == .blocked
    }
    private var ownedMenuSettled: Bool {
        model.taskOwnedMenuAction != nil
            && (model.taskAttachmentState == .none || model.taskAttachmentState == .discardedCleanup)
    }
    private var frozen: Bool { operationFrozen || attachmentRecoveryFrozen || model.taskOwnedMenuAction != nil }
    private var frozenBeyondBusy: Bool { operationFrozenBeyondBusy || attachmentRecoveryFrozen || model.taskOwnedMenuAction != nil }

    private var rows: [CoreObject] { value.objects("rows") }
    private var modalPresented: Bool {
        !model.taskDestinationKind.isEmpty || monthlyCustom != nil || waitingAssignment != nil
            || backdatedCompletion != nil || fieldSheet != nil || model.taskLinkSheetActive || model.taskFileImporterPresented
            || model.taskFileOpenPresentation != nil
            || ownedMenuPromptVisible || !model.taskAIAnswer.isEmpty || model.taskPromotionPresented
    }
    private var navigationLocallyCovered: Bool {
        discardConfirm || monthlyCustom != nil || waitingAssignment != nil || backdatedCompletion != nil
            || fieldSheet != nil || ownedMenuPromptVisible || !datePickerID.isEmpty || checklistReordering
    }
    private var navigationReplayUncovered: Bool {
        !model.taskDirty && !discardConfirm && !modalPresented && !attachmentRecoveryFrozen && !checklistReordering
            && focusedChecklistIndex == nil && model.taskSharePayload == nil
            && model.taskShareError == nil && model.taskAttachmentOpenError == nil
            && !model.taskFileImporterPresented
    }

    var body: some View {
        let pickerID = fileImporterID
        let fileOpenID = model.taskFileOpenPresentation?.id
        ZStack {
            taskContent
                .onKeyPress(.escape) {
                    guard model.taskPaneAvailable, !modalPresented, !closeDisabled, !discardConfirm else { return .ignored }
                    requestClose()
                    return .handled
                }
                .accessibilityElement(children: modalPresented ? .ignore : .contain)
                .accessibilityHidden(modalPresented)
            if !model.taskDestinationKind.isEmpty {
                TaskDestinationPicker(model: model, palette: palette, beforeAction: endEditingBeforeAction)
            }
            if let custom = monthlyCustom {
                TaskMonthlyCustomDialog(model: model, palette: palette, initial: custom,
                    beforeAction: endEditingBeforeAction, close: { monthlyCustom = nil })
            }
            if let initial = waitingAssignment {
                TaskWaitingAssignmentDialog(model: model, palette: palette, initial: initial,
                    taskID: model.taskEditor.text("id"), session: model.taskEditorSession,
                    beforeAction: endEditingBeforeAction, close: { waitingAssignment = nil })
            }
            if let initial = backdatedCompletion {
                TaskBackdatedCompletionDialog(model: model, palette: palette, initial: initial,
                    close: { backdatedCompletion = nil })
            }
            if model.taskPaneAvailable, let item = fieldSheet { fieldCard(item) }
            if model.taskLinkSheetActive { taskLinkDialog }
            if model.taskPromotionPresented { TaskPromotionDialog(model: model, palette: palette) }
            if let ownerID = model.taskAIAnswerID, !model.taskAIAnswer.isEmpty {
                taskAIDialog(ownerID: ownerID)
            }
            #if DEBUG
            if EditorScrollProbe.enabled { EditorScrollProbeLabel(probe: editorScrollBox.probe) }
            #endif
            #if DEBUG && targetEnvironment(simulator)
            if model.entityLinkTestReadEnabled {
                Text("Entity link read test state").font(.system(size: 1)).frame(width: 1, height: 1)
                    .accessibilityIdentifier("entity-link-test-read-state")
                    .accessibilityValue(model.entityLinkTestReadState).allowsHitTesting(false)
            }
            #endif
        }
        #if DEBUG && targetEnvironment(simulator)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if model.quickCaptureIntentFixtureEnabled { NativeQuickCaptureIntentFixtureView(model: model) }
        }
        #endif
        #if DEBUG && (targetEnvironment(simulator) || NATIVE_DEVICE_TEST)
        .overlay(alignment: .bottomLeading) {
            if model.navigationReplayFixtureEnabled {
                NativeNavigationReplayFixtureView(model: model, session: NativeAppModel.session, task: true)
            }
        }
        #endif
        .onAppear { model.taskSheetLocalCover(navigationLocallyCovered) }
        .onChange(of: navigationLocallyCovered) { _, covered in model.taskSheetLocalCover(covered) }
        .onDisappear { model.taskSheetLocalCover(false) }
        .sheet(item: Binding(get: { model.taskPaneAvailable ? nil : fieldSheet }, set: { fieldSheet = $0 }), onDismiss: fieldSheetClosed) { item in
            fieldSheetContent(item)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .onChange(of: fieldSheet == nil) { _, closed in if closed, model.taskPaneAvailable { fieldSheetClosed() } }
        .sheet(item: Binding(get: { model.taskSharePayload }, set: { if $0 == nil { model.dismissTaskShare() } })) { payload in
            TaskActivitySheet(payload: payload)
        }
        .sheet(item: Binding(
            get: { model.taskFileOpenPresentation },
            set: { presentation in
                if presentation == nil, let fileOpenID { model.dismissTaskFileOpen(presentationID: fileOpenID) }
            })) { presentation in
                Group {
                    if presentation.kind == .file {
                        AttachmentFileActivitySheet(presentation: presentation)
                    } else if presentation.kind == .audio {
                        TaskAttachmentAudioSheet(model: model, palette: palette, presentationID: presentation.id)
                    } else {
                        NavigationStack {
                            AttachmentFileQuickLookSheet(presentation: presentation)
                                .toolbar {
                                    ToolbarItem(placement: .confirmationAction) {
                                        Button(strings.text("common.done")) {
                                            model.dismissTaskFileOpen(presentationID: presentation.id)
                                        }
                                        .accessibilityIdentifier("task-attachment-preview-done")
                                    }
                                }
                        }
                    }
                }
                .id(presentation.id)
                .onDisappear { model.dismissTaskFileOpen(presentationID: presentation.id) }
            }
        .sheet(item: Binding(
            get: {
                guard let pickerID, pickerID == model.taskFileImporterID, model.taskFileImporterPresented,
                      let kind = model.taskFileImporterKind else { return nil }
                return TaskAttachmentPickerClaim(id: pickerID, kind: kind)
            },
            set: { (claim: TaskAttachmentPickerClaim?) in
                if claim == nil { model.setTaskFileImporterPresented(false, pickerID: pickerID) }
            })) { claim in
                Group {
                    switch claim.kind {
                    case .file:
                        NativeDocumentPicker(pickerID: claim.id) { result, capturedID in
                            Task { await model.completeTaskFileImport(result, pickerID: capturedID) }
                        }
                    case .photo:
                        NativePhotoPicker(pickerID: claim.id) { result, capturedID in
                            Task { await model.completeTaskPhotoImport(result, pickerID: capturedID) }
                        }
                    }
                }
                .id(claim.id)
                .interactiveDismissDisabled()
            }
        .alert(ownedMenuTitle, isPresented: $ownedMenuPromptVisible, presenting: model.taskOwnedMenuAction) { _ in
            Button(strings.text(ownedMenuSettled ? "settings.attachmentsCleanupPendingDeletesConfirmAction" : "common.save")) {
                endEditingBeforeAction()
                Task { await model.resolveTaskOwnedMenuAction(.save) }
            }
            .disabled(operationFrozen || attachmentRecoveryFrozen || model.taskPersonCreateNeedsReview)
            .accessibilityIdentifier("task-owned-action-save")
            if !ownedMenuSettled {
                Button(strings.text("common.discard"), role: .destructive) {
                    endEditingBeforeAction()
                    Task { await model.resolveTaskOwnedMenuAction(.discard) }
                }
                .disabled(busy || model.taskAttachmentWorking || model.taskAttachmentState == .savedCleanup)
                .accessibilityIdentifier("task-owned-action-discard")
            }
            Button(strings.text("common.cancel"), role: .cancel) {
                Task { await model.resolveTaskOwnedMenuAction(.cancel) }
            }
            .accessibilityIdentifier("task-owned-action-cancel")
        } message: { _ in
            Text(strings.text(ownedMenuSettled ? "taskEdit.ownedActionContinueMessage" : "taskEdit.ownedActionChooseMessage"))
        }
        .alert(strings.text("common.share"), isPresented: Binding(
            get: { model.taskShareError != nil },
            set: { if !$0 { model.dismissTaskShareError() } })) {
            Button(strings.text("common.ok")) { model.dismissTaskShareError() }
                .accessibilityIdentifier("task-share-error-dismiss")
        } message: {
            Text(model.taskShareError ?? "").accessibilityIdentifier("task-share-error")
        }
        .alert(strings.text("attachments.title"), isPresented: Binding(
            get: { model.taskAttachmentOpenError != nil },
            set: { if !$0 { model.dismissTaskAttachmentOpenError() } })) {
            Button(strings.text("common.ok")) { model.dismissTaskAttachmentOpenError() }
                .accessibilityIdentifier("task-attachment-open-dismiss")
        } message: {
            Text(model.taskAttachmentOpenError ?? "")
                .accessibilityIdentifier("task-attachment-open-error")
        }
    }

    private func fieldSheetClosed() {
        datePickerID = ""
        Task { await model.settleTaskTokenRows() }
    }

    private func fieldSheetContent(_ item: TaskEditorFieldSheetItem) -> some View {
        TaskEditorFieldSheet(
            model: model,
            palette: palette,
            field: item.id,
            pickerID: $datePickerID,
            pickerValue: $datePickerValue,
            beforeAction: endEditingBeforeAction,
            openMonthlyCustom: { custom in
                fieldSheet = nil
                model.retireTaskAI()
                monthlyCustom = custom
            },
            close: { fieldSheet = nil }
        )
    }

    private func fieldCard(_ item: TaskEditorFieldSheetItem) -> some View {
        ZStack {
            Button {
                endEditingBeforeAction()
                fieldSheet = nil
            } label: { Color.black.opacity(0.35).contentShape(Rectangle()) }
                .buttonStyle(.plain).ignoresSafeArea().keyboardShortcut(.escape, modifiers: [])
                .accessibilityLabel(strings.text("common.close")).accessibilityIdentifier("task-editor-sheet-dismiss")
            fieldSheetContent(item)
                .frame(maxWidth: 480, maxHeight: 560)
                .clipShape(RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(palette.border, lineWidth: 1))
                .padding(16)
        }
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { fieldSheet = nil }
    }

    private var draftSavedLineReserved: Bool { !model.taskPaneAvailable && !readOnly && !model.taskEditor.isEmpty }

    private var saveTitle: some View {
        Text(strings.text("common.save")).rnFont(18, .bold).lineLimit(1).minimumScaleFactor(0.5)
    }

    private var draftSavedNotice: some View {
        Text(strings.text("taskEdit.draftSavedOnDevice"))
            .rnFont(13).foregroundStyle(palette.secondary)
            .frame(maxWidth: .infinity, minHeight: 24)
            .accessibilityIdentifier(model.taskRecoveryProtected ? "task-recovery-protected" : "task-recovery-saving")
    }

    private var taskContent: some View {
        VStack(spacing: 0) {
            HStack {
                Button { requestClose() } label: {
                    AppIcon(name: "x", size: 22).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(closeDisabled)
                .keyboardShortcut(model.taskPaneAvailable && !modalPresented ? KeyboardShortcut(.escape, modifiers: []) : nil)
                .accessibilityLabel(strings.text("common.close")).accessibilityIdentifier("task-view-close")
                if model.taskPaneAvailable, model.taskRecoveryDraftSavedShown {
                    draftSavedNotice.multilineTextAlignment(.center)
                } else {
                    Spacer()
                    saveTitle.fixedSize().frame(width: 0).hidden()
                }
                if !model.taskEditor.isEmpty {
                    Menu {
                        let taskID = model.taskEditor.text("id")
                        let session = model.taskEditorSession
                        if !taskID.isEmpty {
                            Button(strings.text("task.copyTaskLink")) {
                                model.copyTaskReference(taskID, link: true, editorSession: session)
                            }.accessibilityIdentifier("task-editor-copy-link")
                            Button(strings.text("task.copyTaskId")) {
                                model.copyTaskReference(taskID, link: false, editorSession: session)
                            }.accessibilityIdentifier("task-editor-copy-id")
                        }
                        if !readOnly {
                            Button(strings.text("common.share")) {
                                endEditingBeforeAction()
                                Task { await model.shareTask() }
                            }.accessibilityIdentifier("task-share")
                            Button(strings.text("taskEdit.duplicateTask")) {
                                endEditingBeforeAction()
                                Task { await model.duplicateTask() }
                            }.accessibilityIdentifier("task-duplicate")
                            Button(strings.text("task.createProjectFromTask")) {
                                endEditingBeforeAction()
                                Task { await model.openTaskPromotion() }
                            }.accessibilityIdentifier("task-promote")
                            if model.taskEditor.object("draft").text("status") == "reference" {
                                Button(strings.text("reference.convertToAction")) {
                                    endEditingBeforeAction()
                                    Task { _ = await model.editTaskStatus("next") }
                                }
                                .disabled(!model.taskStatusEditable("next"))
                                .accessibilityIdentifier("task-reference-action-menu")
                            }
                            if checklistShown {
                                Button(strings.text("task.addChecklistItem")) { revealChecklist() }
                                    .accessibilityIdentifier("task-checklist-reveal")
                            }
                            Button(strings.text("taskEdit.editorLayoutHelpLabel")) { layoutHelpShown = true }
                                .accessibilityIdentifier("task-editor-layout-help")
                            if model.taskEditor.flag("canSkipOccurrence") {
                                Button(strings.text("task.skipOccurrence")) {
                                    endEditingBeforeAction()
                                    Task { await model.saveTask(intent: .skip) }
                                }.accessibilityIdentifier("task-skip-occurrence")
                            }
                            if model.taskEditor.flag("canCancel") {
                                Button(model.taskEditor.text("cancelLabel"), role: .destructive) {
                                    endEditingBeforeAction()
                                    Task { await model.saveTask(intent: .cancel) }
                                }.accessibilityIdentifier("task-cancel")
                            }
                            Button(strings.text("common.delete"), role: .destructive) {
                                endEditingBeforeAction()
                                Task { await model.deleteTask() }
                            }.accessibilityIdentifier("task-delete")
                        }
                    } label: {
                        Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .disabled(frozen || modalPresented || model.taskScheduleUpdating || model.taskPersonCreateNeedsReview)
                    .accessibilityLabel(strings.text("common.more")).accessibilityIdentifier("task-more")
                }
                if !readOnly && !model.taskEditor.isEmpty && (model.taskDirty || ownedCloseDecision) {
                    Button {
                        endEditingBeforeAction()
                        Task { await model.saveOpenTask() }
                    } label: {
                        saveTitle.frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).disabled(frozen || model.taskPersonCreateNeedsReview || model.taskLinkSheetActive).accessibilityIdentifier("task-editor-save")
                }
            }
            .foregroundStyle(palette.tint).padding(.horizontal, 16).padding(.vertical, 8)
            Divider().overlay(palette.border)
            if let notice = model.taskReferenceCopyNotice {
                Text(notice).rnFont(14).padding(12).frame(maxWidth: .infinity, alignment: .leading)
                    .foregroundStyle(palette.text).background(palette.filter)
                    .accessibilityIdentifier("task-editor-copy-notice")
            }
            if draftSavedLineReserved {
                draftSavedNotice.hidden()
                    .overlay { if model.taskRecoveryDraftSavedShown { draftSavedNotice } }
                    .lineLimit(1).minimumScaleFactor(0.4).padding(.horizontal, 20)
            }

            ScrollViewReader { reader in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        TaskAttachmentRecoveryStatus(model: model, palette: palette)
                            .id("task-attachment-recovery-status")
                        if model.taskOwnedMenuAction != nil {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(strings.text("taskEdit.ownedActionWaiting").replacingOccurrences(of: "{{action}}", with: ownedMenuTitle))
                                    .rnFont(14).foregroundStyle(palette.secondary)
                                Button(strings.text("taskEdit.reviewAction")) { ownedMenuPromptVisible = true }
                                    .frame(minWidth: 44, minHeight: 44)
                                    .disabled(busy || model.taskAttachmentWorking)
                            }
                        }
                        if !value.text("readOnlyHint").isEmpty {
                            Text(value.text("readOnlyHint")).rnFont(13).foregroundStyle(palette.secondary)
                                .accessibilityIdentifier("task-view-readonly-hint")
                        }
                        Group {
                            if !readOnly && !model.taskEditor.isEmpty && !model.taskAwaitsLinkedPreview {
                                editorFields
                            } else {
                                ForEach(Array(rows.enumerated()), id: \.offset) { _, entry in row(entry) }
                            }
                        }
                        .background {
                            if !busy, error == nil, !rows.isEmpty, navigationReplayUncovered,
                               let ticket = model.navigationReplayTicket(for: "task") {
                                NavigationReplayContentEntry(model: model, ticket: ticket,
                                    uncovered: { navigationReplayUncovered })
                            }
                        }
                        if busy, !model.taskPaneAvailable || rows.isEmpty {
                            ProgressView(strings.text("common.loading")).tint(palette.tint)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .accessibilityIdentifier("task-view-loading")
                        }
                        if let error {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(error).rnFont(14).foregroundStyle(palette.danger)
                                    .textSelection(.enabled)
                                    .accessibilityIdentifier("task-view-error")
                                retryButton
                                DiagnosticsFailureAction(model: model, palette: palette)
                            }
                            .id("task-view-error")
                        }
                        if model.taskRecoveryCheckpointError != nil {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(strings.text("taskEdit.draftNotSavedForRecovery"))
                                    .rnFont(14).foregroundStyle(palette.danger)
                                    .accessibilityIdentifier("task-recovery-checkpoint-error")
                                Button(strings.text("common.retry")) {
                                    Task { await model.retryTaskDraftCheckpoint() }
                                }
                                .frame(minWidth: 44, minHeight: 44)
                                .accessibilityIdentifier("task-recovery-checkpoint-retry")
                            }
                            .id("task-recovery-checkpoint-error")
                        } else if rows.isEmpty && !busy {
                            Text(strings.text("common.notSet")).rnFont(14).foregroundStyle(palette.secondary)
                            retryButton
                        }
                    }
                    .padding([.horizontal, .bottom], 20).padding(.top, draftSavedLineReserved ? 0 : 20)
                    .frame(maxWidth: windowLayout.readingColumn).frame(maxWidth: .infinity)
                    .padding(.bottom, keyboardHeight > 0 ? Self.keyboardSuggestionBarAllowance : 0)
                    .background(EnclosingScrollViewFinder(box: editorScrollBox))
                }
                .scrollDisabled(checklistDragRow != nil)
                .scrollDismissesKeyboard(.interactively)
                .onPreferenceChange(ChecklistRowFramesPreference.self) { frames in
                    let rowAppeared = !Set(frames.keys).isSubset(of: Set(checklistFrames.keys))
                    checklistFrames = frames
                    if rowAppeared { scrollChecklistFocus() }
                }
                .task(id: checklistDragRow != nil) {
                    while checklistDragRow != nil, !Task.isCancelled {
                        if !frozen { checklistDragTarget = checklistDropTarget() }
                        try? await Task.sleep(nanoseconds: 50_000_000)
                    }
                }
                .onDisappear { checklistDragRow = nil; checklistDragTarget = nil }
                .onChange(of: focusedChecklistIndex) { _ in scrollChecklistFocus() }
                .onChange(of: error) { message in
                    guard message != nil else { return }
                    DispatchQueue.main.async { reader.scrollTo("task-view-error", anchor: .top) }
                }
                .onChange(of: model.taskAttachmentError) { message in
                    guard message != nil else { return }
                    DispatchQueue.main.async { reader.scrollTo("task-attachment-recovery-status", anchor: .top) }
                }
                .onChange(of: model.taskRecoveryCheckpointError) { message in
                    guard message != nil else { return }
                    DispatchQueue.main.async { reader.scrollTo("task-recovery-checkpoint-error", anchor: .top) }
                }
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                    scrollChecklistFocus()
                }
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
                    guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
                          let window = editorScrollBox.view?.window else { return }
                    keyboardHeight = note.keyboardFloats ? 0 : max(0, window.bounds.maxY - window.convert(frame, from: window.screen.coordinateSpace).minY)
                    scrollChecklistFocus()
                }
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
                    keyboardHeight = 0
                    #if DEBUG
                    if EditorScrollProbe.enabled { editorScrollBox.probe.keyboardHid() }
                    #endif
                }
                .accessibilityIdentifier("task-editor-scroll")
            }
        }
        .foregroundStyle(palette.text).background(palette.card)
        .tint(palette.tint)
        .interactiveDismissDisabled(frozen || model.taskDirty || ownedCloseDecision || modalPresented)
        .background {
            if !model.taskPaneAvailable {
                TaskSheetDismissAttempt {
                    guard !closeDisabled, !discardConfirm, model.taskDirty || ownedCloseDecision else { return }
                    requestClose()
                }.frame(width: 0, height: 0).accessibilityHidden(true)
            }
        }
        .alert(strings.text(ownedCloseDecision ? "taskEdit.finishDraft" : "taskEdit.discardChanges"), isPresented: $discardConfirm) {
            Button(strings.text("common.discard"), role: .destructive) {
                endEditingBeforeAction()
                if ownedCloseDecision { Task { await model.discardTaskRecoveryDraft(close: true) } }
                else { model.discardTask() }
            }
                .accessibilityIdentifier("task-editor-discard")
            if !readOnly && (model.taskAttachmentState == .none || model.taskAttachmentState == .active) {
                Button(strings.text("common.save")) {
                    endEditingBeforeAction()
                    Task { await model.saveTaskAndClose() }
                }
                .disabled(operationFrozen || readOnly || model.taskPersonCreateNeedsReview)
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier("task-editor-save-close")
            }
            if model.taskRecoveryAvailable {
                Button(strings.text("taskEdit.keepForLater")) {
                    Task { await model.keepTaskRecoveryForLater() }
                }
                .accessibilityIdentifier("task-editor-keep-for-later")
            }
            Button(strings.text("common.cancel"), role: .cancel) {}
                .accessibilityIdentifier("task-editor-keep-editing")
        } message: {
            Text(strings.text(model.taskAttachmentState == .active ? "taskEdit.finishDraftSaveDesc"
                : ownedCloseDecision ? "taskEdit.finishDraftDesc" : "taskEdit.discardChangesDesc"))
        }
        .alert(strings.text("taskEdit.discardChanges"), isPresented: $referenceLeavePrompt) {
            Button(strings.text("common.discard"), role: .destructive) { model.resolveTaskReferenceLeave(save: false) }
                .accessibilityIdentifier("task-reference-leave-discard")
            Button(strings.text("common.save")) { model.resolveTaskReferenceLeave(save: true) }
                .disabled(operationFrozen || model.taskPersonCreateNeedsReview)
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier("task-reference-leave-save")
            Button(strings.text("common.cancel"), role: .cancel) { model.resolveTaskReferenceLeave(save: nil) }
                .accessibilityIdentifier("task-reference-leave-cancel")
        } message: {
            Text(strings.text("taskEdit.discardChangesDesc"))
        }
        .onChange(of: model.taskReferenceLeave != nil) { _, pending in referenceLeavePrompt = pending }
        .onChange(of: noteFocused) { _, _ in endNoteWritingIfIdle() }
        .onChange(of: busy) { _, _ in endNoteWritingIfIdle() }
        .onChange(of: notePasting) { _, _ in endNoteWritingIfIdle() }
        .alert(strings.text("taskEdit.editorLayoutHelpLabel"), isPresented: $layoutHelpShown) {
            Button(strings.text("common.ok")) {}.accessibilityIdentifier("task-editor-layout-help-dismiss")
        } message: {
            Text(strings.text("taskEdit.editorLayoutHelpText"))
        }
        .onAppear {
            ownedMenuPromptVisible = model.taskOwnedMenuAction != nil
            initializeSections()
        }
        .onChange(of: model.taskEditor.text("id")) { _ in
            cancelFileImporter()
            waitingAssignment = nil; backdatedCompletion = nil; initializeSections()
        }
        .onChange(of: model.taskEditorSession) { _ in
            cancelFileImporter()
            waitingAssignment = nil; backdatedCompletion = nil
            sectionHelpExpanded = []; sectionGuideErrors = []; sectionGuideAttempts = [:]
        }
        .onChange(of: model.taskOwnedMenuAction) { action in ownedMenuPromptVisible = action != nil }
        .onDisappear { model.retireTaskAI(); cancelFileImporter(); backdatedCompletion = nil; sectionHelpExpanded = []; sectionGuideErrors = []; sectionGuideAttempts = [:] }
        .onChange(of: model.currentLanguage) { _ in model.refreshTaskAIOptions() }
        .onChange(of: model.busy) { active in if !active { model.refreshTaskAIOptions() } }
        .onChange(of: model.taskChecklistFocusIndex) { index in focusedChecklistIndex = index }
    }

    private var ownedMenuTitle: String {
        switch model.taskOwnedMenuAction {
        case .delete: return strings.text("common.delete")
        case .duplicate: return strings.text("taskEdit.duplicateTask")
        case .promote: return strings.text("task.createProjectFromTask")
        case nil: return strings.text("common.more")
        }
    }

    private func cancelFileImporter() {
        model.cancelTaskFileImport()
        fileImporterID = nil
    }

    private func scrollChecklistFocus() {
        guard let index = focusedChecklistIndex else { return }
        checklistScrollLoop.generation &+= 1
        let generation = checklistScrollLoop.generation
        func step(_ attempt: Int) {
            guard checklistScrollLoop.generation == generation else { return }
            guard focusedChecklistIndex == index, model.taskChecklistFocusIndex == index,
                  checklistEditing, !readOnly, !checklistReordering,
                  model.taskChecklistField.objects("items").contains(where: { $0.number("index") == index }) else { return }
            var outcome = ChecklistScrollOutcome.missing
            if let scrollView = resolveEditorScrollView() { outcome = scrollFocusedChecklistInput(scrollView) }
            guard outcome != .verified, attempt < ChecklistScrollLoop.attempts else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + ChecklistScrollLoop.interval) { step(attempt + 1) }
        }
        DispatchQueue.main.async { step(0) }
    }

    private func resolveEditorScrollView() -> UIScrollView? {
        if let view = editorScrollBox.view, view.window != nil { return view }
        guard let anchor = editorScrollBox.anchor, anchor.window != nil else { return nil }
        var ancestor = anchor.superview
        while let candidate = ancestor, !(candidate is UIScrollView) { ancestor = candidate.superview }
        editorScrollBox.view = ancestor as? UIScrollView
        return editorScrollBox.view
    }

    private func scrollFocusedChecklistInput(_ scrollView: UIScrollView) -> ChecklistScrollOutcome {
        guard let input = Self.firstResponder(in: scrollView) else { return .missing }
        let row = input.convert(input.bounds, to: nil)
        let viewport = scrollView.convert(scrollView.bounds, to: nil)
        let keyboardTop = keyboardHeight > 0 ? (scrollView.window?.bounds.maxY ?? viewport.maxY) - keyboardHeight : viewport.maxY
        let visibleTop = viewport.minY, visibleBottom = min(viewport.maxY, keyboardTop)
        guard visibleBottom - visibleTop > row.height else { return .covered }
        let targetTop = visibleTop + (visibleBottom - visibleTop - row.height) * 0.3
        let inset = scrollView.adjustedContentInset
        let maxOffset = max(-inset.top, scrollView.contentSize.height + inset.bottom - scrollView.bounds.height)
        let offset = min(max(scrollView.contentOffset.y + row.minY - targetTop, -inset.top), maxOffset)
        if abs(offset - scrollView.contentOffset.y) > 0.5 {
            scrollView.setContentOffset(CGPoint(x: scrollView.contentOffset.x, y: offset), animated: false)
            return .scrolled
        }
        return row.minY >= visibleTop && row.maxY <= visibleBottom ? .verified : .covered
    }

    private static let keyboardSuggestionBarAllowance: CGFloat = 44

    private static func firstResponder(in view: UIView) -> UIView? {
        if view.isFirstResponder { return view }
        for child in view.subviews { if let found = firstResponder(in: child) { return found } }
        return nil
    }

    private var editorFields: some View {
        VStack(alignment: .leading, spacing: 12) {
            Group {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 0) {
                    if let completeLabel = statusCompleteLabel { completionCircle(completeLabel) }
                    else if completionSlotReserved { Color.clear.frame(width: 32, height: 44).accessibilityHidden(true) }
                    TextField(strings.text("taskEdit.titleLabel"), text: Binding(
                        get: { model.taskTitleDraft }, set: { model.setTaskTitleDraft($0) }), axis: .vertical)
                        .rnFont(18, .bold).lineLimit(1...6)
                        .modifier(TaskDraftDirection(direction: model.taskEditorDraftDirection == "rtl"
                            ? .rightToLeft : .leftToRight))
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .accessibilityLabel(strings.text("taskEdit.titleLabel"))
                        .accessibilityIdentifier("task-editor-title")
                        .disabled(model.taskScheduleUpdating)
                    if model.taskEditorFocusStarShown { focusStarButton }
                }
                headerChips
                if model.taskAIOptions.flag("enabled") {
                    VStack(alignment: .leading, spacing: 8) {
                        if model.taskAIWorking {
                            HStack(spacing: 10) {
                                ProgressView().accessibilityHidden(true)
                                Text(model.taskAIOptions.text("working")).rnFont(14).fixedSize(horizontal: false, vertical: true)
                                    .accessibilityIdentifier("task-ai-working")
                                Spacer(minLength: 8)
                                Button(strings.text("common.cancel")) { model.retireTaskAI() }
                                    .frame(minWidth: 44, minHeight: 44).accessibilityIdentifier("task-ai-cancel")
                            }
                        } else {
                            Button {
                                endEditingBeforeAction(); model.requestTaskAI("clarify")
                            } label: {
                                Label(model.taskAIOptions.text("clarify"), systemImage: "sparkles")
                                    .rnFont(14, .semibold).fixedSize(horizontal: false, vertical: true)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).disabled(!model.taskAICanRequest).accessibilityIdentifier("task-ai-clarify")
                            Button {
                                endEditingBeforeAction(); model.requestTaskAI("breakdown")
                            } label: {
                                Label(model.taskAIOptions.text("breakdown"), systemImage: "list.bullet.indent")
                                    .rnFont(14, .semibold).fixedSize(horizontal: false, vertical: true)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).disabled(!model.taskAICanRequest).accessibilityIdentifier("task-ai-breakdown")
                        }
                    }
                    .foregroundStyle(palette.tint)
                }
            }
            if model.taskEditor.object("draft").text("status") == "reference" {
                Button {
                    guard model.taskStatusEditable("next") else { return }
                    endEditingBeforeAction()
                    Task { _ = await model.editTaskStatus("next") }
                } label: {
                    Text(strings.text("reference.convertToAction")).rnFont(14, .semibold)
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(palette.tint)
                .disabled(!model.taskStatusEditable("next"))
                .accessibilityIdentifier("task-reference-convert-to-action")
            }
            }
            .disabled(busy)
            let sections = model.taskEditor.object("layout").objects("sections")
            let shown = sections.flatMap(cardFields)
            let main = model.taskMainFields ?? Set(shown)
            fieldGroups(shown.filter { main.contains($0) })
            let folded = sections.map { TaskEditorFoldedSection(section: $0, fields: cardFields($0).filter { !main.contains($0) }) }
                .filter { !$0.fields.isEmpty }
            let foldedCount = folded.reduce(0) { $0 + $1.fields.count }
            if foldedCount > 0 { moreFieldsRow(foldedCount) }
            if model.taskMoreFieldsOpen {
                ForEach(folded) { entry in
                    if !entry.section.text("titleKey").isEmpty { moreFieldsHeading(entry.section) }
                    fieldGroups(entry.fields)
                }
            }
        }
        .disabled(frozenBeyondBusy)
        .task(id: [model.taskEditor.text("id"), String(model.taskEditorSession),
                   model.taskTitleDraft, model.taskNoteDraft, model.currentLanguage]) {
            await model.refreshTaskEditorDraftDirection()
        }
        .task(id: [model.taskEditor.text("id"), noteWriting ? "" : model.taskNoteDraft, model.taskViewRefreshKey, String(busy),
                   String(model.taskViewRefreshHeld)]) {
            guard !busy else { return }
            try? await Task.sleep(nanoseconds: 200_000_000)
            guard !Task.isCancelled else { return }
            await model.refreshTaskViewRows()
        }
    }

    private func taskAIDialog(ownerID: UUID) -> some View {
        let answer = model.taskAIAnswer
        let choices = answer.objects("choices")
        return GeometryReader { geometry in
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea().onTapGesture { model.dismissTaskAIAnswer() }.accessibilityHidden(true)
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        Text(answer.text("title")).rnFont(18, .bold).accessibilityAddTraits(.isHeader)
                            .fixedSize(horizontal: false, vertical: true)
                        if let message = answer["message"] as? String, !message.isEmpty {
                            Text(message).rnFont(15).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                        if answer.text("kind") == "alert" {
                            Button(strings.text("common.ok")) { model.dismissTaskAIAnswer() }
                                .rnFont(15, .semibold).frame(maxWidth: .infinity, minHeight: 44)
                                .accessibilityIdentifier("task-ai-alert-dismiss")
                        } else {
                            ForEach(choices.indices, id: \.self) { index in
                                Button {
                                    endEditingBeforeAction(); model.applyTaskAIChoice(ownerID: ownerID, index: index)
                                } label: {
                                    Text(choices[index].text("label")).rnFont(15, choices[index].text("variant") == "primary" ? .semibold : .regular)
                                        .fixedSize(horizontal: false, vertical: true)
                                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain).foregroundStyle(palette.tint).disabled(model.busy)
                                .accessibilityIdentifier("task-ai-choice-\(index)")
                            }
                        }
                    }
                    .padding(20)
                }
                .frame(maxWidth: 520, maxHeight: max(160, geometry.size.height - 48))
                .background(palette.card, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(palette.border, lineWidth: 1))
                .padding(24)
                .accessibilityIdentifier("task-ai-dialog")
                .accessibilityAction(.escape) { model.dismissTaskAIAnswer() }
            }
        }
    }

    private var checklistShown: Bool {
        model.taskEditor.object("layout").objects("sections").contains { visibleFields($0).contains("checklist") }
    }

    private func revealChecklist() {
        endEditingBeforeAction()
        checklistEditing = false
        DispatchQueue.main.async { checklistAppendFocused = true }
    }

    private func endNoteWritingIfIdle() {
        #if DEBUG && (targetEnvironment(simulator) || NATIVE_DEVICE_TEST)
        if notePasting && model.noteImagePasteTestRemovesField { noteWriting = false; return }
        #endif
        if !noteFocused && !busy && !notePasting { noteWriting = false }
    }

    private func initializeSections() {
        let id = model.taskEditor.text("id")
        guard !id.isEmpty, sectionTaskID != id else { return }
        sectionTaskID = id
        datePickerID = ""
        fieldSheet = nil
        noteWriting = false
        checklistEditing = false
        sectionHelpExpanded = []; sectionGuideErrors = []; sectionGuideAttempts = [:]
    }

    private func visibleFields(_ section: CoreObject) -> [String] {
        (section["fields"] as? [String] ?? []).filter { field in
            ["description", "location", "assignedTo", "priority", "energyLevel", "timeEstimate", "contexts", "tags", "startTime", "dueDate", "reviewAt", "recurrence", "checklist", "attachments"].contains(field)
                || (field == "status" && model.taskEditor.object("layout").flag("showStatusField"))
                || (field == model.taskDestination.object("destination").text("fieldId"))
                || (field == "section" && model.taskDestination.object("section").flag("visible"))
        }
    }

    private static let headerFieldIds = ["status", "project", "area"]

    private var headerFields: Set<String> {
        let shown = Set(model.taskEditor.object("layout").objects("sections").flatMap(visibleFields))
        return shown.intersection(["status", model.taskDestination.object("destination").text("fieldId")])
    }

    private func cardFields(_ section: CoreObject) -> [String] {
        visibleFields(section).filter { !Self.headerFieldIds.contains($0) }
    }

    @ViewBuilder private var headerChips: some View {
        let fields = headerFields
        if !fields.isEmpty {
            TaskHeaderChipsLayout(spacing: 8, halfWidthCap: !dynamicTypeSize.isAccessibilitySize) {
                if fields.contains("status") { rowView("status", chip: true) }
                if let destination = fields.first(where: { $0 != "status" }) { plainRow(destination, chip: true) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private func fieldGroups(_ fields: [String]) -> some View {
        ForEach(TaskEditorRowGroup.partition(fields), id: \.fields) { group in
            if group.isRows {
                VStack(spacing: 0) {
                    ForEach(Array(group.fields.enumerated()), id: \.element) { rowIndex, field in
                        if rowIndex > 0 {
                            palette.border.frame(height: 1 / displayScale).padding(.leading, 12)
                        }
                        editorRowEntry(field).disabled(busy)
                    }
                }
                .background(palette.card, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                .frame(maxWidth: 480, alignment: .leading)
            } else {
                ForEach(group.fields, id: \.self) { field in
                    editorField(field).disabled(busy && field != "checklist")
                }
            }
        }
    }

    private func moreFieldsRow(_ count: Int) -> some View {
        let open = model.taskMoreFieldsOpen
        return PickerRowButton {
            endEditingBeforeAction()
            model.toggleTaskMoreFields()
        } label: {
            HStack(spacing: 8) {
                Text(strings.text("taskEdit.moreFields").replacingOccurrences(of: "{{count}}", with: String(count)))
                    .rnFont(15, .semibold).foregroundStyle(palette.tint)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                AppIcon(name: "chevron", size: 16).rotationEffect(.degrees(open ? 0 : -90))
                    .foregroundStyle(palette.secondary)
            }
            .frame(maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
        }
        .disabled(frozen)
        .padding(.top, 4).overlay(alignment: .top) { palette.border.frame(height: 1) }
        .accessibilityValue(strings.text(open ? "markdown.collapse" : "markdown.expand"))
        .accessibilityIdentifier("task-more-fields")
    }

    @ViewBuilder private func moreFieldsHeading(_ section: CoreObject) -> some View {
        let id = section.text("id")
        let help = model.taskEditorSectionHelp.object(id)
        HStack(spacing: 4) {
            Text(strings.text(section.text("titleKey")).uppercased()).rnFont(12, .bold).tracking(0.6)
                .foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
                .frame(minHeight: 44).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("task-editor-section-" + id)
            if !help.isEmpty {
                PickerRowButton {
                    if sectionHelpExpanded.contains(id) { sectionHelpExpanded.remove(id) }
                    else { sectionHelpExpanded.insert(id) }
                } label: {
                    Image(systemName: "questionmark.circle").font(.system(size: 16))
                        .foregroundStyle(palette.secondary).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .disabled(frozen)
                .accessibilityLabel(model.taskEditorSectionHelp.text("help") + ": " + help.text("title"))
                .accessibilityValue(strings.text(sectionHelpExpanded.contains(id) ? "markdown.collapse" : "markdown.expand"))
                .accessibilityIdentifier("task-editor-section-help-" + id)
            }
            Spacer(minLength: 0)
        }
        .padding(.top, 8)
        if sectionHelpExpanded.contains(id), !help.isEmpty { editorSectionHelp(id) }
    }

    private func editorSectionHelp(_ id: String) -> some View {
        let help = model.taskEditorSectionHelp
        return VStack(alignment: .leading, spacing: 8) {
            Text(help.object(id).text("body")).rnFont(13).foregroundStyle(palette.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("task-editor-section-help-body-" + id)
            PickerRowButton {
                sectionGuideErrors.remove(id)
                let attempt = UUID()
                sectionGuideAttempts[id] = attempt
                model.openTaskEditorSectionGuide(id) { opened in
                    guard sectionGuideAttempts[id] == attempt else { return }
                    if !opened { sectionGuideErrors.insert(id) }
                }
            } label: {
                Label(help.text("readGuide"), systemImage: "arrow.up.right.square").rnFont(13, .semibold)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .foregroundStyle(palette.tint).disabled(frozen)
            .accessibilityAddTraits(.isLink).accessibilityIdentifier("task-editor-section-guide-" + id)
            if sectionGuideErrors.contains(id) {
                Text(help.text("guideError")).rnFont(13).foregroundStyle(palette.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("task-editor-section-guide-error-" + id)
            }
        }
    }

    @ViewBuilder private func editorRowEntry(_ field: String) -> some View {
        if field == "section" {
            HStack(spacing: 4) {
                TaskEditorRowView(
                    model: model,
                    palette: palette,
                    field: field,
                    frozen: frozen,
                    beforeAction: endEditingBeforeAction,
                    openSheet: { fieldSheet = TaskEditorFieldSheetItem(id: $0) },
                    openWaiting: { current in
                        model.preserveTaskTokenInputForTransientModal()
                        _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                        model.retireTaskAI()
                        waitingAssignment = current
                    },
                    openBackdate: openTaskBackdatedCompletion
                )
                if !model.taskEditor.object("draft").text("sectionId").isEmpty {
                    PickerRowButton {
                        endEditingBeforeAction()
                        Task { await model.clearTaskSection() }
                    } label: {
                        AppIcon(name: "x", size: 14).foregroundStyle(palette.secondary)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .disabled(frozen || model.taskDestination.flag("readOnly"))
                    .accessibilityLabel(strings.text("common.clear"))
                    .accessibilityIdentifier("task-editor-project-section-clear")
                }
            }
        } else if field == "timeEstimate" {
            VStack(alignment: .leading, spacing: 0) {
                TaskEditorRowView(
                    model: model,
                    palette: palette,
                    field: field,
                    frozen: frozen,
                    beforeAction: endEditingBeforeAction,
                    openSheet: { fieldSheet = TaskEditorFieldSheetItem(id: $0) },
                    openWaiting: { current in
                        model.preserveTaskTokenInputForTransientModal()
                        _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                        model.retireTaskAI()
                        waitingAssignment = current
                    },
                    openBackdate: openTaskBackdatedCompletion
                )
                if estimate.flag("customSelected") || model.taskEditor.object("fields").object("timeSpent").flag("enabled") {
                    estimateExtraInputs
                }
            }
        } else {
            plainRow(field)
        }
    }

    private func plainRow(_ field: String, chip: Bool = false) -> some View {
        rowView(field, chip: chip).modifier(TaskFieldOpenMenu(model: model, field: field, token: nil, beforeAction: endEditingBeforeAction))
    }

    private func rowView(_ field: String, chip: Bool = false) -> some View {
        TaskEditorRowView(
            model: model,
            palette: palette,
            field: field,
            chip: chip,
            frozen: frozen,
            beforeAction: endEditingBeforeAction,
            openSheet: { fieldSheet = TaskEditorFieldSheetItem(id: $0) },
            openWaiting: { current in
                model.preserveTaskTokenInputForTransientModal()
                _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                model.retireTaskAI()
                waitingAssignment = current
            },
            openBackdate: openTaskBackdatedCompletion
        )
    }

    private var completionSlotReserved: Bool {
        headerFields.contains("status")
            && ["inbox", "next", "waiting", "someday"].contains(model.taskEditor.object("draft").text("status"))
    }

    private func completionCircle(_ completeLabel: String) -> some View {
        PickerRowButton {
            endEditingBeforeAction()
            Task { await model.completeTaskFromPreview() }
        } label: {
            Circle().stroke(palette.secondary, lineWidth: 1.5).frame(width: 24, height: 24)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .disabled(frozen || modalPresented || discardConfirm || !model.taskPreviewCompletionEnabled)
        .padding(.leading, -10).padding(.trailing, -2)
        .accessibilityLabel(completeLabel)
        .accessibilityIdentifier("task-preview-mark-done")
    }

    private var statusCompleteLabel: String? {
        guard value.text("id") == model.taskEditor.text("id") else { return nil }
        let label = rows.first { $0.text("type") == "status" }?.text("completeLabel") ?? ""
        return label.isEmpty ? nil : label
    }

    private func markDoneButton(_ completeLabel: String) -> some View {
        PickerRowButton {
            endEditingBeforeAction()
            Task { await model.completeTaskFromPreview() }
        } label: {
            Text(completeLabel).rnFont(14, .semibold)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14).frame(minWidth: 44, minHeight: 44)
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.tint, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .foregroundStyle(palette.tint)
        .disabled(frozen || modalPresented || discardConfirm || !model.taskPreviewCompletionEnabled)
        .accessibilityIdentifier("task-preview-mark-done")
    }

    private var estimateExtraInputs: some View {
        VStack(alignment: .leading, spacing: 8) {
            if estimate.flag("customSelected") {
                TextField("2h30", text: Binding(
                    get: { model.taskEstimateInput }, set: { model.setTaskEstimateInput($0) }))
                    .rnFont(16).textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.done)
                    .padding(12).frame(minHeight: 44).background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                    .onSubmit {
                        endEditingBeforeAction()
                        Task { await model.commitTaskEstimateInput() }
                    }
                    .accessibilityLabel(fieldLabel("timeEstimate") + ": " + estimate.text("customLabel"))
                    .accessibilityIdentifier("task-editor-timeEstimate-input")
                    .disabled(model.taskScheduleUpdating)
            }
            if model.taskEditor.object("fields").object("timeSpent").flag("enabled") {
                HStack(spacing: 6) {
                    TaskEditorMetadataGlyph(kind: "hourglass", size: 16)
                    Text(strings.text("taskEdit.timeSpentLabel").uppercased()).rnFont(14)
                }
                .foregroundStyle(palette.secondary).accessibilityAddTraits(.isHeader)
                TextField(strings.text("taskEdit.timeSpentPlaceholder"), text: Binding(
                    get: { model.taskTimeSpentInput }, set: { model.setTaskTimeSpentInput($0) }))
                    .rnFont(16).keyboardType(.numberPad).submitLabel(.done)
                    .padding(12).frame(minHeight: 44)
                    .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                    .onSubmit {
                        endEditingBeforeAction()
                        Task { await model.commitTaskTimeSpentInput() }
                    }
                    .accessibilityLabel(strings.text("taskEdit.timeSpentLabel"))
                    .accessibilityIdentifier("task-editor-timeSpent-input")
                    .disabled(model.taskScheduleUpdating)
            }
        }
        .padding(.horizontal, 12).padding(.bottom, 12)
    }

    @ViewBuilder private func editorField(_ field: String) -> some View {
        if field == "description" && !noteWriting {
            noteAtRest
        } else if field == "description" {
            ZStack(alignment: .topLeading) {
                NativeMarkdownTextEditor(text: Binding(get: { model.taskNoteDraft }, set: { model.setTaskNoteDraft($0) }),
                    enabled: !model.taskScheduleUpdating, pairs: true, fontSize: 16, minHeight: 24,
                    rightToLeft: model.taskEditorDraftDirection == "rtl", palette: palette,
                    label: strings.text("taskEdit.descriptionLabel"), identifier: "task-editor-note",
                    focused: $noteFocused, pasting: $notePasting, focusOnAppear: true,
                    referenceTaskID: model.markdownReferenceTaskID, read: { await model.markdownEditorRead($0, $1) },
                    pasteImages: { await model.importPastedTaskNoteImages($0) })
                if model.taskNoteDraft.isEmpty {
                    Text(strings.text("taskEdit.descriptionPlaceholder"))
                        .rnFont(16).foregroundStyle(palette.secondary)
                        .padding(.horizontal, 5).padding(.vertical, 8)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .padding(8).background(palette.input, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
        } else if field == "location" {
            VStack(alignment: .leading, spacing: 8) {
                label(strings.text("taskEdit.locationLabel"))
                TextField(strings.text("taskEdit.locationPlaceholder"), text: Binding(
                    get: { model.taskLocationDraft }, set: { model.setTaskLocationDraft($0) }))
                    .rnFont(16).padding(12).frame(minHeight: 44)
                    .submitLabel(.done).onSubmit(endEditingBeforeAction)
                    .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                    .accessibilityLabel(strings.text("taskEdit.locationLabel"))
                    .accessibilityHint(strings.text("taskEdit.locationPlaceholder"))
                    .accessibilityIdentifier("task-editor-location")
                    .disabled(model.taskScheduleUpdating)
            }
        } else if field == "checklist" {
            if !checklistEditing, let row = rows.first(where: { $0.text("type") == "checklist" }),
               value.text("id") == model.taskEditor.text("id") {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 8) {
                        label(row.text("label"))
                        Spacer(minLength: 4)
                        if !model.taskChecklist.isEmpty {
                            PickerRowButton {
                                endEditingBeforeAction()
                                checklistEditing = true
                            } label: {
                                Image(systemName: "pencil").frame(width: 44, height: 44).contentShape(Rectangle())
                            }
                            .foregroundStyle(palette.tint).disabled(frozen)
                            .accessibilityLabel(strings.text("common.edit"))
                            .accessibilityIdentifier("task-checklist-edit")
                        }
                    }
                    checklistRows(row)
                }
            } else {
                checklistEditor
            }
        } else if field == "attachments" {
            attachmentEditor
        } else if field == "contexts" || field == "tags" {
            TaskTokenField(model: model, palette: palette, field: field, beforeAction: endEditingBeforeAction)
                .disabled(model.taskScheduleUpdating)
        }
    }

    private func openTaskBackdatedCompletion() {
        guard model.taskStatusEditable("done") else { return }
        let start = model.taskEditor.object("backdatedCompletionStart")
        let initialValue = start["initialValue"] as? String
        let date = initialValue.flatMap(TaskDatePickerComponents.instant) ?? Date()
        let draft = TaskBackdatedCompletionDraft(
            taskID: model.taskEditor.text("id"), session: model.taskEditorSession,
            date: date, instant: initialValue ?? TaskDatePickerComponents.instantString(date),
            minutesText: model.taskBackdatedCompletionMinutesSeed,
            showMinutes: model.taskEditor.object("fields").object("timeSpent").flag("enabled"))
        model.preserveTaskTokenInputForTransientModal()
        _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        model.retireTaskAI(); backdatedCompletion = draft
    }

    private var checklistEditor: some View {
        let field = model.taskChecklistField
        let labels = field.object("labels")
        let items = field.objects("items")
        let sessionRows = checklistRowSession.sync(items)
        let order = sessionRows.map(\.identity)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                label(field.text("label"))
                Spacer(minLength: 4)
                if field.flag("canReorder") {
                    PickerRowButton {
                        endEditingBeforeAction()
                        checklistReordering.toggle()
                    } label: {
                        Text(labels.text(checklistReordering ? "done" : "reorder"))
                            .rnFont(14, .semibold).frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .foregroundStyle(palette.tint).disabled(frozen)
                    .accessibilityIdentifier("task-checklist-reorder")
                }
                if checklistEditing {
                    PickerRowButton {
                        endEditingBeforeAction()
                        checklistReordering = false
                        checklistEditing = false
                    } label: {
                        Text(strings.text("common.done")).rnFont(14, .bold).frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .foregroundStyle(palette.tint).disabled(frozen)
                    .accessibilityIdentifier("task-checklist-done")
                }
            }
            if model.taskEditor.flag("canPreserveChecklistOnRepeat"), !items.isEmpty {
                Toggle(model.label("taskEdit.resetChecklistOnRepeat"), isOn: Binding(
                    get: { !model.taskEditor.object("draft").flag("preserveChecklistOnRepeat") },
                    set: { _ in endEditingBeforeAction(); model.toggleTaskChecklistRecurrence() }))
                    .disabled(frozen)
                Text(model.label("taskEdit.resetChecklistOnRepeatHint")).rnFont(12).foregroundStyle(palette.secondary)
            }
            ForEach(sessionRows, id: \.identity) { row in
                let item = row.item
                HStack(spacing: 0) {
                    checklistHandle(row.identity, index: item.number("index"), labels: labels)
                    if checklistReordering {
                        checklistOrderRow(item).disabled(frozen)
                    } else {
                        checklistEditRow(item, placeholder: labels.text("placeholder"), bullets: field.flag("bullets"))
                    }
                }
                .background(checklistDragRow == row.identity ? palette.card : Color.clear)
                .offset(y: checklistDragOffset(row.identity, order: order))
                .id("task-checklist-row-\(row.identity)")
                .background(GeometryReader { geometry in
                    Color.clear.preference(key: ChecklistRowFramesPreference.self,
                        value: [row.identity: geometry.frame(in: .global)])
                })
                .zIndex(checklistDragRow == row.identity ? 1 : 0)
            }
            if !checklistReordering, field.flag("canAdd") {
                PickerRowButton {
                    endEditingBeforeAction()
                    Task { await model.editTaskChecklist(["kind": "add"]) }
                } label: {
                    Text(labels.text("add")).rnFont(14, .semibold)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .foregroundStyle(palette.tint).disabled(frozen)
                .accessibilityIdentifier("task-checklist-add")
            }
            if field.flag("canReset") {
                PickerRowButton {
                    endEditingBeforeAction()
                    Task { await model.resetTaskChecklist() }
                } label: {
                    Text(labels.text("reset")).rnFont(14)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .foregroundStyle(palette.tint).disabled(frozen)
                .accessibilityIdentifier("task-checklist-reset")
            }
        }
        .onChange(of: model.taskEditorSession) { _ in
            checklistReordering = false; checklistRowSession = ChecklistRowSession()
            checklistDragRow = nil; checklistDragTarget = nil; checklistActionRow = nil
        }
        .confirmationDialog(labels.text("actions"), isPresented: Binding(
            get: { checklistActionRow != nil }, set: { if !$0 { checklistActionRow = nil } }), titleVisibility: .visible) {
            if let identity = checklistActionRow,
               let index = sessionRows.firstIndex(where: { $0.identity == identity }) {
                Button(model.label("projects.moveUp")) { moveChecklistItem(from: index, to: index - 1) }.disabled(index == 0)
                Button(model.label("projects.moveDown")) { moveChecklistItem(from: index, to: index + 1) }.disabled(index == items.count - 1)
                Button(labels.text("moveTop")) { moveChecklistItem(from: index, to: 0) }.disabled(index == 0)
                Button(labels.text("moveBottom")) { moveChecklistItem(from: index, to: items.count - 1) }.disabled(index == items.count - 1)
                Button(labels.text("addBelow")) {
                    endEditingBeforeAction()
                    Task { await model.editTaskChecklist(["kind": "insertAfter", "index": index]) }
                }.disabled((model.taskChecklistInputs[index] ?? items[index].text("title")).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            Button(strings.text("common.cancel"), role: .cancel) { checklistActionRow = nil }
        }
    }

    private func checklistHandle(_ identity: String, index: Int, labels: CoreObject) -> some View {
        Image(systemName: "line.3.horizontal")
            .foregroundStyle(palette.secondary).frame(width: 44, height: 44).contentShape(Rectangle())
            .accessibilityElement().accessibilityLabel(labels.text("drag"))
            .accessibilityHint(labels.text("actions")).accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("task-checklist-drag-\(index)")
            .accessibilityAction { if !frozen { endEditingBeforeAction(); checklistActionRow = identity } }
            .overlay(ChecklistHandleDrag(enabled: !frozen, rowsSpan: checklistRowsSpan, tap: {
                endEditingBeforeAction(); checklistActionRow = identity
            }, moved: { start, pointer in
                guard model.taskChecklistField.objects("items").count > 1 else { return }
                if checklistDragRow == nil {
                    endEditingBeforeAction(); focusedChecklistIndex = nil; checklistActionRow = nil
                    checklistDragStartPointer = start
                    checklistDragOriginY = checklistFrames[identity]?.minY ?? 0
                    checklistDragRow = identity
                }
                checklistDragPointer = pointer
                checklistDragTarget = checklistDropTarget()
            }, ended: { finished in
                guard finished, !frozen, checklistDragRow == identity else {
                    checklistDragRow = nil; checklistDragTarget = nil
                    return
                }
                let rows = checklistRowSession.sync(model.taskChecklistField.objects("items"))
                let from = rows.firstIndex { $0.identity == identity }
                let target = checklistDropTarget()
                let to = rows.firstIndex { $0.identity == target }
                checklistDragRow = nil; checklistDragTarget = nil
                if let from, let to, from != to { moveChecklistItem(from: from, to: to, dragged: true) }
            }))
            .disabled(frozen)
    }

    private func checklistRowsSpan() -> ClosedRange<CGFloat>? {
        guard let top = checklistFrames.values.map(\.minY).min(),
              let bottom = checklistFrames.values.map(\.maxY).max() else { return nil }
        return top...bottom
    }

    private func checklistDragOffset(_ identity: String, order: [String]) -> CGFloat {
        guard let dragged = checklistDragRow, let frame = checklistFrames[dragged] else { return 0 }
        if identity == dragged { return checklistDragPointer - checklistDragStartPointer + checklistDragOriginY - frame.minY }
        guard let target = checklistDragTarget, let from = order.firstIndex(of: dragged),
              let to = order.firstIndex(of: target), let index = order.firstIndex(of: identity) else { return 0 }
        let slot = frame.height + 8
        if from < index && index <= to { return -slot }
        if to <= index && index < from { return slot }
        return 0
    }

    private func checklistDropTarget() -> String? {
        let rows = checklistRowSession.sync(model.taskChecklistField.objects("items"))
        return rows.compactMap { row -> (String, CGFloat)? in
            guard let frame = checklistFrames[row.identity] else { return nil }
            return (row.identity, abs(frame.midY - checklistDragPointer))
        }.min(by: { $0.1 < $1.1 })?.0
    }

    private func moveChecklistItem(from: Int, to: Int, dragged: Bool = false) {
        guard !frozen, from != to, to >= 0, to < model.taskChecklistField.objects("items").count else { return }
        endEditingBeforeAction(); focusedChecklistIndex = nil; checklistActionRow = nil
        checklistRowSession.expectMove(from: from, to: to)
        Task {
            if dragged { NSLog("Checklist handle drag submitted releaseCheck=v1.3.8/checklist-handle-drag") }
            await model.editTaskChecklist(["kind": "move", "from": from, "to": to])
            checklistRowSession.settle(model.taskChecklistField.objects("items"), succeeded: model.taskError == nil)
        }
    }

    private func checklistEditRow(_ item: CoreObject, placeholder: String, bullets: Bool) -> some View {
        let index = item.number("index")
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
        return layout {
            if bullets {
                Text("•").rnFont(18).foregroundStyle(palette.secondary)
                    .frame(width: 44, height: 44).accessibilityHidden(true)
            } else {
                PickerRowButton {
                    endEditingBeforeAction()
                    Task { await model.editTaskChecklist(["kind": "toggle", "index": index]) }
                } label: {
                    NativeMarkdownChecklistMarker(bullet: false, completed: item.flag("completed"), palette: palette)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .disabled(frozen)
                .accessibilityLabel(item.text("checkboxLabel"))
                .accessibilityValue(strings.text(item.flag("completed") ? "status.done" : "status.active"))
                .accessibilityIdentifier("task-checklist-toggle-\(index)")
            }
            TextField(placeholder, text: ReturnKeySubmit.binding(
                get: { model.taskChecklistInputs[index] ?? item.text("title") },
                set: { model.setTaskChecklistInput(index, text: $0) },
                submit: { Task { await model.editTaskChecklist(["kind": "insertAfter", "index": index]) } }), axis: .vertical)
                .rnFont(16).padding(.horizontal, 10).frame(minHeight: 44)
                .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                .focused($focusedChecklistIndex, equals: index)
                .submitLabel(.next)
                .accessibilityLabel(item.text("inputLabel"))
                .accessibilityIdentifier("task-checklist-input-\(index)")
                .disabled(focusedChecklistIndex == index ? frozenBeyondBusy : frozen)
            PickerRowButton {
                endEditingBeforeAction()
                checklistRowSession.expectRemove(index)
                Task {
                    await model.editTaskChecklist(["kind": "remove", "index": index])
                    checklistRowSession.settle(model.taskChecklistField.objects("items"), succeeded: model.taskError == nil)
                }
            } label: {
                AppIcon(name: "x", size: 16).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .foregroundStyle(palette.secondary).disabled(frozen)
            .accessibilityLabel(strings.text("common.delete"))
            .accessibilityIdentifier("task-checklist-remove-\(index)")
        }

    }

    private func checklistOrderRow(_ item: CoreObject) -> some View {
        let index = item.number("index")
        return HStack(spacing: 8) {
            Text(item.text("orderTitle")).rnFont(14)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            PickerRowButton {
                moveChecklistItem(from: index, to: index - 1)
            } label: {
                Image(systemName: "arrow.up").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .disabled(frozen || !item.flag("canMoveUp"))
            .accessibilityLabel(item.text("moveUpLabel"))
            .accessibilityIdentifier("task-checklist-up-\(index)")
            PickerRowButton {
                moveChecklistItem(from: index, to: index + 1)
            } label: {
                Image(systemName: "arrow.down").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .disabled(frozen || !item.flag("canMoveDown"))
            .accessibilityLabel(item.text("moveDownLabel"))
            .accessibilityIdentifier("task-checklist-down-\(index)")
        }
        .foregroundStyle(palette.tint)
    }

    private var estimate: CoreObject { model.taskEditor.object("fields").object("timeEstimate") }

    private func fieldLabel(_ field: String) -> String {
        strings.text(field == "priority" ? "taskEdit.priorityLabel" : field == "energyLevel" ? "taskEdit.energyLevel" : "taskEdit.timeEstimateLabel")
    }

    private var retryButton: some View {
        Button {
            endEditingBeforeAction()
            Task {
                if model.retryNeeded { await model.retry() }
                else if model.taskChecklistReadPending { await model.retryTaskChecklistRead() }
                else if model.taskSchedulePending { await model.retryTaskSchedule() }
                else { await model.readTaskView() }
            }
        } label: {
            Text(strings.text("common.retry")).rnFont(14, .semibold)
                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).foregroundStyle(palette.tint).disabled(model.busy)
        .accessibilityIdentifier("task-view-retry")
    }

    private func endEditingBeforeAction() {


        _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        model.commitTaskRelativeInput()
        model.commitTaskRecurrenceInputs()
        NSLog("Native iOS editor requested input dismissal releaseCheck=v1.3.3/native-ios-editor-input-end")
    }

    @ViewBuilder private func previewStatus(_ item: CoreObject) -> some View {
        let status = VStack(alignment: .leading, spacing: 6) {
            label(item.text("label"))
            Text(item.text("value")).rnFont(14, .semibold)
                .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("task-preview-status-value")
        }
        let completeLabel = item.text("completeLabel")
        if completeLabel.isEmpty {
            status
        } else {
            let complete = markDoneButton(completeLabel)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { status; complete }
                VStack(alignment: .leading, spacing: 8) { status; complete }
            }
        }
    }

    @ViewBuilder private func row(_ item: CoreObject) -> some View {
        let sourceID = value.text("id"), revision = value.text("revision")
        switch item.text("type") {
        case "title", "status", "field":
            let content = VStack(alignment: .leading, spacing: 6) {
                if item.text("type") == "status" {
                    previewStatus(item)
                } else {
                    label(item.text("label"))
                    if item.text("type") == "title" {
                        Text(item.text("value")).rnFont(17, .bold)
                            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("task-view-task-title")
                    } else {
                        Text(item.text("value")).rnFont(14, .semibold)
                            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(12)
            .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
            .accessibilityElement(children: item.text("type") == "status" ? .contain : .combine)
            if item.text("field") == "project" && !item.object("project").text("id").isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    if model.taskReferenceSection == "project" { referenceError }
                    PickerRowButton {
                        Task { await model.openTaskViewReference(sourceID: sourceID, revision: revision, position: ["field": "project"]) }
                    } label: { content.frame(minHeight: 44).contentShape(Rectangle()) }
                    .disabled(!model.taskReferenceEnabled || modalPresented || discardConfirm)
                    .accessibilityLabel(item.text("label") + ": " + item.text("value"))
                    .accessibilityIdentifier("task-view-project-open")
                }
            } else { content }
        case "tokens":
            VStack(alignment: .leading, spacing: 8) {
                label(item.text("label"))
                if model.taskReferenceSection == item.text("field") { referenceError }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { pills(item.objects("items"), field: item.text("field"), fieldLabel: item.text("label")) }
                    VStack(alignment: .leading, spacing: 8) { pills(item.objects("items"), field: item.text("field"), fieldLabel: item.text("label")) }
                }
            }
        case "description":
            VStack(alignment: .leading, spacing: 8) {
                label(item.text("label"))
                if model.taskReferenceSection == "description" { referenceError }
                let sourceID = value.text("id"), sourceRevision = value.text("revision")
                let attachmentItems = value.objects("rows").first { $0.text("type") == "attachments" }?.objects("items") ?? []
                NativeMarkdownContent(blocks: item.objects("blocks"), labels: value.object("markdownLabels"),
                                      strings: strings, palette: palette,
                                      onReference: model.taskReferenceEnabled && !modalPresented && !discardConfirm ? { block, item, inline in
                    var position: CoreObject = ["blockIndex": block, "inlineIndex": inline]
                    if let item { position["itemIndex"] = item }
                    Task { await model.openTaskViewReference(sourceID: sourceID, revision: sourceRevision, position: position) }
                } : nil,
                                      loadImage: { id in
                    guard let uri = attachmentItems.first(where: { $0.text("id") == id && $0.text("kind") == "file" })?.text("uri") else { return nil }
                    return await model.noteImage(uri: uri)
                })
                .frame(maxWidth: .infinity, alignment: .leading).padding(12)
                .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
            }
        case "checklist":
            VStack(alignment: .leading, spacing: 6) {
                label(item.text("label"))
                checklistRows(item)
            }
        case "attachments":
            VStack(alignment: .leading, spacing: 8) {
                label(item.text("label"))
                let entries = item.objects("items")
                ForEach(entries.indices, id: \.self) { index in
                    let entry = entries[index]
                    if ["link", "file"].contains(entry.text("kind")) {
                        PickerRowButton {
                            endEditingBeforeAction()
                            Task { await model.openTaskAttachment(entry.text("id")) }
                        } label: { attachmentPreviewContent(entry) }
                            .foregroundStyle(palette.tint)
                            .disabled(frozen || entry.flag("disabled"))
                            .accessibilityLabel(entry.text("title"))
                            .accessibilityIdentifier("task-view-attachment-open-" + entry.text("id"))
                    } else {
                        attachmentPreviewContent(entry)
                            .accessibilityElement(children: .combine)
                    }
                }
            }
        default:
            EmptyView()
        }
    }

    @ViewBuilder private func checklistRows(_ item: CoreObject) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if model.taskReferenceSection == "checklist" { referenceError }
            let entries = item.objects("items")
            ForEach(NativeChecklistHideDone.visible(entries, hideDone: model.checklistHideDone).map(TaskViewChecklistEntry.init)) { entry in
                checklistEntry(entry.value, bullets: item.flag("bullets"), tappable: item.flag("tappable"))
            }
            ChecklistDoneToggle(model: model, palette: palette, done: NativeChecklistHideDone.doneCount(model.taskChecklist),
                                size: 12, identifier: "task-view-checklist-hide-done")
            if entries.count < item.number("total") {
                PickerRowButton {
                    endEditingBeforeAction()
                    Task { await model.readTaskView(more: true) }
                } label: {
                    Text(strings.text("common.more")).rnFont(14, .semibold)
                        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
                .foregroundStyle(palette.tint).disabled(frozen)
                .accessibilityIdentifier("task-view-more")
            }
            if !item.object("add").isEmpty {
                let add = item.object("add")
                HStack(spacing: 10) {
                    Image(systemName: "plus.circle.fill").font(.system(size: 20)).foregroundStyle(palette.tint)
                        .accessibilityHidden(true)
                    TextField(add.text("label"), text: ReturnKeySubmit.binding(
                        get: { model.taskChecklistAppendInput }, set: { model.setTaskChecklistAppendInput($0) },
                        submit: submitChecklistAppend), prompt: Text(add.text("label")).foregroundStyle(palette.tint), axis: .vertical)
                    .rnFont(16)
                    .submitLabel(.done)
                    .focused($checklistAppendFocused)
                    .onChange(of: checklistAppendFocused) { _, focused in if focused { checklistAppendRefocus = false } }
                    .accessibilityLabel(add.text("label"))
                    .accessibilityIdentifier("task-view-checklist-append")
                    .disabled(checklistAppendFocused || checklistAppendRefocus ? frozenBeyondBusy : frozen)
                }
                .frame(minHeight: 44)
            }
        }
    }

    private func submitChecklistAppend() {
        guard model.queueTaskChecklistAppend() else { return }
        checklistAppendRefocus = true
        Task {
            await model.sendTaskChecklistAppends()
            checklistAppendFocused = true
            checklistAppendRefocus = false
        }
    }

    private var noteAtRest: some View {
        let note = model.taskNoteDraft
        let description = rows.first { $0.text("type") == "description" }
        let current = model.taskViewNote == note && value.text("id") == model.taskEditor.text("id")
        let sourceID = value.text("id"), sourceRevision = value.text("revision")
        let attachmentItems = rows.first { $0.text("type") == "attachments" }?.objects("items") ?? []
        return VStack(alignment: .leading, spacing: 8) {
            if model.taskReferenceSection == "description" { referenceError }
            Group {
                if note.isEmpty {
                    Text(strings.text("taskEdit.descriptionPlaceholder")).rnFont(16).foregroundStyle(palette.secondary)
                } else if current, let description {
                    NativeMarkdownContent(blocks: description.objects("blocks"), labels: value.object("markdownLabels"),
                                          strings: strings, palette: palette,
                                          onReference: model.taskReferenceEnabled && !modalPresented && !discardConfirm ? { block, item, inline in
                        var position: CoreObject = ["blockIndex": block, "inlineIndex": inline]
                        if let item { position["itemIndex"] = item }
                        endEditingBeforeAction()
                        Task { await model.openTaskViewReference(sourceID: sourceID, revision: sourceRevision, position: position) }
                    } : nil,
                                          loadImage: { id in
                        guard let uri = attachmentItems.first(where: { $0.text("id") == id && $0.text("kind") == "file" })?.text("uri") else { return nil }
                        return await model.noteImage(uri: uri)
                    })
                } else {
                    Text(note).rnFont(16).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { if !frozen && !model.taskScheduleUpdating { noteWriting = true } }
            .accessibilityElement(children: current && description.map { Self.containsLink($0) } == true ? .contain : .combine)
            .accessibilityHint(strings.text("markdown.edit"))
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("task-description-preview")
        }
    }

    private static func containsLink(_ value: Any) -> Bool {
        if let object = value as? CoreObject { return object["type"] as? String == "link" || object.values.contains(where: containsLink) }
        if let array = value as? [Any] { return array.contains(where: containsLink) }
        return false
    }

    private var focusStarButton: some View {
        let star = model.taskEditor.object("focusStar")
        let focused = star.flag("isFocused")
        let enabled = star.flag("canToggle")
        let action = strings.text(star.text("labelKey"))
        let queuedHint = strings.text("agenda.focusWhenAvailable")
        let available = star.flag("queued") ? (focused ? action + ". " + queuedHint : queuedHint) : action
        let blocked = star["blockedText"] as? String ?? ""
        return PickerRowButton {
            endEditingBeforeAction()
            Task { _ = await model.editTaskFocusStar() }
        } label: {
            AppFocusStar(focused: focused, disabled: !enabled, palette: palette, size: 18)
                .frame(width: 28, height: 28)
                .background(palette.filter, in: RoundedRectangle(cornerRadius: 7))
                .overlay(RoundedRectangle(cornerRadius: 7).stroke(palette.border, lineWidth: 1))
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .disabled(frozen || !enabled)
        .accessibilityLabel(blocked.isEmpty ? available : blocked)
        .accessibilityAddTraits(focused ? .isSelected : [])
        .accessibilityIdentifier("task-editor-focus-star")
    }

    private func label(_ text: String) -> some View {
        Text(text).rnFont(12, .semibold).foregroundStyle(palette.secondary)
            .accessibilityAddTraits(.isHeader)
    }

    private func attachmentPreviewContent(_ entry: CoreObject) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: entry.flag("image") ? "photo" : "paperclip")
                .foregroundStyle(palette.secondary).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                Text(entry.text("title")).rnFont(14, .semibold)
                if !entry.text("note").isEmpty {
                    Text(entry.text("note")).rnFont(12).foregroundStyle(palette.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .padding(12)
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1))
        .contentShape(Rectangle())
    }

    private var attachmentEditor: some View {
        VStack(alignment: .leading, spacing: 10) {
            label(strings.text("attachments.title"))
            let attachmentRows = model.taskAttachmentRows
            ForEach(attachmentRows.indices, id: \.self) { index in
                let entry = attachmentRows[index]
                HStack(spacing: 8) {
                    Image(systemName: entry.text("kind") == "link" ? "link" : "paperclip")
                        .foregroundStyle(palette.secondary).accessibilityHidden(true)
                    if ["link", "file"].contains(entry.text("kind")) {
                        PickerRowButton {
                            endEditingBeforeAction()
                            Task { await model.openTaskAttachment(entry.text("id")) }
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(entry.text("title")).rnFont(14)
                                if !entry.text("uploadNote").isEmpty {
                                    Text(strings.text(entry.text("uploadNote"))).rnFont(12).foregroundStyle(palette.secondary)
                                }
                            }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .foregroundStyle(palette.tint)
                        .disabled(frozen || entry.flag("disabled"))
                        .accessibilityLabel(entry.text("uploadNote").isEmpty
                            ? entry.text("title") : entry.text("title") + ", " + strings.text(entry.text("uploadNote")))
                        .accessibilityIdentifier("task-attachment-open-" + entry.text("id"))
                    } else {
                        Text(entry.text("title")).rnFont(14).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if entry.text("kind") == "file", entry.flag("canDownload") {
                        if model.taskAttachmentDownloadingID == entry.text("id") {
                            HStack(spacing: 6) {
                                ProgressView()
                                Text(strings.text("common.loading")).rnFont(13)
                            }
                            .frame(minWidth: 44, minHeight: 44)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(strings.text("common.loading"))
                            .accessibilityIdentifier("task-attachment-downloading-" + entry.text("id"))
                        } else {
                            PickerRowButton {
                                endEditingBeforeAction()
                                model.downloadTaskAttachment(entry.text("id"))
                            } label: {
                                Text(strings.text("attachments.download")).rnFont(13, .semibold)
                                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                            }
                            .foregroundStyle(palette.tint)
                            .disabled(frozen || !model.canDownloadTaskAttachment(entry.text("id")))
                            .accessibilityLabel(strings.text("attachments.download") + " " + entry.text("title"))
                            .accessibilityIdentifier("task-attachment-download-" + entry.text("id"))
                        }
                    }
                    if entry.text("kind") == "link" {
                        PickerRowButton {
                            endEditingBeforeAction()
                            model.openTaskLinkSheet(entry.text("id"))
                        } label: {
                            Image(systemName: "pencil").frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .disabled(frozen || !model.taskAttachmentListChangesAllowed || entry.flag("disabled"))
                        .accessibilityLabel(strings.text("common.edit") + " " + entry.text("title"))
                        .accessibilityIdentifier("task-attachment-edit-" + entry.text("id"))
                        PickerRowButton {
                            endEditingBeforeAction()
                            Task { await model.removeTaskLink(entry.text("id")) }
                        } label: {
                            Image(systemName: "trash").frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .foregroundStyle(palette.danger)
                        .disabled(frozen || !model.taskAttachmentListChangesAllowed || entry.flag("disabled"))
                        .accessibilityLabel(strings.text("attachments.remove") + " " + entry.text("title"))
                        .accessibilityIdentifier("task-attachment-remove-" + entry.text("id"))
                    } else if entry.text("kind") == "file" {
                        PickerRowButton {
                            endEditingBeforeAction()
                            Task { await model.removeTaskFile(entry.text("id")) }
                        } label: {
                            Image(systemName: "trash").frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .foregroundStyle(palette.danger)
                        .disabled(frozen || !model.canRemoveTaskFile || entry.flag("disabled"))
                        .accessibilityLabel(strings.text("attachments.remove") + " " + entry.text("title"))
                        .accessibilityIdentifier("task-attachment-remove-" + entry.text("id"))
                    }
                }
                .frame(minHeight: 44).padding(.leading, 12)
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("task-attachment-row-" + entry.text("id"))
            }
            if model.taskAttachmentChangesNeedSettlement {
                Text(strings.text("attachments.finishDraftBeforeChanges"))
                    .rnFont(13).foregroundStyle(palette.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("task-attachment-settlement-hint")
            }
            PickerRowButton {
                endEditingBeforeAction()
                model.openTaskLinkSheet()
            } label: {
                Label(strings.text("attachments.addLink"), systemImage: "link")
                    .rnFont(14, .semibold).frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .foregroundStyle(palette.tint)
            .disabled(frozen || !model.taskAttachmentListChangesAllowed)
            .accessibilityIdentifier("task-attachment-add-link")
            PickerRowButton {
                endEditingBeforeAction()
                Task {
                    guard let id = await model.prepareTaskFileImport(), id == model.taskFileImporterID else { return }
                    fileImporterID = id
                }
            } label: {
                Label(strings.text("attachments.addFile"), systemImage: "paperclip")
                    .rnFont(14, .semibold).frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .foregroundStyle(palette.tint)
            .disabled(frozen || !model.canAddTaskFile)
            .accessibilityIdentifier("task-attachment-add-file")
            PickerRowButton {
                endEditingBeforeAction()
                Task {
                    guard let id = await model.prepareTaskPhotoImport(), id == model.taskFileImporterID else { return }
                    fileImporterID = id
                }
            } label: {
                Label(strings.text("attachments.addPhoto"), systemImage: "photo")
                    .rnFont(14, .semibold).frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .foregroundStyle(palette.tint)
            .disabled(frozen || !model.canAddTaskFile)
            .accessibilityIdentifier("task-attachment-add-photo")
        }
    }

    private var taskLinkDialog: some View {
        ZStack {
            Color.black.opacity(0.45).ignoresSafeArea()
            VStack(alignment: .leading, spacing: 12) {
                Text(strings.text("attachments.addLink")).rnFont(18, .bold)
                ZStack(alignment: .topLeading) {
                    TextEditor(text: Binding(get: { model.taskLinkSheet.text("text") },
                                             set: { model.setTaskLinkText($0) }))
                        .rnFont(16).scrollContentBackground(.hidden)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .frame(minHeight: 130).padding(8)
                        .accessibilityLabel(strings.text("attachments.linkPlaceholder"))
                        .accessibilityHint(strings.text("attachments.linkBatchHint"))
                        .accessibilityIdentifier("task-attachment-link-input")
                    if model.taskLinkSheet.text("text").isEmpty {
                        Text(strings.text("attachments.linkPlaceholder"))
                            .rnFont(16).foregroundStyle(palette.secondary)
                            .padding(.horizontal, 13).padding(.vertical, 15)
                            .allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
                .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                Text(strings.text("attachments.linkBatchHint")).rnFont(13).foregroundStyle(palette.secondary)
                if model.taskLinkSheetActive && model.taskRecoveryDraftSavedShown {
                    Text(strings.text("taskEdit.draftSavedOnDevice")).rnFont(13).foregroundStyle(palette.secondary)
                        .accessibilityIdentifier(model.taskLinkSheetProtected ? "task-attachment-link-protected" : "task-attachment-link-saving")
                }
                if model.taskRecoveryCheckpointError != nil {
                    HStack {
                        Text(strings.text("taskEdit.draftNotSavedForRecovery"))
                            .rnFont(13).foregroundStyle(palette.danger)
                        Button(strings.text("common.retry")) {
                            Task { await model.retryTaskDraftCheckpoint() }
                        }
                        .frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityIdentifier("task-attachment-link-checkpoint-error")
                }
                if let error = model.taskLinkSheetError {
                    Text(error).rnFont(13).foregroundStyle(palette.danger)
                        .accessibilityIdentifier("task-attachment-link-error")
                }
                HStack {
                    Button(strings.text("common.cancel")) { model.cancelTaskLinkSheet() }
                        .frame(minWidth: 44, minHeight: 44)
                        .accessibilityIdentifier("task-attachment-link-cancel")
                    Spacer()
                    Button(strings.text("common.save")) { Task { await model.submitTaskLinkSheet() } }
                        .frame(minWidth: 44, minHeight: 44)
                        .disabled(model.taskLinkSubmitting || model.taskLinkSheet.text("text").isEmpty)
                        .accessibilityIdentifier("task-attachment-link-save")
                }
                .buttonStyle(.plain).foregroundStyle(palette.tint)
            }
            .foregroundStyle(palette.text)
            .padding(20).frame(maxWidth: 500)
            .background(palette.card, in: RoundedRectangle(cornerRadius: 18))
            .padding(20)
        }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private func pills(_ items: [CoreObject], field: String, fieldLabel: String) -> some View {
        let sourceID = value.text("id"), revision = value.text("revision")
        ForEach(items.indices, id: \.self) { index in
            PickerRowButton {
                Task { await model.openTaskViewReference(sourceID: sourceID, revision: revision,
                                                        position: ["field": field, "tokenIndex": index]) }
            } label: {
                Text(items[index].text("value")).rnFont(12, .semibold)
                    .padding(.horizontal, 10).padding(.vertical, 6).frame(minWidth: 44, minHeight: 44)
                    .background(palette.input, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1))
                    .contentShape(Rectangle())
            }
            .disabled(!model.taskReferenceEnabled || modalPresented || discardConfirm)
            .accessibilityLabel(fieldLabel + ": " + items[index].text("value"))
            .accessibilityIdentifier("task-view-\(field)-\(index)")
        }
    }

    @ViewBuilder private var referenceError: some View {
        if let message = model.taskReferenceError {
            Text(message).rnFont(13).foregroundStyle(palette.danger)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("task-reference-error")
            if !model.taskDirty {
                Button { Task { await model.retryTaskViewReference() } } label: {
                    Text(strings.text("common.retry")).rnFont(14, .semibold)
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(!model.taskReferenceEnabled)
                .accessibilityIdentifier("task-reference-retry")
            }
        }
    }

    @ViewBuilder private func checklistEntry(_ entry: CoreObject, bullets: Bool, tappable: Bool) -> some View {
        let runs = entry.objects("inline")
        let hasLinks = runs.contains { $0.text("type") == "link" }
        let sourceID = value.text("id"), revision = value.text("revision"), index = entry.number("index")
        let toggle = {
            endEditingBeforeAction()
            Task { await model.editTaskChecklist(["kind": "toggle", "index": index], refreshPreview: true) }
        }
        let marker = NativeMarkdownChecklistMarker(bullet: bullets, completed: entry.flag("completed"), palette: palette)
        let content = HStack(alignment: .top, spacing: 8) {
            if hasLinks && tappable && !bullets {
                checklistToggle(marker.frame(width: 44, height: 44).contentShape(Rectangle()), entry: entry, index: index, toggle: toggle)
            } else { marker.padding(.top, 2) }
            NativeMarkdownInline(runs: runs, labels: value.object("markdownLabels"), palette: palette, size: 15,
                                 onReference: model.taskReferenceEnabled && !modalPresented && !discardConfirm ? { inline in
                Task { await model.openTaskViewReference(sourceID: sourceID, revision: revision,
                                                        position: ["checklistIndex": index, "inlineIndex": inline]) }
            } : nil)
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        if tappable && !bullets && !hasLinks {
            checklistToggle(content, entry: entry, index: index, toggle: toggle)
        } else if hasLinks || entry.text("accessibilityLabel").isEmpty {
            content.accessibilityElement(children: .contain)
        } else {
            content.accessibilityElement(children: .combine)
                .accessibilityLabel(entry.text("accessibilityLabel"))
        }
    }

    private func checklistToggle(_ label: some View, entry: CoreObject, index: Int, toggle: @escaping () -> Void) -> some View {
        label
            .onTapGesture { if !frozen { toggle() } }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(entry.text("title"))
            .accessibilityValue(strings.text(entry.flag("completed") ? "status.done" : "status.active"))
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { if !frozen { toggle() } }
            .disabled(frozen)
            .accessibilityIdentifier("task-view-checklist-toggle-\(index)")
    }

}

private struct TaskViewChecklistEntry: Identifiable {
    let value: CoreObject
    var id: Int { value.number("index") }
}

struct ChecklistDoneToggle: View {
    let model: CoreModel
    let palette: AppPalette
    let done: Int
    let size: Double
    let identifier: String

    var body: some View {
        if done > 0 {
            Button { model.toggleChecklistHideDone() } label: {
                Text(model.label(model.checklistHideDone ? "checklist.showDone" : "checklist.hideDone")
                    .replacingOccurrences(of: "{{count}}", with: String(done)))
                    .rnFont(size, .semibold).foregroundStyle(palette.secondary)
                    .frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(identifier)
        }
    }
}

private struct TaskAttachmentPickerClaim: Identifiable {
    let id: UUID
    let kind: CoreModel.TaskAttachmentPickerKind
}

private struct NativePhotoPicker: UIViewControllerRepresentable {
    let pickerID: UUID
    let completion: (Result<[NSItemProvider], Error>, UUID) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(pickerID: pickerID, completion: completion) }

    func makeUIViewController(context: Context) -> PHPickerViewController {
        var configuration = PHPickerConfiguration()
        configuration.filter = .images
        configuration.selectionLimit = 1
        configuration.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: PHPickerViewController, context: Context) {}

    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        let pickerID: UUID
        let completion: (Result<[NSItemProvider], Error>, UUID) -> Void
        private var delivered = false

        init(pickerID: UUID, completion: @escaping (Result<[NSItemProvider], Error>, UUID) -> Void) {
            self.pickerID = pickerID
            self.completion = completion
        }

        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            guard !delivered else { return }
            delivered = true
            guard !results.isEmpty else {
                completion(.failure(CocoaError(.userCancelled)), pickerID)
                return
            }


            completion(.success(results.map(\.itemProvider)), pickerID)
        }
    }
}

struct NativeDocumentPickerClaim: Identifiable {
    let id: UUID
}

struct NativeDocumentPicker: UIViewControllerRepresentable {
    let pickerID: UUID
    let asCopy: Bool
    let completion: (Result<[URL], Error>, UUID) -> Void

    init(pickerID: UUID, asCopy: Bool = false, completion: @escaping (Result<[URL], Error>, UUID) -> Void) {
        self.pickerID = pickerID
        self.asCopy = asCopy
        self.completion = completion
    }

    func makeCoordinator() -> Coordinator { Coordinator(pickerID: pickerID, completion: completion) }

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: asCopy)
        picker.allowsMultipleSelection = false
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIDocumentPickerViewController, context: Context) {}

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        let pickerID: UUID
        let completion: (Result<[URL], Error>, UUID) -> Void

        init(pickerID: UUID, completion: @escaping (Result<[URL], Error>, UUID) -> Void) {
            self.pickerID = pickerID
            self.completion = completion
        }

        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            completion(.success(urls), pickerID)
        }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            completion(.failure(CocoaError(.userCancelled)), pickerID)
        }
    }
}

struct NativeSyncDirectoryPicker: UIViewControllerRepresentable {
    let pickerID: UUID
    let admission: (UUID) -> Bool
    let completion: (Result<Data, Error>, UUID) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(pickerID: pickerID, admission: admission, completion: completion) }
    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
        picker.allowsMultipleSelection = false
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ picker: UIDocumentPickerViewController, context: Context) {}
    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        let pickerID: UUID
        let admission: (UUID) -> Bool
        let captureBookmark: (URL) throws -> Data
        let completion: (Result<Data, Error>, UUID) -> Void
        init(pickerID: UUID, admission: @escaping (UUID) -> Bool,
             captureBookmark: @escaping (URL) throws -> Data = CoreHost.captureSyncDirectoryBookmark,
             completion: @escaping (Result<Data, Error>, UUID) -> Void) {
            self.pickerID = pickerID; self.admission = admission
            self.captureBookmark = captureBookmark; self.completion = completion
        }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            guard admission(pickerID) else {
                completion(.failure(CocoaError(.userCancelled)), pickerID)
                return
            }
            let result = Result<Data, Error> {
                guard urls.count == 1, let url = urls.first else { throw CocoaError(.fileReadInvalidFileName) }
                return try captureBookmark(url)
            }
            completion(result, pickerID)
        }
        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            completion(.failure(CocoaError(.userCancelled)), pickerID)
        }
    }
}

struct NativeMarkdownChecklistMarker: View {
    let bullet: Bool
    let completed: Bool
    let palette: AppPalette

    var body: some View {
        if bullet {
            Text("•").rnFont(18).foregroundStyle(palette.secondary).accessibilityHidden(true)
        } else {
            Image(systemName: completed ? "checkmark.square" : "square")
                .font(.system(size: 18)).foregroundStyle(completed ? palette.tint : palette.secondary)
                .accessibilityHidden(true)
        }
    }
}

struct NativeMarkdownContent: View {
    let blocks: [CoreObject]
    let labels: CoreObject
    let strings: CoreObject
    let palette: AppPalette
    var size: Double = 16
    var onReference: ((Int, Int?, Int) -> Void)? = nil
    var loadImage: ((String) async -> UIImage?)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(blocks.indices, id: \.self) { index in block(blocks[index], at: index) }
        }
    }

    private func referenceHandler(_ blockIndex: Int, itemIndex: Int?) -> ((Int) -> Void)? {
        guard let onReference else { return nil }
        return { onReference(blockIndex, itemIndex, $0) }
    }

    @ViewBuilder private func block(_ block: CoreObject, at blockIndex: Int) -> some View {
        switch block.text("type") {
        case "blank":
            Color.clear.frame(height: 12).accessibilityHidden(true)
        case "rule":
            Divider().overlay(palette.border).padding(.vertical, 4).accessibilityHidden(true)
        case "heading":
            NativeMarkdownInline(runs: block.objects("inline"), labels: labels, palette: palette,
                                 size: size + (block.number("level") == 1 ? 3 : block.number("level") == 2 ? 2 : 1),
                                 weight: .bold, onReference: referenceHandler(blockIndex, itemIndex: nil))
                .accessibilityAddTraits(.isHeader)
        case "paragraph":
            NativeMarkdownInline(runs: block.objects("inline"), labels: labels, palette: palette, size: size,
                                 onReference: referenceHandler(blockIndex, itemIndex: nil))
        case "image":
            NativeMarkdownImage(attachmentID: block.text("attachmentId"), alt: block.text("alt"), palette: palette, load: loadImage)
        case "code":
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Spacer()
                    Button {
                        UIPasteboard.general.string = block.text("text")
                    } label: {
                        Image(systemName: "doc.on.doc").font(.system(size: 16))
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).foregroundStyle(palette.secondary)
                    .accessibilityLabel(labels.text("copyCode"))
                }
                ScrollView(.horizontal) {
                    Text(block.text("text")).font(.system(.subheadline, design: .monospaced))
                        .textSelection(.enabled).fixedSize(horizontal: true, vertical: true)
                        .padding(.bottom, 10)
                }
            }
            .padding(.horizontal, 10)
            .background(palette.filter, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
        case "taskList", "bulletList", "orderedList":
            VStack(alignment: .leading, spacing: 4) {
                let items = block.objects("items")
                ForEach(items.indices, id: \.self) { index in
                    let item = items[index]
                    HStack(alignment: .top, spacing: 6) {
                        if block.text("type") == "taskList" {
                            NativeMarkdownChecklistMarker(bullet: false, completed: item.flag("checked"), palette: palette)
                        } else {
                            Text(item.text("marker")).rnFont(size).foregroundStyle(palette.secondary)
                                .fixedSize().accessibilityHidden(true)
                        }
                        NativeMarkdownInline(runs: item.objects("inline"), labels: labels, palette: palette, size: size,
                                             onReference: referenceHandler(blockIndex, itemIndex: index))
                            .accessibilityValue(block.text("type") == "taskList" ? strings.text(item.flag("checked") ? "status.done" : "status.active") : "")
                    }

                    .padding(.leading, CGFloat(min(max(0, item.number("depth")), 8)) * 14)
                }
            }
            .padding(.leading, 6)
        default:
            EmptyView()
        }
    }
}


struct NativeMarkdownImage: View {
    let attachmentID: String
    let alt: String
    let palette: AppPalette
    let load: ((String) async -> UIImage?)?
    @State private var image: UIImage?
    @State private var settled = false

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
                    .frame(maxHeight: 320).clipShape(RoundedRectangle(cornerRadius: 6))
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
                    .accessibilityLabel(alt).accessibilityIdentifier("markdown-image-\(attachmentID)")
            } else {
                Text(alt).rnFont(13).foregroundStyle(palette.secondary).opacity(settled || load == nil ? 1 : 0)
            }
        }
        .task(id: attachmentID) {
            image = await load?(attachmentID)
            settled = true
        }
    }
}

enum NativeMarkdownLinkURL {
    static let appSchemes: Set<String> = ["upnote", "obsidian", "joplin", "message", "mid", "x-devonthink-item", "ms-windows-store"]
    static let systemSchemes: Set<String> = ["http", "https", "mailto", "tel"]
    static func externalURL(_ href: String) -> URL? {
        guard let url = URL(string: href), let scheme = url.scheme?.lowercased(),
              systemSchemes.union(appSchemes).contains(scheme) else { return nil }
        if appSchemes.contains(scheme) {
            guard href.lowercased().hasPrefix(scheme == "mid" ? "mid:" : "\(scheme)://"), url.absoluteString == href else { return nil }
        }
        return url
    }
    static func originalHref(_ url: URL, runs: [CoreObject]) -> String? {
        runs.first { $0.text("type") == "link" && $0.object("target").text("kind") == "external"
            && externalURL($0.object("target").text("href"))?.absoluteString == url.absoluteString }?.object("target").text("href")
    }
}

private struct NativeExternalLinkDiagnostic: EnvironmentKey { static let defaultValue: ((String, String, String) async -> Void)? = nil }
private struct NativeExternalLinkLabels: EnvironmentKey { static let defaultValue: CoreObject = [:] }
private struct NativeExternalLinkAdmission: EnvironmentKey { static let defaultValue: () -> Bool = { true } }
private struct NativeExternalLinkQuestion: EnvironmentKey { static let defaultValue: ((String, String) -> Void)? = nil }
extension EnvironmentValues {
    var nativeExternalLinkQuestion: ((String, String) -> Void)? {
        get { self[NativeExternalLinkQuestion.self] }
        set { self[NativeExternalLinkQuestion.self] = newValue }
    }
    var nativeExternalLinkAdmission: () -> Bool {
        get { self[NativeExternalLinkAdmission.self] }
        set { self[NativeExternalLinkAdmission.self] = newValue }
    }
    var nativeExternalLinkDiagnostic: ((String, String, String) async -> Void)? {
        get { self[NativeExternalLinkDiagnostic.self] }
        set { self[NativeExternalLinkDiagnostic.self] = newValue }
    }
    var nativeExternalLinkLabels: CoreObject {
        get { self[NativeExternalLinkLabels.self] }
        set { self[NativeExternalLinkLabels.self] = newValue }
    }
}

@MainActor
enum NativeNoteAppLink {
    private(set) static var inFlight = 0
    static func open(_ original: String, surface: String, admission: () -> Bool, completion: (Bool) async -> Void) async {
        guard admission() else { return }
        inFlight += 1
        defer { inFlight -= 1 }
        guard let url = NativeMarkdownLinkURL.externalURL(original),
              let scheme = url.scheme?.lowercased(), NativeMarkdownLinkURL.appSchemes.contains(scheme) else {
            await completion(false); return
        }
        let opened = await handOver(url)
        NSLog("Native iOS note app handoff scope=links outcome=%@ surface=%@ scheme=%@", opened ? "opened" : "failed", surface, scheme)
        await completion(opened)
    }
    static func handOver(_ url: URL) async -> Bool {
        inFlight += 1
        defer { inFlight -= 1 }
        return await withCheckedContinuation { continuation in
            UIApplication.shared.open(url, options: [:]) { continuation.resume(returning: $0) }
        }
    }
    static func showFailure(_ original: String, labels: CoreObject, admission: () -> Bool) {
        guard admission() else { return }
        let alert = UIAlertController(title: labels.text("common.error"), message: labels.text("markdown.openLinkFailed"), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: labels.text("markdown.copyLink"), style: .default) { _ in
            UIPasteboard.general.string = original
        })
        alert.addAction(UIAlertAction(title: labels.text("common.cancel"), style: .cancel))
        present(alert)
    }
    static func present(_ alert: UIAlertController) {
        let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive }.flatMap(\.windows).first { $0.isKeyWindow }
        var presenter = window?.rootViewController
        while let presented = presenter?.presentedViewController { presenter = presented }
        presenter?.present(alert, animated: true)
    }
}

@MainActor
enum NativeLinkQuestion {
    enum Answer { case open, always, cancel }
    private static weak var shown: UIAlertController?

    static func ask(_ href: String, type: String, labels: CoreObject, answered: @escaping (Answer) -> Void) {
        guard shown == nil else { return }
        let alert = UIAlertController(title: labels.text("links.askTitle"), message: href, preferredStyle: .alert)
        let open = UIAlertAction(title: labels.text("common.open"), style: .default) { _ in answered(.open) }
        let always = UIAlertAction(title: labels.text("links.alwaysOpen").replacingOccurrences(of: "{{type}}", with: type),
                                   style: .default) { _ in answered(.always) }
        let openStaysInSightNextToCancel = UIApplication.shared.preferredContentSizeCategory.isAccessibilityCategory
        for action in openStaysInSightNextToCancel ? [always, open] : [open, always] { alert.addAction(action) }
        let cancel = UIAlertAction(title: labels.text("common.cancel"), style: .cancel) { _ in answered(.cancel) }
        alert.addAction(cancel)
        alert.preferredAction = cancel
        shown = alert
        NativeNoteAppLink.present(alert)
    }

    static func close() {
        shown?.dismiss(animated: false)
        shown = nil
    }
}

struct NativeMarkdownInline: View {
    let runs: [CoreObject]
    let labels: CoreObject
    let palette: AppPalette
    let size: Double
    var weight: Font.Weight = .regular
    var onReference: ((Int) -> Void)? = nil
    @Environment(\.nativeExternalLinkLabels) private var linkLabels
    @Environment(\.nativeExternalLinkDiagnostic) private var linkDiagnostic
    @Environment(\.nativeExternalLinkAdmission) private var linkAdmission
    @Environment(\.nativeExternalLinkQuestion) private var linkQuestion
    @Environment(\.openURL) private var outerOpenURL

    private enum LinkRoute { case handled, discarded, system }

    var body: some View {
        Text(Self.attributedText(runs, labels: labels, palette: palette, referenceLinks: onReference != nil, askLinks: linkQuestion != nil)).rnFont(size, weight).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.openURL, OpenURLAction { url in
                switch route(url) {
                case .handled: return .handled
                case .discarded: return .discarded
                case .system: return .systemAction
                }
            })
            .accessibilityActions {
                ForEach(Self.linkIndices(runs, referenceLinks: onReference != nil, askLinks: linkQuestion != nil), id: \.self) { index in
                    Button(runs[index].text("text")) { activateLink(index) }
                }
            }
    }

    private func activateLink(_ index: Int) {
        guard runs.indices.contains(index),
              let url = Self.linkURL(runs[index], index: index, referenceLinks: onReference != nil, askLinks: linkQuestion != nil) else { return }
        if route(url) == .system { outerOpenURL(url) }
    }

    private func route(_ url: URL) -> LinkRoute {
        guard linkAdmission() else { return .discarded }
        if let asked = Self.askedTarget(url, runs: runs) {
            linkQuestion?(asked.text("href"), asked.text("linkType"))
            return .handled
        }
        if let onReference, url.scheme == "mindwtr-native-row", url.host == "reference",
           let index = Int(url.lastPathComponent),
           url.absoluteString == "mindwtr-native-row://reference/\(index)",
           runs.indices.contains(index), runs[index].text("type") == "link",
           ["task", "project"].contains(runs[index].object("target").text("kind")) {
            onReference(index)
            return .handled
        }
        if let scheme = url.scheme?.lowercased(), NativeMarkdownLinkURL.appSchemes.contains(scheme),
           let original = NativeMarkdownLinkURL.originalHref(url, runs: runs) {
            Task {
                await NativeNoteAppLink.open(original, surface: "markdown", admission: linkAdmission) { opened in
                    await linkDiagnostic?(opened ? "opened" : "failed", "markdown", scheme)
                    if !opened { NativeNoteAppLink.showFailure(original, labels: linkLabels, admission: linkAdmission) }
                }
            }
            return .handled
        }
        return NativeMarkdownLinkURL.systemSchemes.contains(url.scheme?.lowercased() ?? "") ? .system : .discarded
    }

    static func askedTarget(_ url: URL, runs: [CoreObject]) -> CoreObject? {
        guard url.scheme == "mindwtr-native-row", url.host == "ask", let index = Int(url.lastPathComponent),
              url.absoluteString == "mindwtr-native-row://ask/\(index)", runs.indices.contains(index),
              runs[index].text("type") == "link", runs[index].object("target").text("kind") == "askExternal" else { return nil }
        return runs[index].object("target")
    }

    static func linkURL(_ run: CoreObject, index: Int, referenceLinks: Bool, askLinks: Bool) -> URL? {
        guard run.text("type") == "link" else { return nil }
        if let external = externalURL(run) { return external }
        let kind = run.object("target").text("kind")
        if askLinks, kind == "askExternal" { return URL(string: "mindwtr-native-row://ask/\(index)") }
        guard referenceLinks, ["task", "project"].contains(kind) else { return nil }
        return URL(string: "mindwtr-native-row://reference/\(index)")
    }

    static func linkIndices(_ runs: [CoreObject], referenceLinks: Bool, askLinks: Bool) -> [Int] {
        runs.indices.filter { linkURL(runs[$0], index: $0, referenceLinks: referenceLinks, askLinks: askLinks) != nil }
    }

    static func attributedText(_ runs: [CoreObject], labels: CoreObject, palette: AppPalette, referenceLinks: Bool = false, askLinks: Bool = false) -> AttributedString {
        var result = AttributedString()
        for (index, run) in runs.enumerated() {
            var text = AttributedString(run.text("text"))
            switch run.text("type") {
            case "bold": text.inlinePresentationIntent = .stronglyEmphasized
            case "italic": text.inlinePresentationIntent = .emphasized
            case "strike": text.swiftUI.strikethroughStyle = Text.LineStyle(pattern: .solid)
            case "code": text.swiftUI.font = .system(.footnote, design: .monospaced)
            case "link":
                if let url = linkURL(run, index: index, referenceLinks: referenceLinks, askLinks: askLinks) {
                    text.link = url
                    text.swiftUI.foregroundColor = palette.tint
                    text.swiftUI.underlineStyle = Text.LineStyle(pattern: .solid)
                }
            case "deletedReference":
                text.swiftUI.strikethroughStyle = Text.LineStyle(pattern: .solid)
                text.swiftUI.foregroundColor = palette.secondary
                result.append(text)
                let key = run.text("entityType") == "project" ? "deletedProject" : "deletedTask"
                var suffix = AttributedString(" (" + labels.text(key) + ")")
                suffix.swiftUI.foregroundColor = palette.secondary
                result.append(suffix)
                continue
            default: break
            }
            result.append(text)
        }
        return result
    }

    private static func externalURL(_ run: CoreObject) -> URL? {
        let target = run.object("target")
        guard run.text("type") == "link", target.text("kind") == "external",
              let url = NativeMarkdownLinkURL.externalURL(target.text("href")) else { return nil }
        return url
    }
}

private struct TaskScheduleField: View {
    let model: CoreModel
    let palette: AppPalette
    let field: String
    @Binding var pickerID: String
    @Binding var pickerValue: Date
    let beforeAction: () -> Void
    var showHeading = true
    @FocusState private var amountFocused: Bool
    @State private var advanceExpanded = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    private var part: CoreObject { model.taskEditor.object("fields").object(field) }
    private var relative: CoreObject { model.taskEditor.object("fields").object("relativeStart") }
    private var reminders: CoreObject { model.taskEditor.object("fields").object("reminders") }
    private var prefix: String { "task-date-" + field }
    private var label: String {
        model.label(field == "startTime" ? "taskEdit.startDateLabel" : field == "dueDate" ? "taskEdit.dueDateLabel" : "taskEdit.reviewDateLabel")
    }
    private var symbol: String { field == "reviewAt" ? "calendar.badge.clock" : "calendar" }
    private var pickerMode: String { pickerID == field + ":date" ? "date" : pickerID == field + ":time" ? "time" : "" }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if field == "dueDate" && part.text("value").isEmpty {
                compactDue
            } else {
                if showHeading { heading }
                if dynamicTypeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: 8) {
                        dateButton
                        AppChipFlow { dateActions }
                    }
                } else {
                    HStack(spacing: 8) {
                        dateButton
                        dateActions
                    }
                }
            }
            AppChipFlow {
                ForEach(Array(part.objects("quickDates").enumerated()), id: \.offset) { _, choice in
                    chip(choice.text("label"), selected: choice.flag("selected"), id: prefix + "-quick-" + choice.text("preset")) {
                        pickerID = ""
                        model.editTaskDate(field, action: "quick", preset: choice.text("preset"))
                    }
                }
            }
            if field == "startTime", let start = reminders["startAdvance"] as? CoreObject {
                advanceReminder(enabled: start.flag("enabled"), label: start.text("label"), value: start.text("valueLabel"),
                    hint: start.text("hint"), options: start.objects("options"), id: "task-start-advance") { model.setTaskStartAdvanceReminder($0) }
            }
            let issue = model.taskEditor.object("fields").text("dateIssue")
            if field != "reviewAt" && !issue.isEmpty {
                Text(issue).rnFont(13).foregroundStyle(palette.warning).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(prefix + "-issue")
            }
            if field == "startTime" && !relative.isEmpty { relativeControls }
            if !pickerMode.isEmpty { inlinePicker }
            if field == "dueDate" && reminders.flag("showSkip") { reminderPolicy }
            if field == "dueDate" && reminders.flag("showDueAdvance") && (!part.text("value").isEmpty || reminders.flag("showSkip")
                || model.taskEditor.object("draft").number("dueReminderLeadMinutes") > 0) {
                advanceReminder(enabled: reminders.flag("showAdvance"), label: reminders.text("advanceLabel"),
                    value: reminders.text("advanceValueLabel"), hint: reminders.text("advanceHint"),
                    options: reminders.objects("advanceOptions"), id: "task-due-advance") { model.setTaskAdvanceReminder($0) }
            }
        }
    }

    private var reminderPolicy: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(reminders.text("policyLabel")).rnFont(14).foregroundStyle(palette.text).accessibilityAddTraits(.isHeader)
            AppChipFlow {
                ForEach(Array(reminders.objects("policyOptions").enumerated()), id: \.offset) { _, option in
                    chip(option.text("label"), selected: option.flag("selected"), id: "task-reminder-policy-" + option.text("value")) {
                        model.setTaskReminderPolicy(option.text("value"))
                    }
                }
            }
            Text(reminders.text("hint")).rnFont(12).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
            if !reminders.text("disabledHint").isEmpty {
                Text(reminders.text("disabledHint")).rnFont(12).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("task-reminder-policy-disabled-hint")
            }
        }
        .padding(.top, 2)
    }

    private func advanceReminder(enabled: Bool, label: String, value: String, hint: String, options: [CoreObject],
                                 id: String, choose: @escaping (Int) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            PickerRowButton {
                beforeAction()
                advanceExpanded.toggle()
            } label: {
                Text(label + ": " + value).rnFont(14).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(12).frame(minHeight: 44)
                    .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1)).contentShape(Rectangle())
            }
            .foregroundStyle(palette.text).opacity(enabled ? 1 : 0.5).disabled(!enabled)
            .accessibilityLabel(label).accessibilityValue(value)
            .accessibilityAddTraits(advanceExpanded && enabled ? .isSelected : [])
            .accessibilityIdentifier(id)
            if !hint.isEmpty {
                Text(hint).rnFont(12).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(id + "-hint")
            }
            if enabled && advanceExpanded {
                AppChipFlow {
                    ForEach(options.indices, id: \.self) { index in
                        let option = options[index]
                        chip(option.text("label"), selected: option.flag("selected"), id: id + "-" + String(option.number("value"))) {
                            advanceExpanded = false
                            choose(option.number("value"))
                        }
                    }
                }
            }
        }
        .padding(.top, 2)
    }

    private var heading: some View {
        HStack(spacing: 6) {
            Image(systemName: symbol).font(.system(size: 16)).accessibilityHidden(true)
            Text(label.uppercased()).rnFont(14)
        }
        .foregroundStyle(palette.secondary).accessibilityAddTraits(.isHeader)
    }

    private var dateButton: some View {
        PickerRowButton { openPicker("date") } label: {
            Text(part.text("label")).rnFont(14).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading).padding(12).frame(minHeight: 44)
                .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1)).contentShape(Rectangle())
        }
        .foregroundStyle(palette.text)
        .accessibilityLabel(label).accessibilityValue(part.text("label"))
        .accessibilityIdentifier("task-editor-" + field)
    }

    private var compactDue: some View {
        VStack(alignment: .leading, spacing: 8) {
            if showHeading { heading }
            dateButton
        }
    }

    @ViewBuilder private var dateActions: some View {
        if !part.text("value").isEmpty {
            PickerRowButton { openPicker("time") } label: {
                Image(systemName: "clock").font(.system(size: 14)).frame(width: 44, height: 44)
                    .background(palette.filter, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1)).contentShape(Rectangle())
            }
            .foregroundStyle(palette.secondary)
            .accessibilityLabel(part.flag("hasTime") && !part.text("time").isEmpty
                ? model.label(field == "startTime" ? "task.aria.startTime" : field == "dueDate" ? "task.aria.dueTime" : "task.aria.reviewTime") + ": " + part.text("time")
                : model.label("calendar.changeTime"))
            .accessibilityIdentifier(prefix + "-time")
            if part.flag("hasTime") {
                chip(model.label("taskEdit.dateOnly"), selected: false, id: prefix + "-date-only", compact: true) {
                    pickerID = ""
                    model.editTaskDate(field, action: "dateOnly")
                }
            }
            PickerRowButton {
                beforeAction()
                pickerID = ""
                model.editTaskDate(field, action: "clear")
            } label: {
                Image(systemName: "calendar.badge.minus").font(.system(size: 14)).frame(width: 44, height: 44)
                    .background(palette.filter, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1)).contentShape(Rectangle())
            }
            .foregroundStyle(palette.secondary)
            .accessibilityLabel(model.label("common.clear") + " " + label).accessibilityIdentifier(prefix + "-clear")
        }
    }

    private var relativeControls: some View {
        VStack(alignment: .leading, spacing: 8) {
            AppChipFlow {
                chip(model.label("taskEdit.startModeAbsolute"), selected: !relative.flag("active"), id: "task-start-mode-absolute") {
                    model.setTaskRelativeMode(false)
                }
                chip(model.label("taskEdit.startModeRelative"), selected: relative.flag("active"), id: "task-start-mode-relative") {
                    model.setTaskRelativeMode(true)
                }
            }
            if relative.flag("active") {
                if dynamicTypeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: 8) { amountInput; beforeDue }
                } else {
                    HStack(spacing: 8) { amountInput.frame(width: 74); beforeDue }
                }
                AppChipFlow {
                    ForEach(Array(relative.objects("units").enumerated()), id: \.offset) { _, unit in
                        chip(unit.text("label"), selected: model.taskRelativeUnitInput == unit.text("unit"), id: "task-start-relative-unit-" + unit.text("unit")) {
                            model.setTaskRelativeUnit(unit.text("unit"))
                        }
                    }
                }
            }
        }
        .padding(.top, 2)
    }

    private var amountInput: some View {
        TextField(model.label("taskEdit.relativeStartAmount"), text: Binding(
            get: { model.taskRelativeAmountInput }, set: { model.setTaskRelativeAmount($0) }))
            .rnFont(16).keyboardType(.numberPad).focused($amountFocused)
            .onChange(of: amountFocused) { focused in
                if focused { model.beginTaskRelativeInput() }
                else { model.commitTaskRelativeInput() }
            }
            .padding(12).frame(minHeight: 44).background(palette.input, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
            .contentShape(Rectangle()).onTapGesture {
                model.beginTaskRelativeInput()
                amountFocused = true
            }
            .accessibilityLabel(model.label("taskEdit.relativeStartAmount")).accessibilityIdentifier("task-start-relative-amount")
    }

    private var beforeDue: some View {
        Text(model.label("taskEdit.relativeStartBeforeDue")).rnFont(14).foregroundStyle(palette.text)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func chip(_ text: String, selected: Bool, id: String, compact: Bool = false, action: @escaping () -> Void) -> some View {
        PickerRowButton { beforeAction(); action() } label: {
            Text(text).rnFont(compact ? 12 : 14).fixedSize(horizontal: false, vertical: true)
                .foregroundStyle(selected ? palette.onTint : palette.secondary)
                .padding(.horizontal, compact ? 10 : 12).padding(.vertical, 10).frame(minWidth: 44, minHeight: 44)
                .background(selected ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: compact ? 10 : 16))
                .overlay(RoundedRectangle(cornerRadius: compact ? 10 : 16).stroke(selected ? palette.tint : palette.border, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .accessibilityAddTraits(selected ? .isSelected : []).accessibilityIdentifier(id)
    }

    private func openPicker(_ mode: String) {
        beforeAction()
        Task {
            guard await model.prepareTaskDatePicker() else { return }
            guard let date = TaskDatePickerComponents.date(part.object("picker")) else { model.reportTaskDatePickerFailure(); return }
            pickerValue = date
            pickerID = field + ":" + mode
        }
    }

    private var inlinePicker: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Button {
                    beforeAction()
                    Task { if await model.prepareTaskDatePicker() { pickerID = "" } }
                } label: {
                    Text(model.label("common.done")).rnFont(14, .semibold).foregroundStyle(palette.onTint)
                        .padding(.horizontal, 12).frame(minHeight: 44).background(palette.tint, in: RoundedRectangle(cornerRadius: 10))
                }
                .buttonStyle(.plain).accessibilityIdentifier(prefix + "-done")
            }
            Group {
                if pickerMode == "time" { inlineDatePicker.datePickerStyle(.wheel) }
                else { inlineDatePicker.datePickerStyle(.graphical) }
            }
            .labelsHidden().tint(palette.tint)
            .accessibilityLabel(label).accessibilityIdentifier(prefix + "-picker")
        }
        .padding(.top, 8)
    }

    private var inlineDatePicker: some View {
        DatePicker(label, selection: Binding(get: { pickerValue }, set: { date in
            let mode = pickerMode
            let value = TaskDatePickerComponents.string(date, time: mode == "time")
            let previous = TaskDatePickerComponents.string(pickerValue, time: mode == "time")
            pickerValue = date
            guard value != previous else { return }
            model.setTaskPickedDate(field, mode: mode, value: value)
        }), displayedComponents: pickerMode == "time" ? .hourAndMinute : .date)
            .persianCalendar(firstWeekday: model.persianCalendarFirstWeekday)
    }
}

struct TaskRowDatesDialog: View {
    let model: CoreModel
    let palette: AppPalette
    @State private var pickerField = ""
    @State private var pickerValue = Date.distantPast
    private var locked: Bool {
        model.busy || model.retryNeeded || model.rowTaskDatesPending || model.rowTaskDatesSaveWaiting
            || model.rowTaskDatesReading || model.rowTaskDatesError != nil
    }
    private var canCancel: Bool {
        !model.busy && !model.retryNeeded && !model.rowTaskDatesPending && !model.rowTaskDatesSaveWaiting
    }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Button { model.cancelRowTaskDates() } label: { Color.black.opacity(0.35).contentShape(Rectangle()) }
                    .buttonStyle(.plain).ignoresSafeArea().disabled(!canCancel)
                    .accessibilityLabel(model.label("common.cancel")).accessibilityIdentifier("row-dates-dismiss")
                VStack(alignment: .leading, spacing: 12) {
                    Text(model.label("filters.taskDates")).rnFont(20, .semibold)
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("row-dates-title")
                    if model.rowTaskDatesReading { ProgressView().frame(maxWidth: .infinity).accessibilityIdentifier("row-dates-loading") }
                    if !model.rowTaskDatesModel.isEmpty {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 16) {
                                field("startTime")
                                field("dueDate")
                                let issue = model.rowTaskDatesModel.object("fields").text("dateIssue")
                                if !issue.isEmpty {
                                    Text(issue).rnFont(13).foregroundStyle(palette.warning).fixedSize(horizontal: false, vertical: true)
                                        .accessibilityIdentifier("row-dates-issue")
                                }
                            }
                            .padding(.vertical, 4)
                        }
                        .frame(maxHeight: geometry.size.height * 0.6).accessibilityIdentifier("row-dates-scroll")
                    }
                    if let message = model.rowTaskDatesError {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(message).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                                .accessibilityIdentifier("row-dates-error")
                            Button(model.label("common.retry")) {
                                if model.rowTaskDatesPending { Task { await model.retry() } }
                                else { model.readRowTaskDates() }
                            }
                            .frame(minWidth: 44, minHeight: 44)
                            .disabled(model.busy || model.rowTaskDatesReading || model.rowTaskDatesEditing
                                      || model.rowTaskDatesSaveWaiting || (model.retryNeeded && !model.rowTaskDatesPending))
                            .accessibilityIdentifier("row-dates-read-retry")
                        }
                    }
                    HStack(spacing: 12) {
                        Button(model.label("common.cancel")) { model.cancelRowTaskDates() }
                            .frame(maxWidth: .infinity, minHeight: 44).disabled(!canCancel)
                            .accessibilityIdentifier("row-dates-cancel")
                        Button {
                            pickerField = ""
                            Task { _ = await model.saveRowTaskDates() }
                        } label: {
                            HStack {
                                if model.rowTaskDatesPending || model.rowTaskDatesSaveWaiting { ProgressView() }
                                Text(model.label("common.save")).rnFont(14, .semibold)
                            }
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .foregroundStyle(palette.onTint).background(palette.tint, in: RoundedRectangle(cornerRadius: 10))
                        }
                        .buttonStyle(.plain).disabled(!model.rowTaskDatesCanSave).accessibilityIdentifier("row-dates-save")
                    }
                }
                .padding(20).frame(maxWidth: 540)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 16)).padding(16)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { model.cancelRowTaskDates() }
    }

    private func field(_ field: String) -> some View {
        let part = model.rowTaskDatesModel.object("fields").object(field)
        let label = model.label(field == "startTime" ? "taskEdit.startDateLabel" : "taskEdit.dueDateLabel")
        return VStack(alignment: .leading, spacing: 8) {
            Text(label).rnFont(14).foregroundStyle(palette.secondary).accessibilityAddTraits(.isHeader)
            Button {
                let presentation = model.rowTaskDatesPresentationID
                Task {
                    guard await model.prepareRowTaskDatesPicker(), model.rowTaskDatesPresentationID == presentation,
                          let date = TaskDatePickerComponents.date(model.rowTaskDatesModel.object("fields").object(field).object("picker")) else { return }
                    pickerValue = date; pickerField = field
                }
            } label: {
                Text(part.text("label")).rnFont(14).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(12).frame(minHeight: 44)
                    .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
            }
            .buttonStyle(.plain).disabled(locked).accessibilityLabel(label).accessibilityValue(part.text("label"))
            .accessibilityIdentifier("row-dates-" + field)
            AppChipFlow {
                ForEach(part.objects("quickDates").indices, id: \.self) { index in
                    let choice = part.objects("quickDates")[index]
                    Button {
                        pickerField = ""; model.editRowTaskDates(field, preset: choice.text("preset"))
                    } label: {
                        Text(choice.text("label")).rnFont(14).fixedSize(horizontal: false, vertical: true)
                            .foregroundStyle(choice.flag("selected") ? palette.onTint : palette.secondary)
                            .padding(.horizontal, 12).padding(.vertical, 10).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                            .background(choice.flag("selected") ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: 16))
                            .overlay(RoundedRectangle(cornerRadius: 16).stroke(choice.flag("selected") ? palette.tint : palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain).disabled(locked)
                    .accessibilityLabel(label + ": " + choice.text("label"))
                    .accessibilityAddTraits(choice.flag("selected") ? .isSelected : [])
                    .accessibilityIdentifier("row-dates-" + field + "-quick-" + choice.text("preset"))
                }
            }
            if pickerField == field {
                HStack {
                    Spacer()
                    Button(model.label("common.done")) { pickerField = "" }
                        .frame(minWidth: 44, minHeight: 44).disabled(locked)
                        .accessibilityLabel(label + ": " + model.label("common.done"))
                        .accessibilityIdentifier("row-dates-" + field + "-done")
                }
                DatePicker(label, selection: Binding(get: { pickerValue }, set: { date in
                    let day = TaskDatePickerComponents.string(date, time: false)
                    let previous = TaskDatePickerComponents.string(pickerValue, time: false)
                    pickerValue = date
                    if day != previous { model.pickRowTaskDate(field, date: day) }
                }), displayedComponents: .date)
                .datePickerStyle(.graphical).disabled(locked).labelsHidden()
                .accessibilityLabel(label).accessibilityIdentifier("row-dates-" + field + "-picker")
                .persianCalendar(firstWeekday: model.persianCalendarFirstWeekday)
            }
        }
    }
}

private struct PersianCalendar: ViewModifier {
    @Environment(\.locale) private var locale
    @Environment(\.timeZone) private var timeZone
    let firstWeekday: Int?

    private var latinDigitLocale: Locale {
        var components = Locale.Components(locale: locale)
        components.numberingSystem = Locale.NumberingSystem("latn")
        return Locale(components: components)
    }

    func body(content: Content) -> some View {
        content
            .transformEnvironment(\.calendar) { calendar in
                guard let firstWeekday else { return }
                calendar = Calendar(identifier: .persian)
                calendar.locale = latinDigitLocale
                calendar.timeZone = timeZone
                calendar.firstWeekday = firstWeekday
            }
            .transformEnvironment(\.locale) { if firstWeekday != nil { $0 = latinDigitLocale } }
    }
}

extension View {
    func persianCalendar(firstWeekday: Int?) -> some View { modifier(PersianCalendar(firstWeekday: firstWeekday)) }
}

enum TaskDatePickerComponents {
    private static func formatter(_ format: String, timeZone: TimeZone = .current) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = timeZone
        formatter.dateFormat = format
        formatter.isLenient = false
        return formatter
    }

    static func date(_ picker: CoreObject) -> Date? {
        formatter("yyyy-MM-dd HH:mm").date(from: picker.text("date") + " " + picker.text("time"))
    }

    static func string(_ date: Date, time: Bool, timeZone: TimeZone = .current) -> String {
        formatter(time ? "HH:mm" : "yyyy-MM-dd", timeZone: timeZone).string(from: date)
    }

    static func instant(_ value: String) -> Date? {
        let input = value.hasPrefix("+") ? String(value.dropFirst()) : value
        guard let date = instantFormatter().date(from: input), instantString(date) == value else { return nil }
        return date
    }

    static func instantString(_ date: Date) -> String {
        let output = instantFormatter().string(from: date)
        guard let separator = output.dropFirst(output.hasPrefix("-") ? 1 : 0).firstIndex(of: "-"),
              let year = Int(output[..<separator]) else { return output }
        let extended = year < 0 || year > 9_999
        let digits = String(abs(year))
        let padding = String(repeating: "0", count: max(0, (extended ? 6 : 4) - digits.count))
        let sign = year < 0 ? "-" : extended ? "+" : ""
        return sign + padding + digits + String(output[separator...])
    }

    private static func instantFormatter() -> DateFormatter {


        let codec = formatter("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'", timeZone: TimeZone(secondsFromGMT: 0)!)
        codec.gregorianStartDate = Date(timeIntervalSince1970: -8_640_000_000_000)
        return codec
    }
}

private struct TaskRecurrenceField: View {
    let model: CoreModel
    let palette: AppPalette
    @Binding var pickerID: String
    @Binding var pickerValue: Date
    let beforeAction: () -> Void
    let openCustom: (CoreObject) -> Void
    var showHeading = true
    @FocusState private var focusedInput: String?
    @State private var lastMonthHintShown = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    private var part: CoreObject { model.taskEditor.object("fields").object("recurrence") }
    private var draft: CoreObject { model.taskEditor.object("draft") }
    private var rule: String { draft.text("recurrence") }
    private var futureHint: String {
        [model.label("recurrence.showFutureInCalendarHint"), part.text("calendarPreviewHint")]
            .filter { !$0.isEmpty }.joined(separator: " ")
    }
    private var unit: String { model.label("recurrence." + (rule == "daily" ? "day" : rule == "weekly" ? "week" : rule == "monthly" ? "month" : "year") + "Unit") }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if showHeading {
                HStack(spacing: 6) {
                    Image(systemName: "repeat").font(.system(size: 16)).accessibilityHidden(true)
                    Text(model.label("taskEdit.recurrenceLabel").uppercased()).rnFont(14)
                }
                .foregroundStyle(palette.secondary).accessibilityAddTraits(.isHeader)
            }
            AppChipFlow {
                let options = model.taskEditor.object("options").objects("recurrences")
                ForEach(options.indices, id: \.self) { index in
                    let option = options[index]
                    chip(model.label(option.text("labelKey")), selected: rule == option.text("value"),
                        id: "rule-" + (option.text("value").isEmpty ? "none" : option.text("value"))) {
                        pickerID = ""
                        model.editTaskRecurrence(["kind": "rule", "rule": option.text("value")])
                    }
                }
            }
            if !rule.isEmpty {
                numericRow("interval", title: model.label("recurrence.repeatEvery"), unit: unit)
                if rule == "weekly" { weekdays }
                if rule == "monthly" { monthlyControls }
                if part.object("monthLimit").flag("shown") { monthLimitControls }
                Text(model.label("recurrence.endsLabel")).rnFont(14).foregroundStyle(palette.secondary)
                AppChipFlow {
                    ForEach(["never", "until", "count"], id: \.self) { mode in
                        chip(model.label(mode == "never" ? "recurrence.endsNever" : mode == "until" ? "recurrence.endsOnDate" : "recurrence.endsAfterCount"),
                            selected: part.text("ends") == mode, id: "ends-" + mode) {
                            pickerID = ""
                            model.editTaskRecurrence(["kind": "ends", "ends": mode])
                            if mode == "until" { openUntilPicker() }
                        }
                    }
                }
                if part.text("ends") == "count" {
                    numericRow("count", title: model.label("recurrence.endsAfterCount"), unit: model.label("recurrence.occurrenceUnit"))
                }
                if part.text("ends") == "until" {
                    Button { beforeAction(); openUntilPicker() } label: {
                        Text(part.text("untilLabel")).rnFont(14).fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(12).frame(minHeight: 44)
                            .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1)).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityLabel(model.label("recurrence.endsOnDate"))
                    .accessibilityValue(part.text("untilLabel")).accessibilityIdentifier("task-recurrence-until")
                    if pickerID == "recurrence:until" { untilPicker }
                }
                chip(model.label("recurrence.afterCompletion"), selected: draft.text("recurrenceStrategy") == "fluid", id: "strategy") {
                    model.editTaskRecurrence(["kind": "strategy"])
                }
                Button {
                    beforeAction()
                    model.toggleTaskFutureRecurrence()
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(model.label("recurrence.showFutureInCalendar")).rnFont(14, .semibold)
                        Text(futureHint).rnFont(12).foregroundStyle(palette.secondary)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(12).frame(minHeight: 44)
                    .background(draft.flag("showFutureRecurrence") ? palette.filter : palette.card, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(draft.flag("showFutureRecurrence") ? palette.tint : palette.border, lineWidth: 1))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityRepresentation {
                    Toggle(model.label("recurrence.showFutureInCalendar"), isOn: Binding(
                        get: { draft.flag("showFutureRecurrence") }, set: { _ in
                            beforeAction()
                            model.toggleTaskFutureRecurrence()
                        }))
                        .accessibilityHint(futureHint)
                        .accessibilityIdentifier("task-recurrence-show-future")
                }
            }
        }
        .onChange(of: focusedInput) { field in
            if let field { model.beginTaskRecurrenceInput(field) }
            else { model.commitTaskRecurrenceInputs() }
        }
    }

    private var weekdays: some View {
        AppChipFlow {
            let days = part.objects("weekdays")
            ForEach(days.indices, id: \.self) { index in
                let day = days[index]
                chip(day.text("label"), selected: day.flag("selected"), id: "weekday-" + day.text("day")) {
                    model.editTaskRecurrence(["kind": "weekday", "day": day.text("day")])
                }
                .accessibilityLabel(day.text("longLabel"))
            }
        }
    }

    @ViewBuilder private var monthLimitControls: some View {
        let limit = part.object("monthLimit")
        let enabled = limit.flag("enabled")
        chip(model.label("recurrence.onlyInMonths"), selected: enabled, id: "months") {
            lastMonthHintShown = false
            model.editTaskRecurrence(["kind": "limitMonths", "enabled": !enabled])
        }
        if enabled {
            AppChipFlow {
                let months = limit.objects("months")
                ForEach(months.indices, id: \.self) { index in
                    let month = months[index]
                    chip(month.text("label"), selected: month.flag("selected"), id: "month-\(month.number("month"))") {
                        lastMonthHintShown = month.flag("lastChosen")
                        if !month.flag("lastChosen") {
                            model.editTaskRecurrence(["kind": "month", "month": month.number("month")])
                        }
                    }
                    .accessibilityLabel(month.text("longLabel"))
                    .accessibilityHint(month.flag("lastChosen") ? model.label("recurrence.lastMonthHint") : "")
                }
            }
            if lastMonthHintShown {
                Text(model.label("recurrence.lastMonthHint")).rnFont(12).foregroundStyle(palette.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("task-recurrence-last-month-hint")
            }
        }
    }

    private var monthlyControls: some View {
        let pattern = model.taskEditor.object("layout").object("recurrence").text("monthlyPattern")
        return AppChipFlow {
            chip(model.label("recurrence.monthlyOnDay"), selected: pattern == "date", id: "monthly-day") {
                model.editTaskRecurrence(["kind": "monthlyOnDay"])
            }
            chip(model.label("recurrence.custom"), selected: pattern == "custom", id: "monthly-custom") {
                Task {
                    guard await model.prepareTaskDatePicker() else { return }
                    pickerID = ""
                    openCustom(part.object("monthlyCustom"))
                }
            }
        }
    }

    @ViewBuilder private func numericRow(_ field: String, title: String, unit: String) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 8) {
                if field == "interval" { Text(title).rnFont(14).foregroundStyle(palette.secondary) }
                numericInput(field, title: title, unit: unit)
                Text(unit).rnFont(14).foregroundStyle(palette.secondary)
            }
        } else {
            HStack(spacing: 8) {
                if field == "interval" { Text(title).rnFont(14).foregroundStyle(palette.secondary) }
                numericInput(field, title: title, unit: unit).frame(width: 74)
                Text(unit).rnFont(14).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func numericInput(_ field: String, title: String, unit: String) -> some View {
        TextField(title, text: Binding(get: { model.taskRecurrenceInputs[field] ?? "" },
            set: { model.setTaskRecurrenceInput(field, text: $0) }))
            .rnFont(16).keyboardType(.numberPad).focused($focusedInput, equals: field)
            .padding(12).frame(minHeight: 44).background(palette.input, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
            .contentShape(Rectangle()).onTapGesture {
                model.beginTaskRecurrenceInput(field)
                focusedInput = field
            }
            .accessibilityLabel(title).accessibilityHint(unit).accessibilityIdentifier("task-recurrence-" + field)
    }

    private func chip(_ title: String, selected: Bool, id: String, action: @escaping () -> Void) -> some View {
        PickerRowButton { beforeAction(); action() } label: {
            Text(title).rnFont(14).fixedSize(horizontal: false, vertical: true)
                .foregroundStyle(selected ? palette.onTint : palette.secondary)
                .padding(.horizontal, 12).padding(.vertical, 10).frame(minWidth: 44, minHeight: 44)
                .background(selected ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(selected ? palette.tint : palette.border, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("task-recurrence-" + id)
    }

    private func openUntilPicker() {
        Task {
            guard await model.prepareTaskDatePicker() else { return }
            guard let date = TaskDatePickerComponents.date(["date": part.text("until"), "time": "12:00"]) else {
                model.reportTaskDatePickerFailure(); return
            }
            pickerValue = date
            pickerID = "recurrence:until"
        }
    }

    private var untilPicker: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                chip(model.label("common.done"), selected: true, id: "until-done") {
                    Task { if await model.prepareTaskDatePicker() { pickerID = "" } }
                }
            }
            DatePicker(model.label("recurrence.endsOnDate"), selection: Binding(get: { pickerValue }, set: { date in
                let value = TaskDatePickerComponents.string(date, time: false)
                let previous = TaskDatePickerComponents.string(pickerValue, time: false)
                pickerValue = date
                guard value != previous else { return }
                model.setTaskRecurrenceUntil(value)
            }), displayedComponents: .date)
                .datePickerStyle(.graphical).labelsHidden().tint(palette.tint)
                .accessibilityLabel(model.label("recurrence.endsOnDate")).accessibilityIdentifier("task-recurrence-until-picker")
                .persianCalendar(firstWeekday: model.persianCalendarFirstWeekday)
        }
    }
}

private struct TaskBackdatedCompletionDraft {
    let taskID: String
    let session: Int
    let date: Date
    let instant: String
    let minutesText: String
    let showMinutes: Bool
}

private struct TaskPromotionDialog: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let model: CoreModel
    let palette: AppPalette
    @FocusState private var titleFocused: Bool
    private var frozen: Bool { model.busy || model.retryNeeded }
    private var expandDisabled: Bool { frozen || (!model.taskPromotionExpand && !model.taskPromotionCanExpand) }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea().onTapGesture { cancel() }.accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 12) {
                    Text(model.label("task.createProjectFromTask")).rnFont(18, .bold)
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("task-promote-title")
                    ScrollView { form }
                    .scrollDismissesKeyboard(.interactively)
                    .frame(maxHeight: max(120, min(dynamicTypeSize.isAccessibilitySize ? .infinity : 360, geometry.size.height - 160)))
                    .accessibilityElement(children: .contain)
                    HStack {
                        Spacer()
                        Button(action: cancel) {
                            Text(model.label("common.cancel")).frame(minWidth: 48, minHeight: 48).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(palette.secondary)
                        .disabled(frozen).accessibilityIdentifier("task-promote-cancel")
                        Button(action: confirm) {
                            Text(model.label("task.createProjectFromTask")).multilineTextAlignment(.trailing)
                                .frame(minWidth: 48, minHeight: 48).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(palette.tint)
                        .disabled(!model.taskPromotionCanConfirm).accessibilityIdentifier("task-promote-confirm")
                    }
                }
                .padding(16).frame(maxWidth: 420)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).padding(16)
            }
            .foregroundStyle(palette.text).frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { cancel() }
        }
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(model.label("projects.projectName")).rnFont(14).foregroundStyle(palette.secondary)
            TextField(model.label("projects.projectName"), text: Binding(
                get: { model.taskPromotionTitle }, set: { model.setTaskPromotionTitle($0) }))
                .focused($titleFocused).submitLabel(.done).rnFont(16)
                .padding(12).frame(minHeight: 44)
                .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                .accessibilityLabel(model.label("projects.projectName"))
                .accessibilityIdentifier("task-promote-name").disabled(frozen)
            Toggle(isOn: Binding(get: { model.taskPromotionExpand }, set: { model.setTaskPromotionExpand($0) })) {
                Text(model.label("task.expandChecklist")).rnFont(16)
            }
            .tint(palette.tint).frame(minHeight: 48).disabled(expandDisabled)
            .accessibilityIdentifier("task-promote-expand")
            Text(model.label(model.taskPromotionExpand ? "task.expandChecklistDescription" : "task.keepChecklistDescription"))
                .rnFont(14).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("task-promote-description")
            if model.taskPromotionOptionsPending {
                ProgressView().accessibilityLabel(model.label("common.loading"))
            } else if let blocked = model.taskPromotionBlockedMessage {
                Text(blocked).rnFont(14).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("task-promote-blocked")
            } else if model.taskChecklistDirty {
                Text(model.label("taskEdit.unsavedChanges")).rnFont(14).foregroundStyle(palette.secondary)
                    .accessibilityIdentifier("task-promote-unsaved-checklist")
            }
        }
    }

    private func cancel() {
        guard !frozen else { return }
        titleFocused = false
        model.cancelTaskPromotion()
    }

    private func confirm() {
        guard model.taskPromotionCanConfirm else { return }
        titleFocused = false
        Task { await model.confirmTaskPromotion() }
    }
}

private struct TaskBackdatedCompletionDialog: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let model: CoreModel
    let palette: AppPalette
    let initial: TaskBackdatedCompletionDraft
    let close: () -> Void
    @State private var date: Date
    @State private var minutesText: String
    @State private var dateChanged = false
    @State private var confirming = false
    @State private var attempted = false
    private var frozen: Bool { model.busy || model.retryNeeded || confirming }

    init(model: CoreModel, palette: AppPalette, initial: TaskBackdatedCompletionDraft,
         close: @escaping () -> Void) {
        self.model = model
        self.palette = palette
        self.initial = initial
        self.close = close
        _date = State(initialValue: initial.date)
        _minutesText = State(initialValue: initial.minutesText)
    }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea().onTapGesture { cancel() }.accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 12) {
                    ScrollView { form }
                    .scrollDismissesKeyboard(.interactively)


                    .frame(maxHeight: max(120, min(dynamicTypeSize.isAccessibilitySize ? .infinity : 360, geometry.size.height - 132)))
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("task-backdate-scroll")
                    HStack {
                        Spacer()
                        Button(action: cancel) {
                            Text(model.label("common.cancel"))
                                .frame(minWidth: 48, minHeight: 48).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(palette.secondary)
                        .disabled(frozen).accessibilityIdentifier("task-backdate-cancel")
                        Button(action: confirm) {
                            Text(model.label("common.save"))
                                .frame(minWidth: 48, minHeight: 48).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(palette.tint)
                        .disabled(frozen).accessibilityIdentifier("task-backdate-confirm")
                    }
                }
                .padding(16).frame(maxWidth: 420)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).padding(16)
            }
            .foregroundStyle(palette.text).frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { cancel() }
        }
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(model.label("task.completedAtPromptTitle")).rnFont(18, .bold)
                .accessibilityAddTraits(.isHeader)
            DatePicker(model.label("task.completedAtPromptTitle"), selection: Binding(
                get: { date }, set: { next in
                    guard TaskDatePickerComponents.string(next, time: false) != TaskDatePickerComponents.string(date, time: false)
                        || TaskDatePickerComponents.string(next, time: true) != TaskDatePickerComponents.string(date, time: true) else { return }
                    date = next
                    dateChanged = true
                }), displayedComponents: [.date, .hourAndMinute])
                .datePickerStyle(.wheel).labelsHidden().tint(palette.tint)
                .accessibilityLabel(model.label("task.completedAtPromptTitle"))
                .accessibilityIdentifier("task-backdate-picker").disabled(frozen)
                .persianCalendar(firstWeekday: model.persianCalendarFirstWeekday)
            if initial.showMinutes {
                Text(model.label("taskEdit.timeSpentLabel").uppercased()).rnFont(14)
                    .foregroundStyle(palette.secondary).accessibilityAddTraits(.isHeader)
                TextField(model.label("taskEdit.timeSpentPlaceholder"), text: $minutesText)
                    .rnFont(16).keyboardType(.numberPad).submitLabel(.done)
                    .padding(12).frame(minHeight: 44)
                    .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                    .accessibilityLabel(model.label("taskEdit.timeSpentLabel"))
                    .accessibilityIdentifier("task-backdate-minutes").disabled(frozen)
            }
            if attempted, let error = model.taskError {
                Text(error).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                    .accessibilityIdentifier("task-backdate-error")
            }
        }
    }

    private func cancel() {
        guard !frozen else { return }
        _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        close()
    }

    private func confirm() {
        guard !frozen else { return }
        _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        confirming = true
        attempted = true
        let instant = dateChanged ? TaskDatePickerComponents.instantString(date) : initial.instant
        let text = initial.showMinutes ? minutesText : nil
        Task {
            if await model.editTaskBackdatedCompletion(instant, timeSpentText: text,
                                                       expectedID: initial.taskID, expectedSession: initial.session) { close() }
            else { confirming = false }
        }
    }
}

private struct TaskWaitingAssignmentDialog: View {
    let model: CoreModel
    let palette: AppPalette
    let taskID: String
    let session: Int
    let beforeAction: () -> Void
    let close: () -> Void
    @State private var input: String
    @State private var suggestions: [CoreObject] = []
    @State private var readError: String?
    @State private var generation = 0
    @State private var open = true
    @State private var saving = false
    @FocusState private var focused: Bool
    private var frozen: Bool { model.busy || model.retryNeeded || saving }

    init(model: CoreModel, palette: AppPalette, initial: String, taskID: String, session: Int,
         beforeAction: @escaping () -> Void, close: @escaping () -> Void) {
        self.model = model
        self.palette = palette
        self.taskID = taskID
        self.session = session
        self.beforeAction = beforeAction
        self.close = close
        _input = State(initialValue: initial)
    }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea().onTapGesture { cancel() }.accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 12) {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            Text(model.label("process.waitingFor")).rnFont(18, .bold).accessibilityAddTraits(.isHeader)
                            Text(model.label("process.waitingForDesc")).rnFont(14).foregroundStyle(palette.secondary)
                            TextField(model.label("taskEdit.assignedToPlaceholder"), text: $input)
                                .rnFont(16).textInputAutocapitalization(.words).autocorrectionDisabled().submitLabel(.done)
                                .focused($focused).onSubmit(confirm)
                                .padding(12).frame(minHeight: 44)
                                .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                                .accessibilityLabel(model.label("process.waitingFor"))
                                .accessibilityHint(model.label("process.waitingForDesc"))
                                .accessibilityIdentifier("task-waiting-assignment-input").disabled(frozen)
                            if !suggestions.isEmpty {
                                let suggestions = self.suggestions
                                ForEach(suggestions.indices, id: \.self) { index in
                                    Button {
                                        input = suggestions[index].text("text")
                                    } label: {
                                        Text(suggestions[index].text("value")).rnFont(14)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .padding(.horizontal, 12).frame(minHeight: 44).contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain).foregroundStyle(palette.text).disabled(frozen)
                                    .accessibilityIdentifier("task-waiting-suggestion-" + suggestions[index].text("value"))
                                    if index < suggestions.count - 1 { Divider().overlay(palette.border) }
                                }
                            }
                            if let message = readError ?? model.taskError {
                                Text(message).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                                    .accessibilityIdentifier("task-waiting-error")
                                if readError != nil {
                                    Button(model.label("common.retry")) { readSuggestions() }
                                        .buttonStyle(.plain).foregroundStyle(palette.tint).frame(minWidth: 44, minHeight: 44)
                                        .disabled(frozen).accessibilityIdentifier("task-waiting-retry")
                                }
                            }
                        }
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .frame(maxHeight: geometry.size.height * 0.65)
                    .accessibilityIdentifier("task-waiting-scroll")
                    HStack {
                        Spacer()
                        Button(model.label("common.cancel"), action: cancel)
                            .buttonStyle(.plain).foregroundStyle(palette.secondary).frame(minWidth: 44, minHeight: 44)
                            .disabled(frozen).accessibilityIdentifier("task-waiting-cancel")
                        Button(model.label("common.save"), action: confirm)
                            .buttonStyle(.plain).foregroundStyle(palette.tint).frame(minWidth: 44, minHeight: 44)
                            .disabled(frozen).accessibilityIdentifier("task-waiting-confirm")
                    }
                }
                .padding(16).frame(maxWidth: 420, maxHeight: geometry.size.height * 0.9)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).padding(16)
            }
            .foregroundStyle(palette.text).frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { cancel() }
        }
        .onAppear { readSuggestions() }
        .onChange(of: input) { _ in readSuggestions() }
        .onDisappear { generation += 1; open = false }
    }

    private func readSuggestions() {
        generation += 1
        let requestedGeneration = generation
        let raw = input
        suggestions = []
        readError = nil
        Task {
            do {
                try await Task.sleep(nanoseconds: 150_000_000)
                guard open, generation == requestedGeneration, input == raw else { return }
                let result = try await model.taskWaitingSuggestions(raw, id: taskID, session: session)
                guard open, generation == requestedGeneration, input == raw else { return }
                suggestions = result.objects("matches")
            } catch {
                guard open, generation == requestedGeneration, input == raw, !(error is CancellationError) else { return }
                readError = model.userMessage(error)
            }
        }
    }

    private func cancel() {
        guard !frozen else { return }
        _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        generation += 1
        close()
    }

    private func confirm() {
        guard !frozen else { return }
        beforeAction()
        saving = true
        generation += 1
        let value = input
        Task {
            if await model.editTaskStatus("waiting", assignedTo: value,
                                          expectedID: taskID, expectedSession: session) { close() }
            else { saving = false }
        }
    }
}

private struct TaskMonthlyCustomDialog: View {
    let model: CoreModel
    let palette: AppPalette
    let beforeAction: () -> Void
    let close: () -> Void
    @State private var custom: CoreObject
    @State private var intervalText: String
    private var frozen: Bool { model.busy || model.retryNeeded }
    private var days: [Int] { custom["monthDays"] as? [Int] ?? [] }
    private var weekdays: [CoreObject] { model.taskEditor.object("fields").object("recurrence").objects("weekdays") }

    init(model: CoreModel, palette: AppPalette, initial: CoreObject, beforeAction: @escaping () -> Void, close: @escaping () -> Void) {
        self.model = model
        self.palette = palette
        self.beforeAction = beforeAction
        self.close = close
        _custom = State(initialValue: initial)
        _intervalText = State(initialValue: String(initial.number("interval")))
    }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea().onTapGesture { cancel() }.accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 12) {
                    Text(model.label("recurrence.customTitle")).rnFont(18, .bold).accessibilityAddTraits(.isHeader)
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            interval
                            Text(model.label("recurrence.onLabel")).rnFont(14).foregroundStyle(palette.secondary)
                            AppChipFlow {
                                choice(monthDaysLabel, selected: custom.text("mode") == "date", id: "mode-date") { custom["mode"] = "date" }
                                choice(model.label("recurrence.lastDay"), selected: custom.text("mode") == "lastDay", id: "mode-lastDay") { custom["mode"] = "lastDay" }
                                choice(nthLabel, selected: custom.text("mode") == "nth", id: "mode-nth") { custom["mode"] = "nth" }
                            }
                            if custom.text("mode") == "date" { monthDays }
                            if custom.text("mode") == "nth" { nthWeekday }
                            if let error = model.taskError {
                                Text(error).rnFont(14).foregroundStyle(palette.danger).textSelection(.enabled)
                                    .accessibilityIdentifier("task-recurrence-custom-error")
                            }
                        }
                    }
                    .scrollDismissesKeyboard(.interactively)
                    AppChipFlow {
                        choice(model.label("common.cancel"), selected: false, id: "cancel") {
                            model.cancelTaskMonthlyCustom()
                            close()
                        }
                        choice(model.label("common.save"), selected: true, id: "apply") {
                            Task { if await model.applyTaskMonthlyCustom(custom, intervalText: intervalText) { close() } }
                        }
                    }
                }
                .padding(16).frame(maxWidth: 420, maxHeight: geometry.size.height * 0.9)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).padding(16)
            }
            .foregroundStyle(palette.text).frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { cancel() }
        }
    }

    private var interval: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(model.label("recurrence.repeatEvery")).rnFont(14).foregroundStyle(palette.secondary)
            TextField(model.label("recurrence.repeatEvery"), text: $intervalText)
                .rnFont(16).keyboardType(.numberPad).padding(12).frame(minHeight: 44)
                .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                .accessibilityLabel(model.label("recurrence.repeatEvery")).accessibilityHint(model.label("recurrence.monthUnit"))
                .accessibilityIdentifier("task-recurrence-custom-interval").disabled(frozen)
            Text(model.label("recurrence.monthUnit")).rnFont(14).foregroundStyle(palette.secondary)
        }
    }

    private var monthDays: some View {
        AppChipFlow {
            ForEach(Array(1...31) + [-1], id: \.self) { day in
                choice(day == -1 ? model.label("recurrence.ordinal.last") : String(day), selected: days.contains(day), id: "day-" + String(day)) {
                    custom["monthDays"] = days.contains(day) ? days.filter { $0 != day } : (days + [day]).sorted()
                }
                .accessibilityLabel(day == -1 ? model.label("recurrence.lastDayOfMonth")
                    : model.label("recurrence.onDayOfMonth").replacingOccurrences(of: "{day}", with: String(day)))
            }
        }
    }

    private var nthWeekday: some View {
        VStack(alignment: .leading, spacing: 8) {
            AppChipFlow {
                ForEach(["1", "2", "3", "4", "-1"], id: \.self) { ordinal in
                    choice(ordinalLabel(ordinal), selected: custom.text("ordinal") == ordinal, id: "ordinal-" + ordinal) { custom["ordinal"] = ordinal }
                }
            }
            AppChipFlow {
                ForEach(Array(weekdays.enumerated()), id: \.offset) { _, day in
                    choice(day.text("label"), selected: custom.text("weekday") == day.text("day"), id: "weekday-" + day.text("day")) {
                        custom["weekday"] = day.text("day")
                    }
                    .accessibilityLabel(day.text("longLabel"))
                }
                choice(model.label("recurrence.weekdayMonFri"), selected: custom.text("weekday") == "WEEKDAY", id: "weekday-WEEKDAY") {
                    custom["weekday"] = "WEEKDAY"
                }
            }
        }
    }

    private func ordinalLabel(_ ordinal: String) -> String {
        model.label("recurrence.ordinal." + (["1": "first", "2": "second", "3": "third", "4": "fourth", "-1": "last"][ordinal] ?? "first"))
    }

    private var nthLabel: String {
        let weekday = custom.text("weekday") == "WEEKDAY" ? model.label("recurrence.weekdayMonFri")
            : weekdays.first(where: { $0.text("day") == custom.text("weekday") })?.text("longLabel") ?? custom.text("weekday")
        return model.label("recurrence.onNthWeekday").replacingOccurrences(of: "{ordinal}", with: ordinalLabel(custom.text("ordinal")))
            .replacingOccurrences(of: "{weekday}", with: weekday)
    }

    private var monthDaysLabel: String {
        let numbered = days.filter { $0 != -1 }.map(String.init).joined(separator: ", ")
        let label = model.label("recurrence.onDayOfMonth").replacingOccurrences(of: "{day}", with: numbered)
        guard days.contains(-1) else { return label }
        return numbered.isEmpty ? model.label("recurrence.lastDay") : label + " + " + model.label("recurrence.lastDay")
    }

    private func choice(_ title: String, selected: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button { beforeAction(); action() } label: {
            Text(title).rnFont(14).fixedSize(horizontal: false, vertical: true)
                .foregroundStyle(selected ? palette.onTint : palette.secondary)
                .padding(.horizontal, 12).padding(.vertical, 10).frame(minWidth: 44, minHeight: 44)
                .background(selected ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(selected ? palette.tint : palette.border, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(frozen).accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("task-recurrence-custom-" + id)
    }

    private func cancel() {
        guard !frozen else { return }
        beforeAction()
        model.cancelTaskMonthlyCustom()
        close()
    }
}

struct TokenBrowsePanel: View {
    let palette: AppPalette
    let id: String
    let fieldLabel: String
    let searchLabel: String
    let noMatchesLabel: String
    let options: [CoreObject]
    let enabled: Bool
    @Binding var query: String
    let onToggle: (String) -> Void

    var body: some View {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let visible = options.filter { search.isEmpty || $0.text("token").localizedCaseInsensitiveContains(search) }
        VStack(alignment: .leading, spacing: 4) {
            TextField(searchLabel, text: $query)
                .rnFont(15).textInputAutocapitalization(.never).autocorrectionDisabled()
                .padding(.horizontal, 10).frame(minHeight: 44)
                .background(palette.input, in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
                .accessibilityLabel(fieldLabel + " · " + searchLabel)
                .accessibilityIdentifier(id + "-browse-search")

            if visible.isEmpty {
                Text(noMatchesLabel).rnFont(14).foregroundStyle(palette.secondary)
                    .padding(.horizontal, 10).padding(.vertical, 8).frame(minHeight: 44, alignment: .leading)
                    .accessibilityIdentifier(id + "-browse-no-matches")
                    .onAppear { UIAccessibility.post(notification: .announcement, argument: noMatchesLabel) }
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(visible.indices, id: \.self) { index in
                            let option = visible[index]
                            let token = option.text("token")
                            let selected = option.flag("selected")
                            PickerRowButton { onToggle(token) } label: {
                                HStack(spacing: 8) {
                                    Text(token).rnFont(14).foregroundStyle(palette.text).frame(maxWidth: .infinity, alignment: .leading)
                                    if selected { AppIcon(name: "check", size: 18).foregroundStyle(palette.tint) }
                                }
                                .padding(.horizontal, 10).padding(.vertical, 8)
                                .frame(minHeight: 44)
                                .background(selected ? palette.filter : palette.card, in: RoundedRectangle(cornerRadius: 6))
                                .contentShape(Rectangle())
                            }
                            .disabled(!enabled)
                            .accessibilityLabel(token)
                            .accessibilityAddTraits(selected ? .isSelected : [])
                            .accessibilityIdentifier(id + "-browse-option-" + token)
                        }
                    }
                }
                .frame(maxHeight: 220)
            }
        }
        .padding(8).background(palette.card, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
    }
}

struct TokenBrowsePicker: View {
    let palette: AppPalette
    let id: String
    let fieldLabel: String
    let browseLabel: String
    let searchLabel: String
    let noMatchesLabel: String
    let options: [CoreObject]
    let enabled: Bool
    let onToggle: (String) -> Void
    @State private var expanded = false
    @State private var query = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                expanded.toggle()
                query = ""
            } label: {
                Label(browseLabel, systemImage: expanded ? "chevron.up" : "chevron.down")
                    .rnFont(14, .medium)
                    .frame(minHeight: 44)
                    .padding(.horizontal, 8)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(palette.tint)
            .accessibilityLabel(fieldLabel + " · " + browseLabel)
            .accessibilityIdentifier(id + "-browse")

            if expanded {
                TokenBrowsePanel(
                    palette: palette,
                    id: id,
                    fieldLabel: fieldLabel,
                    searchLabel: searchLabel,
                    noMatchesLabel: noMatchesLabel,
                    options: options,
                    enabled: enabled,
                    query: $query,
                    onToggle: onToggle
                )
            }
        }
    }
}

private struct TaskTokenField: View {
    let model: CoreModel
    let palette: AppPalette
    let field: String
    let beforeAction: () -> Void
    var showHeading = true
    @FocusState private var focused: Bool
    @State private var browseExpanded = false
    @State private var browseQuery = ""
    private var label: String { model.strings.text(field == "assignedTo" ? "taskEdit.assignedTo" : "taskEdit." + field + "Label") }
    private var placeholder: String { model.strings.text("taskEdit." + field + "Placeholder") }
    private var current: Bool { model.taskTokenChoicesCurrent(field) }
    private var suggestions: CoreObject { model.taskTokenSuggestions[field] ?? [:] }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if showHeading {
                HStack(spacing: 6) {
                    Image(systemName: field == "assignedTo" ? "person" : field == "contexts" ? "at" : "tag").font(.system(size: 16)).accessibilityHidden(true)
                    Text(label.uppercased()).rnFont(14)
                }
                .foregroundStyle(palette.secondary).accessibilityAddTraits(.isHeader)
            }
            HStack(spacing: 0) {
                TextField(placeholder, text: Binding(
                    get: { model.taskTokenInputs[field] ?? "" },
                    set: { model.setTaskTokenInput(field, text: $0) }))
                    .rnFont(16).textInputAutocapitalization(field == "assignedTo" ? .words : .never).autocorrectionDisabled().submitLabel(.done)
                    .focused($focused)
                    .padding(.leading, 12)
                    .padding(.trailing, field != "assignedTo" ? 4 : 12)
                    .padding(.vertical, 10)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle()).onTapGesture { focused = true }
                    .onChange(of: focused) { model.taskTokenFocusChanged(field, focused: $0) }
                    .onSubmit {
                        beforeAction()
                        model.commitTaskTokenInput(field)
                    }
                    .accessibilityLabel(label).accessibilityHint(placeholder)
                    .accessibilityIdentifier("task-editor-" + field)
                if field != "assignedTo" {
                    Button {
                        browseExpanded.toggle()
                        browseQuery = ""
                    } label: {
                        Image(systemName: browseExpanded ? "chevron.up" : "list.bullet")
                            .font(.system(size: 15, weight: .medium))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(palette.tint)
                    .accessibilityLabel(label + " · " + model.label("settings.browse"))
                    .accessibilityValue(model.label(browseExpanded ? "markdown.collapse" : "markdown.expand"))
                    .accessibilityIdentifier("task-editor-" + field + "-browse")
                }
            }
            .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
            .onChange(of: model.taskEditor.text("id")) { _ in
                browseExpanded = false
                browseQuery = ""
            }
            if field != "assignedTo" && browseExpanded {
                TokenBrowsePanel(
                    palette: palette,
                    id: "task-editor-" + field,
                    fieldLabel: label,
                    searchLabel: model.label("common.search"),
                    noMatchesLabel: model.label("common.noMatches"),
                    options: suggestions.objects("browse"),
                    enabled: current,
                    query: $browseQuery
                ) {
                    model.toggleTaskBrowseToken(field, token: $0)
                }
            }
            if current && (!suggestions.objects("matches").isEmpty || field == "assignedTo" && model.taskPersonCreateCanSubmit) {
                let matches = suggestions.objects("matches")
                VStack(spacing: 0) {
                    if field == "assignedTo" && model.taskPersonCreateCanSubmit {
                        let name = (model.taskTokenInputs[field] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                        Button {
                            Task { await model.createTaskPerson() }
                        } label: {
                            Text("+ " + model.label("people.new") + " \"" + name + "\"").rnFont(14, .medium)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 12).padding(.vertical, 10).frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(palette.tint)
                        .accessibilityLabel(model.label("people.new") + ": " + name)
                        .accessibilityIdentifier("task-assignedTo-create")
                        if !matches.isEmpty { Divider().overlay(palette.border) }
                    }
                    ForEach(matches.indices, id: \.self) { index in
                        PickerRowButton {
                            model.chooseTaskToken(field, kind: "matches", value: matches[index].text("value"))
                        } label: {
                            Text(matches[index].text("value")).rnFont(14, .medium)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 12).padding(.vertical, 10).frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .foregroundStyle(palette.text)
                        .accessibilityIdentifier("task-" + field + "-suggestion-" + matches[index].text("value"))
                        if index < matches.count - 1 { Divider().overlay(palette.border) }
                    }
                }
                .background(palette.card, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
            }
            let quick = suggestions.objects("quick")
            if !quick.isEmpty {
                AppChipFlow {
                    ForEach(quick.indices, id: \.self) { index in
                        let token = quick[index]
                        let selected = token.flag("selected")
                        PickerRowButton {
                            model.chooseTaskToken(field, kind: "quick", value: token.text("value"))
                        } label: {
                            Text(token.text("value")).rnFont(13, .medium)
                                .foregroundStyle(selected ? palette.onTint : palette.secondary)
                                .padding(.horizontal, 10).padding(.vertical, 10).frame(minWidth: 44, minHeight: 44)
                                .background(selected ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: 14))
                                .overlay(RoundedRectangle(cornerRadius: 14).stroke(selected ? palette.tint : palette.border, lineWidth: 1))
                                .contentShape(RoundedRectangle(cornerRadius: 14))
                        }
                        .disabled(!current)
                        .modifier(TaskFieldOpenMenu(model: model, field: field, token: selected ? token.text("value") : nil,
                                                    beforeAction: beforeAction))
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("task-" + field + "-quick-" + token.text("value"))
                    }
                }
                .padding(.top, 2)
            }
            if let error = model.taskTokenErrors[field] {
                Text(error).rnFont(14).foregroundStyle(palette.danger).textSelection(.enabled)
                    .accessibilityIdentifier("task-" + field + "-error")
                Button {
                    beforeAction()
                    model.retryTaskToken(field)
                } label: {
                    Text(model.strings.text("common.retry")).rnFont(14, .semibold)
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(palette.tint).disabled(model.busy || model.retryNeeded)
                .accessibilityIdentifier("task-" + field + "-retry")
            }
            if field == "assignedTo", let error = model.taskPersonCreateReadError {
                Text(error).rnFont(14).foregroundStyle(palette.danger).textSelection(.enabled)
                    .accessibilityIdentifier("task-assignedTo-create-error")
                if model.taskPersonCreateCanRetryRead {
                    Button(model.label("common.retry")) {
                        Task { await model.retryTaskPersonCreateRead() }
                    }
                    .buttonStyle(.plain).foregroundStyle(palette.tint).frame(minWidth: 44, minHeight: 44)
                    .accessibilityIdentifier("task-assignedTo-create-retry")
                }
            }
        }
    }
}

private struct TaskDestinationPicker: View {
    let model: CoreModel
    let palette: AppPalette
    let beforeAction: () -> Void
    @FocusState private var queryFocused: Bool
    private var section: Bool { model.taskDestinationKind == "section" }
    private var prefix: String { section ? "task-section" : "task-destination" }
    private var field: CoreObject { model.taskDestination.object(section ? "section" : "destination") }
    private var frozen: Bool { model.busy || model.retryNeeded }
    private var firstMatch: String? {
        guard !section, model.taskDestinationCurrent else { return nil }
        let groups = field.objects("groups").filter { model.taskDestinationQuery.isEmpty || $0.text("kind") != "none" }
        return groups.lazy.compactMap { group in
            group.objects("choices").first.map { TaskDestinationChoice(value: $0, kind: group.text("kind")).id }
        }.first
    }

    var body: some View {
        GeometryReader { _ in
            ZStack {
                Color.black.opacity(0.4).ignoresSafeArea().accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 0) {
                    Text(field.text("label")).rnFont(16, .bold).padding(.bottom, 12).accessibilityAddTraits(.isHeader)
                    TextField(model.label("common.search"), text: Binding(
                        get: { model.taskDestinationQuery }, set: { model.setTaskDestinationQuery($0) }))
                        .rnFont(16).textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.done)
                        .focused($queryFocused).onSubmit { endInput() }
                        .padding(.horizontal, 12).padding(.vertical, 10).frame(minHeight: 44)
                        .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                        .disabled(frozen).accessibilityLabel(field.text("label"))
                        .accessibilityHint(model.label("common.search")).accessibilityIdentifier(prefix + "-query")
                    PickerListScroll(firstMatch: firstMatch) {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            if let error = model.taskDestinationError {
                                Text(error).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                                    .padding(14).accessibilityIdentifier(prefix + "-error")
                                Button {
                                    endInput()
                                    model.retryTaskDestination()
                                } label: {
                                    Text(model.label("common.retry")).rnFont(14, .semibold)
                                        .padding(.horizontal, 14).frame(minHeight: 44).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain).foregroundStyle(palette.tint).disabled(frozen)
                                .accessibilityIdentifier(prefix + "-retry")
                            }
                            if model.taskDestinationCurrent {
                                if section {
                                    ForEach(field.objects("choices").map { TaskDestinationChoice(value: $0, kind: "section") }) { entry in
                                        choice(entry.value, kind: entry.kind, groupLabel: "")
                                    }
                                } else {
                                    ForEach(Array(field.objects("groups").enumerated()), id: \.offset) { _, group in
                                        if !group.text("label").isEmpty {
                                            Text(group.text("label")).rnFont(16, .bold).foregroundStyle(palette.secondary)
                                                .padding(.horizontal, 14).padding(.vertical, 10).accessibilityAddTraits(.isHeader)
                                        }
                                        ForEach(group.objects("choices").map { TaskDestinationChoice(value: $0, kind: group.text("kind")) }) { entry in
                                            choice(entry.value, kind: entry.kind, groupLabel: group.text("label"))
                                        }
                                    }
                                }
                                if !field.text("emptyLabel").isEmpty { noMatches }
                            } else if model.taskDestinationError == nil {
                                ProgressView(model.label("common.loading")).tint(palette.tint)
                                    .frame(maxWidth: .infinity, minHeight: 44).padding(14)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .background(palette.input, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).padding(.top, 12)
                    HStack {
                        Spacer()
                        Button {
                            endInput()
                            model.closeTaskDestination()
                        } label: {
                            Text(model.label("common.cancel")).rnFont(14, .bold).padding(.horizontal, 10).frame(minHeight: 44)
                        }
                        .buttonStyle(.plain).foregroundStyle(palette.secondary).disabled(frozen)
                        .accessibilityIdentifier(prefix + "-close")
                    }
                    .padding(.top, 14)
                }
                .padding(16).frame(maxWidth: 420)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1)).padding(16)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .foregroundStyle(palette.text)
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) {
                guard !frozen else { return }
                endInput()
                model.closeTaskDestination()
            }
        }
    }

    private func choice(_ value: CoreObject, kind: String, groupLabel: String) -> some View {
        let id = value.text("id")
        return Button {
            endInput()
            Task { await model.selectTaskDestination(kind: kind, id: id) }
        } label: {
            Text(value.text("label")).rnFont(16).frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).padding(.vertical, 10).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(!model.taskDestinationActionsEnabled)
        .accessibilityLabel(groupLabel.isEmpty ? value.text("label") : groupLabel + ": " + value.text("label"))
        .accessibilityAddTraits(value.flag("selected") ? .isSelected : [])
        .accessibilityIdentifier(prefix + "-choice-" + (section ? "" : kind + "-") + (id.isEmpty ? "none" : id))
    }

    private var noMatches: some View {
        Text(field.text("emptyLabel")).rnFont(16).foregroundStyle(palette.secondary).padding(14)
            .accessibilityIdentifier(prefix + "-empty")
    }

    private func endInput() {
        beforeAction()
        queryFocused = false
    }
}

private struct TaskDestinationChoice: Identifiable {
    let value: CoreObject
    let kind: String

    var id: String { kind + "-" + value.text("id") }
}

private final class TaskActivityItem: NSObject, UIActivityItemSource {
    let payload: TaskSharePayload
    init(_ payload: TaskSharePayload) { self.payload = payload }
    func activityViewControllerLinkMetadata(_ activityViewController: UIActivityViewController) -> LPLinkMetadata? {
        let metadata = LPLinkMetadata()
        metadata.title = payload.title ?? payload.message
        return metadata
    }
    func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any { payload.message }
    func activityViewController(_ activityViewController: UIActivityViewController, itemForActivityType activityType: UIActivity.ActivityType?) -> Any? { payload.message }
    func activityViewController(_ activityViewController: UIActivityViewController, subjectForActivityType activityType: UIActivity.ActivityType?) -> String { payload.title ?? "" }
}

private struct TaskActivitySheet: UIViewControllerRepresentable {
    let payload: TaskSharePayload
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: [TaskActivityItem(payload)], applicationActivities: nil)
        NSLog("Native iOS Task share sheet opened releaseCheck=v1.3.4/ios-task-share outcome=presented")
        return controller
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct AttachmentFileActivitySheet: UIViewControllerRepresentable {
    let presentation: AttachmentFileOpenPresentation
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [presentation.url], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

private struct TaskAttachmentAudioSheet: View {
    let model: CoreModel
    let palette: AppPalette
    let presentationID: UUID

    private var playback: TaskAudioPlaybackState? {
        guard model.taskAudioPlayback?.presentationID == presentationID else { return nil }
        return model.taskAudioPlayback
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                Text(playback?.title ?? model.label("quickAdd.audioNoteTitle"))
                    .rnFont(20, .bold).fixedSize(horizontal: false, vertical: true)
                    .multilineTextAlignment(.center).accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("task-audio-title")
                Text(playback.map { audioTime($0.elapsed) + " / " + audioTime($0.duration) }
                    ?? model.label("audio.loading"))
                    .rnFont(16).monospacedDigit().foregroundStyle(palette.secondary)
                    .accessibilityIdentifier("task-audio-time")
                Button {
                    model.toggleTaskAudioPlayback(presentationID: presentationID)
                } label: {
                    Text(model.label(playback?.playing == true ? "common.pause" : "common.play"))
                        .rnFont(16, .semibold).frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered).disabled(playback?.canToggle != true)
                .accessibilityIdentifier("task-audio-toggle")
                Button {
                    model.dismissTaskFileOpen(presentationID: presentationID)
                } label: {
                    Text(model.label("common.close"))
                        .rnFont(16, .semibold).frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered).accessibilityIdentifier("task-audio-close")
            }
            .padding(24).frame(maxWidth: .infinity)
        }
        .foregroundStyle(palette.text).background(palette.card).tint(palette.tint)
        .accessibilityElement(children: .contain).accessibilityIdentifier("task-audio-player")
    }

    private func audioTime(_ value: TimeInterval) -> String {
        let seconds = value.isFinite ? Int(min(Double(Int.max / 2), max(0, value))) : 0
        return String(seconds / 60) + ":" + String(format: "%02d", seconds % 60)
    }
}

struct AttachmentFileQuickLookSheet: UIViewControllerRepresentable {
    let presentation: AttachmentFileOpenPresentation

    func makeCoordinator() -> Coordinator { Coordinator(url: presentation.url) }
    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
            url as NSURL
        }
    }
}

private struct ChecklistSessionRow {
    let identity: String
    let item: CoreObject
}

final class EnclosingScrollViewBox {
    weak var view: UIScrollView? {
        didSet {
            #if DEBUG
            if EditorScrollProbe.enabled, view !== oldValue { probe.watch(view) }
            #endif
        }
    }
    weak var anchor: UIView?
    #if DEBUG
    let probe = EditorScrollProbe()
    #endif
}

#if DEBUG
final class EditorScrollProbe: ObservableObject {
    static let enabled = ProcessInfo.processInfo.arguments.contains("--native-ui-test-editor-scroll-probe")
    @Published private(set) var keyboardHides = 0
    @Published private(set) var reversals = 0
    @Published private(set) var events = 0
    private var observation: NSKeyValueObservation?
    private var extreme: CGFloat?
    private var direction: CGFloat = 0
    private var lastMove = Date.distantPast

    func watch(_ scrollView: UIScrollView?) {
        extreme = nil; direction = 0; lastMove = .distantPast
        observation = scrollView?.observe(\.contentOffset, options: [.initial, .new]) { [weak self] view, _ in
            let offset = view.contentOffset.y
            DispatchQueue.main.async { self?.record(offset) }
        }
    }

    func keyboardHid() { keyboardHides += 1 }

    private func record(_ offset: CGFloat) {
        events += 1
        guard let last = extreme else { extreme = offset; return }
        let delta = offset - last
        guard abs(delta) > 0.5 else { return }
        if Date().timeIntervalSince(lastMove) > 1 { direction = 0 }
        lastMove = Date()
        if delta * direction > 0 { extreme = offset; return }
        guard abs(delta) > 4 else { return }
        if direction != 0 { reversals += 1 }
        direction = delta > 0 ? 1 : -1
        extreme = offset
    }
}

struct KeyboardHideProbeLabel: View {
    @State private var hides = 0

    var body: some View {
        Text("hides=\(hides)").font(.system(size: 1))
            .frame(width: 1, height: 1).clipped().allowsHitTesting(false)
            .accessibilityIdentifier("keyboard-hide-probe")
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in hides += 1 }
    }
}

private struct EditorScrollProbeLabel: View {
    @ObservedObject var probe: EditorScrollProbe

    var body: some View {
        Text("hides=\(probe.keyboardHides) reversals=\(probe.reversals) events=\(probe.events)").font(.system(size: 1))
            .frame(width: 1, height: 1).clipped().allowsHitTesting(false)
            .accessibilityIdentifier("task-editor-scroll-probe")
    }
}
#endif

enum ReturnKeySubmit {
    private static var field = SingleLineReturnField()

    static func binding(get: @escaping () -> String, set: @escaping (String) -> Void,
                        submit: @escaping () -> Void) -> Binding<String> {
        Binding(get: get, set: { text in
            switch field.classify(text, current: get()) {
            case .returnKey:
                submit()
                field.submitted(text, current: get())
            case .text(let value): set(value)
            }
        })
    }
}

private enum ChecklistScrollOutcome {
    case verified, scrolled, covered, missing
}

private final class ChecklistScrollLoop {
    static let attempts = 10
    static let interval = 0.1
    var generation = 0
}

private struct EnclosingScrollViewFinder: UIViewRepresentable {
    let box: EnclosingScrollViewBox

    func makeUIView(context: Context) -> UIView {
        let view = UIView(frame: .zero)
        view.isUserInteractionEnabled = false
        box.anchor = view
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        DispatchQueue.main.async {
            var ancestor = view.superview
            while let candidate = ancestor, !(candidate is UIScrollView) { ancestor = candidate.superview }
            box.view = ancestor as? UIScrollView
        }
    }
}

private final class ChecklistRowSession {
    private let sessionId = UUID().uuidString
    private var serial = 0
    private var rows: [ChecklistSessionRow] = []
    private var expected: [ChecklistSessionRow]?

    private func same(_ a: CoreObject, _ b: CoreObject) -> Bool {
        a.text("id") == b.text("id") && a.text("title") == b.text("title") && a.flag("completed") == b.flag("completed")
    }

    func sync(_ items: [CoreObject]) -> [ChecklistSessionRow] {
        if let expected, expected.count == items.count,
           items.indices.allSatisfy({ same(expected[$0].item, items[$0]) }) {
            rows = items.indices.map { ChecklistSessionRow(identity: expected[$0].identity, item: items[$0]) }
            self.expected = nil
            return rows
        }
        if rows.count == items.count, rows.indices.allSatisfy({ rows[$0].item.text("id") == items[$0].text("id") }) {
            rows = rows.indices.map { ChecklistSessionRow(identity: rows[$0].identity, item: items[$0]) }
            return rows
        }
        var remaining = rows
        rows = items.map { item in
            let index = remaining.firstIndex { same($0.item, item) }
                ?? remaining.firstIndex { $0.item.text("id") == item.text("id") }
            let identity: String
            if let index { identity = remaining.remove(at: index).identity }
            else { serial += 1; identity = "\(sessionId)-row-\(serial)" }
            return ChecklistSessionRow(identity: identity, item: item)
        }
        return rows
    }

    func settle(_ items: [CoreObject], succeeded: Bool) {
        guard let expected else { return }
        if succeeded, expected.count == items.count {
            rows = items.indices.map { ChecklistSessionRow(identity: expected[$0].identity, item: items[$0]) }
        }
        self.expected = nil
    }

    func expectRemove(_ index: Int) {
        if rows.indices.contains(index) { expected = rows.enumerated().filter { $0.offset != index }.map { $0.element } }
    }

    func expectMove(from: Int, to: Int) {
        guard rows.indices.contains(from), rows.indices.contains(to), from != to else { return }
        var moved = rows
        moved.insert(moved.remove(at: from), at: to)
        expected = moved
    }
}

private struct ChecklistRowFramesPreference: PreferenceKey {
    static var defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { _, next in next })
    }
}

struct NativeMarkdownTextEditor: UIViewRepresentable {
    @Binding var text: String
    let enabled: Bool
    let pairs: Bool
    let fontSize: CGFloat
    let minHeight: CGFloat
    let rightToLeft: Bool
    let palette: AppPalette
    let label: String
    let identifier: String
    var focused: Binding<Bool>?
    var pasting: Binding<Bool>?
    var focusOnAppear = false
    var referenceTaskID: String?
    let read: @MainActor (String, CoreObject) async -> CoreObject?
    var pasteImages: (@MainActor ([NSItemProvider]) async -> [String])? = nil

    final class EditorTextView: UITextView {
        var pasteImages: (([NSItemProvider]) -> Void)?
        var convertHTML: ((String) async -> String?)?

        override var accessibilityTraits: UIAccessibilityTraits {
            get { isEditable ? super.accessibilityTraits : super.accessibilityTraits.union(.notEnabled) }
            set { super.accessibilityTraits = newValue }
        }

        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            if action == #selector(paste(_:)), isEditable, pasteImages != nil, UIPasteboard.general.hasImages { return true }
            return super.canPerformAction(action, withSender: sender)
        }

        override func paste(_ sender: Any?) {
            let pasteboard = UIPasteboard.general
            let items = pasteImages != nil && pasteboard.hasImages ? pasteboard.itemProviders : []
            let pictures = items.compactMap(\.attachmentPicture)
            guard let pasteImages, !pictures.isEmpty else { return pasteText(sender) }
            guard items.contains(where: \.hasPublicImageType) else { return pasteText(sender) { pasteImages(pictures) } }
            if pasteboard.hasStrings { super.paste(sender) }
            pasteImages(pictures)
        }

        private func pasteText(_ sender: Any?, then finish: @escaping () -> Void = {}) {
            guard let convertHTML, let html = UIPasteboard.general.data(forPasteboardType: UTType.html.identifier).flatMap({ String(data: $0, encoding: .utf8) }) else {
                pasteRichText(sender)
                return finish()
            }
            Task { @MainActor [weak self] in
                guard let self else { return }
                if let markdown = await convertHTML(html) { self.insertText(markdown) } else { self.pasteRichText(sender) }
                finish()
            }
        }

        private func pasteRichText(_ sender: Any?) {
            if let data = UIPasteboard.general.data(forPasteboardType: UTType.rtf.identifier),
               let rich = try? NSAttributedString(data: data, options: [.documentType: NSAttributedString.DocumentType.rtf], documentAttributes: nil),
               let markdown = NativeMarkdownHistory.linkMarkdown(rich) {
                return insertText(markdown)
            }
            super.paste(sender)
        }
    }

    func makeUIView(context: Context) -> UITextView {
        let view = EditorTextView()
        view.backgroundColor = .clear
        view.isScrollEnabled = false
        view.adjustsFontForContentSizeCategory = true
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.text = text
        view.delegate = context.coordinator
        context.coordinator.view = view
        if focusOnAppear { DispatchQueue.main.async { [weak view] in _ = view?.becomeFirstResponder() } }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        if !(view.text ?? "").utf16.elementsEqual(text.utf16) {
            let selection = view.selectedRange, length = (text as NSString).length
            view.text = text
            coordinator.history.externalChange()
            let start = min(selection.location, length)
            view.selectedRange = NSRange(location: start, length: min(selection.length, length - start))
        }
        if view.isEditable != enabled {
            view.isEditable = enabled
            view.isUserInteractionEnabled = enabled
        }
        let font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: NativeTextSize.drawn(fontSize)))
        if view.font != font { view.font = font }
        view.textColor = UIColor(palette.text)
        view.tintColor = UIColor(palette.tint)
        view.semanticContentAttribute = rightToLeft ? .forceRightToLeft : .forceLeftToRight
        view.textAlignment = rightToLeft ? .right : .left
        view.accessibilityLabel = label
        view.accessibilityIdentifier = identifier
        (view as? EditorTextView)?.pasteImages = pasteImages == nil ? nil : { [weak coordinator] in coordinator?.pasteImages($0) }
        (view as? EditorTextView)?.convertHTML = pasteImages == nil ? nil : { [read = self.read] html in (await read("htmlPaste", ["html": html]))?["markdown"] as? String }
        coordinator.toolbar?.apply(palette)
        if let focused, !focused.wrappedValue, coordinator.reportedFocus, view.isFirstResponder {
            DispatchQueue.main.async { [weak view] in _ = view?.resignFirstResponder() }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite else { return nil }
        let measured = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: max(minHeight, measured.height))
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var parent: NativeMarkdownTextEditor
        weak var view: UITextView?
        var history = NativeMarkdownHistory()
        var toolbar: NativeMarkdownToolbar?
        var reportedFocus = false
        private var before: NativeMarkdownEdit?
        private var actionsRequested = false
        private var references: [CoreObject] = []
        private var referenceRange: (Int, Int, NativeMarkdownEdit)?
        private var referenceGeneration: UInt64 = 0

        init(_ parent: NativeMarkdownTextEditor) { self.parent = parent }

        func textViewDidBeginEditing(_ view: UITextView) {
            reportedFocus = true
            if let focused = parent.focused, !focused.wrappedValue { focused.wrappedValue = true }
            requestActions()
        }

        func textViewDidEndEditing(_ view: UITextView) {
            reportedFocus = false
            if let focused = parent.focused, focused.wrappedValue { focused.wrappedValue = false }
            showReferences([], range: nil)
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            guard view.isFirstResponder, view.markedTextRange == nil else { showReferences([], range: nil); return }
            let text = view.text ?? "", selected = view.selectedRange
            var input: CoreObject = ["value": text, "start": selected.location, "end": NSMaxRange(selected)]
            if let id = parent.referenceTaskID, !id.isEmpty { input["taskId"] = id }
            referenceGeneration &+= 1
            let generation = referenceGeneration
            Task { [weak self] in
                guard let self, let reply = await self.parent.read("markdownReferences", input),
                      self.referenceGeneration == generation, let view = self.view,
                      (view.text ?? "").utf16.elementsEqual(text.utf16), view.selectedRange == selected,
                      let start = reply["start"] as? Int, let end = reply["end"] as? Int else { return }
                self.showReferences(reply.objects("suggestions").filter { !$0.text("token").isEmpty },
                                    range: (start, end, NativeMarkdownEdit(text: text, start: selected.location, end: NSMaxRange(selected))))
            }
        }

        private func showReferences(_ rows: [CoreObject], range: (Int, Int, NativeMarkdownEdit)?) {
            references = rows
            referenceRange = rows.isEmpty ? nil : range
            toolbar?.setReferences(rows.map { ($0.text("title"), $0.text("meta")) }) { [weak self] in self?.chooseReference($0) }
        }

        private func chooseReference(_ index: Int) {
            guard parent.enabled, let view, view.markedTextRange == nil, let range = referenceRange,
                  references.indices.contains(index), (view.text ?? "").utf16.elementsEqual(range.2.text.utf16),
                  let edit = history.applyReference(history.ticket(expecting: range.2.text), before: range.2,
                                                    start: range.0, end: range.1, token: references[index].text("token")) else { return }
            showReferences([], range: nil)
            show(edit, in: view)
        }

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard parent.enabled else { return false }
            let selected = view.selectedRange
            let current = NativeMarkdownEdit(text: view.text ?? "", start: selected.location, end: NSMaxRange(selected))
            if view.markedTextRange == nil, let edit = history.backspaceInJustInsertedPair(current, deleting: range, replacement: text) {
                before = nil
                show(edit, in: view)
                return false
            }
            before = current
            return true
        }

        func textViewDidChange(_ view: UITextView) {
            let next = view.text ?? ""
            let base = before
            before = nil
            if let base, !base.text.utf16.elementsEqual(next.utf16) { history.record(base) } else { history.externalChange() }
            parent.text = next
            toolbar?.setUndoEnabled(history.canUndo)
            view.invalidateIntrinsicContentSize()
            guard let base, view.markedTextRange == nil else { return }
            let ticket = history.ticket(expecting: next)
            let input: CoreObject = ["previous": base.text, "next": next, "start": base.start, "end": base.end, "pairs": parent.pairs]
            Task { [weak self] in
                guard let self, let reply = await self.parent.read("markdownTextChange", input), let view = self.view,
                      view.markedTextRange == nil,
                      let edit = self.history.applyAssist(ticket, current: view.text ?? "", reply: reply) else { return }
                self.show(edit, in: view)
            }
        }

        private func requestActions() {
            guard !actionsRequested else { return }
            actionsRequested = true
            Task { [weak self] in
                guard let self else { return }
                let reply = await self.parent.read("markdownToolbarActions", [:])
                let actions = (reply ?? [:]).objects("actions").compactMap(NativeMarkdownToolbar.Action.init)
                guard !actions.isEmpty else { self.actionsRequested = false; return }
                let toolbar = NativeMarkdownToolbar(width: self.view?.window?.bounds.width ?? 390, actions: actions, undoLabel: reply?.text("undoLabel") ?? "",
                    palette: self.parent.palette, apply: { [weak self] in self?.apply($0) }, undo: { [weak self] in self?.undo() })
                toolbar.setUndoEnabled(self.history.canUndo)
                self.toolbar = toolbar
                guard let view = self.view else { return }
                view.inputAccessoryView = toolbar
                if view.isFirstResponder { view.reloadInputViews() }
            }
        }

        private func apply(_ action: String) {
            guard parent.enabled, let view, view.markedTextRange == nil else { return }
            let selected = view.selectedRange
            let base = NativeMarkdownEdit(text: view.text ?? "", start: selected.location, end: NSMaxRange(selected))
            let ticket = history.ticket(expecting: base.text)
            let input: CoreObject = ["value": base.text, "start": base.start, "end": base.end, "action": action]
            Task { [weak self] in
                guard let self, let reply = await self.parent.read("markdownToolbarApply", input), let view = self.view,
                      view.markedTextRange == nil,
                      let edit = self.history.applyToolbar(ticket, current: view.text ?? "", before: base, reply: reply) else { return }
                self.show(edit, in: view)
            }
        }

        private func undo() {
            guard parent.enabled, let view, view.markedTextRange == nil, let edit = history.undo() else { return }
            show(edit, in: view)
        }

        func pasteImages(_ providers: [NSItemProvider]) {
            guard parent.enabled, let importImages = parent.pasteImages, let view, view.markedTextRange == nil else { return }
            let selected = view.selectedRange
            let base = NativeMarkdownEdit(text: view.text ?? "", start: selected.location, end: NSMaxRange(selected))
            let wasFocused = view.isFirstResponder
            parent.pasting?.wrappedValue = true
            Task {
                let ids = await importImages(providers)
                defer { Task { await self.endPasting(refocus: wasFocused) } }
                guard !ids.isEmpty else { return }
                let current = parent.text
                let before = current.utf16.elementsEqual(base.text.utf16)
                    ? base : NativeMarkdownEdit(text: current, start: current.utf16.count, end: current.utf16.count)
                guard let edit = history.applyImages(before: before, attachmentIDs: ids) else { return }
                if let view = self.view { show(edit, in: view) } else { parent.text = edit.text }
            }
        }

        private func endPasting(refocus: Bool) async {
            for _ in 0..<20 where refocus {
                guard let view, view.window != nil, !view.isFirstResponder else { break }
                if parent.enabled, view.isUserInteractionEnabled, view.becomeFirstResponder() { break }
                try? await Task.sleep(nanoseconds: 50_000_000)
            }
            parent.pasting?.wrappedValue = false
        }

        private func show(_ edit: NativeMarkdownEdit, in view: UITextView) {
            view.text = edit.text
            view.selectedRange = NSRange(location: edit.start, length: edit.end - edit.start)
            parent.text = edit.text
            toolbar?.setUndoEnabled(history.canUndo)
            view.invalidateIntrinsicContentSize()
        }
    }
}

final class NativeMarkdownToolbar: UIView {
    struct Action {
        let id: String
        let label: String
        let shortLabel: String

        init?(_ object: CoreObject) {
            guard !object.text("id").isEmpty else { return nil }
            id = object.text("id"); label = object.text("label"); shortLabel = object.text("shortLabel")
        }
    }

    private final class Button: UIButton {
        var pressedColor: UIColor = .clear
        override var isHighlighted: Bool { didSet { backgroundColor = isHighlighted ? pressedColor : .clear } }
        override var isEnabled: Bool { didSet { alpha = isEnabled ? 1 : 0.35 } }
    }

    private let actions: [Action]
    private let scroll = UIScrollView()
    private let hairline = UIView()
    private let divider = UIView()
    private let undoButton = Button(type: .custom)
    private var buttons: [Button] = []
    private var paletteValues: [String] = []
    private var styledSize: CGFloat = 0
    private var textColor: UIColor = .label
    private var secondaryColor: UIColor = .secondaryLabel
    private var barHeight: CGFloat
    private let referenceShadow = UIView()
    private let referenceCard = UIView()
    private let referenceHandle = UIView()
    private let referenceScroll = UIScrollView()
    private var referenceRows: [ReferenceRow] = []
    private var chooseReference: ((Int) -> Void)?
    private var dividerColor: UIColor = .separator
    private var pressedColor: UIColor = .clear

    private final class ReferenceRow: UIControl {
        let title = UILabel()
        let meta = UILabel()
        let divider = UIView()
        var pressedColor: UIColor = .clear
        override var isHighlighted: Bool { didSet { backgroundColor = isHighlighted ? pressedColor : .clear } }

        init(title text: String, meta detail: String) {
            super.init(frame: .zero)
            title.text = text
            meta.text = detail
            title.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .systemFont(ofSize: NativeTextSize.drawn(14), weight: .semibold))
            meta.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .systemFont(ofSize: NativeTextSize.drawn(12)))
            for label in [title, meta] {
                label.numberOfLines = 1
                label.lineBreakMode = .byTruncatingTail
                label.adjustsFontForContentSizeCategory = true
                label.isUserInteractionEnabled = false
                addSubview(label)
            }
            addSubview(divider)
            isAccessibilityElement = true
            accessibilityTraits = .button
            accessibilityLabel = text + ", " + detail
        }

        required init?(coder: NSCoder) { nil }

        var height: CGFloat { (10 + title.font.lineHeight + 2 + meta.font.lineHeight + 10).rounded(.up) }

        func layout(width: CGFloat, last: Bool, line: CGFloat) {
            let titleHeight = title.font.lineHeight.rounded(.up), metaHeight = meta.font.lineHeight.rounded(.up)
            title.frame = CGRect(x: 14, y: 10, width: max(0, width - 28), height: titleHeight)
            meta.frame = CGRect(x: 14, y: 10 + titleHeight + 2, width: max(0, width - 28), height: metaHeight)
            divider.isHidden = last
            divider.frame = CGRect(x: 0, y: height - line, width: width, height: line)
        }
    }

    init(width: CGFloat, actions: [Action], undoLabel: String, palette: AppPalette, apply: @escaping (String) -> Void, undo: @escaping () -> Void) {
        self.actions = actions
        barHeight = NativeMarkdownToolbar.buttonSize(width: width, count: actions.count) + 8
        super.init(frame: CGRect(x: 0, y: 0, width: width, height: barHeight))
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        referenceShadow.isHidden = true
        referenceShadow.layer.shadowColor = UIColor.black.cgColor
        referenceShadow.layer.shadowOpacity = 0.14
        referenceShadow.layer.shadowRadius = 18
        referenceShadow.layer.shadowOffset = CGSize(width: 0, height: 10)
        referenceCard.layer.cornerRadius = 18
        referenceCard.clipsToBounds = true
        referenceHandle.layer.cornerRadius = 2
        referenceCard.addSubview(referenceHandle); referenceCard.addSubview(referenceScroll)
        referenceShadow.addSubview(referenceCard)
        referenceShadow.accessibilityIdentifier = "markdown-reference-suggestions"
        addSubview(referenceShadow)
        accessibilityIdentifier = "markdown-toolbar"
        scroll.accessibilityIdentifier = "markdown-toolbar-scroll"
        scroll.showsHorizontalScrollIndicator = false
        scroll.delaysContentTouches = true
        addSubview(scroll); addSubview(hairline); addSubview(divider); addSubview(undoButton)
        for action in actions {
            let button = Button(type: .custom)
            button.accessibilityLabel = action.label
            button.accessibilityIdentifier = "markdown-toolbar-" + action.id
            button.addAction(UIAction { _ in apply(action.id) }, for: .touchUpInside)
            buttons.append(button)
            scroll.addSubview(button)
        }
        undoButton.accessibilityLabel = undoLabel
        undoButton.accessibilityIdentifier = "markdown-toolbar-undo"
        undoButton.addAction(UIAction { _ in undo() }, for: .touchUpInside)
        self.apply(palette)
    }

    required init?(coder: NSCoder) { nil }

    static func buttonSize(width: CGFloat, count: Int) -> CGFloat {
        let available = max(0, width - 16 - 18 - 2 * CGFloat(max(0, count - 1)))
        return max(32, min(40, (available / CGFloat(count + 1)).rounded(.down)))
    }

    func setUndoEnabled(_ enabled: Bool) { if undoButton.isEnabled != enabled { undoButton.isEnabled = enabled } }

    private var referenceRowsHeight: CGFloat { referenceRows.reduce(0) { $0 + $1.height } }

    private var referenceHeight: CGFloat {
        referenceRows.isEmpty ? 0 : min(320, 20 + referenceRowsHeight) + 8
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        if previous?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory {
            invalidateIntrinsicContentSize(); setNeedsLayout()
        }
    }

    override var intrinsicContentSize: CGSize { CGSize(width: UIView.noIntrinsicMetric, height: barHeight + referenceHeight) }

    func setReferences(_ rows: [(title: String, meta: String)], choose: @escaping (Int) -> Void) {
        guard !(rows.isEmpty && referenceRows.isEmpty) else { return }
        chooseReference = choose
        referenceRows.forEach { $0.removeFromSuperview() }
        referenceRows = rows.prefix(6).enumerated().map { index, row in
            let item = ReferenceRow(title: row.title, meta: row.meta)
            item.title.textColor = textColor
            item.meta.textColor = secondaryColor
            item.divider.backgroundColor = dividerColor
            item.pressedColor = pressedColor
            item.accessibilityIdentifier = "markdown-reference-\(index)"
            item.addAction(UIAction { [weak self] _ in self?.chooseReference?(index) }, for: .touchUpInside)
            referenceScroll.addSubview(item)
            return item
        }
        referenceShadow.isHidden = referenceRows.isEmpty
        invalidateIntrinsicContentSize()
        setNeedsLayout()
    }

    func apply(_ palette: AppPalette) {
        guard palette.values != paletteValues else { return }
        paletteValues = palette.values
        backgroundColor = UIColor(palette.bg)
        hairline.backgroundColor = UIColor(palette.border)
        divider.backgroundColor = UIColor(palette.border)
        divider.alpha = 0.8
        textColor = UIColor(palette.text)
        secondaryColor = UIColor(palette.secondary)
        referenceCard.backgroundColor = UIColor(palette.card)
        referenceCard.layer.borderColor = UIColor(palette.border).cgColor
        referenceHandle.backgroundColor = UIColor(palette.border)
        dividerColor = UIColor(palette.border)
        pressedColor = UIColor(palette.filter)
        for row in referenceRows {
            row.title.textColor = textColor; row.meta.textColor = secondaryColor
            row.divider.backgroundColor = dividerColor; row.pressedColor = pressedColor
        }
        for button in buttons + [undoButton] { button.pressedColor = UIColor(palette.filter) }
        styledSize = 0
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = Self.buttonSize(width: bounds.width, count: actions.count)
        if size != styledSize { style(size) }
        if barHeight != size + 8 { barHeight = size + 8; invalidateIntrinsicContentSize() }
        let line = 1 / max(1, traitCollection.displayScale)
        let top = max(0, bounds.height - barHeight)
        let card = referenceHeight
        referenceCard.layer.borderWidth = line
        referenceShadow.frame = CGRect(x: 12, y: max(0, top - card), width: max(0, bounds.width - 24), height: max(0, card - 8))
        referenceShadow.layer.shadowPath = UIBezierPath(roundedRect: referenceShadow.bounds, cornerRadius: 18).cgPath
        referenceCard.frame = referenceShadow.bounds
        referenceHandle.frame = CGRect(x: (referenceCard.bounds.width - 36) / 2, y: 10, width: 36, height: 4)
        referenceScroll.frame = CGRect(x: 0, y: 20, width: referenceCard.bounds.width, height: max(0, referenceCard.bounds.height - 20))
        var rowY: CGFloat = 0
        for (index, row) in referenceRows.enumerated() {
            row.frame = CGRect(x: 0, y: rowY, width: referenceScroll.bounds.width, height: row.height)
            row.layout(width: referenceScroll.bounds.width, last: index == referenceRows.count - 1, line: line)
            rowY += row.height
        }
        referenceScroll.contentSize = CGSize(width: referenceScroll.bounds.width, height: rowY)
        let y = (top + (barHeight - size) / 2).rounded()
        hairline.frame = CGRect(x: 0, y: top, width: bounds.width, height: line)
        undoButton.frame = CGRect(x: bounds.width - 8 - size, y: y, width: size, height: size)
        divider.frame = CGRect(x: undoButton.frame.minX - 3 - line, y: (top + (barHeight - 20) / 2).rounded(), width: line, height: 20)
        scroll.frame = CGRect(x: 8, y: top, width: max(0, divider.frame.minX - 3 - 2 - 8), height: barHeight)
        var x: CGFloat = 0
        for button in buttons {
            button.frame = CGRect(x: x, y: ((barHeight - size) / 2).rounded(), width: size, height: size)
            x += size + 2
        }
        scroll.contentSize = CGSize(width: max(0, x - 2) + 4, height: barHeight)
    }

    private func style(_ size: CGFloat) {
        styledSize = size
        let icon = max(18, min(22, (size * 0.58).rounded()))
        let font = max(12, min(14, (size * 0.36).rounded()))
        for (button, action) in zip(buttons, actions) {
            button.layer.cornerRadius = 7
            button.clipsToBounds = true
            if let symbol = Self.symbol(action.id) {
                let point = ["italic", "strikethrough"].contains(action.id) ? max(12, (icon * 0.64).rounded()) : icon
                button.setImage(UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: point)), for: .normal)
                button.tintColor = textColor
            } else {
                button.setTitle(action.shortLabel, for: .normal)
                button.titleLabel?.font = .systemFont(ofSize: font, weight: .bold)
                button.setTitleColor(textColor, for: .normal)
            }
        }
        undoButton.layer.cornerRadius = 7
        undoButton.clipsToBounds = true
        undoButton.setImage(UIImage(systemName: "arrow.uturn.backward", withConfiguration: UIImage.SymbolConfiguration(pointSize: icon)), for: .normal)
        undoButton.tintColor = textColor
    }

    static func symbol(_ id: String) -> String? {
        switch id {
        case "bulletList": return "list.bullet"
        case "orderedList": return "list.bullet.circle"
        case "taskList": return "checkmark.square"
        case "horizontalRule": return "minus"
        case "quote": return "ellipsis.bubble"
        case "link": return "link"
        case "code": return "chevron.left.forwardslash.chevron.right"
        case "codeBlock": return "ellipsis.curlybraces"
        case "italic": return "italic"
        case "strikethrough": return "strikethrough"
        default: return nil
        }
    }
}

private struct TaskSheetDismissAttempt: UIViewControllerRepresentable {
    let onAttempt: () -> Void

    func makeUIViewController(context: Context) -> Controller { Controller(onAttempt: onAttempt) }

    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.onAttempt = onAttempt
        controller.install()
    }

    @MainActor
    final class Controller: UIViewController {
        var onAttempt: () -> Void
        private var proxy: TaskSheetDismissAttemptProxy?

        init(onAttempt: @escaping () -> Void) {
            self.onAttempt = onAttempt
            super.init(nibName: nil, bundle: nil)
        }

        required init?(coder: NSCoder) { nil }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            install()
        }

        func install() {
            var root: UIViewController = self
            while let parent = root.parent { root = parent }
            guard let presentation = root.presentationController else { return }
            if let proxy, presentation.delegate === proxy { return }
            let next = TaskSheetDismissAttemptProxy(original: presentation.delegate) { [weak self] in self?.onAttempt() }
            proxy = next
            presentation.delegate = next
        }
    }
}

@MainActor
private final class TaskSheetDismissAttemptProxy: NSObject, UIAdaptivePresentationControllerDelegate {
    nonisolated(unsafe) weak var original: UIAdaptivePresentationControllerDelegate?
    private let onAttempt: () -> Void

    init(original: UIAdaptivePresentationControllerDelegate?, onAttempt: @escaping () -> Void) {
        self.original = original
        self.onAttempt = onAttempt
        super.init()
    }

    nonisolated override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || original?.responds(to: selector) == true
    }

    nonisolated override func forwardingTarget(for selector: Selector!) -> Any? {
        original?.responds(to: selector) == true ? original : super.forwardingTarget(for: selector)
    }

    func presentationControllerDidAttemptToDismiss(_ presentationController: UIPresentationController) {
        original?.presentationControllerDidAttemptToDismiss?(presentationController)
        onAttempt()
    }
}

private struct ChecklistHandleDrag: UIViewRepresentable {
    let enabled: Bool
    let rowsSpan: () -> ClosedRange<CGFloat>?
    let tap: () -> Void
    let moved: (_ start: CGFloat, _ pointer: CGFloat) -> Void
    let ended: (_ finished: Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.backgroundColor = .clear
        view.isAccessibilityElement = false
        view.accessibilityElementsHidden = true
        let pan = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.pan(_:)))
        pan.delegate = context.coordinator
        view.addGestureRecognizer(pan)
        view.addGestureRecognizer(UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tap)))
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        context.coordinator.parent = self
        view.isUserInteractionEnabled = enabled
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: ChecklistHandleDrag
        private var start: CGFloat = 0
        private var lastPointer: CGFloat = 0
        private weak var activePan: UIPanGestureRecognizer?
        private weak var scrollView: UIScrollView?
        private var edgeLink: CADisplayLink?

        init(_ parent: ChecklistHandleDrag) { self.parent = parent }

        @objc func tap() { parent.tap() }

        @objc func pan(_ pan: UIPanGestureRecognizer) {
            let pointer = pan.location(in: nil).y
            lastPointer = pointer
            switch pan.state {
            case .began:
                start = pointer - pan.translation(in: nil).y
                parent.moved(start, pointer)
                beginEdgeScroll(pan)
            case .changed: parent.moved(start, pointer)
            case .ended: stopEdgeScroll(); parent.ended(true)
            case .cancelled, .failed: stopEdgeScroll(); parent.ended(false)
            default: break
            }
        }

        private func beginEdgeScroll(_ pan: UIPanGestureRecognizer) {
            stopEdgeScroll()
            var ancestor = pan.view?.superview
            while let view = ancestor, !(view is UIScrollView) { ancestor = view.superview }
            activePan = pan
            scrollView = ancestor as? UIScrollView
            let link = CADisplayLink(target: self, selector: #selector(edgeScroll))
            link.add(to: .main, forMode: .common)
            edgeLink = link
        }

        private func stopEdgeScroll() {
            edgeLink?.invalidate(); edgeLink = nil
        }

        @objc private func edgeScroll() {
            guard let pan = activePan, pan.state == .began || pan.state == .changed else { stopEdgeScroll(); return }
            guard parent.enabled, let scrollView, scrollView.window != nil else { return }
            let viewport = scrollView.convert(scrollView.bounds, to: nil)
            let rows = parent.rowsSpan() ?? viewport.minY...viewport.maxY
            let delta = Self.edgeScrollDelta(pointer: lastPointer, top: viewport.minY, bottom: viewport.maxY,
                                             rowsTop: rows.lowerBound, rowsBottom: rows.upperBound)
            guard delta != 0 else { return }
            let inset = scrollView.adjustedContentInset
            let lowest = -inset.top
            let highest = max(lowest, scrollView.contentSize.height + inset.bottom - scrollView.bounds.height)
            let next = min(highest, max(lowest, scrollView.contentOffset.y + delta))
            if next != scrollView.contentOffset.y { scrollView.contentOffset.y = next }
        }

        static func edgeScrollDelta(pointer: CGFloat, top: CGFloat, bottom: CGFloat,
                                    rowsTop: CGFloat, rowsBottom: CGFloat) -> CGFloat {
            let edge = min(72, (bottom - top) / 4)
            if pointer < top + edge { return -min(16, max(0, top + edge - pointer) / 4, max(0, top - rowsTop)) }
            if pointer > bottom - edge { return min(16, max(0, pointer - bottom + edge) / 4, max(0, rowsBottom - bottom)) }
            return 0
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            gestureRecognizer is UIPanGestureRecognizer && other === (other.view as? UIScrollView)?.panGestureRecognizer
        }
    }
}

private struct TaskEditorFieldSheetItem: Identifiable {
    let id: String
}

private struct TaskFieldOpenMenu: ViewModifier {
    let model: CoreModel
    let field: String
    let token: String?
    let beforeAction: () -> Void

    @ViewBuilder func body(content: Content) -> some View {
        if ["project", "contexts", "tags"].contains(field), field == "project" || token != nil,
           let label = model.taskViewFieldOpenLabel(field, token: token) {
            content.contextMenu {
                Button(label) {
                    beforeAction()
                    Task { await model.openTaskViewField(field, token: token) }
                }
                .disabled(!model.taskReferenceEnabled)
                .accessibilityIdentifier("task-field-open-" + field)
            }
        } else {
            content
        }
    }
}

private struct TaskHeaderChipsLayout: Layout {
    let spacing: CGFloat
    let halfWidthCap: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let frames = arrange(proposal.width ?? .infinity, subviews)
        return CGSize(width: proposal.width ?? frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, arrange(bounds.width, subviews)) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
        }
    }

    private func arrange(_ width: CGFloat, _ subviews: Subviews) -> [CGRect] {
        var frames: [CGRect] = []
        for view in subviews {
            let ideal = view.sizeThatFits(ProposedViewSize(width: width.isFinite ? width : nil, height: nil))
            if let last = frames.last {
                let inline = halfWidthCap ? min(ideal.width.rounded(.up), width / 2) : ideal.width.rounded(.up)
                if last.maxX + spacing + inline <= width {
                    let size = view.sizeThatFits(ProposedViewSize(width: inline, height: nil))
                    frames.append(CGRect(x: last.maxX + spacing, y: last.minY, width: inline, height: size.height))
                    continue
                }
            }
            let fitted = min(ideal.width.rounded(.up), width)
            let size = view.sizeThatFits(ProposedViewSize(width: fitted, height: nil))
            frames.append(CGRect(x: 0, y: frames.map(\.maxY).max().map { $0 + 4 } ?? 0, width: fitted, height: size.height))
        }
        return frames
    }
}

private struct TaskEditorFoldedSection: Identifiable {
    let section: CoreObject
    let fields: [String]
    var id: String { section.text("id") }
}

private struct TaskEditorRowGroup {
    let isRows: Bool
    let fields: [String]

    static let rowFields: Set<String> = [
        "status", "project", "area", "section",
        "startTime", "dueDate", "reviewAt", "recurrence",
        "priority", "energyLevel", "timeEstimate", "assignedTo",
    ]

    static func partition(_ fields: [String]) -> [TaskEditorRowGroup] {
        var groups: [TaskEditorRowGroup] = []
        for field in fields {
            let isRow = rowFields.contains(field)
            if let last = groups.last, last.isRows == isRow {
                groups[groups.count - 1] = TaskEditorRowGroup(isRows: isRow, fields: last.fields + [field])
            } else {
                groups.append(TaskEditorRowGroup(isRows: isRow, fields: [field]))
            }
        }
        return groups
    }
}

private struct TaskEditorMetadataGlyph: View {
    let kind: String
    let size: CGFloat

    var body: some View {
        // Lucide field glyphs from the RN dependency; App/Lucide-LICENSE.
        Path { path in
            switch kind {
            case "none":
                path.addEllipse(in: CGRect(x: 2, y: 2, width: 20, height: 20))
                path.move(to: CGPoint(x: 9, y: 15)); path.addLine(to: CGPoint(x: 15, y: 9))
            case "flag":
                path.move(to: CGPoint(x: 4, y: 22)); path.addLine(to: CGPoint(x: 4, y: 4))
                path.addQuadCurve(to: CGPoint(x: 4.4, y: 3.2), control: CGPoint(x: 4, y: 3.5))
                path.addQuadCurve(to: CGPoint(x: 8, y: 2), control: CGPoint(x: 6, y: 2))
                path.addCurve(to: CGPoint(x: 15.333, y: 4), control1: CGPoint(x: 11, y: 2), control2: CGPoint(x: 13, y: 4))
                path.addQuadCurve(to: CGPoint(x: 18.4, y: 3.2), control: CGPoint(x: 17.333, y: 4))
                path.addQuadCurve(to: CGPoint(x: 20, y: 4), control: CGPoint(x: 20, y: 2.4))
                path.addLine(to: CGPoint(x: 20, y: 14))
                path.addQuadCurve(to: CGPoint(x: 19.6, y: 14.8), control: CGPoint(x: 20, y: 14.5))
                path.addQuadCurve(to: CGPoint(x: 16, y: 16), control: CGPoint(x: 18, y: 16))
                path.addCurve(to: CGPoint(x: 8, y: 14), control1: CGPoint(x: 13, y: 16), control2: CGPoint(x: 11, y: 14))
                path.addQuadCurve(to: CGPoint(x: 4, y: 15.528), control: CGPoint(x: 5.5, y: 14))
            case "hourglass":
                for y in [2.0, 22.0] {
                    path.move(to: CGPoint(x: 5, y: y)); path.addLine(to: CGPoint(x: 19, y: y))
                }
                path.move(to: CGPoint(x: 7, y: 2)); path.addLine(to: CGPoint(x: 7, y: 6.172))
                path.addQuadCurve(to: CGPoint(x: 7.586, y: 7.586), control: CGPoint(x: 7, y: 7))
                path.addLine(to: CGPoint(x: 16.414, y: 16.414))
                path.addQuadCurve(to: CGPoint(x: 17, y: 17.828), control: CGPoint(x: 17, y: 17))
                path.addLine(to: CGPoint(x: 17, y: 22))
                path.move(to: CGPoint(x: 17, y: 2)); path.addLine(to: CGPoint(x: 17, y: 6.172))
                path.addQuadCurve(to: CGPoint(x: 16.414, y: 7.586), control: CGPoint(x: 17, y: 7))
                path.addLine(to: CGPoint(x: 7.586, y: 16.414))
                path.addQuadCurve(to: CGPoint(x: 7, y: 17.828), control: CGPoint(x: 7, y: 17))
                path.addLine(to: CGPoint(x: 7, y: 22))
            default:
                path.move(to: CGPoint(x: 22, y: 14)); path.addLine(to: CGPoint(x: 22, y: 10))
                if kind == "charging" {
                    path.move(to: CGPoint(x: 11, y: 7)); path.addLine(to: CGPoint(x: 8, y: 12))
                    path.addLine(to: CGPoint(x: 12, y: 12)); path.addLine(to: CGPoint(x: 9, y: 17))
                    path.move(to: CGPoint(x: 14.856, y: 6)); path.addLine(to: CGPoint(x: 16, y: 6))
                    path.addQuadCurve(to: CGPoint(x: 18, y: 8), control: CGPoint(x: 18, y: 6))
                    path.addLine(to: CGPoint(x: 18, y: 16))
                    path.addQuadCurve(to: CGPoint(x: 16, y: 18), control: CGPoint(x: 18, y: 18))
                    path.addLine(to: CGPoint(x: 13.065, y: 18))
                    path.move(to: CGPoint(x: 5.14, y: 18)); path.addLine(to: CGPoint(x: 4, y: 18))
                    path.addQuadCurve(to: CGPoint(x: 2, y: 16), control: CGPoint(x: 2, y: 18))
                    path.addLine(to: CGPoint(x: 2, y: 8))
                    path.addQuadCurve(to: CGPoint(x: 4, y: 6), control: CGPoint(x: 2, y: 6))
                    path.addLine(to: CGPoint(x: 6.936, y: 6))
                } else {
                    path.addRoundedRect(in: CGRect(x: 2, y: 6, width: 16, height: 12), cornerSize: CGSize(width: 2, height: 2))
                    let bars = kind == "low" ? [6.0] : kind == "high" ? [6.0, 10.0, 14.0] : [6.0, 10.0]
                    for x in bars { path.move(to: CGPoint(x: x, y: 10)); path.addLine(to: CGPoint(x: x, y: 14)) }
                }
            }
        }
        .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
        .frame(width: 24, height: 24).scaleEffect(size / 24).frame(width: size, height: size).accessibilityHidden(true)
    }
}

private struct TaskEditorRowContent: View {
    let palette: AppPalette
    let field: String
    let label: String
    let value: TaskEditorRowValue
    let status: String
    let statusColor: Color?
    let priorityColor: Color?
    let isMenu: Bool
    var chip = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var valueColor: Color {
        switch value.tone {
        case .placeholder: return palette.secondary
        case .danger: return palette.danger
        case .value:
            if field == "status", let statusColor { return statusColor }
            return palette.text
        }
    }

    @ViewBuilder private var leadingIcon: some View {
        switch field {
        case "status":
            AppIcon(name: "status", size: 16)
        case "project", "area":
            AppIcon(name: "folder", size: 16)
        case "section":
            Image(systemName: "square.3.layers.3d").font(.system(size: 15)).accessibilityHidden(true)
        case "startTime", "dueDate":
            Image(systemName: "calendar").font(.system(size: 15)).accessibilityHidden(true)
        case "reviewAt":
            Image(systemName: "calendar.badge.clock").font(.system(size: 15)).accessibilityHidden(true)
        case "recurrence":
            Image(systemName: "repeat").font(.system(size: 15)).accessibilityHidden(true)
        case "priority":
            TaskEditorMetadataGlyph(kind: "flag", size: 16)
        case "energyLevel":
            TaskEditorMetadataGlyph(kind: "charging", size: 16)
        case "timeEstimate":
            TaskEditorMetadataGlyph(kind: "hourglass", size: 16)
        default:
            Image(systemName: "person").font(.system(size: 15)).accessibilityHidden(true)
        }
    }

    @ViewBuilder private var valueBadge: some View {
        if value.tone == .danger {
            Image(systemName: "exclamationmark.circle").font(.system(size: 13)).foregroundStyle(palette.danger).accessibilityHidden(true)
        } else if value.tone == .value && field == "priority", let priorityColor {
            TaskEditorMetadataGlyph(kind: "flag", size: 13).foregroundStyle(priorityColor)
        }
    }

    private var chevron: some View {
        Image(systemName: isMenu ? "chevron.up.chevron.down" : "chevron.forward")
            .font(.system(size: isMenu ? 11 : 12, weight: .semibold))
            .foregroundStyle(palette.secondary)
            .accessibilityHidden(true)
    }

    @ViewBuilder private var chipLabel: some View {
        HStack(spacing: 6) {
            if field == "status" {
                AppIcon(name: statusIconName(status), size: 16).foregroundStyle(statusColor ?? palette.text)
                Text(value.text).rnFont(14, .semibold).foregroundStyle(valueColor)
                    .fixedSize(horizontal: false, vertical: true)
                chevron
            } else if value.tone == .placeholder {
                Image(systemName: "plus").font(.system(size: 13, weight: .semibold)).accessibilityHidden(true)
                Text(label).rnFont(14).lineLimit(1)
            } else {
                AppIcon(name: "folder", size: 16).foregroundStyle(palette.secondary)
                Text(value.text).rnFont(14).foregroundStyle(palette.text).lineLimit(1).truncationMode(.tail)
            }
        }
        .foregroundStyle(palette.secondary)
        .padding(.horizontal, 10).padding(.vertical, 6)
        .frame(minHeight: 32)
        .overlay(Capsule().stroke(palette.border, lineWidth: 1))
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
    }

    var body: some View {
        if chip { chipLabel } else { rowBody }
    }

    private var rowBody: some View {
        Group {
            if dynamicTypeSize >= .xxxLarge {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        leadingIcon.foregroundStyle(palette.secondary)
                        Text(label).rnFont(14).foregroundStyle(palette.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 8)
                        chevron
                    }
                    HStack(spacing: 6) {
                        valueBadge
                        Text(value.text).rnFont(15, value.tone == .danger ? .medium : .regular)
                            .foregroundStyle(valueColor)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            } else {
                HStack(spacing: 8) {
                    HStack(spacing: 8) {
                        leadingIcon.foregroundStyle(palette.secondary)
                        Text(label).rnFont(14).foregroundStyle(palette.secondary)
                            .lineLimit(1).fixedSize(horizontal: true, vertical: false)
                    }
                    .layoutPriority(1)
                    Spacer(minLength: 8)
                    HStack(spacing: 6) {
                        valueBadge
                        Text(value.text).rnFont(14, value.tone == .danger ? .medium : .regular)
                            .foregroundStyle(valueColor)
                            .lineLimit(field == "recurrence" ? nil : 1).truncationMode(.tail)
                            .multilineTextAlignment(.trailing)
                    }
                    chevron
                }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
    }
}

private struct TaskEditorRowView: View {
    let model: CoreModel
    let palette: AppPalette
    let field: String
    var chip = false
    let frozen: Bool
    let beforeAction: () -> Void
    let openSheet: (String) -> Void
    let openWaiting: (String) -> Void
    let openBackdate: () -> Void

    private var strings: CoreObject { model.strings }
    private var draft: CoreObject { model.taskEditor.object("draft") }
    private var options: CoreObject { model.taskEditor.object("options") }
    private var estimate: CoreObject { model.taskEditor.object("fields").object("timeEstimate") }

    private var displayKey: String {
        field == "project" || field == "area" ? "destination" : field
    }

    private var rowID: String {
        switch field {
        case "project", "area": return "task-editor-destination"
        case "section": return "task-editor-project-section"
        default: return "task-editor-row-" + field
        }
    }

    private var rowLabel: String {
        switch field {
        case "status": return strings.text("taskEdit.statusLabel")
        case "project", "area":
            let text = model.taskDestination.object("destination").text("label")
            return text.isEmpty ? strings.text("task.destination") : text
        case "section":
            let text = model.taskDestination.object("section").text("label")
            return text.isEmpty ? strings.text("taskEdit.sectionLabel") : text
        case "startTime": return strings.text("taskEdit.startDateLabel")
        case "dueDate": return strings.text("taskEdit.dueDateLabel")
        case "reviewAt": return strings.text("taskEdit.reviewDateLabel")
        case "recurrence": return strings.text("taskEdit.recurrenceLabel")
        case "priority": return strings.text("taskEdit.priorityLabel")
        case "energyLevel": return strings.text("taskEdit.energyLevel")
        case "timeEstimate": return strings.text("taskEdit.timeEstimateLabel")
        default: return strings.text("taskEdit.assignedTo")
        }
    }

    private var rowValue: TaskEditorRowValue {
        if let parsed = TaskEditorRowValue.read(model.taskEditor, field: displayKey) {
            return parsed
        }
        switch field {
        case "project", "area":
            let fallback = model.taskDestination.object("destination").text("value")
            return TaskEditorRowValue(text: fallback.isEmpty ? strings.text("common.none") : fallback, tone: fallback.isEmpty ? .placeholder : .value)
        case "section":
            let fallback = model.taskDestination.object("section").text("value")
            return TaskEditorRowValue(text: fallback.isEmpty ? strings.text("taskEdit.noSectionOption") : fallback, tone: .placeholder)
        default:
            return TaskEditorRowValue(text: strings.text("common.none"), tone: .placeholder)
        }
    }

    private var accessibilityValueText: String {
        if rowValue.tone == .danger {
            let overdue = model.label("agenda.overdue")
            return overdue.isEmpty ? rowValue.text : rowValue.text + ", " + overdue
        }
        return rowValue.text
    }

    private var statusColor: Color? {
        guard field == "status" else { return nil }
        let status = draft.text("status")
        let hex = model.theme.object("status").object(palette.dark ? "dark" : "light").object(status).text("text")
        return hex.isEmpty ? nil : Color(hex: hex)
    }

    private var priorityColor: Color? {
        guard field == "priority" else { return nil }
        let priority = draft.text("priority")
        guard !priority.isEmpty else { return nil }
        let hex = palette.priorityHex(model.theme, priority)
        return hex.isEmpty ? nil : Color(hex: hex)
    }

    private var isMenuField: Bool {
        ["status", "priority", "energyLevel", "timeEstimate"].contains(field)
    }

    private var rowDisabled: Bool {
        if field == "project" || field == "area" || field == "section" {
            return frozen || model.taskDestination.flag("readOnly")
        }
        if field == "assignedTo" {
            return frozen || model.taskScheduleUpdating
        }
        return frozen
    }

    private func energySymbol(_ level: String) -> String {
        switch level {
        case "low": return "battery.25percent"
        case "high": return "battery.100percent"
        default: return "battery.50percent"
        }
    }

    private func priorityMenuIcon(_ priority: String) -> UIImage? {
        let hex = palette.priorityHex(model.theme, priority)
        guard !hex.isEmpty else { return UIImage(systemName: "flag.fill") }
        return UIImage(systemName: "flag.fill")?.withTintColor(UIColor(Color(hex: hex)), renderingMode: .alwaysOriginal)
    }

    @ViewBuilder private var menuContent: some View {
        if field == "status" {
            let statuses = options["statuses"] as? [String] ?? []
            ForEach(Array(statuses.enumerated()), id: \.offset) { _, status in
                let selected = draft.text("status") == status
                Toggle(isOn: Binding(get: { selected }, set: { _ in
                    guard model.taskStatusEditable(status) else { return }
                    if status == "waiting" && !selected {
                        let current = model.taskTokenInputs["assignedTo"] ?? draft.text("assignedTo")
                        openWaiting(current)
                    } else {
                        beforeAction()
                        Task { _ = await model.editTaskStatus(status) }
                    }
                })) {
                    Label {
                        Text(strings.text("status." + status))
                    } icon: {
                        if let icon = statusMenuIcon(status, color: palette.statusText(model.theme, status, fallback: palette.text)) {
                            Image(uiImage: icon)
                        }
                    }
                }
                .accessibilityIdentifier("task-editor-status-" + status)
            }
            if statuses.contains("done") {
                Divider()
                Button {
                    openBackdate()
                } label: {
                    Label(strings.text("task.completedAtPromptTitle"), systemImage: "calendar.badge.clock")
                }
                .disabled(!model.taskStatusEditable("done"))
                .accessibilityIdentifier("task-editor-backdate")
            }
        } else if field == "priority" {
            let current = draft.text("priority")
            Button {
                beforeAction()
                Task { await model.editTaskMetadata("priority", value: "") }
            } label: {
                if current.isEmpty {
                    Label(strings.text("common.none"), systemImage: "checkmark")
                } else {
                    Text(strings.text("common.none"))
                }
            }
            .accessibilityIdentifier("task-editor-priority-none")
            let priorities = options["priorities"] as? [String] ?? []
            let choices = model.taskEditor.objects("priorityChoices")
            ForEach(Array(priorities.enumerated()), id: \.offset) { _, priority in
                let selected = current == priority
                let choice = choices.first(where: { $0.text("value") == priority })
                let title = choice.map { $0.text("label") } ?? strings.text("priority." + priority)
                let hint = choice.map { $0.text("hint") } ?? ""
                Button {
                    beforeAction()
                    Task { await model.editTaskMetadata("priority", value: priority) }
                } label: {
                    if selected {
                        Label {
                            Text(title)
                            if !hint.isEmpty { Text(hint) }
                        } icon: {
                            Image(systemName: "checkmark")
                        }
                    } else if let flag = priorityMenuIcon(priority) {
                        Label {
                            Text(title)
                            if !hint.isEmpty { Text(hint) }
                        } icon: {
                            Image(uiImage: flag)
                        }
                    } else {
                        Label {
                            Text(title)
                            if !hint.isEmpty { Text(hint) }
                        } icon: {
                            Image(systemName: "flag.fill")
                        }
                    }
                }
                .accessibilityIdentifier("task-editor-priority-" + priority)
            }
        } else if field == "energyLevel" {
            let current = draft.text("energyLevel")
            Button {
                beforeAction()
                Task { await model.editTaskMetadata("energyLevel", value: "") }
            } label: {
                if current.isEmpty {
                    Label(strings.text("common.none"), systemImage: "checkmark")
                } else {
                    Text(strings.text("common.none"))
                }
            }
            .accessibilityIdentifier("task-editor-energyLevel-none")
            let levels = options["energyLevels"] as? [String] ?? []
            ForEach(Array(levels.enumerated()), id: \.offset) { _, level in
                let selected = current == level
                Button {
                    beforeAction()
                    Task { await model.editTaskMetadata("energyLevel", value: level) }
                } label: {
                    if selected {
                        Label(strings.text("energyLevel." + level), systemImage: "checkmark")
                    } else {
                        Label(strings.text("energyLevel." + level), systemImage: energySymbol(level))
                    }
                }
                .accessibilityIdentifier("task-editor-energyLevel-" + level)
            }
        } else if field == "timeEstimate" {
            let entries = options.objects("timeEstimates")
            let current = draft.text("timeEstimate")
            let customSelected = estimate.flag("customSelected")
            ForEach(Array(entries.enumerated()), id: \.offset) { _, option in
                let optionValue = option.text("value")
                let selected = !customSelected && current == optionValue
                Button {
                    beforeAction()
                    Task { await model.editTaskMetadata("timeEstimate", value: optionValue) }
                } label: {
                    if selected {
                        Label(option.text("label"), systemImage: "checkmark")
                    } else {
                        Text(option.text("label"))
                    }
                }
                .accessibilityIdentifier("task-editor-timeEstimate-" + (optionValue.isEmpty ? "none" : optionValue))
            }
            Button {
                beforeAction()
                Task { await model.editTaskMetadata("timeEstimate", value: estimate.text("customValue")) }
            } label: {
                if customSelected {
                    Label(estimate.text("customLabel"), systemImage: "checkmark")
                } else {
                    Text(estimate.text("customLabel"))
                }
            }
            .accessibilityIdentifier("task-editor-timeEstimate-custom")
        }
    }

    var body: some View {
        let content = TaskEditorRowContent(
            palette: palette,
            field: field,
            label: rowLabel,
            value: rowValue,
            status: draft.text("status"),
            statusColor: statusColor,
            priorityColor: priorityColor,
            isMenu: isMenuField,
            chip: chip
        )
        if isMenuField {
            Menu {
                menuContent
            } label: {
                content
            }
            .buttonStyle(.plain)
            .disabled(rowDisabled)
            .accessibilityLabel(rowLabel)
            .accessibilityValue(accessibilityValueText)
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier(rowID)
        } else {
            PickerRowButton {
                beforeAction()
                if field == "project" || field == "area" {
                    Task { await model.openTaskDestination("destination") }
                } else if field == "section" {
                    Task { await model.openTaskDestination("section") }
                } else {
                    openSheet(field)
                }
            } label: {
                content
            }
            .disabled(rowDisabled)
            .accessibilityLabel(rowLabel)
            .accessibilityValue(accessibilityValueText)
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier(rowID)
        }
    }
}

private struct TaskEditorFieldSheet: View {
    let model: CoreModel
    let palette: AppPalette
    let field: String
    @Binding var pickerID: String
    @Binding var pickerValue: Date
    let beforeAction: () -> Void
    let openMonthlyCustom: (CoreObject) -> Void
    let close: () -> Void

    private var title: String {
        switch field {
        case "startTime": return model.label("taskEdit.startDateLabel")
        case "dueDate": return model.label("taskEdit.dueDateLabel")
        case "reviewAt": return model.label("taskEdit.reviewDateLabel")
        case "recurrence": return model.label("taskEdit.recurrenceLabel")
        default: return model.label("taskEdit.assignedTo")
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if ["startTime", "dueDate", "reviewAt"].contains(field) {
                        TaskScheduleField(
                            model: model,
                            palette: palette,
                            field: field,
                            pickerID: $pickerID,
                            pickerValue: $pickerValue,
                            beforeAction: beforeAction,
                            showHeading: false
                        )
                    } else if field == "recurrence" {
                        TaskRecurrenceField(
                            model: model,
                            palette: palette,
                            pickerID: $pickerID,
                            pickerValue: $pickerValue,
                            beforeAction: beforeAction,
                            openCustom: openMonthlyCustom,
                            showHeading: false
                        )
                    } else if field == "assignedTo" {
                        TaskTokenField(
                            model: model,
                            palette: palette,
                            field: field,
                            beforeAction: beforeAction,
                            showHeading: false
                        )
                        .disabled(model.taskScheduleUpdating)
                    }
                }
                .padding(16)
            }
            .background(palette.bg)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.label("common.done")) {
                        beforeAction()
                        close()
                    }
                    .accessibilityIdentifier("task-editor-sheet-done")
                }
            }
        }
    }
}
