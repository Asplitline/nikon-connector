import Foundation
import XCTest
@testable import NikonCameraHelper

final class DownloadCompletionRegistryTests: XCTestCase {
    private let first = URL(fileURLWithPath: "/tmp/cache/first.nef")
    private let second = URL(fileURLWithPath: "/tmp/cache/second.nef")

    func testCompletesTheMatchingDownload() {
        var registry = DownloadCompletionRegistry()
        let ok = registry.begin(destination: first)
        XCTAssertNil(registry.complete(token: ok, errorMessage: nil))
        XCTAssertEqual(registry.takeOutcome(for: ok), .succeeded)

        let failing = registry.begin(destination: second)
        XCTAssertNil(registry.complete(token: failing, errorMessage: "io"))
        XCTAssertEqual(registry.takeOutcome(for: failing), .failed("io"))
    }

    func testLateCallbackOfTimedOutDownloadDoesNotCompleteTheNextOne() {
        var registry = DownloadCompletionRegistry()
        let timedOut = registry.begin(destination: first)
        registry.abandon(token: timedOut)
        let next = registry.begin(destination: second)

        _ = registry.complete(token: timedOut, errorMessage: nil)

        XCTAssertNil(registry.outcome(for: next))
    }

    func testLateCallbackOfAbandonedDownloadHandsBackItsFileForCleanup() {
        var registry = DownloadCompletionRegistry()
        let timedOut = registry.begin(destination: first)
        registry.abandon(token: timedOut)

        XCTAssertEqual(registry.complete(token: timedOut, errorMessage: "cancelled"), first)
    }

    func testRetriedDownloadOwnsTheDestinationSoLateCallbackKeepsIt() {
        var registry = DownloadCompletionRegistry()
        let timedOut = registry.begin(destination: first)
        registry.abandon(token: timedOut)
        let retry = registry.begin(destination: first)

        XCTAssertNil(registry.complete(token: timedOut, errorMessage: nil))
        XCTAssertNil(registry.outcome(for: retry))
    }

    func testCallbackWithoutTokenIsIgnored() {
        var registry = DownloadCompletionRegistry()
        let pending = registry.begin(destination: first)

        XCTAssertNil(registry.complete(token: nil, errorMessage: nil))
        XCTAssertNil(registry.outcome(for: pending))
    }
}

extension DownloadCompletionRegistryTests {
    func testAbandonedDownloadIsSettledOnceItsLateCallbackArrives() {
        var registry = DownloadCompletionRegistry()
        let timedOut = registry.begin(destination: first)
        registry.abandon(token: timedOut)
        XCTAssertTrue(registry.isAbandoned(timedOut))

        _ = registry.complete(token: timedOut, errorMessage: "cancelled")

        XCTAssertFalse(registry.isAbandoned(timedOut))
    }
}
