import SwiftUI

@main
struct FleetLinkApp: App {
    init() {
        #if !FLEETLINK_VISUAL_FIXTURE
        SentryTelemetry.start(surface: "ios-app")
        #endif
    }

    @StateObject private var loader = ArtifactLoader()
    @StateObject private var portalManager = PortalManager()
    @StateObject private var session = SessionManager()
    @State private var inputURLString = ""
    @State private var linkInputError = false
    @FocusState private var isLinkFieldFocused: Bool
    @State private var selectedTab = 0
    @State private var creationID = UUID()
    // Set only in the DEBUG+FLEETLINK_SHARE_FIXTURE seed path, where the
    // qualification UI test polls for the marker before terminating the app.
    @State private var fixtureSeeded = false
    @State private var fixtureSeedFailure = ""

    var body: some Scene {
        WindowGroup {
            #if FLEETLINK_VISUAL_FIXTURE
            if ProcessInfo.processInfo.environment["FLEETLINK_FIXTURE"]?.hasPrefix("create-") == true {
                CreateSlugView(portalManager: portalManager, onClose: {}) { _ in }
                    .environmentObject(session)
            } else {
                ShareManagementVisualFixture()
            }
            #else
            TabView(selection: $selectedTab) {
                PortalView(
                    portalManager: portalManager,
                    onOpenSettings: { selectedTab = 3 },
                    onCreateLink: { selectedTab = 1 }
                ) { targetURL in
                    inputURLString = targetURL.absoluteString
                    selectedTab = 2
                    Task {
                        await loader.load(url: targetURL)
                    }
                }
                .tabItem {
                    Label("Links", systemImage: "link")
                }
                .tag(0)

                // Tab 1: New link
                CreateSlugView(portalManager: portalManager, onClose: {
                    selectedTab = 0
                    creationID = UUID()
                }) { targetURL in
                    creationID = UUID()
                    inputURLString = targetURL.absoluteString
                    selectedTab = 2
                    Task {
                        await loader.load(url: targetURL)
                    }
                }
                .id(creationID)
                .tabItem {
                    Label("New Link", systemImage: "plus.circle.fill")
                }
                .tag(1)

                // Tab 2: View
                NavigationStack {
                    VStack(spacing: 0) {
                        linkInput
                        Divider()
                            .padding(.top, 8)

                        ArtifactContainerView(loader: loader, isClip: false)
                    }
                    .navigationTitle("View")
                    .navigationBarTitleDisplayMode(.inline)
                }
                .tabItem {
                    Label("View", systemImage: "doc.text.magnifyingglass")
                }
                .tag(2)

                // Tab 3: Settings & Info
                SettingsView(session: session)
                    .tabItem {
                        Label("Settings", systemImage: "gearshape")
                    }
                    .tag(3)
            }
            .environmentObject(session)
            .task {
                #if DEBUG && FLEETLINK_SHARE_FIXTURE
                // Run after StateObject initialization/migration, not App.init.
                if ProcessInfo.processInfo.arguments.contains("--seed-share-fixture") {
                    let host = ProcessInfo.processInfo.environment["FLEETLINK_FIXTURE_HOST"] ?? "https://fleetlink.online"
                    // The marker must mean the fixture credential actually
                    // landed: save reports keychain failure with its Bool, and
                    // a false readiness marker would surface as the misleading
                    // "preview never resolved" failure minutes later.
                    let seed = ShareSession.saveDiagnosed("nonsecret-extension-qualification-fixture", origin: host)
                    fixtureSeeded = seed.0
                    fixtureSeedFailure = seed.0 ? "" : seed.1
                }
                #else
                await session.refreshSession()
                #endif
            }
            #if DEBUG && FLEETLINK_SHARE_FIXTURE
            // Readiness marker for the qualification lane: near-invisible but
            // present in the accessibility tree so XCUI can poll for it.
            .overlay(alignment: .top) {
                if fixtureSeeded {
                    Text("fixture-seeded")
                        .font(.system(size: 1))
                        .opacity(0.01)
                        .accessibilityIdentifier("fixture.seeded")
                } else if !fixtureSeedFailure.isEmpty {
                    // The lane reads this stage name when the readiness
                    // marker never arrives, so a red run says why.
                    Text(fixtureSeedFailure)
                        .font(.system(size: 1))
                        .opacity(0.01)
                        .accessibilityIdentifier("fixture.seedfailed")
                }
            }
            #endif
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { userActivity in
                guard let incomingURL = userActivity.webpageURL else { return }
                inputURLString = incomingURL.absoluteString
                selectedTab = 2
                Task {
                    await loader.load(url: incomingURL)
                }
            }
            .onOpenURL { url in
                inputURLString = url.absoluteString
                selectedTab = 2
                Task {
                    await loader.load(url: url)
                }
            }
            #endif
        }
    }

    private var linkInput: some View {
        VStack(alignment: .leading, spacing: 6) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) {
                    linkAddressField
                        .frame(minWidth: 150)
                    openLinkButton
                }
                VStack(alignment: .leading, spacing: 6) {
                    linkAddressField
                    openLinkButton
                }
            }
            if linkInputError {
                Text("Enter a complete web address that starts with https:// or http://.")
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
        .padding([.horizontal, .top])
    }

    private var linkAddressField: some View {
        TextField("FleetLink Address", text: $inputURLString)
            .textContentType(.URL)
            .keyboardType(.URL)
            .submitLabel(.go)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($isLinkFieldFocused)
            .onSubmit(openEnteredLink)
            .onChange(of: inputURLString) { _, _ in linkInputError = false }
            .frame(minHeight: 44)
    }

    private var openLinkButton: some View {
        Button(action: openEnteredLink) {
            Text("Open")
                .frame(minHeight: 34)
        }
        .buttonStyle(.borderedProminent)
        .disabled(inputURLString.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    private func openEnteredLink() {
        let address = inputURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: address),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              url.host != nil else {
            linkInputError = true
            return
        }
        linkInputError = false
        isLinkFieldFocused = false
        Task { await loader.load(url: url) }
    }
}
