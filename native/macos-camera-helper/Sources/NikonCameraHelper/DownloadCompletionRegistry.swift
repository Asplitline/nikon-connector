import Foundation

// 每次下载一个 token（经 contextInfo 回传），完成回调只落到对应的那次下载上。
// 超时放弃的下载，其迟到回调不能把下一次下载标成成功，还要交回目标文件让调用方删掉半截文件。
struct DownloadCompletionRegistry {
    enum Outcome: Equatable {
        case succeeded
        case failed(String)
    }

    private var nextToken = 1
    private var pending: [Int: URL] = [:]
    private var outcomes: [Int: Outcome] = [:]
    private var abandoned: [Int: URL] = [:]

    // token 从 1 起：要能编码成非空的 contextInfo 指针
    mutating func begin(destination: URL) -> Int {
        let token = nextToken
        nextToken = nextToken == Int.max ? 1 : nextToken + 1
        // 新下载接管同一目标文件，之前放弃的那次迟到回调不能再删它
        abandoned = abandoned.filter { $0.value != destination }
        pending[token] = destination
        return token
    }

    // 返回非空表示这次回调已无人等待，返回的文件可能写了一半，调用方应删除
    mutating func complete(token: Int?, errorMessage: String?) -> URL? {
        guard let token else { return nil }
        if pending.removeValue(forKey: token) != nil {
            outcomes[token] = errorMessage.map { .failed($0) } ?? .succeeded
            return nil
        }
        return abandoned.removeValue(forKey: token)
    }

    func outcome(for token: Int) -> Outcome? {
        outcomes[token]
    }

    mutating func abandon(token: Int) {
        if let destination = pending.removeValue(forKey: token) {
            abandoned[token] = destination
        }
    }

    func isAbandoned(_ token: Int) -> Bool {
        abandoned[token] != nil
    }

    mutating func takeOutcome(for token: Int) -> Outcome? {
        outcomes.removeValue(forKey: token)
    }
}
