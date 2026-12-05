import SwiftUI

public struct DirectoryView: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let items: [ArtifactItem]
    let onSelect: (ArtifactItem) -> Void
    let selectedItem: ArtifactItem?

    public init(items: [ArtifactItem], selectedItem: ArtifactItem?, onSelect: @escaping (ArtifactItem) -> Void) {
        self.items = items
        self.selectedItem = selectedItem
        self.onSelect = onSelect
    }

    public var body: some View {
        List {
            Section(header: Text("Files (\(items.count))").font(.caption.bold())) {
                ForEach(items) { item in
                    Button(action: {
                        onSelect(item)
                    }) {
                        HStack(spacing: 12) {
                            Image(systemName: item.kind.systemIcon)
                                .font(.title3)
                                .foregroundColor(colorForKind(item.kind))
                                .frame(width: 28)
                                .accessibilityHidden(true)

                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.name)
                                    .font(.body)
                                    .foregroundColor(.primary)
                                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                                    .fixedSize(horizontal: false, vertical: true)

                                Text(item.kind.displayName + (item.formattedSize.map { " · \($0)" } ?? ""))
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }

                            Spacer()

                            if selectedItem?.id == item.id {
                                Image(systemName: "checkmark.circle.fill")
                                    .foregroundColor(.accentColor)
                                    .accessibilityHidden(true)
                            } else {
                                Image(systemName: "chevron.right")
                                    .font(.caption)
                                    .foregroundColor(Color(UIColor.tertiaryLabel))
                                    .accessibilityHidden(true)
                            }
                        }
                        .padding(.vertical, 4)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .accessibilityLabel("\(item.name), \(item.kind.displayName)\(item.formattedSize.map { ", \($0)" } ?? "")")
                    .accessibilityAddTraits(selectedItem?.id == item.id ? .isSelected : [])
                }
            }
        }
        .listStyle(.insetGrouped)
    }

    private func colorForKind(_ kind: ArtifactKind) -> Color {
        switch kind {
        case .markdown: return .blue
        case .image: return .purple
        case .html: return .orange
        case .code: return .green
        case .text: return .gray
        case .pdf: return .red
        case .directory: return .indigo
        case .binary: return .secondary
        }
    }
}
