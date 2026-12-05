import XCTest
@testable import FleetLink

final class SessionFenceTests: XCTestCase {
    func testRefreshAppliesWhenGenerationAndTokenAreUnchanged() {
        XCTAssertTrue(SessionFence.shouldApplyRefresh(
            capturedGeneration: 3, currentGeneration: 3,
            capturedToken: "token-a", currentToken: "token-a"
        ))
    }

    func testLateRefreshAfterSignOutDoesNotApply() {
        // Sign-out bumps the generation and clears the token.
        XCTAssertFalse(SessionFence.shouldApplyRefresh(
            capturedGeneration: 3, currentGeneration: 4,
            capturedToken: "token-a", currentToken: nil
        ))
    }

    func testRefreshForReplacedTokenDoesNotApply() {
        // Adopting a new token bumps the generation and changes the token.
        XCTAssertFalse(SessionFence.shouldApplyRefresh(
            capturedGeneration: 3, currentGeneration: 4,
            capturedToken: "token-a", currentToken: "token-b"
        ))
        // Even at the same generation, a different stored token wins.
        XCTAssertFalse(SessionFence.shouldApplyRefresh(
            capturedGeneration: 3, currentGeneration: 3,
            capturedToken: "token-a", currentToken: "token-b"
        ))
    }

    func testOlderRefreshLosesToNewerRefresh() {
        XCTAssertFalse(SessionFence.shouldApplyRefresh(
            capturedGeneration: 2, currentGeneration: 3,
            capturedToken: "token-a", currentToken: "token-a"
        ))
    }
}
