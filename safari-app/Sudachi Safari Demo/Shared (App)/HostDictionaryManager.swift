import Foundation

struct HostDictionaryState {
    let exists: Bool
    let path: String
    let size: UInt64
    let downloadedAt: String
    let isDownloading: Bool
    let progress: Double
    let message: String
}

final class HostDictionaryManager: NSObject, URLSessionDownloadDelegate {
    private let queue = DispatchQueue(label: "host.dictionary.manager")
    private let assetService: SudachiDictionaryAssetService

    private var progressValue: Double = 0
    private var isDownloading: Bool = false
    private var statusMessage: String = "未ダウンロード"
    private var stateListener: ((HostDictionaryState) -> Void)?
    private var session: URLSession?
    private var task: URLSessionDownloadTask?
    private var downloadCandidates: [SudachiDictionaryDownloadCandidate] = []
    private var activeCandidateIndex: Int = 0

    init(
        assetService: SudachiDictionaryAssetService = SudachiDictionaryAssetService()
    ) {
        self.assetService = assetService
    }

    func currentState() -> HostDictionaryState {
        queue.sync {
            makeState()
        }
    }

    func setStateListener(_ listener: @escaping (HostDictionaryState) -> Void) {
        queue.async {
            self.stateListener = listener
        }
    }

    func startDownload() {
        queue.async {
            guard !self.isDownloading else {
                self.notify()
                return
            }

            self.isDownloading = true
            self.progressValue = 0
            self.statusMessage = "公式URLを解決しています..."
            self.downloadCandidates = []
            self.activeCandidateIndex = 0
            self.notify()

            do {
                try self.assetService.prepareStorageDirectory()
                Task {
                    do {
                        let candidates = try await self.assetService.resolveDownloadCandidates()
                        self.queue.async {
                            self.downloadCandidates = candidates
                            self.activeCandidateIndex = 0
                            self.beginDownloadWithCurrentCandidate()
                        }
                    } catch {
                        self.queue.async {
                            self.fail(message: "通信失敗: \(self.describe(error: error))")
                        }
                    }
                }
            } catch {
                self.fail(message: "開始失敗: \(error.localizedDescription)")
            }
        }
    }

    private func beginDownload(from url: URL) {
        self.session?.invalidateAndCancel()

        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 600
        config.waitsForConnectivity = true
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        self.session = session

        let task = session.downloadTask(with: url)
        self.task = task
        task.resume()
    }

    private func beginDownloadWithCurrentCandidate() {
        guard activeCandidateIndex >= 0, activeCandidateIndex < downloadCandidates.count else {
            fail(message: "通信失敗: ダウンロード候補がありません。")
            return
        }

        let candidate = downloadCandidates[activeCandidateIndex]
        if activeCandidateIndex == 0 {
            switch candidate.source {
            case .official:
                statusMessage = "公式URLからダウンロードを開始しました"
            case .release:
                statusMessage = "辞書配布URLからダウンロードを開始しました"
            }
        } else {
            statusMessage = "代替URLで再試行します"
        }
        notify()
        beginDownload(from: candidate.url)
    }

    private func recoverOrFail(primaryFailure: String) {
        let nextIndex = self.activeCandidateIndex + 1
        if nextIndex < self.downloadCandidates.count {
            self.activeCandidateIndex = nextIndex
            self.statusMessage = "公式URLで失敗。代替URLで再試行します..."
            self.notify()
            self.beginDownloadWithCurrentCandidate()
            return
        }
        self.fail(message: "通信失敗: \(primaryFailure)")
    }

    func deleteDictionary() {
        queue.async {
            if self.isDownloading {
                self.statusMessage = "ダウンロード中は削除できません"
                self.notify()
                return
            }

            do {
                let removed = try self.assetService.deleteDictionary()
                self.progressValue = 0
                self.statusMessage = removed ? "辞書を削除しました" : "削除対象の辞書がありません"
                self.notify()
            } catch {
                self.statusMessage = "削除失敗: \(error.localizedDescription)"
                self.notify()
            }
        }
    }

    private func finish(message: String) {
        self.isDownloading = false
        self.progressValue = 1
        self.statusMessage = message
        self.task = nil
        self.session?.invalidateAndCancel()
        self.session = nil
        self.notify()
    }

    private func fail(message: String) {
        self.isDownloading = false
        self.statusMessage = message
        self.task = nil
        self.session?.invalidateAndCancel()
        self.session = nil
        self.notify()
    }

    private func notify() {
        let state = makeState()
        self.stateListener?(state)
    }

    private func makeState() -> HostDictionaryState {
        let info = assetService.currentState()
        return HostDictionaryState(
            exists: info.exists,
            path: info.path,
            size: info.size,
            downloadedAt: info.downloadedAt,
            isDownloading: self.isDownloading,
            progress: self.progressValue,
            message: self.statusMessage
        )
    }

    // MARK: URLSessionDownloadDelegate

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        if let http = downloadTask.response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            let url = downloadTask.originalRequest?.url?.absoluteString ?? "(unknown url)"
            queue.async {
                self.recoverOrFail(primaryFailure: "HTTP \(http.statusCode): \(url)")
            }
            return
        }

        let originalURL = downloadTask.originalRequest?.url
        let originalExt = originalURL?.pathExtension.lowercased()
        let fileExt = (originalExt?.isEmpty == false) ? originalExt! : "bin"

        let preservedFile: URL
        do {
            let tempDir = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            preservedFile = tempDir.appendingPathComponent("sudachi-full-\(UUID().uuidString).\(fileExt)")
            if FileManager.default.fileExists(atPath: preservedFile.path) {
                try FileManager.default.removeItem(at: preservedFile)
            }
            try FileManager.default.copyItem(at: location, to: preservedFile)
        } catch {
            queue.async {
                self.fail(message: "保存失敗: ダウンロード一時ファイルの退避に失敗しました (\(error.localizedDescription))")
            }
            return
        }

        queue.async {
            defer {
                try? FileManager.default.removeItem(at: preservedFile)
            }

            do {
                try self.assetService.installDownloadedAsset(localURL: preservedFile, originalURL: originalURL)
                self.finish(message: "ダウンロード完了")
            } catch {
                self.recoverOrFail(primaryFailure: "保存失敗: \(error.localizedDescription)")
            }
        }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        queue.async {
            if totalBytesExpectedToWrite > 0 {
                self.progressValue = Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)
                let percent = Int((self.progressValue * 100).rounded())
                self.statusMessage = "ダウンロード中 (\(percent)%)"
            } else {
                let mb = Double(totalBytesWritten) / (1024 * 1024)
                self.statusMessage = String(format: "ダウンロード中 (%.1f MB受信)", mb)
            }
            self.notify()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error = error else { return }
        queue.async {
            self.recoverOrFail(primaryFailure: self.describe(error: error))
        }
    }

    private func describe(error: Error) -> String {
        if let urlError = error as? URLError {
            return "\(urlError.localizedDescription) (URLError \(urlError.code.rawValue))"
        }
        let ns = error as NSError
        return "\(ns.localizedDescription) (\(ns.domain) \(ns.code))"
    }
}
