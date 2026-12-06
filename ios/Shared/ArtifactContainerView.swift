import Accessibility
import CoreTransferable
import SwiftUI

public struct ArtifactContainerView: View {
    @ObservedObject var loader: ArtifactLoader
    let isClip: Bool

    @State private var showsFiles = false
    @State private var unlockPassword = ""
    @State private var copiedURL: URL?
    @State private var copyCount = 0

    public init(loader: ArtifactLoader, isClip: Bool = false) {
        self.loader = loader
        self.isClip = isClip
    }

    public var body: some View {
        VStack(spacing: 0) {
            switch loader.state {
            case .idle:
                statusCard("Open a FleetLink Link", systemImage: "link.badge.plus",
                           message: Text(isClip ? "Open a shared FleetLink link or paste its address here." :
                                           "Enter a fleetlink.online or fleetlink.app address above.")) {
                    if isClip { pasteLinkButton }
                }
            case .invalidClipLink:
                statusCard("Shared Link Required", systemImage: "link.badge.plus",
                           message: Text("Paste a shared link from fleetlink.online or fleetlink.app.")) {
                    pasteLinkButton
                }
            case .loading:
                loadingView("Opening Link…")
            case .loaded(let artifact):
                loadedView(artifact)
            case .locked(let url):
                lockedView(url)
            case .redirect(let source, let target):
                redirectView(source: source, target: target)
            case .expired:
                statusCard("Link Expired", systemImage: "clock.badge.exclamationmark",
                           message: Text("Ask the sender for a new link.")) {}
            case .notFound:
                statusCard("Link Not Found", systemImage: "questionmark.folder",
                           message: Text("Check the address or ask the sender for a new link.")) {}
            case .failure(let message):
                statusCard("Could Not Open Link", systemImage: "wifi.exclamationmark", message: Text(message)) {
                    Button("Try Again", systemImage: "arrow.clockwise") {
                        Task { await loader.retry() }
                    }
                    .buttonStyle(.borderedProminent)
                    if isClip, let url = loader.requestedURL {
                        Link("Open in Safari", destination: url)
                            .buttonStyle(.bordered)
                    }
                }
            }
        }
        .onChange(of: loader.lockMessage) { _, message in
            if let message {
                AccessibilityNotification.Announcement(message).post()
            }
        }
        .onChange(of: loader.requestedURL) { _, _ in
            showsFiles = false
            unlockPassword = ""
            copiedURL = nil
        }
        .task(id: copyCount) {
            guard copiedURL != nil else { return }
            do {
                try await Task.sleep(for: .seconds(1.5))
                copiedURL = nil
            } catch {
                // A newer copy or a dismissed viewer cancels the reset.
            }
        }
        .sensoryFeedback(.success, trigger: copyCount)
    }

    private var pasteLinkButton: some View {
        PasteButton(payloadType: PastedLink.self) { links in
            guard let link = links.first else { return }
            Task { await loader.openClipLink(link.url) }
        }
        .controlSize(.large)
        .buttonStyle(.borderedProminent)
        .accessibilityLabel("Paste Link")
    }

    private func statusCard<Controls: View>(
        _ title: LocalizedStringKey, systemImage: String, message: Text,
        @ViewBuilder controls: () -> Controls
    ) -> some View {
        let actions = controls()
        return GeometryReader { geometry in
            ScrollView {
                VStack(spacing: 14) {
                    Image(systemName: systemImage)
                        .font(.largeTitle)
                        .foregroundStyle(.tint)
                        .accessibilityHidden(true)
                    Text(title)
                        .font(.title2.bold())
                        .accessibilityAddTraits(.isHeader)
                    message
                        .foregroundStyle(.secondary)
                    actions
                }
                .multilineTextAlignment(.center)
                .padding(24)
                .frame(maxWidth: 440)
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
    }

    private func loadingView(_ title: LocalizedStringKey) -> some View {
        ProgressView(title)
            .controlSize(.large)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func lockedView(_ url: URL) -> some View {
        statusCard("Password Required", systemImage: "lock.fill", message: Text("Enter the password to open this link.")) {
            SecureField("Password", text: $unlockPassword)
                .textFieldStyle(.roundedBorder)
                .multilineTextAlignment(.leading)
                .textContentType(.password)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit { unlock(url) }
                .accessibilityIdentifier("sharePasswordField")
            if let message = loader.lockMessage {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
            Button("Unlock", systemImage: "lock.open") { unlock(url) }
                .buttonStyle(.borderedProminent)
                .disabled(unlockPassword.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    private func unlock(_ url: URL) {
        let password = unlockPassword.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !password.isEmpty else { return }
        Task { await loader.load(url: url, password: password) }
    }

    private func redirectView(source: URL, target: URL) -> some View {
        statusCard("Short Link", systemImage: "arrow.triangle.turn.up.right.circle.fill",
                   message: Text(target.absoluteString)) {
            Link(destination: target) {
                Label("Open Website", systemImage: "safari")
            }
            .buttonStyle(.borderedProminent)
            Button(copiedURL == source ? "Link Copied" : "Copy Short Link",
                   systemImage: copiedURL == source ? "checkmark" : "link") { copyLink(source) }
                .buttonStyle(.bordered)
        }
    }

    private func loadedView(_ artifact: ShareArtifact) -> some View {
        VStack(spacing: 0) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    linkTitle(artifact)
                        .fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 0)
                    linkActions(artifact)
                }
                VStack(alignment: .leading, spacing: 8) {
                    linkTitle(artifact)
                    linkActions(artifact)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .background(Color(uiColor: .secondarySystemBackground))

            Divider()

            if showsFiles && artifact.isDirectory {
                directory(artifact)
            } else {
                artifactContentView(artifact)
            }

            if isClip {
                appClipFooter
            }
        }
    }

    private func linkTitle(_ artifact: ShareArtifact) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(artifact.slug)
                .font(.headline)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text(artifact.domain)
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }

    private func linkActions(_ artifact: ShareArtifact) -> some View {
        HStack(spacing: 8) {
            if artifact.isDirectory && !artifact.items.isEmpty {
                Button {
                    showsFiles.toggle()
                } label: {
                    actionLabel(showsFiles ? "Back to File" : "Show Files", symbol: showsFiles ? "doc.text" : "list.bullet")
                }
            }
            Button {
                copyLink(artifact.sourceURL)
            } label: {
                let isCopied = copiedURL == artifact.sourceURL
                actionLabel(isCopied ? "Link Copied" : "Copy Link", symbol: isCopied ? "checkmark" : "link")
            }
            ShareLink(item: artifact.sourceURL) {
                actionLabel("Share Link", symbol: "square.and.arrow.up")
            }
            Link(destination: artifact.sourceURL) {
                actionLabel("Open in Safari", symbol: "safari")
            }
        }
        .buttonStyle(.plain)
        .fixedSize(horizontal: true, vertical: false)
    }

    private func actionLabel(_ title: LocalizedStringKey, symbol: String) -> some View {
        Label(title, systemImage: symbol)
            .labelStyle(.iconOnly)
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(.tint)
            .frame(width: 44, height: 44)
            .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 12))
    }

    private func copyLink(_ url: URL) {
        UIPasteboard.general.url = url
        copiedURL = url
        copyCount += 1
    }

    private func directory(_ artifact: ShareArtifact) -> some View {
        DirectoryView(items: artifact.items, selectedItem: loader.selectedItem) { item in
            showsFiles = false
            Task { await loader.selectItem(item) }
        }
    }

    @ViewBuilder
    private func artifactContentView(_ artifact: ShareArtifact) -> some View {
        if let item = loader.selectedItem {
            switch loader.itemState {
            case .loading:
                loadingView("Opening File…")
            case .failed(let message):
                statusCard("Could Not Open File", systemImage: "doc.text", message: Text(message)) {
                    Button("Try Again", systemImage: "arrow.clockwise") {
                        Task { await loader.selectItem(item) }
                    }
                    .buttonStyle(.borderedProminent)
                }
            case .ready:
                fileContent(item, in: artifact)
            }
        } else if artifact.isDirectory {
            statusCard("No Files to Show", systemImage: "folder",
                       message: Text("Open this link in Safari to see the full listing.")) {
                Link("Open in Safari", destination: artifact.sourceURL)
                    .buttonStyle(.borderedProminent)
            }
        } else if let content = artifact.rawContent {
            MarkdownView(content: content)
        }
    }

    @ViewBuilder
    private func fileContent(_ item: ArtifactItem, in artifact: ShareArtifact) -> some View {
        let content = loader.itemContent ?? (artifact.isDirectory ? nil : artifact.rawContent)
        let data = loader.itemData ?? (artifact.isDirectory ? nil : artifact.rawData)

        switch item.kind {
        case .markdown:
            if let content {
                if Self.looksLikeHTMLDocument(content) {
                    WebArtifactView(url: Self.strippingRawQuery(item.url))
                } else {
                    MarkdownView(content: content)
                }
            } else {
                downloadCard(item)
            }
        case .image:
            if item.url.pathExtension.lowercased() == "svg" {
                WebArtifactView(url: item.url)
            } else if let data {
                ImageView(data: data)
            } else {
                downloadCard(item)
            }
        case .html:
            downloadCard(item)
        case .pdf:
            if let data {
                PDFArtifactView(data: data)
            } else {
                downloadCard(item)
            }
        case .code, .text:
            if let content {
                CodeView(content: content, language: item.url.pathExtension)
            } else {
                downloadCard(item)
            }
        case .directory:
            directory(artifact)
        case .binary:
            if let content, !content.isEmpty {
                CodeView(content: content)
            } else {
                downloadCard(item)
            }
        }
    }

    private func downloadCard(_ item: ArtifactItem) -> some View {
        statusCard("View or Download File", systemImage: "arrow.down.doc.fill", message: Text(item.name)) {
            Link("Open in Safari", destination: item.url)
                .buttonStyle(.borderedProminent)
        }
    }

    private static func looksLikeHTMLDocument(_ content: String) -> Bool {
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return trimmed.hasPrefix("<!doctype html") || trimmed.hasPrefix("<html")
    }

    private static func strippingRawQuery(_ url: URL) -> URL {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
        components.queryItems = components.queryItems?.filter { $0.name != "raw" }
        if components.queryItems?.isEmpty == true {
            components.queryItems = nil
        }
        return components.url ?? url
    }

    private var appClipFooter: some View {
        VStack(spacing: 0) {
            Divider()
            if let setupURL = URL(string: "https://fleetlink.online/#iphone") {
                Link(destination: setupURL) {
                    Label("iPhone Setup", systemImage: "iphone")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .font(.subheadline.weight(.semibold))
                .padding(.horizontal, 16)
                .background(Color(uiColor: .systemBackground))
            }
        }
    }
}

private struct PastedLink: Transferable {
    var url: URL?

    static var transferRepresentation: some TransferRepresentation {
        ProxyRepresentation(importing: { (url: URL) in
            PastedLink(url: url)
        })
        ProxyRepresentation(importing: { (text: String) in
            PastedLink(url: URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)))
        })
    }
}
