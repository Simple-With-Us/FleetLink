import PDFKit
import SwiftUI

public struct PDFArtifactView: View {
    let data: Data

    /// Cheap identity for the selected file: the byte count and a short
    /// prefix.  The view validates and swaps documents only when this changes.
    private struct ItemKey: Hashable {
        let count: Int
        let prefix: Data
    }

    private let itemKey: ItemKey
    @State private var isValidPDF: Bool?

    public init(data: Data) {
        self.data = data
        self.itemKey = ItemKey(count: data.count, prefix: data.prefix(64))
    }

    public var body: some View {
        Group {
            switch isValidPDF {
            case .some(true):
                PDFViewRepresentable(data: data)
            case .some(false):
                VStack(spacing: 12) {
                    Image(systemName: "doc.badge.ellipsis")
                        .font(.largeTitle)
                        .foregroundColor(.secondary)
                        .accessibilityHidden(true)
                    Text("This PDF could not be shown.\u{00A0} The file may be damaged or still downloading.")
                        .font(.subheadline)
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                }
                .padding()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(UIColor.systemBackground))
            case nil:
                ProgressView()
                    .accessibilityLabel("Loading PDF")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: itemKey) {
            isValidPDF = nil
            let pdfData = data
            let valid = await Task.detached(priority: .userInitiated) {
                PDFDocument(data: pdfData) != nil
            }.value
            guard !Task.isCancelled else { return }
            isValidPDF = valid
        }
    }
}

private struct PDFViewRepresentable: UIViewRepresentable {
    let data: Data

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.backgroundColor = .systemBackground
        context.coordinator.show(data, in: view)
        return view
    }

    func updateUIView(_ uiView: PDFView, context: Context) {
        context.coordinator.show(data, in: uiView)
    }

    /// Remembers which bytes the PDF view already shows.  Comparing against
    /// `document?.dataRepresentation()` re-serialized the whole file on every
    /// update and could differ from the source bytes.
    final class Coordinator {
        private var shownData: Data?

        func show(_ data: Data, in view: PDFView) {
            guard shownData != data else { return }
            shownData = data
            view.document = PDFDocument(data: data)
        }
    }
}
