import Foundation

struct ShootingMetadata: Equatable {
    let aperture: String?
    let exposureCompensation: String?
    let focusOverlay: FocusOverlay?
    let focalLength: String?
    let iso: Int?
    let shutterSpeed: String?
    let comment: String?

    static func from(_ metadata: [AnyHashable: Any]?) -> ShootingMetadata {
        let exif = nestedDictionary(named: "{Exif}", in: metadata) ?? metadata
        let makerNotes =
            nestedDictionary(named: "{MakerNikon}", in: metadata) ??
            nestedDictionary(named: "MakerNikon", in: metadata) ??
            nestedDictionary(named: "{Nikon}", in: metadata) ??
            nestedDictionary(named: "Nikon", in: metadata) ??
            nestedDictionary(named: "{MakerNotes}", in: metadata) ??
            nestedDictionary(named: "MakerNotes", in: metadata) ??
            metadata
        let aperture = numberValue(for: "FNumber", in: exif).map { "f/\(formatDecimal($0))" }
        let focalLength = numberValue(for: "FocalLength", in: exif).map { "\(formatDecimal($0)) mm" }
        let iso = isoValue(in: exif)
        let shutterSpeed = numberValue(for: "ExposureTime", in: exif).map(formatExposureTime)
        let exposureCompensation = numberValue(for: "ExposureBiasValue", in: exif).map {
            "\(formatSignedDecimal($0)) EV"
        }
        let focusOverlay = focusOverlay(in: makerNotes)
        let comment = stringValue(
            for: ["UserComment", "ImageDescription", "Caption", "Description"],
            in: exif,
            fallback: metadata
        )

        return ShootingMetadata(
            aperture: aperture,
            exposureCompensation: exposureCompensation,
            focusOverlay: focusOverlay,
            focalLength: focalLength,
            iso: iso,
            shutterSpeed: shutterSpeed,
            comment: comment
        )
    }

    private static func nestedDictionary(
        named name: String,
        in metadata: [AnyHashable: Any]?
    ) -> [AnyHashable: Any]? {
        metadata?[name] as? [AnyHashable: Any]
    }

    private static func isoValue(in metadata: [AnyHashable: Any]?) -> Int? {
        if let ratings = metadata?["ISOSpeedRatings"] as? [Any],
           let first = ratings.first {
            return intValue(first)
        }
        return intValue(metadata?["ISOSpeedRatings"] ?? metadata?["PhotographicSensitivity"])
    }

    private static func numberValue(for key: String, in metadata: [AnyHashable: Any]?) -> Double? {
        guard let value = metadata?[key] else {
            return nil
        }

        if let number = value as? NSNumber {
            return number.doubleValue
        }
        if let text = value as? String {
            return Double(text)
        }
        return nil
    }

    private static func focusOverlay(in metadata: [AnyHashable: Any]?) -> FocusOverlay? {
        guard
            let imageWidth = positiveNumberValue(
                for: ["AFImageWidth", "AF Image Width"],
                in: metadata
            ),
            let imageHeight = positiveNumberValue(
                for: ["AFImageHeight", "AF Image Height"],
                in: metadata
            ),
            let centerX = numberValue(
                for: ["AFAreaXPosition", "AF Area X Position"],
                in: metadata
            ),
            let centerY = numberValue(
                for: ["AFAreaYPosition", "AF Area Y Position"],
                in: metadata
            ),
            let areaWidth = positiveNumberValue(
                for: ["AFAreaWidth", "AF Area Width"],
                in: metadata
            ),
            let areaHeight = positiveNumberValue(
                for: ["AFAreaHeight", "AF Area Height"],
                in: metadata
            )
        else {
            return nil
        }

        let x = clampedUnit((centerX - (areaWidth / 2)) / imageWidth)
        let y = clampedUnit((centerY - (areaHeight / 2)) / imageHeight)
        let width = clampedUnit(areaWidth / imageWidth)
        let height = clampedUnit(areaHeight / imageHeight)

        guard width > 0, height > 0 else {
            return nil
        }

        return FocusOverlay(
            x: x,
            y: y,
            width: width,
            height: height,
            source: "nikon-maker-notes"
        )
    }

    private static func positiveNumberValue(
        for keys: [String],
        in metadata: [AnyHashable: Any]?
    ) -> Double? {
        guard let value = numberValue(for: keys, in: metadata), value > 0 else {
            return nil
        }
        return value
    }

    private static func numberValue(
        for keys: [String],
        in metadata: [AnyHashable: Any]?
    ) -> Double? {
        for key in keys {
            if let value = numberValue(for: key, in: metadata) {
                return value
            }
        }
        return nil
    }

    private static func clampedUnit(_ value: Double) -> Double {
        min(1, max(0, value))
    }

    private static func intValue(_ value: Any?) -> Int? {
        if let number = value as? NSNumber {
            return number.intValue
        }
        if let text = value as? String {
            return Int(text)
        }
        return nil
    }

    private static func stringValue(
        for keys: [String],
        in metadata: [AnyHashable: Any]?,
        fallback: [AnyHashable: Any]?
    ) -> String? {
        for dictionary in [metadata, fallback] {
            for key in keys {
                guard let value = dictionary?[key] else { continue }
                let text: String?
                if let string = value as? String {
                    text = string
                } else if let data = value as? Data {
                    text = String(data: data, encoding: .utf8)
                } else {
                    text = nil
                }

                if let text = text?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !text.isEmpty {
                    return text
                }
            }
        }
        return nil
    }

    private static func formatDecimal(_ value: Double) -> String {
        if value.rounded() == value {
            return String(Int(value))
        }
        return String(format: "%.1f", value).replacingOccurrences(of: ".0", with: "")
    }

    private static func formatSignedDecimal(_ value: Double) -> String {
        if value == 0 {
            return "0"
        }
        let prefix = value > 0 ? "+" : ""
        return "\(prefix)\(formatDecimal(value))"
    }

    private static func formatExposureTime(_ seconds: Double) -> String {
        guard seconds > 0 else {
            return ""
        }
        if seconds < 1 {
            return "1/\(Int((1 / seconds).rounded()))"
        }
        return "\(formatDecimal(seconds))s"
    }
}
