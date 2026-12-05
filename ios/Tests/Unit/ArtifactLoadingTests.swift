import XCTest
@testable import FleetLink

final class ArtifactLoadingTests: XCTestCase {

    // MARK: Password header policy (item 1)

    func testPasswordAttachedOnlyToFleetLinkHTTPSOrigins() {
        let allowed = [
            "https://fleetlink.online/abc/file.txt",
            "https://fleetlink.app/abc",
            "https://FLEETLINK.ONLINE/abc?x=1",
            "https://brief.fleetlink.online/file.txt",
            "https://brief.fleetlink.app/"
        ]
        for value in allowed {
            XCTAssertTrue(
                PasswordHeaderPolicy.shouldAttachPassword(to: URL(string: value)!, password: "secret"),
                value
            )
        }
    }

    func testPasswordWithheldFromOtherHostsAndSchemes() {
        let denied = [
            "https://example.com/abc/file.txt",
            "http://fleetlink.online/abc/file.txt",
            "https://fleetlink.online.attacker.invalid/abc",
            "https://attacker.invalid/fleetlink.online",
            "https://api.fleetlink.online/abc",
            "https://extra.brief.fleetlink.online/abc",
            "https://fleetlink.app.evil.test/abc",
            "https://fleetlink.online:444/abc",
            "https://user@fleetlink.online/abc"
        ]
        for value in denied {
            XCTAssertFalse(
                PasswordHeaderPolicy.shouldAttachPassword(to: URL(string: value)!, password: "secret"),
                value
            )
        }
    }

    func testPasswordWithheldWhenEmptyOrMissing() {
        let url = URL(string: "https://fleetlink.online/abc")!
        XCTAssertFalse(PasswordHeaderPolicy.shouldAttachPassword(to: url, password: nil))
        XCTAssertFalse(PasswordHeaderPolicy.shouldAttachPassword(to: url, password: ""))
    }

    // MARK: Directory listing parser (item 5)

    private let base = URL(string: "https://fleetlink.online/share/")!

    func testParserResolvesRelativeHrefsAndDecodesEntities() {
        let html = #"<a class="file-link" href="notes/todo.md">todo.md <span class="file-size">2 KB</span></a>"#
            + #"<a class="file-link" href="fish &amp; chips.txt">Fish &amp; Chips</a>"#
        let items = DirectoryListingParser.parse(html: html, baseURL: base)
        XCTAssertEqual(items.count, 2)
        XCTAssertEqual(items.first?.url.absoluteString, "https://fleetlink.online/share/notes/todo.md")
        XCTAssertEqual(items.first?.size, 2048)
        XCTAssertEqual(items.last?.name, "Fish & Chips")
    }

    func testParserDeduplicatesByAbsoluteURL() {
        let html = #"<a class="file-link" href="a.txt">a.txt</a>"#
            + #"<a class="file-link" href="./a.txt">a.txt again</a>"#
            + #"<a class="file-link" href="/share/a.txt">a.txt once more</a>"#
        let items = DirectoryListingParser.parse(html: html, baseURL: base)
        XCTAssertEqual(items.map(\.name), ["a.txt"])
    }

    func testParserResolvesAbsoluteAndNestedRelativeHrefs() {
        let html = #"<a class="file-link" href="https://fleetlink.app/other/x.png">x.png</a>"#
            + #"<a class="file-link" href="../up.txt">up.txt</a>"#
            + #"<a class="file-link" href="deep/nested/y.json">y.json</a>"#
        let items = DirectoryListingParser.parse(html: html, baseURL: base)
        XCTAssertEqual(
            items.map(\.url.absoluteString),
            [
                "https://fleetlink.app/other/x.png",
                "https://fleetlink.online/up.txt",
                "https://fleetlink.online/share/deep/nested/y.json"
            ]
        )
    }

    func testParserKeepsOffHostItemsButPolicyWithholdsPassword() {
        let html = #"<a class="file-link" href="https://files.example.net/leak.txt">leak.txt</a>"#
        let items = DirectoryListingParser.parse(html: html, baseURL: base)
        XCTAssertEqual(items.count, 1)
        let url = try! XCTUnwrap(items.first?.url)
        XCTAssertFalse(PasswordHeaderPolicy.shouldAttachPassword(to: url, password: "secret"))
    }

    func testHTMLEntityDecoding() {
        XCTAssertEqual(DirectoryListingParser.decodeHTMLEntities("a &amp; b"), "a & b")
        XCTAssertEqual(DirectoryListingParser.decodeHTMLEntities("&lt;tag&gt; &quot;x&quot;"), "<tag> \"x\"")
        XCTAssertEqual(DirectoryListingParser.decodeHTMLEntities("&#65;&#x42;"), "AB")
        XCTAssertEqual(DirectoryListingParser.decodeHTMLEntities("plain & unknown; tail"), "plain & unknown; tail")
        XCTAssertEqual(DirectoryListingParser.decodeHTMLEntities("no entities"), "no entities")
    }

    // MARK: Web view policy (item 4)

    func testJavaScriptDisabledForSVGOnly() {
        XCTAssertFalse(WebArtifactPolicy.javaScriptEnabled(for: URL(string: "https://fleetlink.online/s/icon.svg")!))
        XCTAssertFalse(WebArtifactPolicy.javaScriptEnabled(for: URL(string: "https://fleetlink.online/s/icon.SVG")!))
        XCTAssertTrue(WebArtifactPolicy.javaScriptEnabled(for: URL(string: "https://fleetlink.online/s/page.md")!))
        XCTAssertTrue(WebArtifactPolicy.javaScriptEnabled(for: URL(string: "https://fleetlink.online/s")!))
    }

    func testWebViewLoadsEachURLOnce() {
        let first = URL(string: "https://fleetlink.online/s/a")!
        let second = URL(string: "https://fleetlink.online/s/b")!
        XCTAssertTrue(WebArtifactPolicy.shouldLoad(requested: first, lastRequested: nil))
        XCTAssertFalse(WebArtifactPolicy.shouldLoad(requested: first, lastRequested: first))
        XCTAssertTrue(WebArtifactPolicy.shouldLoad(requested: second, lastRequested: first))
    }

    // MARK: Image zoom math (item 6)

    func testZoomMathClampsScaleAndOffset() {
        XCTAssertEqual(ImageZoomMath.clampedScale(0.5), 1)
        XCTAssertEqual(ImageZoomMath.clampedScale(9), 5)
        XCTAssertEqual(ImageZoomMath.clampedScale(2.5), 2.5)

        let container = CGSize(width: 200, height: 100)
        let fitted = ImageZoomMath.fittedSize(
            imageSize: CGSize(width: 400, height: 400),
            container: container
        )
        XCTAssertEqual(fitted, CGSize(width: 100, height: 100))

        let clamped = ImageZoomMath.clampedOffset(
            CGSize(width: 999, height: -999),
            container: container,
            content: fitted,
            scale: 3
        )
        XCTAssertEqual(clamped.width, 50)
        XCTAssertEqual(clamped.height, -100)
    }
}
