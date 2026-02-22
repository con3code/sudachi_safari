import Foundation

enum SudachiDictionaryRepositoryError: Error, LocalizedError {
    case httpFailed(String, Int)
    case noDownloadCandidate

    var errorDescription: String? {
        switch self {
        case .httpFailed(let url, let status):
            return "Download failed (\(status)): \(url)"
        case .noDownloadCandidate:
            return "No available dictionary download candidate."
        }
    }
}

enum SudachiDictionaryAssetServiceError: Error, LocalizedError {
    case unsupportedAsset(String)
    case invalidDictionarySize(UInt64)

    var errorDescription: String? {
        switch self {
        case .unsupportedAsset(let name):
            return "Unsupported dictionary asset: \(name)"
        case .invalidDictionarySize(let size):
            return "辞書ファイルサイズが不正です (\(size) bytes)。再ダウンロードしてください。"
        }
    }
}

enum SudachiDictionaryDownloadSource {
    case official
    case release
}

struct SudachiDictionaryDownloadCandidate {
    let url: URL
    let source: SudachiDictionaryDownloadSource
}

final class SudachiDictionaryAssetService {
    private let storage: SudachiDictionaryStorage
    private let releaseClient: SudachiDictionaryReleaseClient
    private let extractor: SudachiDictionaryArchiveExtractor
    private let fileManager: FileManager

    nonisolated init(
        storage: SudachiDictionaryStorage,
        releaseClient: SudachiDictionaryReleaseClient,
        extractor: SudachiDictionaryArchiveExtractor,
        fileManager: FileManager = .default
    ) {
        self.storage = storage
        self.releaseClient = releaseClient
        self.extractor = extractor
        self.fileManager = fileManager
    }

    nonisolated convenience init(fileManager: FileManager = .default) {
        self.init(
            storage: SudachiDictionaryStorage(),
            releaseClient: SudachiDictionaryReleaseClient(),
            extractor: SudachiDictionaryArchiveExtractor(),
            fileManager: fileManager
        )
    }

    nonisolated func currentState() -> SudachiDictionaryFileState {
        storage.currentState()
    }

    nonisolated func prepareStorageDirectory() throws {
        try storage.prepareStorageDirectory()
    }

    @discardableResult
    nonisolated func deleteDictionary() throws -> Bool {
        try storage.removeDictionaryIfExists()
    }

    func resolveDownloadCandidates() async throws -> [SudachiDictionaryDownloadCandidate] {
        var candidates: [SudachiDictionaryDownloadCandidate] = []
        var seen = Set<String>()

        if let official = try? await releaseClient.resolveOfficialLatestFullZipURL() {
            let key = official.absoluteString
            if !seen.contains(key) {
                seen.insert(key)
                candidates.append(
                    SudachiDictionaryDownloadCandidate(url: official, source: .official)
                )
            }
        }

        if let release = try? await releaseClient.fetchLatestFullAssetURL() {
            let key = release.absoluteString
            if !seen.contains(key) {
                seen.insert(key)
                candidates.append(
                    SudachiDictionaryDownloadCandidate(url: release, source: .release)
                )
            }
        }

        if candidates.isEmpty {
            throw SudachiDictionaryRepositoryError.noDownloadCandidate
        }
        return candidates
    }

    nonisolated func installDownloadedAsset(localURL: URL, originalURL: URL?) throws {
        let originalExt = originalURL?.pathExtension.lowercased() ?? ""
        let localExt = localURL.pathExtension.lowercased()
        let ext = originalExt.isEmpty ? localExt : originalExt

        if ext == "dic" {
            try storage.replaceDictionary(with: localURL)
            try validateInstalledDictionarySize()
            return
        }

        if ext == "zip" {
            try extractor.extractDictionary(
                from: localURL,
                destinationURL: storage.dictionaryURL,
                workingDirectory: storage.storageDirectoryURL
            )
            try validateInstalledDictionarySize()
            return
        }

        throw SudachiDictionaryAssetServiceError.unsupportedAsset(originalURL?.lastPathComponent ?? localURL.lastPathComponent)
    }

    nonisolated private func validateInstalledDictionarySize() throws {
        guard
            let attrs = try? fileManager.attributesOfItem(atPath: storage.dictionaryURL.path),
            let size = (attrs[.size] as? NSNumber)?.uint64Value
        else {
            throw SudachiDictionaryAssetServiceError.invalidDictionarySize(0)
        }

        guard size >= SudachiCoreConfig.dictionaryMinimumValidSizeBytes else {
            try? fileManager.removeItem(at: storage.dictionaryURL)
            throw SudachiDictionaryAssetServiceError.invalidDictionarySize(size)
        }
    }
}

actor SudachiDictionaryRepository {
    static let shared = SudachiDictionaryRepository()

    private let assetService: SudachiDictionaryAssetService
    private let session: URLSession

    init(
        assetService: SudachiDictionaryAssetService = SudachiDictionaryAssetService(),
        session: URLSession = .shared
    ) {
        self.assetService = assetService
        self.session = session
    }

    func dictionaryStatus() throws -> [String: Any] {
        let state = assetService.currentState()
        guard state.exists else {
            return ["exists": false]
        }
        return payload(for: state, source: "local")
    }

    func resolveDownloadCandidates() async throws -> [SudachiDictionaryDownloadCandidate] {
        try await assetService.resolveDownloadCandidates()
    }

    func installDownloadedAsset(localURL: URL, originalURL: URL?) throws {
        try assetService.installDownloadedAsset(localURL: localURL, originalURL: originalURL)
    }

    func ensureFullDictionary() async throws -> [String: Any] {
        try assetService.prepareStorageDirectory()

        let current = assetService.currentState()
        if current.exists {
            return payload(for: current, source: "local")
        }

        let candidates = try await assetService.resolveDownloadCandidates()
        for candidate in candidates {
            if try await downloadAndStoreIfPossible(from: candidate.url) {
                return payload(for: assetService.currentState(), source: candidate.url.absoluteString)
            }
        }
        throw SudachiDictionaryRepositoryError.noDownloadCandidate
    }

    @discardableResult
    func deleteDictionary() throws -> Bool {
        try assetService.deleteDictionary()
    }

    private func payload(for state: SudachiDictionaryFileState, source: String) -> [String: Any] {
        [
            "exists": true,
            "path": state.path,
            "size": state.size,
            "source": source,
            "updated_at": state.downloadedAt
        ]
    }

    private func downloadAndStoreIfPossible(from url: URL) async throws -> Bool {
        do {
            try await downloadAndStoreRequired(from: url)
            return true
        } catch {
            return false
        }
    }

    private func downloadAndStoreRequired(from url: URL) async throws {
        let temporaryURL = try await downloadToTemporaryFile(from: url)
        defer {
            try? FileManager.default.removeItem(at: temporaryURL)
        }
        try assetService.installDownloadedAsset(localURL: temporaryURL, originalURL: url)
    }

    private func downloadToTemporaryFile(from url: URL) async throws -> URL {
        let (temporaryURL, response) = try await session.download(from: url)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw SudachiDictionaryRepositoryError.httpFailed(url.absoluteString, (response as? HTTPURLResponse)?.statusCode ?? -1)
        }
        return temporaryURL
    }

}
