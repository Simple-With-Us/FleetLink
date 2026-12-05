import XCTest
import UIKit

// Drives the harness's real UIActivityViewController and asserts the FleetLink
// share extension is selectable in the actual system sheet and that its
// ShareViewController loads for each input type (FL-80).
// Needs the harness app launched with the `share-inputs` argument.
final class SheetProofTests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    private func shoot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func findFleetLink(in app: XCUIApplication, timeout: TimeInterval = 10) -> XCUIElement? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            for query in [app.buttons, app.cells, app.staticTexts, app.otherElements] as [XCUIElementQuery] {
                let el = query["FleetLink"]
                // Only a hittable element can be tapped; returning a
                // non-hittable match masks a missing/offscreen activity as a
                // "failed to synthesize event" tap error, so keep polling.
                if el.exists && el.isHittable { return el }
            }
            // Keep scrolling for the whole timeout: a three-swipe budget is
            // consumed in the first seconds and then deeper activities are
            // falsely reported absent from a static list.
            let cv = app.collectionViews.firstMatch
            if cv.exists && cv.isHittable && !cv.frame.isEmpty {
                cv.swipeLeft()
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.6))
        }
        return nil
    }

    private func prove(button: String, tag: String) {
        let app = XCUIApplication()
        app.launchArguments = ["share-inputs"]
        app.launch()
        let trigger = app.buttons[button]
        XCTAssertTrue(trigger.waitForExistence(timeout: 10), "harness button \(button) missing")
        trigger.tap()
        guard let fl = findFleetLink(in: app, timeout: 30) else {
            shoot("sheet-\(tag)-nofleetlink")
            XCTFail("FleetLink activity not found in the share sheet for \(tag)")
            return
        }
        shoot("sheet-\(tag)-fleetlink-visible")
        fl.tap()
        let preview = app.staticTexts["share.preview"]
        XCTAssertTrue(preview.waitForExistence(timeout: 75), "ShareViewController preview did not load for \(tag)")
        shoot("extension-\(tag)-loaded")
        let cancel = app.buttons["Cancel"]
        if cancel.waitForExistence(timeout: 3) { cancel.tap() }
        app.terminate()
    }

    func testSheetPhoto() { prove(button: "Share Photo", tag: "photo") }
    func testSheetFile() { prove(button: "Share File", tag: "file") }
    func testSheetText() { prove(button: "Share Text", tag: "text") }
    func testSheetURL() { prove(button: "Share URL", tag: "url") }
    func testSheetBinaryFile() { prove(button: "Share Binary", tag: "binary") }
    func testSheetMixedItems() { prove(button: "Share Mixed", tag: "mixed") }
}



final class SheetProofAuthedTests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    private func shoot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name; shot.lifetime = .keepAlways; add(shot)
    }

    // Requires a Debug + FLEETLINK_SHARE_FIXTURE build of app+extension.
    // Seeds ONLY the synthetic fixture credential via the main app's own
    // production ShareSession.save path (--seed-share-fixture). The extension
    // is then fail-closed to synthetic responses - no URLSession, no upload.
    func testSheetPhotoFixturePreviewCreateCopy() {
        proveFixture(button: "Share Photo", parts: ["1 item"], chooseTeam: true)
    }

    func testSheetMixedFixturePreviewCreateCopy() {
        // UIKit can reorder URLs and documents before passing them to the extension.
        proveFixture(button: "Share Mixed", parts: ["2 items", "address-", "fixture.custombinary"])
    }

    func testSheetLinkFixturePreviewCreateCopy() {
        proveFixture(button: "Share URL", parts: ["Web address:", "https://example.com/share-fixture"])
    }

    private func proveFixture(button: String, parts: [String], chooseTeam: Bool = false) {
        let main = XCUIApplication(bundleIdentifier: "online.fleetlink.ios")
        main.launchArguments = ["--seed-share-fixture"]
        main.launch()
        XCTAssertTrue(
            main.wait(for: .runningForeground, timeout: 15),
            "Fixture seeding requires the FleetLink app and extension built and installed in Debug with -DFLEETLINK_SHARE_FIXTURE; the FleetLinkQualification scheme installs only FleetLinkHarness, so install the app before running this class."
        )
        // Seeding runs in .task after first render; a fixed sleep could
        // terminate the app before ShareSession.save lands, so poll the
        // deterministic readiness marker the fixture build raises instead.
        if !main.staticTexts["fixture.seeded"].waitForExistence(timeout: 20) {
            let failed = main.staticTexts["fixture.seedfailed"]
            XCTFail(failed.exists
                ? "fixture seed failed at stage: " + failed.label
                : "fixture seed marker never appeared and no failure stage was reported; ShareSession.save may not have completed")
            return
        }
        main.terminate()

        let app = XCUIApplication()
        app.launchArguments = ["share-inputs"]
        app.launch()
        let trigger = app.buttons[button]
        XCTAssertTrue(trigger.waitForExistence(timeout: 10))
        trigger.tap()
        let helper = SheetProofTests()
        guard let fl = helper.findFleetLink(in: app, timeout: 30) else {
            shoot("fixture-sheet-nofleetlink")
            print("SHEET-DEBUG buttons: \(app.buttons.allElementsBoundByIndex.map { $0.label })")
            print("SHEET-DEBUG cells: \(app.cells.allElementsBoundByIndex.map { $0.label })")
            XCTFail("FleetLink activity not found (fixture)")
            return
        }
        fl.tap()
        let preview = app.staticTexts["share.preview"]
        XCTAssertTrue(preview.waitForExistence(timeout: 75), "ShareViewController preview did not load for \(button)")
        // The placeholder "Preparing Preview…" exists before the extension
        // resolves; wait for a resolved label so the signed-out gate
        // assertion below is meaningful instead of passing on the placeholder.
        let previewResolved = NSPredicate(format: "label != %@", "Preparing Preview…")
        let resolution = XCTNSPredicateExpectation(predicate: previewResolved, object: preview)
        XCTAssertEqual(XCTWaiter.wait(for: [resolution], timeout: 20), .completed, "preview never resolved: \(preview.label)")
        XCTAssertFalse(preview.label.contains("sign in"), "unexpected signed-out gate: \(preview.label)")
        for part in parts {
            XCTAssertTrue(preview.label.contains(part), "missing \(part) in preview: \(preview.label)")
        }
        shoot("fixture-personal-preview")

        if chooseTeam {
            let teamSegment = app.buttons["Team"]
            XCTAssertTrue(teamSegment.waitForExistence(timeout: 5))
            teamSegment.tap()
            let choose = app.buttons["Choose Team"]
            XCTAssertTrue(choose.waitForExistence(timeout: 10))
            choose.tap()
            let fixtureTeam = app.buttons["Fixture Team"]
            XCTAssertTrue(fixtureTeam.waitForExistence(timeout: 6))
            fixtureTeam.tap()
            shoot("fixture-team-selected")
        }

        let create = app.buttons["share.post"]
        XCTAssertTrue(create.waitForExistence(timeout: 6))
        XCTAssertTrue(create.isEnabled, "Create link disabled: \(preview.label)")
        create.tap()
        let completed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "Copy Link"), object: create)
        XCTAssertEqual(XCTWaiter.wait(for: [completed], timeout: 20), .completed, "no Copy link UI: \(preview.label)")
        XCTAssertTrue(preview.label.contains("example.invalid"), "result not the fixture link: \(preview.label)")
        shoot("fixture-create-result-copy-ui")
        // Exercise the extension's copy branch itself: tapping Copy link must
        // confirm and put the fixture link on the pasteboard.
        create.tap()
        // The Copied retitle is the copy-branch assertion: the extension sets
        // it only after writing the pasteboard, and a cross-process pasteboard
        // read from this runner is gated by the iOS 16+ paste prompt, which
        // would report a false nil.
        XCTAssertEqual(create.label, "Copied", "copy branch did not confirm: \(preview.label)")
        app.buttons["Done"].tap()
        app.terminate()

        // The fixture seed overwrote the single shared keychain credential.
        // Relaunch the app without the seed flag so SessionManager.init() ->
        // syncShareSession() restores the app's own credential (or clears the
        // fixture one when signed out) before any later real share sends it.
        let restore = XCUIApplication(bundleIdentifier: "online.fleetlink.ios")
        restore.launch()
        XCTAssertTrue(restore.wait(for: .runningForeground, timeout: 15),
                      "app relaunch for credential restore failed")
        restore.terminate()
    }
}
