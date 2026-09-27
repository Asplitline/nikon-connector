import Foundation
import ImageCaptureCore

final class ImageCaptureCameraStore: NSObject, ICDeviceBrowserDelegate, ICCameraDeviceDelegate, ICCameraDeviceDownloadDelegate {
    private let browser = ICDeviceBrowser()
    private var cameraDevices: [ICCameraDevice] = []
    private var initialScanFinished = false
    private var catalogReadiness = CatalogReadinessTracker()
    private var downloads = DownloadCompletionRegistry()
    // set-rating 请求可能不带 cacheDir，退回本会话最近一次用过的缓存目录
    private var lastCacheDirectory: URL?
    private var ratingTransactionId: UInt32 = 1

    // 常驻模式下浏览器与相机会话跨请求复用：设备扫描（实测占满整个 timeout，
    // 3~8s）与「打开会话 + 等目录」只在首次请求时付一次。
    // 一次性 argv 模式不开这个开关，行为与改造前完全一致。
    private var keepsSessionAlive = false
    private var browserRunning = false

    // 由 Daemon 在启动时调用，声明本进程要长期持有浏览器与会话
    func enablePersistentSession() {
        keepsSessionAlive = true
        log("persistent session enabled")
    }

    // 进程退出前收尾：关掉仍然打开的会话并停掉浏览器
    func shutdown() {
        for camera in cameraDevices where camera.hasOpenSession {
            camera.requestCloseSession()
        }
        keepsSessionAlive = false
        stopBrowser()
        log("store shutdown")
    }

    func listCameras(timeout: TimeInterval) -> [CameraDevice] {
        log("list-cameras started timeout=\(timeout)s")
        startBrowser(timeout: timeout)
        defer { stopBrowser() }

        let cameras = cameraDevices
            .map { device in
                CameraDevice(
                    id: device.persistentIDString ?? device.uuidString ?? device.name ?? "Nikon Camera",
                    name: device.name ?? "Nikon Camera",
                    model: device.productKind ?? "Unknown",
                    connection: "image_capture"
                )
            }
            .sorted { lhs, rhs in
                isNikonOrZ6(lhs) && !isNikonOrZ6(rhs)
            }
        log("list-cameras finished count=\(cameras.count)")
        for camera in cameras {
            log("camera id=\(camera.id) name=\(camera.name) model=\(camera.model) connection=\(camera.connection)")
        }
        return cameras
    }

    func listPhotos(cameraId: String, cacheDir: String, timeout: TimeInterval) -> [CameraPhoto] {
        log("list-photos started cameraId=\(cameraId) cacheDir=\(cacheDir) timeout=\(timeout)s")
        startBrowser(timeout: timeout)
        defer { stopBrowser() }

        guard let camera = cameraDevices.first(where: { cameraIdentifier(for: $0) == cameraId }) else {
            log("list-photos camera not found cameraId=\(cameraId) available=\(cameraDevices.map { cameraIdentifier(for: $0) })")
            return []
        }

        openSessionIfNeeded(camera, timeout: timeout)

        let cacheURL = URL(fileURLWithPath: cacheDir, isDirectory: true)
        lastCacheDirectory = cacheURL
        let items = readableItems(for: camera)
        let files = cameraFiles(in: items)
        log("list-photos catalogFinished=\(catalogReadiness.isFinished(for: cameraId)) contentItems=\((camera.contents ?? []).count) mediaFiles=\((camera.mediaFiles ?? []).count) supportedFiles=\(files.count)")
        logCameraState(camera, context: "list-photos-after-catalog")
        let shootingMetadata = shootingMetadataByFile(
            files: files,
            timeout: min(2.0, max(0.5, timeout / 4.0))
        )
        let cameraComments = commentsByFile(
            files: files,
            from: camera,
            timeout: min(2.0, max(0.5, timeout / 4.0))
        )
        let cachedImages = InitialCatalogLoadPolicy.shouldWarmCameraImages
            ? cacheImages(
                for: files,
                from: camera,
                cameraId: cameraId,
                in: cacheURL,
                previewPhotoIds: [],
                previewFilesByPhotoId: [:],
                timeout: timeout
            )
            : existingCachedImages(for: files, cameraId: cameraId, in: cacheURL)
        let photos = flatten(
            items: items,
            cameraId: cameraId,
            shootingMetadata: shootingMetadata,
            cameraComments: cameraComments,
            cachedImages: cachedImages
        )
        closeSessionIfNeeded(camera)
        log("list-photos finished photoCount=\(photos.count)")
        return photos
    }

    func cachePhotoPreview(
        cameraId: String,
        photoId: String,
        cacheDir: String,
        timeout: TimeInterval
    ) -> CachedPhotoPreview {
        cachePhotoPreviews(
            cameraId: cameraId,
            photoIds: [photoId],
            previewPhotoIds: [photoId],
            cacheDir: cacheDir,
            timeout: timeout
        ).first ?? CachedPhotoPreview(photoId: photoId, previewUrl: "", thumbnailUrl: "")
    }

    func cachePhotoPreviews(
        cameraId: String,
        photoIds: [String],
        previewPhotoIds: [String],
        cacheDir: String,
        timeout: TimeInterval
    ) -> [CachedPhotoPreview] {
        log("cache-photo-previews started cameraId=\(cameraId) photoIds=\(photoIds.count) previewPhotoIds=\(previewPhotoIds.count) cacheDir=\(cacheDir) timeout=\(timeout)s")
        startBrowser(timeout: timeout)
        defer { stopBrowser() }

        guard let camera = cameraDevices.first(where: { cameraIdentifier(for: $0) == cameraId }) else {
            log("cache-photo-previews camera not found cameraId=\(cameraId)")
            return photoIds.map { CachedPhotoPreview(photoId: $0, previewUrl: "", thumbnailUrl: "") }
        }

        openSessionIfNeeded(camera, timeout: timeout)

        let items = readableItems(for: camera)
        let allFiles = cameraFiles(in: items)
        let requestedIds = Set(photoIds)
        let files = allFiles.filter { requestedIds.contains(photoIdentifier(for: $0, cameraId: cameraId)) }
        let filesByPhotoId = Dictionary(uniqueKeysWithValues: files.map { (photoIdentifier(for: $0, cameraId: cameraId), $0) })
        let previewFilesByPhotoId = previewSourceFiles(
            for: files,
            from: allFiles,
            cameraId: cameraId
        )

        for photoId in photoIds where filesByPhotoId[photoId] == nil {
            log("cache-photo-previews photo not found photoId=\(photoId)")
        }

        let cacheURL = URL(fileURLWithPath: cacheDir, isDirectory: true)
        lastCacheDirectory = cacheURL
        let cachedImages = cacheImages(
            for: files,
            from: camera,
            cameraId: cameraId,
            in: cacheURL,
            previewPhotoIds: Set(previewPhotoIds),
            previewFilesByPhotoId: previewFilesByPhotoId,
            timeout: timeout
        )
        closeSessionIfNeeded(camera)
        let previews = photoIds.map { photoId in
            let file = filesByPhotoId[photoId]
            let cachedImage = file.map { cachedImages[ObjectIdentifier($0)] } ?? nil
            return CachedPhotoPreview(
                photoId: photoId,
                previewUrl: cachedImage?.previewPath ?? "",
                thumbnailUrl: cachedImage?.thumbnailPath ?? ""
            )
        }
        log("cache-photo-previews finished requested=\(photoIds.count) found=\(files.count) cached=\(previews.filter { !$0.previewUrl.isEmpty || !$0.thumbnailUrl.isEmpty }.count)")
        return previews
    }

    func exportPhotos(
        cameraId: String,
        destinationDir: String,
        photoIds: [String],
        timeout: TimeInterval
    ) -> ExportPhotosSummary {
        guard !photoIds.isEmpty else {
            return ExportPhotosSummary(copied: 0, skipped: 0, failed: 0)
        }

        log("export-photos started cameraId=\(cameraId) requested=\(photoIds.count) destinationDir=\(destinationDir) timeout=\(timeout)s")
        startBrowser(timeout: timeout)
        defer { stopBrowser() }

        guard let camera = cameraDevices.first(where: { cameraIdentifier(for: $0) == cameraId }) else {
            log("export-photos camera not found cameraId=\(cameraId)")
            return ExportPhotosSummary(copied: 0, skipped: 0, failed: photoIds.count)
        }

        openSessionIfNeeded(camera, timeout: timeout)
        let items = readableItems(for: camera)
        log("export-photos catalogFinished=\(catalogReadiness.isFinished(for: cameraId)) contentItems=\((camera.contents ?? []).count) mediaFiles=\((camera.mediaFiles ?? []).count)")
        logCameraState(camera, context: "export-photos-after-catalog")

        let destinationURL = URL(fileURLWithPath: destinationDir, isDirectory: true)
        guard (try? FileManager.default.createDirectory(
            at: destinationURL,
            withIntermediateDirectories: true
        )) != nil else {
            log("export-photos failed to create destinationDir=\(destinationDir)")
            closeSessionIfNeeded(camera)
            return ExportPhotosSummary(copied: 0, skipped: 0, failed: photoIds.count)
        }

        let requestedIds = Set(photoIds)
        let filesById = Dictionary(
            uniqueKeysWithValues: cameraFiles(in: items).map { file in
                (photoIdentifier(for: file, cameraId: cameraId), file)
            }
        )
        var copied = 0
        var skipped = 0
        var failed = 0

        for photoId in photoIds {
            guard let file = filesById[photoId], let fileName = file.name else {
                failed += 1
                continue
            }

            guard requestedIds.contains(photoId) else {
                continue
            }

            if FileManager.default.fileExists(atPath: destinationURL.appendingPathComponent(fileName).path) {
                skipped += 1
                continue
            }

            if download(file: file, from: camera, to: destinationURL, fileName: fileName, timeout: timeout) {
                copied += 1
            } else {
                failed += 1
            }
        }

        closeSessionIfNeeded(camera)
        log("export-photos finished copied=\(copied) skipped=\(skipped) failed=\(failed)")
        return ExportPhotosSummary(copied: copied, skipped: skipped, failed: failed)
    }

    func setRating(
        cameraId: String,
        photoId: String,
        rating: Int,
        cacheDir: String?,
        timeout: TimeInterval
    ) throws -> CameraPhoto {
        guard (0...5).contains(rating) else {
            throw HelperError.message("Rating must be between 0 and 5.")
        }

        log("set-rating started cameraId=\(cameraId) photoId=\(photoId) rating=\(rating) timeout=\(timeout)s")
        startBrowser(timeout: timeout)
        defer { stopBrowser() }

        guard let camera = cameraDevices.first(where: { cameraIdentifier(for: $0) == cameraId }) else {
            throw HelperError.message("Camera not found.")
        }

        openSessionIfNeeded(camera, timeout: timeout)
        defer { closeSessionIfNeeded(camera) }

        guard camera.capabilities.contains(ICDeviceCapability.cameraDeviceCanAcceptPTPCommands.rawValue) else {
            throw HelperError.message("Camera does not accept PTP commands.")
        }

        let files = cameraFiles(in: readableItems(for: camera))
        guard let file = files.first(where: { photoIdentifier(for: $0, cameraId: cameraId) == photoId }) else {
            throw HelperError.message("Photo not found.")
        }

        guard file.ptpObjectHandle != 0 else {
            throw HelperError.message("Photo cannot be rated because it has no PTP object handle.")
        }

        try sendRatingCommand(
            camera: camera,
            objectHandle: file.ptpObjectHandle,
            rating: rating,
            timeout: timeout
        )

        let cachedImages = PreviewCacheDirectory
            .resolve(requested: cacheDir, lastUsed: lastCacheDirectory)
            .map { existingCachedImages(for: [file], cameraId: cameraId, in: $0) } ?? [:]
        guard var photo = flatten(
            items: [file],
            cameraId: cameraId,
            cachedImages: cachedImages
        ).first else {
            throw HelperError.message("Photo not found.")
        }
        photo.rating = rating
        log("set-rating finished cameraId=\(cameraId) photoId=\(photoId) rating=\(rating)")
        return photo
    }

    func loadPhotoShootingMetadata(
        cameraId: String,
        photoIds: [String],
        timeout: TimeInterval
    ) -> [PhotoShootingMetadata] {
        guard !photoIds.isEmpty else {
            return []
        }

        log("load-photo-shooting-metadata started cameraId=\(cameraId) count=\(photoIds.count) timeout=\(timeout)s")
        startBrowser(timeout: timeout)
        defer { stopBrowser() }

        guard let camera = cameraDevices.first(where: { cameraIdentifier(for: $0) == cameraId }) else {
            log("load-photo-shooting-metadata camera not found cameraId=\(cameraId)")
            return []
        }

        openSessionIfNeeded(camera, timeout: timeout)
        defer { closeSessionIfNeeded(camera) }

        let requestedIds = Set(photoIds)
        let files = cameraFiles(in: readableItems(for: camera)).filter { file in
            requestedIds.contains(photoIdentifier(for: file, cameraId: cameraId))
        }
        let metadataByFile = shootingMetadataByFile(files: files, timeout: max(2.0, timeout))
        let metadata = files.map { file -> PhotoShootingMetadata in
            let shootingMetadata = metadataByFile[ObjectIdentifier(file)]
            return PhotoShootingMetadata(
                photoId: photoIdentifier(for: file, cameraId: cameraId),
                aperture: shootingMetadata?.aperture,
                comment: shootingMetadata?.comment,
                exposureCompensation: shootingMetadata?.exposureCompensation,
                focalLength: shootingMetadata?.focalLength,
                iso: shootingMetadata?.iso,
                shutterSpeed: shootingMetadata?.shutterSpeed
            )
        }

        log("load-photo-shooting-metadata finished cameraId=\(cameraId) resolved=\(metadata.count)")
        return metadata
    }

    func setComment(
        cameraId: String,
        photoId: String,
        comment: String,
        timeout: TimeInterval
    ) throws -> CameraPhoto {
        log("set-comment started cameraId=\(cameraId) photoId=\(photoId) commentLength=\(comment.count) timeout=\(timeout)s")
        let (camera, file) = try cameraAndFile(cameraId: cameraId, photoId: photoId, timeout: timeout)
        defer { closeSessionIfNeeded(camera) }
        try sendCommentCommand(
            camera: camera,
            objectHandle: file.ptpObjectHandle,
            comment: comment,
            timeout: timeout
        )

        guard var photo = flatten(items: [file], cameraId: cameraId, cachedImages: [:]).first else {
            throw HelperError.message("Photo not found.")
        }
        photo.comment = comment
        log("set-comment finished cameraId=\(cameraId) photoId=\(photoId) commentLength=\(comment.count)")
        return photo
    }

    func deviceBrowser(_ browser: ICDeviceBrowser, didAdd device: ICDevice, moreComing: Bool) {
        if let camera = device as? ICCameraDevice {
            camera.delegate = self
            cameraDevices.append(camera)
            log("device added name=\(camera.name ?? "Unknown") model=\(camera.productKind ?? "Unknown") id=\(cameraIdentifier(for: camera)) moreComing=\(moreComing)")
            logCameraState(camera, context: "device-added")
        } else {
            log("non-camera device ignored type=\(String(describing: type(of: device))) name=\(device.name ?? "Unknown") moreComing=\(moreComing)")
        }

        if !moreComing {
            initialScanFinished = true
            log("initial scan marked finished devices=\(cameraDevices.count)")
        }
    }

    func deviceBrowser(_ browser: ICDeviceBrowser, didRemove device: ICDevice, moreGoing: Bool) {
        guard let camera = device as? ICCameraDevice else { return }
        cameraDevices.removeAll { $0 === camera }
        catalogReadiness.markRemoved(for: cameraIdentifier(for: camera))
        log("device removed name=\(camera.name ?? "Unknown") id=\(cameraIdentifier(for: camera)) moreGoing=\(moreGoing)")
    }

    func deviceDidBecomeReady(withCompleteContentCatalog device: ICCameraDevice) {
        catalogReadiness.markFinished(for: cameraIdentifier(for: device))
        let items = readableItems(for: device)
        log("content catalog ready name=\(device.name ?? "Unknown") items=\(items.count) supportedFiles=\(cameraFiles(in: items).count)")
    }

    func cameraDevice(_ camera: ICCameraDevice, didAdd items: [ICCameraItem]) {
        guard verboseItemLogging else {
            return
        }

        log("camera didAdd items name=\(camera.name ?? "Unknown") count=\(items.count)")
        for item in items.prefix(20) {
            log("item added \(itemDescription(item))")
        }
    }

    func cameraDevice(_ camera: ICCameraDevice, didRemove items: [ICCameraItem]) {
        log("camera didRemove items name=\(camera.name ?? "Unknown") count=\(items.count)")
    }

    func cameraDevice(
        _ camera: ICCameraDevice,
        didReceiveThumbnail thumbnail: CGImage?,
        for item: ICCameraItem,
        error: Error?
    ) {}

    func cameraDevice(
        _ camera: ICCameraDevice,
        didReceiveMetadata metadata: [AnyHashable: Any]?,
        for item: ICCameraItem,
        error: Error?
    ) {}

    func cameraDevice(_ camera: ICCameraDevice, didRenameItems items: [ICCameraItem]) {}

    func cameraDeviceDidChangeCapability(_ camera: ICCameraDevice) {}

    func cameraDevice(_ camera: ICCameraDevice, didReceivePTPEvent eventData: Data) {}

    @objc func didDownloadFile(
        _ file: ICCameraFile,
        error: Error?,
        options: [String: Any],
        contextInfo: UnsafeMutableRawPointer?
    ) {
        let token = contextInfo.map { Int(bitPattern: $0) }
        let errorMessage = error.map { String(describing: $0) }
        guard let orphan = downloads.complete(token: token, errorMessage: errorMessage) else { return }
        // 已超时放弃的下载迟到回调：目标文件可能写了一半，删掉免得后续 fileExists 把它当成缓存
        log("late download callback ignored file=\(file.name ?? "Unknown") error=\(errorMessage ?? "none")")
        removePartialDownload(at: orphan)
    }

    func cameraDeviceDidRemoveAccessRestriction(_ device: ICDevice) {}

    func cameraDeviceDidEnableAccessRestriction(_ device: ICDevice) {}

    func device(_ device: ICDevice, didOpenSessionWithError error: Error?) {
        if error != nil {
            log("open session failed name=\(device.name ?? "Unknown") error=\(String(describing: error))")
            if let camera = device as? ICCameraDevice {
                catalogReadiness.markFinished(for: cameraIdentifier(for: camera))
            }
        } else {
            log("open session succeeded name=\(device.name ?? "Unknown")")
        }
        if let camera = device as? ICCameraDevice {
            logCameraState(camera, context: "session-opened")
        }
    }

    func device(_ device: ICDevice, didCloseSessionWithError error: Error?) {
        if let error {
            log("close session failed name=\(device.name ?? "Unknown") error=\(error)")
        } else {
            log("close session succeeded name=\(device.name ?? "Unknown")")
        }
    }

    func didRemove(_ device: ICDevice) {
        if let camera = device as? ICCameraDevice {
            catalogReadiness.markRemoved(for: cameraIdentifier(for: camera))
        }
        log("device removed during session name=\(device.name ?? "Unknown")")
    }

    // 打开会话并等这台相机自己的目录就绪。常驻模式下已打开且目录已就绪的会话直接复用；
    // 会话已打开但目录还没到（上次等超时）就接着等，不重置——同一会话的完成回调只来一次。
    // 只有真正新开会话时才重置为等待，新会话会再发一次 catalog-complete 回调。
    private func openSessionIfNeeded(_ camera: ICCameraDevice, timeout: TimeInterval) {
        let cameraId = cameraIdentifier(for: camera)
        if keepsSessionAlive && camera.hasOpenSession && catalogReadiness.isFinished(for: cameraId) {
            return
        }

        if !camera.hasOpenSession {
            catalogReadiness.beginSessionOpen(for: cameraId)
            camera.delegate = self
            camera.requestOpenSession()
        }

        let deadline = Date().addingTimeInterval(timeout)
        while catalogReadiness.isWaiting(for: cameraId) && Date() < deadline {
            RunLoop.current.run(mode: .default, before: min(deadline, Date().addingTimeInterval(0.1)))
        }

        if !catalogReadiness.isFinished(for: cameraId) && hasReadableItems(camera) {
            log("content catalog wait timed out; using partial readable items contents=\((camera.contents ?? []).count) mediaFiles=\((camera.mediaFiles ?? []).count)")
        }
    }

    // 常驻模式下不关会话，留给 shutdown 收尾
    private func closeSessionIfNeeded(_ camera: ICCameraDevice) {
        if keepsSessionAlive {
            return
        }

        camera.requestCloseSession()
        camera.delegate = nil
    }

    private func startBrowser(timeout: TimeInterval) {
        // 常驻模式下浏览器只启动一次：didAdd/didRemove 会持续增量维护
        // cameraDevices，重扫一遍只是白白再等一个 timeout。
        if browserRunning {
            log("browser already running devices=\(cameraDevices.count) (reused)")
            return
        }

        cameraDevices = []
        initialScanFinished = false
        browser.delegate = self
        browser.browsedDeviceTypeMask = .camera
        let start = Date()
        log("browser starting mask=camera timeout=\(timeout)s")
        browser.start()
        browserRunning = true

        let deadline = Date().addingTimeInterval(timeout)
        while !initialScanFinished && Date() < deadline {
            RunLoop.current.run(mode: .default, before: min(deadline, Date().addingTimeInterval(0.1)))
        }
        let elapsed = Date().timeIntervalSince(start)
        log("browser scan complete initialScanFinished=\(initialScanFinished) devices=\(cameraDevices.count) elapsed=\(String(format: "%.2f", elapsed))s")
    }

    private func stopBrowser() {
        // 常驻模式下 defer 里的 stopBrowser 要变成 no-op，否则设备句柄失效、
        // 已枚举的目录元数据全部作废
        if keepsSessionAlive {
            return
        }

        browser.stop()
        browser.delegate = nil
        browserRunning = false
        log("browser stopped")
    }

    private func flatten(
        items: [ICCameraItem],
        cameraId: String,
        storageId: String? = nil,
        shootingMetadata: [ObjectIdentifier: ShootingMetadata] = [:],
        cameraComments: [ObjectIdentifier: String] = [:],
        cachedImages: [ObjectIdentifier: CachedImagePaths]
    ) -> [CameraPhoto] {
        items.flatMap { item in
            if let folder = item as? ICCameraFolder {
                return flatten(
                    items: folder.contents ?? [],
                    cameraId: cameraId,
                    storageId: storageId ?? folder.name,
                    shootingMetadata: shootingMetadata,
                    cameraComments: cameraComments,
                    cachedImages: cachedImages
                )
            }

            guard let file = item as? ICCameraFile,
                  let fileName = file.name,
                  supportedExtensions.contains(URL(fileURLWithPath: fileName).pathExtension.lowercased()) else {
                return []
            }

            let objectHandle = file.ptpObjectHandle == 0 ? nil : String(file.ptpObjectHandle)
            let capturedAt = file.creationDate.map { ISO8601DateFormatter().string(from: $0) } ?? ""
            let cachedImage = cachedImages[ObjectIdentifier(file)]
            let metadata = shootingMetadata[ObjectIdentifier(file)]
            let comment = cameraComments[ObjectIdentifier(file)] ?? metadata?.comment
            return [CameraPhoto(
                id: photoIdentifier(for: file, cameraId: cameraId),
                cameraId: cameraId,
                fileName: fileName,
                capturedAt: capturedAt,
                rating: 0,
                fileType: URL(fileURLWithPath: fileName).pathExtension.lowercased(),
                width: file.width > 0 ? Int(file.width) : 0,
                height: file.height > 0 ? Int(file.height) : 0,
                sizeMb: Double(file.fileSize) / 1024.0 / 1024.0,
                previewUrl: cachedImage?.previewPath ?? "",
                thumbnailUrl: cachedImage?.thumbnailPath ?? "",
                objectHandle: objectHandle,
                storageId: storageId,
                canDownloadOriginal: true,
                hasEmbeddedPreview: false,
                aperture: metadata?.aperture,
                exposureCompensation: metadata?.exposureCompensation,
                focalLength: metadata?.focalLength,
                iso: metadata?.iso,
                shutterSpeed: metadata?.shutterSpeed,
                comment: comment,
                focusOverlay: metadata?.focusOverlay
            )]
        }
    }

    private func commentsByFile(
        files: [ICCameraFile],
        from camera: ICCameraDevice,
        timeout: TimeInterval
    ) -> [ObjectIdentifier: String] {
        guard camera.capabilities.contains(ICDeviceCapability.cameraDeviceCanAcceptPTPCommands.rawValue) else {
            return [:]
        }

        let deadline = Date().addingTimeInterval(timeout)
        var comments: [ObjectIdentifier: String] = [:]

        for file in files {
            guard Date() < deadline, file.ptpObjectHandle != 0 else { continue }
            let remaining = max(0.05, deadline.timeIntervalSinceNow)
            do {
                let comment = try readComment(
                    camera: camera,
                    objectHandle: file.ptpObjectHandle,
                    timeout: remaining
                )
                if !comment.isEmpty {
                    comments[ObjectIdentifier(file)] = comment
                }
            } catch {
                log("comment read failed file=\(file.name ?? "Unknown") error=\(error)")
            }
        }

        log("comment read finished files=\(files.count) comments=\(comments.count)")
        return comments
    }

    private func shootingMetadataByFile(
        files: [ICCameraFile],
        timeout: TimeInterval
    ) -> [ObjectIdentifier: ShootingMetadata] {
        guard !files.isEmpty else {
            return [:]
        }

        let group = DispatchGroup()
        let lock = NSLock()
        var metadataByFile: [ObjectIdentifier: ShootingMetadata] = [:]

        for file in files {
            let fileIdentifier = ObjectIdentifier(file)
            if let metadata = file.metadata {
                metadataByFile[fileIdentifier] = ShootingMetadata.from(metadata)
                continue
            }

            group.enter()
            file.requestMetadataDictionary(options: nil) { metadata, error in
                if let error {
                    self.log("metadata request failed file=\(file.name ?? "Unknown") error=\(error)")
                }
                let shootingMetadata = ShootingMetadata.from(metadata)
                lock.lock()
                metadataByFile[fileIdentifier] = shootingMetadata
                lock.unlock()
                group.leave()
            }
        }

        let result = group.wait(timeout: .now() + timeout)
        let resolvedCount: Int = {
            lock.lock()
            defer { lock.unlock() }
            return metadataByFile.count
        }()
        if result == .timedOut {
            log("metadata request timed out files=\(files.count) resolved=\(resolvedCount) timeout=\(timeout)s")
        } else {
            log("metadata request finished files=\(files.count) resolved=\(resolvedCount)")
        }

        lock.lock()
        defer { lock.unlock() }
        return metadataByFile
    }

    private func cameraFiles(in items: [ICCameraItem]) -> [ICCameraFile] {
        items.flatMap { item in
            if let folder = item as? ICCameraFolder {
                return cameraFiles(in: folder.contents ?? [])
            }

            guard let file = item as? ICCameraFile,
                  let fileName = file.name,
                  supportedExtensions.contains(URL(fileURLWithPath: fileName).pathExtension.lowercased()) else {
                return []
            }
            return [file]
        }
    }

    private func readableItems(for camera: ICCameraDevice) -> [ICCameraItem] {
        let contentItems = camera.contents ?? []
        if !contentItems.isEmpty {
            return contentItems
        }

        let mediaItems = camera.mediaFiles ?? []
        if !mediaItems.isEmpty {
            log("using mediaFiles fallback because contents is empty")
        }
        return mediaItems
    }

    private func hasReadableItems(_ camera: ICCameraDevice) -> Bool {
        !(camera.contents ?? []).isEmpty || !(camera.mediaFiles ?? []).isEmpty
    }

    private func itemDescription(_ item: ICCameraItem) -> String {
        if let folder = item as? ICCameraFolder {
            return "folder name=\(folder.name ?? "Unknown") children=\((folder.contents ?? []).count)"
        }

        if let file = item as? ICCameraFile {
            return "file name=\(file.name ?? "Unknown") size=\(file.fileSize) width=\(file.width) height=\(file.height) handle=\(file.ptpObjectHandle)"
        }

        return "item type=\(String(describing: type(of: item))) name=\(item.name ?? "Unknown")"
    }

    private func logCameraState(_ camera: ICCameraDevice, context: String) {
        let capabilities = camera.capabilities.isEmpty
            ? "none"
            : camera.capabilities.joined(separator: ",")
        log(
            "\(context) state name=\(camera.name ?? "Unknown") transport=\(camera.transportType ?? "unknown") " +
            "location=\(camera.locationDescription ?? "unknown") module=\(camera.modulePath) " +
            "openSession=\(camera.hasOpenSession) locked=\(camera.isLocked) ejectable=\(camera.isEjectable) " +
            "appleAccessRestricted=\(camera.isAccessRestrictedAppleDevice) mountPoint=\(camera.mountPoint ?? "none") " +
            "contents=\((camera.contents ?? []).count) mediaFiles=\((camera.mediaFiles ?? []).count) capabilities=\(capabilities)"
        )
    }

    private func cacheImages(
        for files: [ICCameraFile],
        from camera: ICCameraDevice,
        cameraId: String,
        in cacheURL: URL,
        previewPhotoIds: Set<String>,
        previewFilesByPhotoId: [String: ICCameraFile],
        timeout: TimeInterval
    ) -> [ObjectIdentifier: CachedImagePaths] {
        guard (try? FileManager.default.createDirectory(
            at: cacheURL,
            withIntermediateDirectories: true
        )) != nil else {
            return [:]
        }

        let group = DispatchGroup()
        let lock = NSLock()
        var paths: [ObjectIdentifier: CachedImagePaths] = [:]

        let filesToCache = Array(files.prefix(maxInitialCachedFiles))

        for file in filesToCache {
            guard let fileName = file.name else { continue }
            let cachePaths = previewCachePaths(for: file, fileName: fileName, cameraId: cameraId, in: cacheURL)
            let thumbnailURL = cachePaths.thumbnailURL
            let fileIdentifier = ObjectIdentifier(file)

            let existingThumbnailPath = cachePaths.existingThumbnailPath()
            if !existingThumbnailPath.isEmpty {
                var cachedImage = paths[fileIdentifier] ?? CachedImagePaths()
                cachedImage.thumbnailPath = existingThumbnailPath
                paths[fileIdentifier] = cachedImage
            } else {
                group.enter()
                file.requestThumbnailData(options: [
                    .imageSourceThumbnailMaxPixelSize: NSNumber(value: 512)
                ]) { data, error in
                    defer { group.leave() }
                    guard let data, error == nil else { return }

                    do {
                        try data.write(to: thumbnailURL, options: .atomic)
                        lock.lock()
                        var cachedImage = paths[fileIdentifier] ?? CachedImagePaths()
                        cachedImage.thumbnailPath = thumbnailURL.path
                        paths[fileIdentifier] = cachedImage
                        lock.unlock()
                    } catch {
                        return
                    }
                }
            }

            let photoId = photoIdentifier(for: file, cameraId: cameraId)
            if previewPhotoIds.contains(photoId),
               let previewFile = previewFilesByPhotoId[photoId],
               let previewFileName = previewFile.name {
                let previewExtension = URL(fileURLWithPath: previewFileName).pathExtension
                let originalPreviewURL = cachePaths.originalPreviewURL(forExtension: previewExtension)
                let hasOriginalPreview = FileManager.default.fileExists(atPath: originalPreviewURL.path) ||
                    download(
                        file: previewFile,
                        from: camera,
                        to: cacheURL,
                        fileName: originalPreviewURL.lastPathComponent,
                        timeout: timeout
                    )

                if hasOriginalPreview {
                    let previewPath = DisplayPreviewCache.previewPath(
                        for: originalPreviewURL,
                        cachePaths: cachePaths
                    )
                    lock.lock()
                    var cachedImage = paths[fileIdentifier] ?? CachedImagePaths()
                    cachedImage.previewPath = previewPath
                    paths[fileIdentifier] = cachedImage
                    lock.unlock()
                }
            }
        }

        _ = group.wait(timeout: .now() + timeout)
        log("cache-images finished files=\(files.count) requested=\(filesToCache.count) previewRequests=\(previewPhotoIds.count) cachedEntries=\(paths.count)")
        return paths
    }

    private func existingCachedImages(
        for files: [ICCameraFile],
        cameraId: String,
        in cacheURL: URL
    ) -> [ObjectIdentifier: CachedImagePaths] {
        var paths: [ObjectIdentifier: CachedImagePaths] = [:]

        for file in files {
            guard let fileName = file.name else { continue }
            let cachePaths = previewCachePaths(for: file, fileName: fileName, cameraId: cameraId, in: cacheURL)
            let thumbnailPath = cachePaths.existingThumbnailPath()
            let previewPath = cachePaths.existingDisplayPreviewPath()

            if thumbnailPath.isEmpty && previewPath.isEmpty {
                continue
            }

            paths[ObjectIdentifier(file)] = CachedImagePaths(
                thumbnailPath: thumbnailPath,
                previewPath: previewPath
            )
        }

        log("existing-cached-images finished files=\(files.count) cachedEntries=\(paths.count)")
        return paths
    }

    private func previewCachePaths(
        for file: ICCameraFile,
        fileName: String,
        cameraId: String,
        in cacheURL: URL
    ) -> PreviewCachePaths {
        PreviewCachePaths.forCameraFile(
            cameraId: cameraId,
            ptpObjectHandle: file.ptpObjectHandle,
            fileName: fileName,
            fileSize: Int64(file.fileSize),
            creationDate: file.creationDate,
            cacheDirectory: cacheURL
        )
    }

    private func previewSourceFiles(
        for files: [ICCameraFile],
        from allFiles: [ICCameraFile],
        cameraId: String
    ) -> [String: ICCameraFile] {
        let jpegFilesByStem = Dictionary(
            grouping: allFiles.filter { file in
                guard let fileName = file.name else { return false }
                return canCacheOriginalPreview(for: fileName)
            },
            by: { file in fileNameStem(file.name ?? "") }
        )
        .compactMapValues { files in
            files.sorted { ($0.name ?? "") < ($1.name ?? "") }.first
        }

        var sources: [String: ICCameraFile] = [:]
        for file in files {
            guard let fileName = file.name else { continue }

            let source = canDownloadForDisplayPreview(for: fileName)
                ? file
                : jpegFilesByStem[fileNameStem(fileName)]

            if let source {
                sources[photoIdentifier(for: file, cameraId: cameraId)] = source
            }
        }

        return sources
    }

    private func safeFileComponent(_ identifier: String) -> String {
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

    private func canCacheOriginalPreview(for fileName: String) -> Bool {
        let fileType = URL(fileURLWithPath: fileName).pathExtension.lowercased()
        return ["jpg", "jpeg"].contains(fileType)
    }

    private func canDownloadForDisplayPreview(for fileName: String) -> Bool {
        let fileType = URL(fileURLWithPath: fileName).pathExtension.lowercased()
        return ["jpg", "jpeg", "nef", "nrw"].contains(fileType)
    }

    private func fileNameStem(_ fileName: String) -> String {
        URL(fileURLWithPath: fileName).deletingPathExtension().lastPathComponent.lowercased()
    }

    private func download(
        file: ICCameraFile,
        from camera: ICCameraDevice,
        to destinationURL: URL,
        fileName: String,
        timeout: TimeInterval
    ) -> Bool {
        let destinationFile = destinationURL.appendingPathComponent(fileName)
        let token = downloads.begin(destination: destinationFile)
        camera.requestDownloadFile(
            file,
            options: [
                ICDownloadOption.downloadsDirectoryURL: destinationURL,
                ICDownloadOption.saveAsFilename: fileName
            ],
            downloadDelegate: self,
            didDownloadSelector: #selector(didDownloadFile(_:error:options:contextInfo:)),
            contextInfo: UnsafeMutableRawPointer(bitPattern: token)
        )

        let deadline = Date().addingTimeInterval(timeout)
        while downloads.outcome(for: token) == nil && Date() < deadline {
            RunLoop.current.run(mode: .default, before: min(deadline, Date().addingTimeInterval(0.1)))
        }

        switch downloads.takeOutcome(for: token) {
        case .succeeded:
            return true
        case let .failed(message):
            log("download failed file=\(fileName) error=\(message)")
            removePartialDownload(at: destinationFile)
            return false
        case nil:
            // 下载串行执行，超时的这次就是相机上唯一在途的下载
            downloads.abandon(token: token)
            camera.cancelDownload()
            // cancelDownload 是异步的：短暂等它的取消回调落地，免得误伤紧接着发起的下一次下载。
            // 1s 为经验值，未经真机校准；等不到也照常往下走
            let cancelDeadline = Date().addingTimeInterval(1.0)
            while downloads.isAbandoned(token) && Date() < cancelDeadline {
                RunLoop.current.run(mode: .default, before: min(cancelDeadline, Date().addingTimeInterval(0.1)))
            }
            log("download timed out file=\(fileName) timeout=\(timeout)s")
            removePartialDownload(at: destinationFile)
            return false
        }
    }

    // 调用方只在目标文件原本不存在时才下载，所以这里删的只会是本次写出的文件
    private func removePartialDownload(at url: URL) {
        guard FileManager.default.fileExists(atPath: url.path) else { return }
        do {
            try FileManager.default.removeItem(at: url)
        } catch {
            log("failed to remove partial download path=\(url.path) error=\(error)")
        }
    }

    private func cameraAndFile(
        cameraId: String,
        photoId: String,
        timeout: TimeInterval
    ) throws -> (ICCameraDevice, ICCameraFile) {
        startBrowser(timeout: timeout)
        defer { stopBrowser() }

        guard let camera = cameraDevices.first(where: { cameraIdentifier(for: $0) == cameraId }) else {
            throw HelperError.message("Camera not found.")
        }

        openSessionIfNeeded(camera, timeout: timeout)

        guard camera.capabilities.contains(ICDeviceCapability.cameraDeviceCanAcceptPTPCommands.rawValue) else {
            closeSessionIfNeeded(camera)
            throw HelperError.message("Camera does not accept PTP commands.")
        }

        let files = cameraFiles(in: readableItems(for: camera))
        guard let file = files.first(where: { photoIdentifier(for: $0, cameraId: cameraId) == photoId }) else {
            closeSessionIfNeeded(camera)
            throw HelperError.message("Photo not found.")
        }

        guard file.ptpObjectHandle != 0 else {
            closeSessionIfNeeded(camera)
            throw HelperError.message("Photo cannot be edited because it has no PTP object handle.")
        }

        return (camera, file)
    }

    private func readComment(
        camera: ICCameraDevice,
        objectHandle: UInt32,
        timeout: TimeInterval
    ) throws -> String {
        let transactionId = nextRatingTransactionId()
        let command = PTPRatingCommand.getCommentCommand(
            objectHandle: objectHandle,
            transactionId: transactionId
        )
        let (response, data) = try sendPTPCommand(
            camera: camera,
            command: command,
            payload: nil,
            timeout: timeout
        )
        try PTPRatingCommand.validateResponse(response)
        return PTPRatingCommand.parseCommentPayload(data)
    }

    private func sendRatingCommand(
        camera: ICCameraDevice,
        objectHandle: UInt32,
        rating: Int,
        timeout: TimeInterval
    ) throws {
        let transactionId = nextRatingTransactionId()
        let command = PTPRatingCommand.setRatingCommand(
            objectHandle: objectHandle,
            transactionId: transactionId
        )
        let payload = PTPRatingCommand.ratingPayload(rating)
        let (response, _) = try sendPTPCommand(
            camera: camera,
            command: command,
            payload: payload,
            timeout: timeout
        )
        try PTPRatingCommand.validateResponse(response)
    }

    private func sendCommentCommand(
        camera: ICCameraDevice,
        objectHandle: UInt32,
        comment: String,
        timeout: TimeInterval
    ) throws {
        let transactionId = nextRatingTransactionId()
        let command = PTPRatingCommand.setCommentCommand(
            objectHandle: objectHandle,
            transactionId: transactionId
        )
        let payload = PTPRatingCommand.commentPayload(comment)
        let (response, _) = try sendPTPCommand(
            camera: camera,
            command: command,
            payload: payload,
            timeout: timeout
        )
        try PTPRatingCommand.validateResponse(response)
    }

    private func sendPTPCommand(
        camera: ICCameraDevice,
        command: Data,
        payload: Data?,
        timeout: TimeInterval
    ) throws -> (response: Data, data: Data) {
        let group = DispatchGroup()
        var response = Data()
        var data = Data()
        var commandError: Error?

        group.enter()
        camera.requestSendPTPCommand(command, outData: payload) { responseData, ptpResponseData, error in
            commandError = error
            response = responseData
            data = ptpResponseData
            group.leave()
        }

        if group.wait(timeout: .now() + timeout) == .timedOut {
            throw HelperError.message("Timed out sending PTP command to camera.")
        }

        if let commandError {
            throw HelperError.message("Camera PTP command failed: \(commandError.localizedDescription)")
        }

        return (response, data)
    }

    private func nextRatingTransactionId() -> UInt32 {
        let id = ratingTransactionId
        ratingTransactionId = ratingTransactionId == UInt32.max ? 1 : ratingTransactionId + 1
        return id
    }

    private func log(_ message: String) {
        fputs("[nikon-camera-helper] \(message)\n", stderr)
    }

    private func photoIdentifier(for file: ICCameraFile, cameraId: String) -> String {
        let objectHandle = file.ptpObjectHandle == 0 ? nil : String(file.ptpObjectHandle)
        let identifier = objectHandle ?? file.name ?? "photo"
        return "\(cameraId):\(identifier)"
    }

    private func cameraIdentifier(for device: ICCameraDevice) -> String {
        device.persistentIDString ?? device.uuidString ?? device.name ?? "Nikon Camera"
    }

    private let supportedExtensions: Set<String> = ["jpg", "jpeg", "nef", "nrw", "heif", "hif"]
    private let maxInitialCachedFiles = 80
    private let verboseItemLogging =
        ProcessInfo.processInfo.environment["NIKON_CAMERA_HELPER_VERBOSE_ITEMS"] == "1"

    private func isNikonOrZ6(_ camera: CameraDevice) -> Bool {
        [camera.name, camera.model].contains { value in
            value.localizedCaseInsensitiveContains("Nikon") || value.localizedCaseInsensitiveContains("Z6")
        }
    }
}

private struct CachedImagePaths {
    var thumbnailPath = ""
    var previewPath = ""
}
