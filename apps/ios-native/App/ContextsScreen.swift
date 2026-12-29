import SwiftUI
import UIKit

private struct ContextsTaskRow: Identifiable {
    let row: CoreObject
    var id: Data { Data(row.text("id").utf8) }
}

struct ContextsScreen: View {
    let model: CoreModel
    let palette: AppPalette
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @FocusState private var searchFocused: Bool
    @FocusState private var filterFocused: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                TextField(model.contexts.text("searchPlaceholder"), text: Binding(
                    get: { model.contextsSearchText }, set: { model.setContextsSearch($0) }))
                    .rnFont(16).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .focused($searchFocused).submitLabel(.done).onSubmit { endInput() }
                    .padding(.horizontal, 12).frame(minHeight: 40)
                    .background(palette.input, in: RoundedRectangle(cornerRadius: 8))
                    .disabled(model.retryNeeded || model.contextsSortPresented || model.contextsFiltersPresented || model.focusSavedFilterPresented).accessibilityIdentifier("contexts-search")
                if !model.contexts.isEmpty {
                    Button { endInput(); model.openContextsFilters() } label: {
                        AppIcon(name: "sliders", size: 20).foregroundStyle(palette.tint)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).modifier(ModelDisabled { !model.contextsActionsShown })
                    .accessibilityLabel(model.label("filters.label"))
                    .accessibilityIdentifier("contexts-filters")
                    Button { endInput(); Task { await model.openContextsSort() } } label: {
                        AppIcon(name: "sort", size: 16).foregroundStyle(palette.secondary)
                            .frame(width: 32, height: 32).background(palette.filter, in: Circle())
                            .overlay(Circle().stroke(palette.border, lineWidth: 1))
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).modifier(ModelDisabled { !model.contextsSortShown })
                    .accessibilityLabel(model.contexts.object("sort").text("accessibilityLabel"))
                    .accessibilityIdentifier("contexts-sort")
                }
            }
            .padding(12).background(palette.card)
            .overlay(alignment: .bottom) { palette.border.frame(height: 1) }
            if !model.contexts.isEmpty {
                savedFilters
                filters
            }
            if model.statusListSelectionMode { StatusListBulkBar(model: model, palette: palette, idPrefix: "contexts") }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 8) {
                    if let error = model.contextsError {
                        Text(error).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                            .accessibilityIdentifier("contexts-error")
                        Button(model.label("common.retry")) { endInput(); model.retryContexts() }
                            .rnFont(14, .semibold).frame(minHeight: 44).disabled(model.busy || model.retryNeeded)
                            .accessibilityIdentifier("contexts-retry")
                    }


                    if !model.contexts.isEmpty {
                        let rows = model.contexts.objects("rows")
                        let taskOrder = model.contexts.object("taskOrder")
                        if !taskOrder.isEmpty && !rows.isEmpty && !model.statusListSelectionMode {
                            ReorderToggle(palette: palette, labels: taskOrder, identifier: "contexts-reorder-toggle") {
                                endInput(); Task { await model.openContextsOrder() }
                            }
                            .modifier(ModelDisabled { !model.contextsActionsShown }).frame(maxWidth: .infinity, alignment: .trailing)
                        }
                        ForEach(rows.map(ContextsTaskRow.init)) { entry in
                            let row = entry.row
                            let selecting = model.statusListSelectionMode
                            let selectable = model.statusListTaskSelectable(row)
                            HStack(spacing: 8) {
                                if selecting && selectable { StatusListSelectButton(model: model, row: row, palette: palette, idPrefix: "contexts") }
                                TaskCard(row: row, model: model, palette: palette,
                                         readOnly: selecting || row.flag("readOnly"), hideStatusBadge: selecting,
                                         onProject: { project in Task { await model.openProject(project) } },
                                         onToken: { model.focusContextsToken($0) }, beforeAction: endInput,
                                         onSelection: selecting && selectable ? { row in Task { await model.selectStatusListTask(row) } } : nil,
                                         onSelectionStart: selectable ? { row in endInput(); Task { await model.selectStatusListTask(row) } } : nil)
                            }
                            .modifier(ModelDisabled { !model.contextsActionsShown })
                        }
                        if rows.count < model.contexts.number("total") {
                            Button { endInput(); model.loadMoreContexts() } label: {
                                Text(model.label("common.more")).rnFont(13, .semibold)
                                    .padding(.horizontal, 16).frame(minHeight: 44)
                                    .background(palette.filter, in: Capsule()).contentShape(Capsule())
                            }
                            .buttonStyle(.plain).modifier(ModelDisabled { !model.contextsActionsShown })
                            .accessibilityIdentifier("contexts-more")
                            .frame(maxWidth: .infinity).padding(.vertical, 8)
                        }
                        let empty = model.contexts.object("empty")
                        if model.contextsCurrent && !empty.isEmpty {
                            VStack(spacing: 8) {
                                emptyIcon(check: empty.text("icon") == "check")
                                    .foregroundStyle(palette.secondary).padding(.bottom, 8)
                                Text(empty.text("title")).rnFont(18, .semibold)
                                Text(empty.text("message")).rnFont(14).foregroundStyle(palette.secondary)
                            }
                            .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                            .padding(.vertical, 48).padding(.horizontal, 24)
                            .accessibilityElement(children: .combine).accessibilityIdentifier("contexts-empty")
                        }
                    }
                    ModelShown { model.busyShown || (model.contextsLoading && !model.listsCurrentShown.contains(.contexts)) } content: {
                        ProgressView().frame(maxWidth: .infinity).padding(12)
                            .accessibilityLabel(model.label("common.loading"))
                    }
                }
                .padding(12)
            }
            .scrollDismissesKeyboard(.interactively)
            .accessibilityIdentifier("contexts-scroll")
            .refreshable { endInput(); await model.pullToRefresh() }
        }
        .sheet(isPresented: Binding(get: { model.contextsFiltersPresented }, set: { if !$0 { model.closeContextsFilters() } })) {
            filterSheet
        }
        .onChange(of: scenePhase) { model.statusListSelectionOwnerChanged(active: $0 == .active) }
        .onDisappear { model.statusListSelectionOwnerChanged(active: false) }
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: 60_000_000_000) } catch { return }
                guard scenePhase == .active, model.selectedSurface == .contexts else { return }
                await model.refresh()
            }
        }
    }

    private var filterSheet: some View {
        VStack(spacing: 0) {
            ListFilterControls(
                data: model.contextsFilterData, strings: model.strings, palette: palette, prefix: "contexts",
                enabled: model.contextsFilterControlsEnabled, busy: model.contextsLoading || model.busy,
                frozen: model.retryNeeded, error: model.contextsError,
                searchText: Binding(get: { model.contextsTaskSearchText }, set: { model.setContextsFilterText($0) }),
                locationText: Binding(get: { model.contextsLocationText }, set: { model.setContextsFilterText($0, location: true) }),
                pickerName: model.contextsPickerName, picker: model.contextsPicker, pickerCurrent: model.contextsCurrent,
                pickerEnabled: model.contextsPickerActionsEnabled, pickerError: nil,
                pickerQuery: Binding(get: { model.contextsPickerQuery }, set: { model.setContextsPickerQuery($0) }),
                onEdit: model.editContextsFilter, onChipAction: model.applyContextsFilterChip, onArchived: { _ in },
                onOpenPicker: model.openContextsPicker, onBack: model.closeContextsPicker,
                onMore: model.loadMoreContextsPicker, onRetry: model.retryContexts,
                onRetryPicker: model.retryContexts, onClose: model.closeContextsFilters, focusedField: $filterFocused,
                onSave: model.contexts.flag("canSave") ? saveFilter : nil,
                saveEnabled: model.contextsFilterControlsEnabled && model.contextsCurrent)
        }
        .padding(16).background(palette.card).presentationDetents([.large])
        .interactiveDismissDisabled(model.busy || model.retryNeeded)
    }

    private func saveFilter() { Task { await model.openContextsSaveFilter() } }

    @ViewBuilder private var savedFilters: some View {
        let saved = model.contexts.object("savedFilters")
        if !saved.objects("items").isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(saved.objects("items").indices, id: \.self) { index in
                        let item = saved.objects("items")[index]
                        Button { endInput(); model.selectContextsSavedFilter(item.text("id")) } label: {
                            Text(item.text("name")).rnFont(12, .semibold).multilineTextAlignment(.center).lineLimit(2)
                                .padding(.horizontal, 10).padding(.vertical, 10).frame(minWidth: 104, minHeight: 44)
                                .foregroundStyle(item.flag("selected") ? palette.onTint : palette.text)
                                .background(item.flag("selected") ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: 22))
                                .overlay(RoundedRectangle(cornerRadius: 22).stroke(item.flag("selected") ? palette.tint : palette.border, lineWidth: 1))
                                .contentShape(RoundedRectangle(cornerRadius: 22))
                        }
                        .buttonStyle(.plain).modifier(ModelDisabled { !model.contextsActionsShown })
                        .accessibilityAddTraits(item.flag("selected") ? .isSelected : [])
                        .accessibilityIdentifier("contexts-saved-filter-" + item.text("id"))
                    }
                    if saved.objects("items").count < saved.number("total") {
                        Button(model.label("common.more")) { endInput(); model.loadMoreContextsSavedFilters() }
                            .rnFont(13, .semibold).frame(minHeight: 44).buttonStyle(.plain)
                            .modifier(ModelDisabled { !model.contextsActionsShown }).accessibilityIdentifier("contexts-saved-filters-more")
                    }
                }.padding(8)
            }.fixedSize(horizontal: false, vertical: true)
        }
    }

    private var filters: some View {
        VStack(spacing: 0) {
            let criteria = model.contexts.objects("filterChips")
            if !criteria.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(criteria.indices, id: \.self) { index in
                            let item = criteria[index]
                            Button { endInput(); model.applyContextsFilterChip(item.object("action")) } label: {
                                HStack(spacing: 6) {
                                    Text(item.text("label")).strikethrough(item.flag("excluded"))
                                    Image(systemName: "xmark")
                                }.rnFont(12, .semibold).padding(.horizontal, 12).frame(minHeight: 44)
                                    .foregroundStyle(item.flag("excluded") ? palette.danger : palette.tint)
                                    .background(palette.filter, in: Capsule()).contentShape(Capsule())
                            }
                            .buttonStyle(.plain).modifier(ModelDisabled { !model.contextsControlsShown })
                            .accessibilityLabel(model.label("filters.remove") + ": " + item.text("label"))
                            .accessibilityIdentifier("contexts-filter-chip-" + item.text("id"))
                        }
                    }.padding(.horizontal, 10).padding(.vertical, 4)
                }.fixedSize(horizontal: false, vertical: true)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    let chips = model.contexts.objects("chips")
                    ForEach(chips.indices, id: \.self) { index in chip(chips[index]) }
                }
                .padding(.horizontal, 10).padding(.vertical, 6)
            }
            .fixedSize(horizontal: false, vertical: true)
            let mode = model.contexts.object("matchMode")
            if !mode.isEmpty {
                if dynamicTypeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(mode.text("label")).rnFont(11, .semibold).foregroundStyle(palette.secondary)
                        matchOptions(mode)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 5)
                } else {
                    HStack(spacing: 8) {
                        Text(mode.text("label")).rnFont(11, .semibold).foregroundStyle(palette.secondary)
                        Spacer(minLength: 0)
                        matchOptions(mode)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 5)
                }
            }
        }
        .padding(.top, 4).padding(.bottom, 6).background(palette.card)
        .overlay(alignment: .bottom) { palette.border.frame(height: 1) }
    }


    @ViewBuilder private func chip(_ chip: CoreObject) -> some View {
        let additive = chip.object("additive")
        let select = { endInput(); model.selectContextsChip(chip.text("id")) }
        if additive.isEmpty {
            chipControl(Button(action: select) { chipLabel(chip) }, chip: chip)
        } else {
            let add = { endInput(); model.selectContextsChip(chip.text("id"), additive: true) }
            chipControl(LongPressButton(identity: chip.text("id"), action: select, longPress: add) { chipLabel(chip) }, chip: chip)
                .accessibilityAction(named: additive.text("label"), add)
        }
    }

    private func chipControl(_ control: some View, chip: CoreObject) -> some View {
        control
            .buttonStyle(.plain).modifier(ModelDisabled { !model.contextsControlsShown })
            .accessibilityLabel(chip.text("accessibilityLabel"))
            .accessibilityAddTraits(chip.flag("selected") ? .isSelected : [])
            .accessibilityIdentifier("contexts-chip-" + chip.text("id"))
    }

    private func chipLabel(_ chip: CoreObject) -> some View {
        let selected = chip.flag("selected")
        return HStack(spacing: 6) {
            Text(chip.text("label")).rnFont(13, .medium).fixedSize()
            Text(String(chip.number("count"))).rnFont(10, .semibold)
                .foregroundStyle(selected ? palette.text : palette.secondary)
                .padding(.horizontal, 5).padding(.vertical, 1).frame(minWidth: 18)
                .background(selected ? palette.card : (palette.dark ? Color.white : Color.black).opacity(0.08),
                            in: RoundedRectangle(cornerRadius: 8))
        }
        .foregroundStyle(selected ? palette.onTint : palette.text)
        .padding(.horizontal, 12).padding(.vertical, 6).frame(minHeight: 44)
        .background(selected ? palette.tint : palette.filter, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(selected ? palette.tint : palette.border, lineWidth: 1))
        .contentShape(RoundedRectangle(cornerRadius: 16))
    }

    private func matchOptions(_ mode: CoreObject) -> some View {
        HStack(spacing: 0) {
            let options = mode.objects("options")
            ForEach(options.indices, id: \.self) { index in
                let option = options[index]
                let selected = option.flag("selected")
                Button { endInput(); model.selectContextsMatchMode(option.text("mode")) } label: {
                    Text(option.text("label")).rnFont(12, .semibold)
                        .foregroundStyle(selected ? palette.onTint : palette.secondary)
                        .padding(.horizontal, 12).padding(.vertical, 6).frame(minWidth: 52, minHeight: 44)
                        .background(selected ? palette.tint : Color.clear, in: RoundedRectangle(cornerRadius: 6))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain).modifier(ModelDisabled { !model.contextsControlsShown })
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("contexts-match-" + option.text("mode"))
            }
        }
        .padding(2).background(palette.filter, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
    }

    private func endInput() {
        searchFocused = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    private func emptyIcon(check: Bool) -> some View {

        Path { path in
            if check {
                path.addEllipse(in: CGRect(x: 2, y: 2, width: 20, height: 20))
                path.move(to: CGPoint(x: 9, y: 12)); path.addLine(to: CGPoint(x: 11, y: 14)); path.addLine(to: CGPoint(x: 15, y: 10))
            } else {
                path.move(to: CGPoint(x: 20.6, y: 13.4)); path.addLine(to: CGPoint(x: 13.4, y: 20.6))
                path.addQuadCurve(to: CGPoint(x: 10.6, y: 20.6), control: CGPoint(x: 12, y: 22))
                path.addLine(to: CGPoint(x: 2, y: 12)); path.addLine(to: CGPoint(x: 2, y: 2))
                path.addLine(to: CGPoint(x: 12, y: 2)); path.addLine(to: CGPoint(x: 20.6, y: 10.6))
                path.addQuadCurve(to: CGPoint(x: 20.6, y: 13.4), control: CGPoint(x: 22, y: 12))
                path.closeSubpath(); path.addEllipse(in: CGRect(x: 6.5, y: 6.5, width: 1, height: 1))
            }
        }
        .stroke(style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
        .frame(width: 24, height: 24).scaleEffect(2).frame(width: 48, height: 48).accessibilityHidden(true)
    }
}
