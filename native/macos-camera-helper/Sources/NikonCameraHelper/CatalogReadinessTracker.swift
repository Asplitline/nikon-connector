// 按相机记录「目录是否就绪」。每次新开会话都要等它自己的 catalog-complete 回调：
// 旧实现用一个全局标志，断开重连或第二台相机会直接跳过等待，拿到空/半截目录。
struct CatalogReadinessTracker {
    private enum State {
        case waiting
        case finished
    }

    private var states: [String: State] = [:]

    mutating func beginSessionOpen(for cameraId: String) {
        states[cameraId] = .waiting
    }

    // 目录完成或会话打开失败都算结束等待
    mutating func markFinished(for cameraId: String) {
        states[cameraId] = .finished
    }

    // 设备移除后清掉记录：正在等的循环随之退出，重连后必须重新等
    mutating func markRemoved(for cameraId: String) {
        states[cameraId] = nil
    }

    func isWaiting(for cameraId: String) -> Bool {
        states[cameraId] == .waiting
    }

    func isFinished(for cameraId: String) -> Bool {
        states[cameraId] == .finished
    }
}
