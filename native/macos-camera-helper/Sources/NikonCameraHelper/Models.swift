import Foundation

struct CameraDevice: Codable {
    let id: String
    let name: String
    let model: String
    let connection: String
}

struct CameraPhoto: Codable {
    let id: String
    let cameraId: String
    let fileName: String
    let capturedAt: String
    var rating: Int
    let fileType: String
    let width: Int
    let height: Int
    let sizeMb: Double
    let previewUrl: String
    let thumbnailUrl: String
    let objectHandle: String?
    let storageId: String?
    let canDownloadOriginal: Bool?
    let hasEmbeddedPreview: Bool?
    let aperture: String?
    let exposureCompensation: String?
    let focalLength: String?
    let iso: Int?
    let shutterSpeed: String?
    var comment: String?
    let focusOverlay: FocusOverlay?
}

struct FocusOverlay: Codable, Equatable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let source: String
}

struct CommandError: Codable {
    let error: String
}

struct CachedPhotoPreview: Codable {
    let photoId: String
    let previewUrl: String
    let thumbnailUrl: String
}

struct PhotoShootingMetadata: Codable {
    let photoId: String
    let aperture: String?
    let comment: String?
    let exposureCompensation: String?
    let focalLength: String?
    let iso: Int?
    let shutterSpeed: String?
}

struct ExportPhotosSummary: Codable {
    let copied: Int
    let skipped: Int
    let failed: Int
}
