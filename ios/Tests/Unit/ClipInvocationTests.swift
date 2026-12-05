import XCTest
@testable import FleetLink

final class ClipInvocationTests: XCTestCase {
    func testAcceptsHTTPSShareLinksOnBothHosts() throws {
        for address in [
            "https://fleetlink.online/brief",
            "https://FLEETLINK.APP/brief/notes%20and%20plans.md?raw=1#summary",
            "https://brief.fleetlink.online/",
            "https://brief.fleetlink.app/notes.md"
        ] {
            let url = try XCTUnwrap(URL(string: address))
            XCTAssertTrue(FleetLinkArtifactURL.isClipShare(url), address)
        }
    }

    func testRejectsHomepagesAndUntrustedOrigins() throws {
        for address in [
            "https://fleetlink.online",
            "https://fleetlink.app/#iphone",
            "http://fleetlink.online/brief",
            "https://fleetlink.online.example.com/brief",
            "https://api.fleetlink.online/",
            "https://other.brief.fleetlink.online/",
            "https://example.com/fleetlink.app/brief",
            "https://fleetlink.app:443/brief",
            "https://user@fleetlink.app/brief",
            "file:///brief"
        ] {
            let url = try XCTUnwrap(URL(string: address))
            XCTAssertFalse(FleetLinkArtifactURL.isClipShare(url), address)
        }
    }

    @MainActor
    func testInvalidInvocationOffersRecoveryWithoutARetryURL() async throws {
        let loader = ArtifactLoader()
        let url = try XCTUnwrap(URL(string: "https://example.com/brief"))

        await loader.openClipLink(url)
        await loader.retry()

        XCTAssertNil(loader.requestedURL)
        guard case .invalidClipLink = loader.state else {
            XCTFail("Expected an invalid link state")
            return
        }
    }
}
