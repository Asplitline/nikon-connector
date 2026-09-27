import Foundation
import XCTest
@testable import NikonCameraHelper

final class ShootingMetadataTests: XCTestCase {
    func testParsesCommonExifShootingMetadata() {
        let metadata: [AnyHashable: Any] = [
            "{Exif}": [
                "FNumber": 2.8,
                "ExposureBiasValue": -0.333,
                "FocalLength": 70,
                "ISOSpeedRatings": [400],
                "ExposureTime": 0.002,
                "UserComment": "keeper frame"
            ]
        ]

        let result = ShootingMetadata.from(metadata)

        XCTAssertEqual(result.aperture, "f/2.8")
        XCTAssertEqual(result.exposureCompensation, "-0.3 EV")
        XCTAssertEqual(result.focalLength, "70 mm")
        XCTAssertEqual(result.iso, 400)
        XCTAssertEqual(result.shutterSpeed, "1/500")
        XCTAssertEqual(result.comment, "keeper frame")
    }

    func testParsesTopLevelStringMetadataWhenExifGroupIsMissing() {
        let metadata: [AnyHashable: Any] = [
            "FNumber": "5.6",
            "ExposureBiasValue": "0",
            "FocalLength": "35",
            "PhotographicSensitivity": "200",
            "ExposureTime": "0.003125",
            "ImageDescription": "wide establishing"
        ]

        let result = ShootingMetadata.from(metadata)

        XCTAssertEqual(result.aperture, "f/5.6")
        XCTAssertEqual(result.exposureCompensation, "0 EV")
        XCTAssertEqual(result.focalLength, "35 mm")
        XCTAssertEqual(result.iso, 200)
        XCTAssertEqual(result.shutterSpeed, "1/320")
        XCTAssertEqual(result.comment, "wide establishing")
    }

    func testNormalizesNikonFocusAreaFromAfImageCoordinates() throws {
        let metadata: [AnyHashable: Any] = [
            "{MakerNikon}": [
                "AFImageWidth": 6048,
                "AFImageHeight": 4024,
                "AFAreaXPosition": 3024,
                "AFAreaYPosition": 2012,
                "AFAreaWidth": 504,
                "AFAreaHeight": 336
            ]
        ]

        let result = ShootingMetadata.from(metadata)

        let focusOverlay = try XCTUnwrap(result.focusOverlay)
        XCTAssertEqual(focusOverlay.x, 0.458333, accuracy: 0.000001)
        XCTAssertEqual(focusOverlay.y, 0.45825, accuracy: 0.000001)
        XCTAssertEqual(focusOverlay.width, 0.083333, accuracy: 0.000001)
        XCTAssertEqual(focusOverlay.height, 0.083499, accuracy: 0.000001)
        XCTAssertEqual(focusOverlay.source, "nikon-maker-notes")
    }

    func testReadsFocusAreaFromNikonMakerNoteGroup() throws {
        let metadata: [AnyHashable: Any] = [
            "{Nikon}": [
                "AFImageWidth": 6048,
                "AFImageHeight": 4024,
                "AFAreaXPosition": 604,
                "AFAreaYPosition": 402,
                "AFAreaWidth": 302,
                "AFAreaHeight": 201
            ]
        ]

        let result = ShootingMetadata.from(metadata)

        XCTAssertNotNil(result.focusOverlay)
    }

    func testIgnoresNikonFocusAreaWhenCoordinateBasisIsMissing() {
        let metadata: [AnyHashable: Any] = [
            "AFAreaXPosition": 3024,
            "AFAreaYPosition": 2012,
            "AFAreaWidth": 504,
            "AFAreaHeight": 336
        ]

        let result = ShootingMetadata.from(metadata)

        XCTAssertNil(result.focusOverlay)
    }
}
