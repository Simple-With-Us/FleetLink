import SwiftUI
import WebKit

/// Loading rules for the artifact web view, kept pure for testing.
enum WebArtifactPolicy {
    /// SVG files render with JavaScript off.  An SVG can carry scripts, and a
    /// shared picture never needs them.
    static func javaScriptEnabled(for url: URL) -> Bool {
        url.pathExtension.lowercased() != "svg"
    }

    /// The web view loads a URL once.  SwiftUI calls `updateUIView` for many
    /// unrelated state changes, and reloading there would loop forever.
    static func shouldLoad(requested: URL, lastRequested: URL?) -> Bool {
        requested != lastRequested
    }
}

public struct WebArtifactView: View {
    let url: URL

    @State private var progress: Double = 0
    @State private var isLoading = false
    @State private var failureMessage: String?
    @State private var reloadID = UUID()

    public init(url: URL) {
        self.url = url
    }

    public var body: some View {
        ZStack(alignment: .top) {
            WebViewRepresentable(
                url: url,
                reloadID: reloadID,
                progress: $progress,
                isLoading: $isLoading,
                failureMessage: $failureMessage
            )
            // The JavaScript setting lives in the web view configuration, so
            // moving between an SVG and a page rebuilds the web view.
            .id(WebArtifactPolicy.javaScriptEnabled(for: url))

            if isLoading && failureMessage == nil {
                ProgressView(value: progress)
                    .progressViewStyle(.linear)
                    .accessibilityHidden(true)
            }

            if let failureMessage {
                VStack(spacing: 12) {
                    Image(systemName: "exclamationmark.triangle")
                        .font(.largeTitle)
                        .foregroundColor(.secondary)
                        .accessibilityHidden(true)
                    Text(failureMessage)
                        .font(.subheadline)
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                    Button("Try Again") {
                        self.failureMessage = nil
                        reloadID = UUID()
                    }
                    .accessibilityLabel("Try loading this page again")
                }
                .padding()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(UIColor.systemBackground))
            }
        }
    }
}

private struct WebViewRepresentable: UIViewRepresentable {
    let url: URL
    let reloadID: UUID
    @Binding var progress: Double
    @Binding var isLoading: Bool
    @Binding var failureMessage: String?

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        // Shared pages run in a throwaway store.  Nothing they save survives,
        // and no page sees another share's cookies.
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript =
            WebArtifactPolicy.javaScriptEnabled(for: url)
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        context.coordinator.observeProgress(of: webView)
        context.coordinator.load(url, reloadID: reloadID, in: webView)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.lastReloadID != reloadID {
            context.coordinator.load(url, reloadID: reloadID, in: webView)
        } else if WebArtifactPolicy.shouldLoad(requested: url, lastRequested: context.coordinator.lastRequestedURL) {
            context.coordinator.load(url, reloadID: reloadID, in: webView)
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var parent: WebViewRepresentable
        private(set) var lastRequestedURL: URL?
        private(set) var lastReloadID: UUID?
        private var progressObservation: NSKeyValueObservation?

        init(parent: WebViewRepresentable) {
            self.parent = parent
        }

        func observeProgress(of webView: WKWebView) {
            progressObservation = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] webView, _ in
                let value = webView.estimatedProgress
                DispatchQueue.main.async {
                    self?.parent.progress = value
                }
            }
        }

        func load(_ url: URL, reloadID: UUID, in webView: WKWebView) {
            lastRequestedURL = url
            lastReloadID = reloadID
            webView.load(URLRequest(url: url))
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            parent.isLoading = true
            parent.failureMessage = nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            parent.isLoading = false
            parent.progress = 1
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            reportFailure(error)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            reportFailure(error)
        }

        private func reportFailure(_ error: Error) {
            // A cancelled load is the next load starting, not a failure.
            if (error as NSError).code == NSURLErrorCancelled { return }
            parent.isLoading = false
            parent.failureMessage = "This page could not be loaded.\u{00A0} Check the connection and try again."
        }
    }
}
