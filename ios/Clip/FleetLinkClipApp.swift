import SwiftUI

@main
struct FleetLinkClipApp: App {
    init() {
        SentryTelemetry.start(surface: "ios-clip")
    }

    @StateObject private var loader = ArtifactLoader()

    var body: some Scene {
        WindowGroup {
            ArtifactContainerView(loader: loader, isClip: true)
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { userActivity in
                    openLink(userActivity.webpageURL)
                }
                .onOpenURL { url in
                    openLink(url)
                }
        }
    }

    private func openLink(_ url: URL?) {
        guard let url else { return }
        Task { await loader.openClipLink(url) }
    }
}
