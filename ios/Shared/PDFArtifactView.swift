import PDFKit
import SwiftUI

public struct PDFArtifactView: View {
    private let data: Data

    private enum DisplayState {
        case loading
        case unavailable
        case ready(PDFDocument)
    }

    @State private var displayState = DisplayState.loading

    public init(data: Data) {
        self.data = data
    }

    public var body: some View {
        Group {
            switch displayState {
            case .ready(let document):
                PDFViewRepresentable(document: document)
            case .unavailable:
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
            case .loading:
                ProgressView()
                    .accessibilityLabel("Loading PDF")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: data) { @MainActor in
            guard !Task.isCancelled else { return }
            if let document = PDFDocument(data: data) {
                displayState = .ready(document)
            } else {
                displayState = .unavailable
            }
        }
    }
}

private struct PDFViewRepresentable: UIViewRepresentable {
    let document: PDFDocument

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.backgroundColor = .systemBackground
        view.document = document
        return view
    }

    func updateUIView(_ uiView: PDFView, context: Context) {
        if uiView.document !== document {
            uiView.document = document
        }
    }
}
