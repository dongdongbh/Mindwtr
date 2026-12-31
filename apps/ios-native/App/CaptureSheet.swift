import MindwtrNativeCore
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct CaptureSheet: View {
    @Bindable var model: CoreModel
    let palette: AppPalette
    @State private var expanded = false
    @State private var showSyntax = false
    @State private var duePicker: String?
    @State private var pickedDue = Date()
    @State private var importingText = false
    private var copy: CoreObject { model.capture.object("text") }

    @Environment(\.windowLayout) private var windowLayout

    var body: some View {
        ZStack(alignment: .bottom) {
            if !model.captureLinesConfirmationPresented {
                CaptureSheetStack {
                    ScrollView { sheet }
                        .accessibilityIdentifier("capture-scroll")
                        .scrollDismissesKeyboard(.immediately)
                    footer
                }
                .background {
                    if windowLayout.compact { CaptureCorners().fill(palette.card).ignoresSafeArea(edges: .bottom) }
                    else { RoundedRectangle(cornerRadius: 20).fill(palette.card) }
                }
                .padding(.vertical, windowLayout.compact ? 0 : 12)
                .frame(maxHeight: .infinity, alignment: windowLayout.panelAlignment)
                .accessibilityHidden(model.contextPickerPresented)
            }
            if model.contextPickerPresented {
                Color.black.opacity(0.35).ignoresSafeArea()
                    .onTapGesture { model.closeContextPicker() }
                Group {
                    switch model.capturePickerKind {
                    case "destination": CaptureDestinationPicker(model: model, palette: palette)
                    case "context": ContextPicker(model: model, palette: palette)
                    default: CaptureChoicePicker(model: model, palette: palette)
                    }
                }
                .padding(.horizontal, 20).padding(.vertical, 12).frame(maxHeight: .infinity)
            }
            if model.captureLinesConfirmationPresented { linesConfirmation }
        }
        .frame(maxHeight: model.contextPickerPresented || model.captureLinesConfirmationPresented ? .infinity : nil, alignment: .bottom)
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            if model.capturePresented { model.textChanged() }
        }
        .onChange(of: model.draft) { _ in model.textChanged() }
        .onChange(of: model.noteDraft) { _ in model.textChanged() }
        .onChange(of: model.contextQuery) { _ in model.textChanged() }
        .onChange(of: model.captureLinesConfirmationPresented) { presented in
            if presented { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
        }
        .sheet(isPresented: Binding(get: { duePicker != nil }, set: { if !$0 { duePicker = nil } })) { dueSheet }
        .fileImporter(isPresented: $importingText, allowedContentTypes: [.plainText]) { result in
            guard case .success(let url) = result else { return }
            let scoped = url.startAccessingSecurityScopedResource()
            let text = try? String(contentsOf: url, encoding: .utf8)
            if scoped { url.stopAccessingSecurityScopedResource() }
            Task { await model.importCaptureText(text) }
        }
    }

    private var linesConfirmation: some View {
        GeometryReader { geometry in
            ZStack(alignment: .bottom) {
                Button { model.requestCaptureClose() } label: {
                    Color.black.opacity(0.35).ignoresSafeArea().contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
                .accessibilityLabel(model.bulkConfirm.text("cancelLabel"))
                .accessibilityIdentifier("capture-lines-backdrop")
                ViewThatFits(in: .vertical) {
                    linesConfirmationContent.fixedSize(horizontal: false, vertical: true)
                    ScrollView { linesConfirmationContent }
                        .accessibilityIdentifier("capture-lines-scroll")
                }
                .padding(20).frame(maxWidth: 520)
                .frame(maxHeight: max(120, geometry.size.height - 40))
                .background(palette.card, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(palette.border, lineWidth: 1))
                .padding(20).accessibilityElement(children: .contain)
                .accessibilityIdentifier("capture-lines-confirmation")
            }
        }
    }

    private var linesConfirmationContent: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .top, spacing: 12) {
                Text(model.bulkConfirm.text("title")).rnFont(18, .bold).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("capture-lines-title")
                Spacer(minLength: 0)
                Button { model.requestCaptureClose() } label: {
                    AppIcon(name: "x", size: 18).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
                .accessibilityLabel(model.bulkConfirm.text("cancelLabel"))
                .accessibilityIdentifier("capture-lines-close")
            }
            Text(model.bulkConfirm.text("message")).rnFont(14).foregroundStyle(palette.secondary)
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("capture-lines-message")
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { linesConfirmationButtons(oneRow: true) }
                VStack(spacing: 12) { linesConfirmationButtons(oneRow: false) }
            }
        }
    }

    @ViewBuilder private func linesConfirmationButtons(oneRow: Bool) -> some View {
        Button { model.cancelCaptureLinesConfirmation() } label: {
            Text(model.bulkConfirm.text("cancelLabel")).rnFont(14, .semibold).fixedSize(horizontal: oneRow, vertical: false)
                .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
        .accessibilityIdentifier("capture-lines-cancel")
        Button { Task { await model.confirmCaptureAsOneTask() } } label: {
            Text(model.bulkConfirm.text("oneTaskLabel")).rnFont(14, .semibold).fixedSize(horizontal: oneRow, vertical: false)
                .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { !model.canConfirmCaptureLines })
        .accessibilityIdentifier("capture-lines-one-task")
        Button { Task { await model.confirmCaptureLines() } } label: {
            Text(model.bulkConfirm.text("confirmLabel")).rnFont(14, .bold).fixedSize(horizontal: oneRow, vertical: false)
                .foregroundStyle(palette.captureForeground).padding(.horizontal, 12)
                .frame(maxWidth: .infinity, minHeight: 44).background(palette.captureBackground, in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain).modifier(ModelDisabled { !model.canConfirmCaptureLines })
        .accessibilityIdentifier("capture-lines-create")
    }

    private var sheet: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Text(copy.text("title")).rnFont(16, .bold).accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("capture-title")
                Spacer()
                Button { model.requestCaptureClose() } label: {

                    AppIcon(name: "x", size: 18).foregroundStyle(palette.secondary).frame(width: 48, height: 48)
                        .contentShape(Rectangle()).padding(.vertical, -6)
                }
                .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
                .accessibilityLabel(copy.text("close")).accessibilityIdentifier("capture-close")
            }
            .padding(.bottom, 10)

            HStack(spacing: 10) {
                ZStack(alignment: .topLeading) {
                    if model.draft.isEmpty {
                        Text(copy.text("inputLabel")).rnFont(16).foregroundStyle(palette.secondary)
                            .padding(.horizontal, 12).padding(.vertical, 11).allowsHitTesting(false).accessibilityHidden(true)
                    }
                    CaptureDraftInput(model: model, palette: palette, copy: copy)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 44)
                }
                .background(palette.input, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1))
                Button {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    if model.captureVoiceIsRecording { Task { await model.stopCaptureVoice() } }
                    else { model.startCaptureVoice() }
                } label: {
                    VStack(spacing: 4) {
                        Image(systemName: model.captureVoiceIsRecording ? "stop.fill" : "mic.fill").font(.system(size: 19))
                        if model.captureVoiceIsRecording { Text(model.label("quickAdd.audioStopAndSave")).rnFont(11, .semibold) }
                    }.frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain).foregroundStyle(model.captureVoiceIsRecording ? palette.danger : palette.secondary)
                    .modifier(ModelDisabled { model.captureVoiceIsRecording ? !model.captureVoiceCanStop : !model.captureVoiceCanStart })
                    .accessibilityLabel(model.label(model.captureVoiceIsRecording ? "quickAdd.audioStopAndSave" : "quickAdd.audioRecord"))
                    .accessibilityIdentifier(model.captureVoiceIsRecording ? "capture-voice-stop" : "capture-voice-record")
            }

            let autocomplete = model.captureAutocompleteItems
            if !autocomplete.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(autocomplete.indices, id: \.self) { index in
                        Button { Task { await model.acceptCaptureAutocomplete(autocomplete[index]) } } label: {
                            Text(autocomplete[index].text("label")).rnFont(14, .semibold)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityIdentifier("capture-suggestion-\(index)")
                    }
                }
                .padding(.horizontal, 12).accessibilityIdentifier("capture-suggestions")
            }

            TextField(copy.text("notePlaceholder"), text: $model.noteDraft, axis: .vertical)
                .rnFont(15).lineLimit(1...4).padding(.horizontal, 12).padding(.vertical, 10).frame(minHeight: 44)
                .background(palette.input, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1))
                .modifier(ModelDisabled { model.busy || model.retryNeeded }).accessibilityLabel(copy.text("noteLabel"))
                .accessibilityIdentifier("capture-note")
                .padding(.top, 8)

            voiceControls

            if !model.capture.objects("preview").isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    let preview = model.capture.objects("preview")
                    HStack(spacing: 6) {
                        ForEach(preview.indices, id: \.self) { index in
                            let entry = preview[index], keep = entry.object("keepAsText")
                            HStack(spacing: 0) {
                                Text((entry.text("label").isEmpty ? "" : entry.text("label") + ": ") + entry.text("value"))
                                    .rnFont(12, .medium).foregroundStyle(entry.text("tone") == "warning" ? palette.warning : palette.secondary)
                                    .padding(.leading, 8).padding(.trailing, keep.isEmpty ? 8 : 0).padding(.vertical, 5)
                                if !keep.isEmpty {
                                    Button { Task { await model.keepCaptureDateAsText(keep.text("text")) } } label: {
                                        Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(palette.secondary)
                                            .frame(width: 44, height: 44).contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain).padding(.vertical, -9)
                                    .modifier(ModelDisabled { model.busy || model.retryNeeded })
                                    .accessibilityLabel(keep.text("label")).accessibilityIdentifier("capture-keep-date-text")
                                }
                            }
                            .background(palette.filter, in: Capsule())
                        }
                    }
                    .frame(minHeight: preview.contains { !$0.object("keepAsText").isEmpty } ? 44 : nil)
                }
                .padding(.top, 8).accessibilityIdentifier("capture-preview")
            }

            let sharedTitles = model.captureSharedAttachmentTitles
            if !sharedTitles.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(model.label("attachments.title")).rnFont(12, .semibold).foregroundStyle(palette.secondary)
                    ForEach(Array(sharedTitles.enumerated()), id: \.offset) { _, title in
                        HStack(spacing: 6) {
                            Image(systemName: "paperclip").font(.system(size: 13)).foregroundStyle(palette.secondary).accessibilityHidden(true)
                            Text(title).rnFont(14).foregroundStyle(palette.text).lineLimit(1)
                        }
                    }
                }
                .padding(.top, 10).accessibilityElement(children: .combine).accessibilityIdentifier("capture-shared-attachments")
            }

            captureCopilot

            Button { model.openCaptureDestinationPicker() } label: {
                HStack(spacing: 6) {
                    if destinationIsOpen {
                        Image(systemName: "plus").font(.system(size: 13, weight: .semibold)).foregroundStyle(palette.secondary).accessibilityHidden(true)
                    } else {
                        AppIcon(name: "folder", size: 16).foregroundStyle(palette.text)
                    }
                    Text(model.label("task.destination") + (destinationIsOpen ? "" : ": " + model.capture.object("destination").text("label")))
                        .rnFont(12, .semibold).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                        .foregroundStyle(destinationIsOpen ? palette.secondary
                            : model.capture.object("destination").flag("available") ? palette.text : palette.danger)
                }
                .padding(.horizontal, 10).padding(.vertical, 8).frame(minHeight: 44).contentShape(Capsule())
                .background(destinationIsOpen ? .clear : palette.filter, in: Capsule()).overlay(Capsule().stroke(palette.border, lineWidth: 1))
            }
            .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded || model.captureVoiceWorking })
            .accessibilityLabel(model.label("task.destination") + ": " + model.capture.object("destination").text("accessibilityLabel"))
            .accessibilityIdentifier("capture-destination").frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8)

            AppChipFlow { captureControls }
                .padding(.top, 10)

            if expanded {
                VStack(alignment: .leading, spacing: 8) {
                    AppChipColumns(minimum: 120) { optionChips }
                    Button { showSyntax.toggle() } label: {
                        HStack(spacing: 4) {
                            AppIcon(name: "chevron", size: 14).rotationEffect(.degrees(showSyntax ? 180 : 0))
                            Text(copy.text("syntaxHelp")).rnFont(11, .semibold)
                        }
                        .foregroundStyle(palette.secondary).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    if showSyntax { Text(copy.text("syntaxHelpText")).rnFont(11, .medium).foregroundStyle(palette.secondary) }
                    Button { importingText = true } label: {
                        HStack(spacing: 6) {
                            AppIcon(name: "file-text", size: 16)
                            Text(model.label("quickAdd.bulkImportTextFile")).rnFont(12, .bold)
                        }
                        .foregroundStyle(palette.text).padding(.horizontal, 10).frame(minHeight: 44)
                        .background(palette.filter, in: Capsule()).overlay(Capsule().stroke(palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
                    .accessibilityLabel(model.label("quickAdd.bulkImportTextFileLabel"))
                    .accessibilityIdentifier("capture-import-text")
                    AppChipColumns(minimum: 92, gap: 6) {
                        dateChips
                        customDateButton
                    }
                }
                .padding(.top, 10)
            }

            if let notice = model.notice {
                Text(notice).rnFont(13).foregroundStyle(palette.danger).padding(.top, 8)
                    .accessibilityIdentifier("capture-notice")
            }
            if model.error != nil { FailureBanner(model: model, palette: palette) }


#if DEBUG && os(iOS) && targetEnvironment(simulator)
            if CaptureSaveProbe.enabled { CaptureSaveProbeLabel() }
            if !model.captureCopilotFixtureState.isEmpty {
                Text(model.captureCopilotFixtureState).rnFont(10)
                    .accessibilityIdentifier("capture-ai-fixture-state")
            }
            if model.captureSaveEditFixtureEnabled {
                Text(model.captureSaveEditTestState).rnFont(10).lineLimit(1)
                    .accessibilityIdentifier("capture-save-edit-fixture-state")
                if model.captureLinesFixtureEnabled {
                    Button("Paste fixture") { model.pasteCaptureLinesFixture() }
                        .accessibilityIdentifier("capture-lines-fixture-paste")
                        .rnFont(10).buttonStyle(.bordered).frame(minHeight: 44)
                }
                HStack {
                    Button("Release") { model.releaseCaptureSaveEditFixtureAcknowledgement() }
                        .accessibilityIdentifier("capture-save-edit-fixture-release")
                    Button("New sheet") { model.replaceCaptureSaveEditFixtureSheet() }
                        .accessibilityIdentifier("capture-save-edit-fixture-new-sheet")
                    Button("New host") { model.replaceCaptureSaveEditFixtureHost() }
                        .accessibilityIdentifier("capture-save-edit-fixture-host")
                }
                .rnFont(10).buttonStyle(.bordered).frame(minHeight: 44)
            }
#endif
        }
        .padding(.horizontal, 16).padding(.top, 12)
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Toggle(isOn: Binding(get: { model.capture.object("addAnother").flag("value") }, set: { _ in
                    Task { await model.editCapture(model.capture.object("addAnother").object("edit")) }
                })) { Text(copy.text("addAnother")) }
                    .labelsHidden().toggleStyle(.switch).fixedSize()
                    .modifier(ModelDisabled { model.busy || model.retryNeeded }).accessibilityIdentifier("capture-add-another")
                Text(copy.text("addAnother")).rnFont(12, .semibold)
                Spacer(minLength: 0)
            }
            .padding(.top, 8)

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    Spacer(minLength: 0)
                    saveButtons
                }
                VStack(alignment: .trailing, spacing: 8) { saveButtons }
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            .padding(.top, 8)
        }
        .padding(.horizontal, 16).padding(.bottom, 20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background((windowLayout.compact ? palette.card : Color.clear).ignoresSafeArea(edges: .bottom))
    }

    private var destinationIsOpen: Bool {
        let destination = model.capture.object("destination")
        return destination.object("value").text("kind") == "none" && destination.flag("available")
            && destination.text("pendingProjectTitle").isEmpty
    }

    @ViewBuilder private var captureCopilot: some View {
        let labels = model.captureCopilotOptions.object("labels")
        if !model.captureCopilotView.objects("chips").isEmpty
            || !model.captureCopilotView.text("appliedLabel").isEmpty || model.captureCopilotError != nil {
            VStack(alignment: .leading, spacing: 6) {
                if !model.captureCopilotView.objects("chips").isEmpty {
                    Text(labels.text("hint")).rnFont(11).foregroundStyle(palette.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            let chips = model.captureCopilotView.objects("chips")
                            ForEach(chips.indices, id: \.self) { index in
                                let chip = chips[index]
                                Button { Task { await model.applyCaptureCopilot(chip.object("edit")) } } label: {
                                    Text(chip.text("label")).rnFont(12, .semibold)
                                        .padding(.horizontal, 12).frame(minHeight: 44)
                                        .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                                }
                                .buttonStyle(.plain).modifier(ModelDisabled { !model.captureCopilotCanApply })
                                .accessibilityIdentifier("capture-copilot-chip-\(index)")
                            }
                            if !model.captureCopilotView.object("applyAll").isEmpty {
                                Button {
                                    Task { await model.applyCaptureCopilot(model.captureCopilotView.object("applyAll").object("edit")) }
                                } label: {
                                    Text(model.captureCopilotView.object("applyAll").text("label")).rnFont(12, .bold)
                                        .foregroundStyle(palette.tint).padding(.horizontal, 12).frame(minHeight: 44)
                                }
                                .buttonStyle(.plain).modifier(ModelDisabled { !model.captureCopilotCanApply })
                                .accessibilityIdentifier("capture-copilot-apply-all")
                            }
                        }
                    }.accessibilityIdentifier("capture-copilot-chips")
                }
                if !model.captureCopilotView.text("appliedLabel").isEmpty {
                    Text(model.captureCopilotView.text("appliedLabel")).rnFont(12, .medium).foregroundStyle(palette.secondary)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("capture-copilot-applied")
                }
                if let message = model.captureCopilotError {
                    Text(message).rnFont(12).foregroundStyle(palette.danger)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("capture-copilot-error")
                }
            }
            .padding(.top, 8)
        }
    }

    private func submit(openAfterSave: Bool) {
        if model.draft.contains("\n") {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        Task { await model.saveCapture(openAfterSave: openAfterSave) }
    }

    @ViewBuilder private var saveButtons: some View {
        Button { submit(openAfterSave: true) } label: {
            Text(copy.text("saveAndEdit")).rnFont(13, .bold)
                .frame(minWidth: 80, minHeight: 44).padding(.horizontal, 16)
                .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                .background(CaptureSaveProbeMark())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { model.captureVoiceIsRecording ? !model.captureVoiceCanStop : (!model.captureSaveEnabled || model.captureVoiceWorking) })
        .accessibilityIdentifier("capture-save-edit")
        if !model.captureVoiceIsRecording {
        Button { submit(openAfterSave: false) } label: {
            Text(copy.text("save")).rnFont(13, .bold)
                .foregroundStyle(palette.captureForeground)
                .frame(minWidth: 72, minHeight: 44).padding(.horizontal, 16)
                .background(palette.captureBackground, in: Capsule())
                .background(CaptureSaveProbeMark())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { !model.captureSaveEnabled || model.captureVoiceWorking })
        .accessibilityIdentifier("capture-save")
        }
    }

    @ViewBuilder private var voiceControls: some View {
        if model.captureVoiceIsRecording || model.captureVoiceWorking {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 12) {
                    if let started = model.captureVoiceStartedAt {
                        TimelineView(.periodic(from: started, by: 1)) { context in
                            let elapsed = max(0, Int(context.date.timeIntervalSince(started)))
                            Text(model.label("quickAdd.audioRecording") + " " + String(format: "%02d:%02d", elapsed / 60, elapsed % 60))
                                .rnFont(14, .medium).monospacedDigit().foregroundStyle(palette.danger)
                                .accessibilityIdentifier("capture-voice-recording")
                        }
                    } else {
                        ProgressView(model.label(model.captureVoiceState == .saving ? "persistence.retrying" : "common.loading"))
                            .accessibilityIdentifier("capture-voice-working")
                    }
                    Spacer(minLength: 0)
                    if model.captureVoiceCanCancel {
                        Button(model.label("common.cancel")) { model.cancelCaptureVoice() }
                            .buttonStyle(.plain).rnFont(14, .semibold).frame(minHeight: 44)
                            .foregroundStyle(palette.secondary).accessibilityIdentifier("capture-voice-cancel")
                    }
                }
                if model.captureVoiceIsRecording, model.captureVoiceRuntime?.saveAudioAttachments == false {
                    Text(model.label("quickAdd.audioNotRetained")).rnFont(12).foregroundStyle(palette.secondary)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("capture-voice-retention-off")
                }
            }.padding(.top, 8)
        }
    }

    @ViewBuilder private var captureControls: some View {
        if !expanded {
            LongPressButton(identity: "capture-contexts", action: { model.openContextPicker() }, longPress: {
                Task { await model.editCapture(model.capture.object("contexts").object("reset")) }
            }) {
                HStack(spacing: 6) {
                    AppIcon(name: "at-sign", size: 16)
                    Text(model.capture.object("contexts").text("label")).rnFont(12, .bold).lineLimit(2)
                }
                .padding(.horizontal, 12).frame(minHeight: 40)
                .background(palette.filter, in: Capsule()).overlay(Capsule().stroke(palette.border, lineWidth: 1))
            }
            .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
            .accessibilityLabel(model.capture.object("contexts").text("accessibilityLabel"))
            .accessibilityIdentifier("capture-contexts")
            focusChip
        }
        Button {
            if !expanded { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
            expanded.toggle()
        } label: {
            HStack(spacing: 8) {
                AppIcon(name: "sliders", size: 16)
                Text(copy.text(expanded ? "hideOptions" : "more")).rnFont(12, .bold)
                AppIcon(name: "chevron", size: 16).rotationEffect(.degrees(expanded ? 180 : 0))
            }
            .padding(.horizontal, 12).frame(minHeight: 40)
            .background(palette.filter, in: Capsule()).overlay(Capsule().stroke(palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain).accessibilityIdentifier("capture-options")
    }

    private var focusChip: some View {
        let focus = model.capture.object("focus")
        return Button { Task { await model.editCapture(focus.object("edit")) } } label: {
            HStack(spacing: 6) {
                AppFocusStar(focused: focus.flag("selected"), disabled: !focus.flag("enabled"), palette: palette, size: 16)
                Text(focus.text("label")).rnFont(12, .bold).lineLimit(1)
                    .foregroundStyle(focus.flag("selected") ? palette.focusStar : palette.text)
            }
            .padding(.horizontal, expanded ? 10 : 12)
            .frame(maxWidth: expanded ? .infinity : nil, minHeight: expanded ? 44 : 40, alignment: .leading)
            .background(focus.flag("selected") ? palette.focusStar.opacity(0.13) : palette.filter, in: Capsule())
            .overlay(Capsule().stroke(focus.flag("selected") ? palette.focusStar : palette.border, lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded || !focus.flag("enabled") })
        .accessibilityLabel(focus.text("accessibilityLabel"))
        .accessibilityAddTraits(focus.flag("selected") ? .isSelected : [])
        .accessibilityIdentifier("capture-focus")
    }

    @ViewBuilder private var optionChips: some View {
        let due = model.capture.object("due")
        let contexts = model.capture.object("contexts")
        let area = model.capture.object("area")
        let project = model.capture.object("project")
        let priority = model.capture.object("priority")
        focusChip
        if !due.object("time").isEmpty {
            optionChip("capture-due-time", label: due.object("time").text("accessibilityLabel"), text: due.object("time").text("label"),
                       action: { openDuePicker("time") }, reset: due.object("time").object("clear")) { AppIcon(name: "clock", size: 16) }
        }
        optionChip("capture-contexts", label: contexts.text("accessibilityLabel"), text: contexts.text("label"),
                   action: { model.openContextPicker() }, reset: contexts.object("reset")) { AppIcon(name: "at-sign", size: 16) }
        optionChip("capture-area", label: area.text("accessibilityLabel"), text: area.text("label"),
                   action: { model.openCapturePicker("area") }, reset: area.object("reset")) { AppIcon(name: "layers", size: 16) }
        optionChip("capture-project", label: project.text("accessibilityLabel"), text: project.text("label"),
                   action: { model.openCapturePicker("project") }, reset: project.object("reset")) { AppIcon(name: "folder", size: 16) }
        if !priority.isEmpty {
            optionChip("capture-priority", label: priority.text("accessibilityLabel"), text: priority.text("label"),
                       action: { model.openCapturePicker("priority") }, reset: priority.object("reset")) {
                AppIcon(name: "flag", size: 16)
                    .foregroundStyle(priority.text("value").isEmpty ? palette.text : palette.priorityColor(model.theme, priority.text("value")))
            }
        }
    }

    private func optionChip<Icon: View>(_ identifier: String, label: String, text: String, action: @escaping () -> Void,
                                        reset: CoreObject, @ViewBuilder icon: () -> Icon) -> some View {
        let glyph = icon()
        return LongPressButton(identity: identifier, action: action, longPress: { Task { await model.editCapture(reset) } }) {
            HStack(spacing: 6) {
                glyph
                Text(text).rnFont(12, .semibold).lineLimit(2).multilineTextAlignment(.center)
            }
            .foregroundStyle(palette.text)
            .padding(.horizontal, 10).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(palette.filter, in: Capsule()).overlay(Capsule().stroke(palette.border, lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { action() }
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
        .modifier(ModelDisabled { model.busy || model.retryNeeded })
    }

    @ViewBuilder private var dateChips: some View {
        let quickDates = model.capture.object("due").objects("quickDates")
        ForEach(quickDates.map { CaptureChoice(id: $0.text("preset"), item: $0) }) { choice in
            let date = choice.item
            Button { Task { await model.editCapture(date.object("edit")) } } label: {
                Text(date.text("label")).rnFont(12, .semibold).multilineTextAlignment(.center)
                    .foregroundStyle(date.flag("selected") ? palette.tint : palette.secondary)
                    .padding(.horizontal, 10).frame(maxWidth: .infinity, minHeight: 44)
                    .overlay(Capsule().stroke(date.flag("selected") ? palette.tint : palette.border, lineWidth: 1))
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
            .accessibilityAddTraits(date.flag("selected") ? .isSelected : [])
            .accessibilityIdentifier("capture-due-" + choice.id)
        }
    }

    private var customDateButton: some View {
        let due = model.capture.object("due")
        return LongPressButton(identity: "capture-due-custom", action: { openDuePicker("date") },
                               longPress: { Task { await model.editCapture(due.object("clear")) } }) {
            HStack(spacing: 6) {
                AppIcon(name: "calendar-days", size: 14)
                Text(due.object("custom").text("label")).rnFont(12, .semibold).lineLimit(2).multilineTextAlignment(.center)
            }
            .foregroundStyle(palette.secondary)
            .padding(.horizontal, 10).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .overlay(Capsule().stroke(palette.border, lineWidth: 1)).contentShape(Capsule())
        }
        .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
        .accessibilityLabel(due.object("custom").text("accessibilityLabel"))
        .accessibilityIdentifier("capture-due-custom")
    }

    private func openDuePicker(_ kind: String) {
        let due = model.capture.object("due")
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        var parts = calendar.dateComponents([.year, .month, .day], from: Date())
        let day = due.object("custom").text("startDay").split(separator: "-").compactMap { Int($0) }
        if day.count == 3 { parts.year = day[0]; parts.month = day[1]; parts.day = day[2] }
        let clock = due.object("time").text("start").split(separator: ":").compactMap { Int($0) }
        if clock.count == 2 { parts.hour = clock[0]; parts.minute = clock[1] }
        pickedDue = calendar.date(from: parts) ?? Date()
        duePicker = kind
    }

    private var dueSheet: some View {
        VStack(spacing: 16) {
            if duePicker == "time" {
                DatePicker("", selection: $pickedDue, displayedComponents: .hourAndMinute)
                    .datePickerStyle(.wheel).labelsHidden()
                    .accessibilityLabel(model.label("task.aria.dueTime"))
                    .accessibilityIdentifier("capture-due-time-picker")
            } else {
                DatePicker("", selection: $pickedDue, displayedComponents: .date)
                    .datePickerStyle(.graphical).labelsHidden()
                    .accessibilityLabel(model.label("taskEdit.dueDateLabel"))
                    .accessibilityIdentifier("capture-due-date-picker")
                    .persianCalendar(firstWeekday: model.persianCalendarFirstWeekday)
            }
            Button(model.label("common.done")) {
                var calendar = Calendar(identifier: .gregorian)
                calendar.timeZone = .current
                let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: pickedDue)
                let edit: CoreObject = duePicker == "time"
                    ? ["type": "setDueTime", "time": String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)]
                    : ["type": "setDueDay", "day": String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)]
                duePicker = nil
                Task { await model.editCapture(edit) }
            }
            .rnFont(15, .semibold).frame(minHeight: 44).modifier(ModelDisabled { model.busy || model.retryNeeded })
            .accessibilityIdentifier("capture-due-confirm")
            Button(model.label("common.cancel"), role: .cancel) { duePicker = nil }
                .rnFont(15).frame(minHeight: 44)
                .accessibilityIdentifier("capture-due-cancel")
        }
        .padding(20)
        .presentationDetents(duePicker == "time" ? [.medium, .large] : [.large])
    }
}

private struct CaptureChoice: Identifiable {
    let id: String
    let item: CoreObject
}

private struct CaptureChoicePicker: View {
    @Bindable var model: CoreModel
    let palette: AppPalette
    private var picker: CoreObject { model.capture.object("picker") }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(picker.text("title")).rnFont(14, .bold).accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("capture-picker-title")
                Spacer()
                Button { model.closeContextPicker() } label: {
                    AppIcon(name: "x", size: 18).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
                .accessibilityLabel(model.label("common.close"))
                .accessibilityIdentifier("capture-picker-close")
            }
            if model.capturePickerKind != "priority" {
                TextField(picker.text("placeholder"), text: $model.contextQuery)
                    .rnFont(14).padding(.horizontal, 10).padding(.vertical, 8)
                    .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(.done).modifier(ModelDisabled { model.busy || model.retryNeeded })
                    .accessibilityLabel(picker.text("title"))
                    .accessibilityIdentifier("capture-picker-query")
                    .onSubmit { Task { await model.submitCapturePickerQuery() } }
                if !picker.object("create").isEmpty {
                    Button { Task { await model.submitCapturePickerQuery() } } label: {
                        HStack(spacing: 8) {
                            AppIcon(name: "plus", size: 16)
                            Text(picker.object("create").text("label")).rnFont(14, .semibold)
                        }
                        .foregroundStyle(palette.tint).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .padding(.horizontal, 12).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).modifier(ModelDisabled { !model.contextPickerReady })
                    .accessibilityLabel(picker.object("create").text("accessibilityLabel"))
                    .accessibilityIdentifier("capture-picker-create")
                }
            }
            PickerListScroll {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if picker.text("kind") == model.capturePickerKind {
                        row(picker.object("none"), identifier: "none")
                        ForEach(picker.objects("items").map { CaptureChoice(id: $0.text("id").isEmpty ? $0.text("value") : $0.text("id"), item: $0) }) { choice in
                            row(choice.item, identifier: choice.id)
                        }
                    }
                    ModelShown { !model.contextPickerReady } content: { ProgressView().frame(maxWidth: .infinity).padding(12) }
                }
                .padding(.vertical, 6)
            }
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
            if let notice = model.notice {
                Text(notice).rnFont(13).foregroundStyle(palette.danger).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("capture-picker-notice")
            }
        }
        .padding(16)
        .background(palette.card, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(palette.border, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("capture-choice-picker")
    }

    private func row(_ item: CoreObject, identifier: String) -> some View {
        PickerRowButton {
            Task { await model.editCapture(item.object("edit"), clearContextQuery: true, closeContextPicker: true) }
        } label: {
            HStack(spacing: 8) {
                if model.capturePickerKind == "priority" {
                    AppIcon(name: "flag", size: 16)
                        .foregroundStyle(item.text("value").isEmpty ? palette.text : palette.priorityColor(model.theme, item.text("value")))
                }
                Text(item.text("label")).rnFont(14, .semibold).foregroundStyle(palette.text)
                Spacer(minLength: 0)
                if item.flag("selected") { AppIcon(name: "check", size: 16).foregroundStyle(palette.tint) }
            }
            .frame(minHeight: 44).padding(.horizontal, 12).contentShape(Rectangle())
            .background(item.flag("selected") ? palette.filter : .clear, in: RoundedRectangle(cornerRadius: 8))
        }
        .modifier(ModelDisabled { !model.contextPickerReady })
        .accessibilityLabel(item.text("label"))
        .accessibilityAddTraits(item.flag("selected") ? .isSelected : [])
        .accessibilityIdentifier("capture-picker-option-" + identifier)
    }
}

private struct CaptureDestinationPicker: View {
    @Bindable var model: CoreModel
    let palette: AppPalette
    private var picker: CoreObject { model.capture.object("picker") }
    private var firstMatch: String {
        model.contextQuery.isEmpty ? "none" : destinationGroups(picker.objects("items")).lazy.compactMap { $0.rows.first?.text("id") }.first ?? "none"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(model.label("task.destination")).rnFont(16, .bold).accessibilityAddTraits(.isHeader)
            TextField(picker.text("placeholder").isEmpty ? model.label("common.search") : picker.text("placeholder"), text: $model.contextQuery)
                .rnFont(16).padding(.horizontal, 12).padding(.vertical, 10)
                .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(.done).modifier(ModelDisabled { model.busy || model.retryNeeded })
                .accessibilityLabel(model.label("task.destination")).accessibilityHint(model.label("common.search"))
                .accessibilityIdentifier("capture-destination-query")
            PickerListScroll(firstMatch: firstMatch) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if picker.text("kind") == "destination" {
                        destination(picker.object("none"), identifier: "none", label: picker.object("none").text("label"))
                        let items = picker.objects("items")
                        ForEach(destinationGroups(items), id: \.group) { section in
                            Text(section.heading).rnFont(16, .bold).foregroundStyle(palette.secondary)
                                .padding(.horizontal, 14).padding(.vertical, 10)
                                .accessibilityAddTraits(.isHeader).accessibilityIdentifier("capture-destination-heading-" + section.group)
                            ForEach(section.rows.indices, id: \.self) { index in
                                let item = section.rows[index]
                                destination(item, identifier: item.text("id"),
                                            label: (section.group == "area" ? model.label("taskEdit.areaLabel") : model.label("nav.projects")) + ": " + item.text("label"))
                            }
                        }
                        if items.isEmpty {
                            Text(model.label("common.noMatches")).rnFont(16).foregroundStyle(palette.secondary)
                                .padding(.horizontal, 14).padding(.vertical, 10)
                                .accessibilityIdentifier("capture-destination-empty")
                        }
                    }
                    ModelShown { !model.contextPickerReady } content: { ProgressView().frame(maxWidth: .infinity).padding(12) }
                }
                .padding(.vertical, 4)
            }
            .background(palette.input, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1))
            if let notice = model.notice {
                Text(notice).rnFont(13).foregroundStyle(palette.danger).fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer(minLength: 0)
                Button { model.closeContextPicker() } label: {
                    Text(model.label("common.cancel")).rnFont(14, .bold).foregroundStyle(palette.secondary)
                        .padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
                .accessibilityIdentifier("capture-destination-close")
            }
        }
        .padding(16).frame(maxWidth: 420)
        .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("capture-destination-picker")
    }

    private struct DestinationGroup { let group: String; let heading: String; let rows: [CoreObject] }

    private func destinationGroups(_ items: [CoreObject]) -> [DestinationGroup] {
        [("area", model.label("taskEdit.areaLabel")), ("project", model.label("nav.projects")), ("deferred", model.label("projects.deferredSection"))]
            .map { group, heading in DestinationGroup(group: group, heading: heading, rows: items.filter { $0.text("group") == group }) }
            .filter { $0.group != "deferred" || !$0.rows.isEmpty }
    }

    private func destination(_ item: CoreObject, identifier: String, label: String) -> some View {
        PickerRowButton {
            Task { await model.editCapture(item.object("edit"), clearContextQuery: true, closeContextPicker: true) }
        } label: {
            Text(item.text("label")).rnFont(16).foregroundStyle(palette.text).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .padding(.horizontal, 14).padding(.vertical, 10).contentShape(Rectangle())
        }
        .modifier(ModelDisabled { !model.contextPickerReady })
        .accessibilityLabel(label).accessibilityAddTraits(item.flag("selected") ? .isSelected : [])
        .accessibilityIdentifier("capture-destination-option-" + identifier).id(identifier)
    }
}

private struct ContextPicker: View {
    @Bindable var model: CoreModel
    let palette: AppPalette
    @FocusState private var focused: Bool
    private var picker: CoreObject { model.capture.object("picker") }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(picker.text("title")).rnFont(14, .bold).accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("capture-context-title")
                Spacer()
                Button { model.closeContextPicker() } label: {
                    AppIcon(name: "x", size: 18).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { model.busy || model.retryNeeded })
                .accessibilityLabel(model.label("common.close"))
                .accessibilityIdentifier("capture-context-close")
            }
            TextField(picker.text("placeholder"), text: $model.contextQuery)
                .rnFont(14).padding(.horizontal, 10).padding(.vertical, 8)
                .background(palette.input, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                .focused($focused).textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(.done).modifier(ModelDisabled { model.busy || model.retryNeeded })
                .accessibilityLabel(picker.text("placeholder"))
                .accessibilityIdentifier("capture-context-query")
                .onSubmit { addContext() }

            if !picker.object("add").isEmpty {
                Button { addContext() } label: {
                    HStack(spacing: 8) {
                        AppIcon(name: "plus", size: 16)
                        Text(picker.object("add").text("label")).rnFont(14, .semibold)
                    }
                    .foregroundStyle(palette.tint).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .padding(.horizontal, 12).contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { !model.contextPickerReady })
                .accessibilityLabel(picker.object("add").text("accessibilityLabel"))
                .accessibilityIdentifier("capture-context-add")
            }

            if !picker.objects("selected").isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        let selected = picker.objects("selected")
                        ForEach(selected.indices, id: \.self) { index in
                            let item = selected[index]
                            Button { Task { await model.editCapture(item.object("edit")) } } label: {
                                Text(item.text("label")).rnFont(12, .semibold)
                                    .padding(.horizontal, 10).padding(.vertical, 6)
                                    .background(palette.filter, in: Capsule())
                                    .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                                    .frame(minHeight: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).modifier(ModelDisabled { !model.contextPickerReady })
                            .accessibilityLabel(item.text("accessibilityLabel"))
                            .accessibilityIdentifier("capture-context-remove-" + item.text("label"))
                        }
                    }
                }
            }

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Button {
                        Task { await model.editCapture(picker.object("clear").object("edit"), clearContextQuery: true, closeContextPicker: true) }
                    } label: {
                        Text(picker.object("clear").text("label")).rnFont(14, .semibold)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.horizontal, 12)
                    }
                    .buttonStyle(.plain).modifier(ModelDisabled { !model.contextPickerReady })
                    .accessibilityIdentifier("capture-context-clear")
                    let items = picker.objects("items")
                    ForEach(items.indices, id: \.self) { index in
                        let item = items[index]
                        PickerRowButton {
                            Task { await model.editCapture(item.object("edit"), clearContextQuery: true) }
                        } label: {
                            HStack {
                                Text(item.text("label")).rnFont(14, .semibold)
                                Spacer()
                                if item.flag("selected") {
                                    Image(systemName: "checkmark").foregroundStyle(palette.tint).accessibilityHidden(true)
                                }
                            }
                            .frame(minHeight: 44).padding(.horizontal, 12)
                            .background(item.flag("selected") ? palette.filter : .clear, in: RoundedRectangle(cornerRadius: 8))
                        }
                        .modifier(ModelDisabled { !model.contextPickerReady })
                        .accessibilityLabel(item.text("accessibilityLabel"))
                        .accessibilityAddTraits(item.flag("selected") ? .isSelected : [])
                        .accessibilityIdentifier("capture-context-option-" + item.text("label"))
                    }
                    ModelShown { !model.contextPickerReady } content: { ProgressView().frame(maxWidth: .infinity).padding(12) }
                }
                .padding(.vertical, 6)
            }
            .frame(maxHeight: 220)
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
            if let notice = model.notice {
                Text(notice).rnFont(13).foregroundStyle(palette.danger)
                    .accessibilityIdentifier("capture-context-notice")
            }
        }
        .padding(16)
        .background(palette.card, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(palette.border, lineWidth: 1))
        .onAppear { focused = true }
    }

    private func addContext() {
        Task {
            await model.submitContextQuery()
            focused = true
        }
    }
}

private struct CaptureCorners: Shape {
    func path(in rect: CGRect) -> Path {
        Path(UIBezierPath(roundedRect: rect, byRoundingCorners: [.topLeft, .topRight],
                          cornerRadii: CGSize(width: 20, height: 20)).cgPath)
    }
}


private struct CaptureDraftInput: View {
    @Bindable var model: CoreModel
    let palette: AppPalette
    let copy: CoreObject

    var body: some View {
        CaptureTextInput(text: $model.draft, enabled: !model.busyShown && !model.retryNeeded && !model.captureLinesConfirmationPresented,
            accepts: { [model] in !model.busy && !model.retryNeeded && !model.captureLinesConfirmationPresented },
            selection: model.captureTitleSelection, selectionRevision: model.captureTitleSelectionRevision,
            selectionChanged: { model.captureSelectionChanged($0, composing: $1) },
            focusChanged: { model.captureTitleFocusChanged($0) },
            color: UIColor(palette.text), label: copy.text("inputLabel"), hint: copy.text("inputHint")) {
            if model.draft.contains("\n") {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            Task { await model.saveCapture() }
        }
    }
}

private struct CaptureTextInput: UIViewRepresentable {
    @Binding var text: String
    let enabled: Bool
    let accepts: () -> Bool
    let selection: NSRange
    let selectionRevision: Int
    let selectionChanged: (NSRange, Bool) -> Void
    let focusChanged: (Bool) -> Void
    let color: UIColor
    let label: String
    let hint: String
    let submit: () -> Void

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.backgroundColor = .clear
        view.smartQuotesType = .no
        view.returnKeyType = .done
        view.textContainerInset = UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 8)
        view.adjustsFontForContentSizeCategory = true
        view.delegate = context.coordinator
        view.accessibilityIdentifier = "capture-input"
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        DispatchQueue.main.async { [weak view, weak coordinator = context.coordinator] in
            guard let view, let coordinator, coordinator.parent.enabled, !coordinator.requestedInitialFocus,
                  view.window != nil else { return }
            coordinator.requestedInitialFocus = true
            view.becomeFirstResponder()
        }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        if view.text != text { view.text = text }
        if context.coordinator.selectionRevision != selectionRevision {
            context.coordinator.selectionRevision = selectionRevision
            view.selectedRange = selection
            context.coordinator.requestedInitialFocus = view.isFirstResponder
        }
        if view.isEditable != enabled || !context.coordinator.requestedInitialFocus {
            DispatchQueue.main.async { [weak view, weak coordinator = context.coordinator] in
                guard let view, let coordinator else { return }
                if view.isEditable != coordinator.parent.enabled { view.isEditable = coordinator.parent.enabled }
                if coordinator.parent.enabled && !coordinator.requestedInitialFocus && view.window != nil {
                    coordinator.requestedInitialFocus = true
                    view.becomeFirstResponder()
                }
            }
        }
        view.textColor = color
        view.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: NativeTextSize.drawn(16)))
        view.accessibilityLabel = label
        view.accessibilityHint = hint
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width else { return nil }
        let measured = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: min(120, max(44, measured.height)))
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: CaptureTextInput
        var requestedInitialFocus = false
        var selectionRevision = 0
        init(_ parent: CaptureTextInput) { self.parent = parent; selectionRevision = parent.selectionRevision }
        func textViewDidChange(_ view: UITextView) {
            parent.text = view.text
            parent.selectionChanged(view.selectedRange, view.markedTextRange != nil)
        }
        func textViewDidChangeSelection(_ view: UITextView) {
            parent.selectionChanged(view.selectedRange, view.markedTextRange != nil)
        }
        func textViewDidBeginEditing(_ view: UITextView) { parent.focusChanged(true) }
        func textViewDidEndEditing(_ view: UITextView) { parent.focusChanged(false) }
        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard parent.enabled, parent.accepts() else { return false }
            if text == "\n", view.markedTextRange == nil { parent.submit(); return false }
            return true
        }
    }
}

private struct CaptureSheetStack: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let heights = split(width: proposal.width, limit: proposal.height, subviews)
        let width = proposal.width ?? subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
        return CGSize(width: width, height: heights.content + heights.footer)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let heights = split(width: bounds.width, limit: bounds.height, subviews)
        subviews[0].place(at: bounds.origin, anchor: .topLeading,
                          proposal: ProposedViewSize(width: bounds.width, height: heights.content))
        subviews[1].place(at: CGPoint(x: bounds.minX, y: bounds.minY + heights.content), anchor: .topLeading,
                          proposal: ProposedViewSize(width: bounds.width, height: heights.footer))
    }

    private func split(width: CGFloat?, limit: CGFloat?, _ subviews: Subviews) -> (content: CGFloat, footer: CGFloat) {
        let footer = subviews[1].sizeThatFits(ProposedViewSize(width: width, height: nil)).height
        let content = subviews[0].sizeThatFits(ProposedViewSize(width: width, height: nil)).height
        return (max(0, min(content, (limit ?? .infinity) - footer)), footer)
    }
}

private struct CaptureSaveProbeMark: View {
    #if DEBUG
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        if CaptureSaveProbe.enabled { Color.clear.onChange(of: enabled) { _, _ in CaptureSaveProbe.shared.record() } }
    }
    #else
    var body: some View { EmptyView() }
    #endif
}

#if DEBUG
final class CaptureSaveProbe: ObservableObject {
    static let enabled = ProcessInfo.processInfo.arguments.contains("--native-ui-test-capture-save-probe")
    static let shared = CaptureSaveProbe()
    @Published private(set) var changes = 0

    func record() { changes += 1 }
}

private struct CaptureSaveProbeLabel: View {
    @ObservedObject private var probe = CaptureSaveProbe.shared

    var body: some View {
        Text("changes=\(probe.changes)").font(.system(size: 1))
            .frame(width: 1, height: 1).clipped().allowsHitTesting(false)
            .accessibilityIdentifier("capture-save-probe")
    }
}
#endif
