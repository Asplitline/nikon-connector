import Foundation
import XCTest
@testable import NikonCameraHelper

final class PreviewCacheFingerprintTests: XCTestCase {
    private let directory = URL(fileURLWithPath: "/tmp/nikon-cache", isDirectory: true)
    private let shotAt = Date(timeIntervalSince1970: 1_780_000_000)

    func testDifferentFileReusingTheSameHandleGetsADifferentCacheEntry() {
        let beforeFormat = paths(handle: 42, name: "DSC_0001.NEF", size: 41_000_000, date: shotAt)
        let afterFormat = paths(handle: 42, name: "DSC_0001.NEF", size: 38_500_000, date: shotAt.addingTimeInterval(86_400))

        XCTAssertNotEqual(beforeFormat.thumbnailURL, afterFormat.thumbnailURL)
        XCTAssertNotEqual(beforeFormat.displayPreviewURL, afterFormat.displayPreviewURL)
        XCTAssertNotEqual(
            beforeFormat.originalPreviewURL(forExtension: "nef"),
            afterFormat.originalPreviewURL(forExtension: "nef")
        )
    }

    func testSameSizeButDifferentCaptureTimeGetsADifferentCacheEntry() {
        let first = paths(handle: 7, name: "DSC_0007.JPG", size: 9_000_000, date: shotAt)
        let second = paths(handle: 7, name: "DSC_0007.JPG", size: 9_000_000, date: shotAt.addingTimeInterval(1))

        XCTAssertNotEqual(first.thumbnailURL, second.thumbnailURL)
    }

    func testSameFileKeepsAStableCacheEntryAcrossSessions() {
        let first = paths(handle: 7, name: "DSC_0007.JPG", size: 9_000_000, date: shotAt)
        let second = paths(handle: 7, name: "DSC_0007.JPG", size: 9_000_000, date: shotAt)

        XCTAssertEqual(first.thumbnailURL, second.thumbnailURL)
    }

    func testFileWithoutHandleIsKeyedByNameAndFingerprint() {
        let first = paths(handle: 0, name: "DSC_0001.JPG", size: 1, date: nil)
        let other = paths(handle: 0, name: "DSC_0002.JPG", size: 1, date: nil)

        XCTAssertNotEqual(first.thumbnailURL, other.thumbnailURL)
    }

    func testRatingUsesTheRequestedCacheDirectory() {
        XCTAssertEqual(
            PreviewCacheDirectory.resolve(requested: "/app/cache/photo-previews", lastUsed: nil)?.path,
            "/app/cache/photo-previews"
        )
    }

    func testRatingFallsBackToTheLastCacheDirectoryUsedBySession() {
        XCTAssertEqual(
            PreviewCacheDirectory.resolve(requested: nil, lastUsed: directory)?.path,
            directory.path
        )
    }

    func testRatingWithoutAnyKnownCacheDirectoryDoesNotGuess() {
        XCTAssertNil(PreviewCacheDirectory.resolve(requested: nil, lastUsed: nil))
        XCTAssertNil(PreviewCacheDirectory.resolve(requested: "", lastUsed: nil))
    }

    private func paths(handle: UInt32, name: String, size: Int64, date: Date?) -> PreviewCachePaths {
        PreviewCachePaths.forCameraFile(
            cameraId: "Nikon Z6III",
            ptpObjectHandle: handle,
            fileName: name,
            fileSize: size,
            creationDate: date,
            cacheDirectory: directory
        )
    }
}

final class SetRatingRequestTests: XCTestCase {
    func testSetRatingRequestCarriesOptionalCacheDir() throws {
        let withCacheDir = try decode(#"{"id":1,"cmd":"set-rating","cameraId":"c","photoId":"c:42","rating":3,"cacheDir":"/app/cache"}"#)
        let withoutCacheDir = try decode(#"{"id":2,"cmd":"set-rating","cameraId":"c","photoId":"c:42","rating":3}"#)

        guard case let .setRating(_, _, _, cacheDir) = withCacheDir,
              case let .setRating(_, _, _, missing) = withoutCacheDir else {
            return XCTFail("expected set-rating commands")
        }
        XCTAssertEqual(cacheDir, "/app/cache")
        XCTAssertNil(missing)
    }

    private func decode(_ json: String) throws -> Command {
        try Command.from(request: JSONDecoder().decode(HelperRequest.self, from: Data(json.utf8)))
    }
}
