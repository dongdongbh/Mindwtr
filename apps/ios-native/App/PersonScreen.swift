import SwiftUI

private struct PersonPageEntry: Identifiable {
    let item: CoreObject
    var id: String {
        item.text("type") == "task" ? item.object("row").text("id") : item.text("type") + ":" + item.text("id")
    }
}

struct PersonScreen: View {
    let model: CoreModel
    let palette: AppPalette

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 8) {
                if let error = model.personError {
                    Text(error).rnFont(13).foregroundStyle(palette.danger).textSelection(.enabled)
                        .accessibilityIdentifier("person-error")
                    Button(model.label("common.retry")) { Task { await model.refresh() } }
                        .rnFont(14, .semibold).frame(minHeight: 44).disabled(model.busy || model.retryNeeded)
                        .accessibilityIdentifier("person-retry")
                }
                let items = model.personPage.objects("items")
                ForEach(items.map(PersonPageEntry.init)) { entry in
                    switch entry.item.text("type") {
                    case "section": sectionHeading(entry.item)
                    case "empty":
                        Text(entry.item.text("message")).rnFont(14).foregroundStyle(palette.secondary)
                            .fixedSize(horizontal: false, vertical: true).padding(.bottom, 8)
                            .accessibilityIdentifier("person-empty-" + entry.item.text("id"))
                    default: TaskCard(row: entry.item.object("row"), model: model, palette: palette, showDetails: true)
                    }
                }
                if items.count < model.personPage.number("total") {
                    Button { Task { await model.loadMorePerson() } } label: {
                        Text(model.label("common.more")).rnFont(13, .semibold).padding(.horizontal, 16).frame(minHeight: 44)
                            .background(palette.filter, in: Capsule()).contentShape(Capsule())
                    }
                    .buttonStyle(.plain).modifier(ModelDisabled { !model.personActionsShown })
                    .accessibilityIdentifier("person-more").frame(maxWidth: .infinity)
                }
                if items.isEmpty && model.personError == nil {
                    ProgressView().frame(maxWidth: .infinity).padding(12).accessibilityLabel(model.label("common.loading"))
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 8)
        }
        .accessibilityIdentifier("person-page")
        .refreshable { await model.pullToRefresh() }
    }

    private func sectionHeading(_ section: CoreObject) -> some View {
        let id = section.text("id")
        let reorder = model.personPage.object("reorder")
        return HStack(spacing: 8) {
            if section.flag("collapsible") {
                Button { Task { await model.togglePersonLater() } } label: { sectionLabel(section) }
                    .buttonStyle(.plain).modifier(ModelDisabled { !model.personActionsShown })
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityValue(model.label(section.flag("collapsed") ? "markdown.expand" : "markdown.collapse"))
                    .accessibilityIdentifier("person-section-" + id)
            } else {
                sectionLabel(section)
                    .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("person-section-" + id)
            }
            if id == "discuss" && !reorder.isEmpty {
                ReorderToggle(palette: palette, labels: reorder, identifier: "person-reorder-toggle") {
                    Task { await model.openPersonOrder() }
                }
                .modifier(ModelDisabled { !model.personActionsShown })
            }
        }
    }

    private func sectionLabel(_ section: CoreObject) -> some View {
        HStack(spacing: 6) {
            if section.flag("collapsible") {
                AppIcon(name: "chevron", size: 15).rotationEffect(.degrees(section.flag("collapsed") ? -90 : 0))
                    .foregroundStyle(palette.secondary)
            }
            Text(section.text("title")).rnFont(13, .bold).foregroundStyle(palette.text)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(String(section.number("count"))).rnFont(12, .semibold).foregroundStyle(palette.secondary)
        }
        .frame(minHeight: 44).contentShape(Rectangle())
    }
}
