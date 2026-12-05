import XCTest
@testable import FleetLink

final class SettingsLinksTests: XCTestCase {
    func testLinksUseTheStoredFleetLinkHost() {
        XCTAssertEqual(
            SettingsLinks.url(host: "https://fleetlink.app", path: "dashboard", fragment: "tokens").absoluteString,
            "https://fleetlink.app/dashboard#tokens"
        )
        XCTAssertEqual(
            SettingsLinks.url(host: "https://fleetlink.online", path: "api/shortcut/download").absoluteString,
            "https://fleetlink.online/api/shortcut/download"
        )
        XCTAssertEqual(
            SettingsLinks.url(host: "https://fleetlink.online").absoluteString,
            "https://fleetlink.online"
        )
    }

    func testUnknownHostsFallBackToFleetLinkOnline() {
        for host in ["https://evil.example", "http://fleetlink.online", "not a url", ""] {
            XCTAssertEqual(
                SettingsLinks.url(host: host, path: "privacy").absoluteString,
                "https://fleetlink.online/privacy",
                host
            )
        }
    }
}
