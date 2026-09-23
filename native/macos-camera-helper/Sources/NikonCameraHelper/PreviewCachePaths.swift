import Foundation

struct PreviewCachePaths {
    let thumbnailURL: URL
    let displayPreviewURL: URL
    private let cacheDirectory: URL
    private let cacheKey: String

    init(cameraId: String, fileIdentifier: String, cacheDirectory: URL) {
        let cacheKey = Self.safeFileComponent("\(cameraId)-\(fileIdentifier)")
        self.cacheDirectory = cacheDirectory
        self.cacheKey = cacheKey
        thumbnailURL = cacheDirectory.appendingPathComponent("\(cacheKey)-thumb.jpg")
        displayPreviewURL = cacheDirectory.appendingPathComponent("\(cacheKey)-display-preview.jpg")
    }

    func existingThumbnailPath() -> String {
        FileManager.default.fileExists(atPath: thumbnailURL.path) ? thumbnailURL.path : ""
    }

    func existingDisplayPreviewPath() -> String {
        FileManager.default.fileExists(atPath: displayPreviewURL.path) ? displayPreviewURL.path : ""
    }

    func originalPreviewURL(forExtension fileExtension: String) -> URL {
        let normalizedExtension = fileExtension
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
            .lowercased()
        return cacheDirectory.appendingPathComponent("\(cacheKey)-original-preview.\(normalizedExtension)")
    }

    private static func safeFileComponent(_ identifier: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        let component = identifier
            .components(separatedBy: allowed.inverted)
            .filter { !$0.isEmpty }
            .joined(separator: "-")
        let readablePrefix = component.isEmpty ? "photo" : String(component.prefix(48))
        let encodedIdentifier = Data(identifier.utf8)
            .base64EncodedString()
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "=", with: "")
        return "\(readablePrefix)-\(encodedIdentifier)"
    }
}

extension PreviewCachePaths {
    // 句柄在换卡/格式化/删除后会被复用，键里带上文件大小与拍摄时间，
    // 不同的照片即使句柄相同也落到不同的缓存文件
    static func forCameraFile(
        cameraId: String,
        ptpObjectHandle: UInt32,
        fileName: String,
        fileSize: Int64,
        creationDate: Date?,
        cacheDirectory: URL
    ) -> PreviewCachePaths {
        let identifier = ptpObjectHandle == 0 ? fileName : String(ptpObjectHandle)
        let capturedAt = creationDate.map { String(Int64($0.timeIntervalSince1970)) } ?? "none"
        return PreviewCachePaths(
            cameraId: cameraId,
            fileIdentifier: "\(identifier)-s\(fileSize)-t\(capturedAt)",
            cacheDirectory: cacheDirectory
        )
    }
}

enum PreviewCacheDirectory {
    // set-rating 请求可能不带 cacheDir（当前 Rust 端就不带），此时退回本会话最近用过的缓存目录；
    // 两者都没有就不查缓存，绝不去猜临时目录
    static func resolve(requested: String?, lastUsed: URL?) -> URL? {
        if let requested, !requested.isEmpty {
            return URL(fileURLWithPath: requested, isDirectory: true)
        }
        return lastUsed
    }
}
