import SwiftUI

public struct SettingsView: View {
    @ObservedObject var session: SessionManager
    @StateObject private var passkeys: PasskeyCoordinator

    @AppStorage("fleetlink_server_host") private var serverHost: String = "https://fleetlink.online"

    public init(session: SessionManager) {
        self.session = session
        _passkeys = StateObject(wrappedValue: PasskeyCoordinator(owner: session))
    }

    public var body: some View {
        NavigationStack {
            Form {
                AccountView(session: session, passkeys: passkeys)

                Section("Share from Other Apps") {
                    Label("Choose FleetLink in the Share Sheet", systemImage: "square.and.arrow.up")
                    Text("In Safari, Files, Photos, or another app, tap Share and select FleetLink.  If it’s out of view, swipe to More.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }

                Section {
                    Link(destination: SettingsLinks.url(host: serverHost, path: "dashboard", fragment: "tokens")) {
                        Label("API Tokens", systemImage: "key")
                    }
                } header: {
                    Text("Automation")
                } footer: {
                    Text("A script, agent, or shortcut can use its own API token.\u{00A0} Create and revoke tokens on the website dashboard.")
                        .font(.caption)
                }

                Section("Default Domain") {
                    Picker("Domain", selection: $serverHost) {
                        Text("fleetlink.online").tag("https://fleetlink.online")
                        Text("fleetlink.app").tag("https://fleetlink.app")
                    }
                }

                Section("Supported Domains") {
                    Text("fleetlink.online")
                    Text("fleetlink.app")
                }

                Section("On the Web") {
                    Link(destination: SettingsLinks.url(host: serverHost, path: "instructions")) {
                        Label("Instructions", systemImage: "book")
                    }
                    Link(destination: SettingsLinks.url(host: serverHost, path: "privacy")) {
                        Label("Privacy", systemImage: "hand.raised")
                    }
                    Link(destination: SettingsLinks.url(host: serverHost, path: "api/shortcut/download")) {
                        Label("Share Sheet Shortcut", systemImage: "square.and.arrow.up")
                    }
                    Link(destination: SettingsLinks.url(host: serverHost)) {
                        Label("Open FleetLink Website", systemImage: "safari")
                    }
                }

                Section("About") {
                    HStack {
                        Text("Version")
                        Spacer()
                        Text(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                }
            }
            .navigationTitle("Settings")
            .onChange(of: serverHost) { _, _ in session.syncShareSession() }
        }
    }
}

/// Builds Settings links from the stored host.  Only the two FleetLink
/// origins are trusted; anything else falls back to fleetlink.online, so a
/// damaged preference can never point these links somewhere else.
enum SettingsLinks {
    static func url(host: String, path: String = "", fragment: String? = nil) -> URL {
        let origin = ShareSession.allowedOrigin(host) ?? fallbackOrigin
        var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)
        components?.path = path.isEmpty ? "" : (path.hasPrefix("/") ? path : "/" + path)
        components?.fragment = fragment
        return components?.url ?? origin
    }

    private static var fallbackOrigin: URL {
        var components = URLComponents()
        components.scheme = "https"
        components.host = "fleetlink.online"
        return components.url ?? URL(fileURLWithPath: "/")
    }
}
