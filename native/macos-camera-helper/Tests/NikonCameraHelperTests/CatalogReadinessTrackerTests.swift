import XCTest
@testable import NikonCameraHelper

final class CatalogReadinessTrackerTests: XCTestCase {
    func testReconnectedCameraWaitsForItsOwnCatalog() {
        var tracker = CatalogReadinessTracker()
        tracker.beginSessionOpen(for: "A")
        tracker.markFinished(for: "A")
        tracker.markRemoved(for: "A")

        tracker.beginSessionOpen(for: "A")

        XCTAssertTrue(tracker.isWaiting(for: "A"))
        XCTAssertFalse(tracker.isFinished(for: "A"))
    }

    func testSecondCameraWaitsForItsOwnCatalog() {
        var tracker = CatalogReadinessTracker()
        tracker.beginSessionOpen(for: "A")
        tracker.markFinished(for: "A")

        tracker.beginSessionOpen(for: "B")

        XCTAssertTrue(tracker.isWaiting(for: "B"))
        XCTAssertTrue(tracker.isFinished(for: "A"))
    }

    func testCatalogOfAnotherCameraDoesNotFinishWaitingCamera() {
        var tracker = CatalogReadinessTracker()
        tracker.beginSessionOpen(for: "A")
        tracker.beginSessionOpen(for: "B")

        tracker.markFinished(for: "A")

        XCTAssertTrue(tracker.isWaiting(for: "B"))
    }

    func testRemovedCameraStopsWaiting() {
        var tracker = CatalogReadinessTracker()
        tracker.beginSessionOpen(for: "A")

        tracker.markRemoved(for: "A")

        XCTAssertFalse(tracker.isWaiting(for: "A"))
    }

    func testFailedSessionOpenStopsWaiting() {
        var tracker = CatalogReadinessTracker()
        tracker.beginSessionOpen(for: "A")

        tracker.markFinished(for: "A")

        XCTAssertFalse(tracker.isWaiting(for: "A"))
        XCTAssertTrue(tracker.isFinished(for: "A"))
    }
}
