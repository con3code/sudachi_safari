import Foundation

struct SudachiDictionaryFileState {
    let exists: Bool
    let path: String
    let size: UInt64
    let downloadedAt: String
}

final class SudachiDictionaryStorage {
    private let fileManager: FileManager
    private let iso8601: ISO8601DateFormatter

    nonisolated init(fileManager: FileManager = .default, iso8601: ISO8601DateFormatter = ISO8601DateFormatter()) {
        self.fileManager = fileManager
        self.iso8601 = iso8601
    }

    nonisolated var storageDirectoryURL: URL {
        if let group = fileManager.containerURL(forSecurityApplicationGroupIdentifier: SudachiCoreConfig.sharedAppGroupID) {
            return group.appendingPathComponent(SudachiCoreConfig.dictionaryDirectoryName, isDirectory: true)
        }
        let appSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        return appSupport.appendingPathComponent(SudachiCoreConfig.dictionaryDirectoryName, isDirectory: true)
    }

    nonisolated var dictionaryURL: URL {
        storageDirectoryURL.appendingPathComponent(SudachiCoreConfig.dictionaryFileName, isDirectory: false)
    }

    nonisolated func prepareStorageDirectory() throws {
        try fileManager.createDirectory(at: storageDirectoryURL, withIntermediateDirectories: true)
    }

    nonisolated func currentState() -> SudachiDictionaryFileState {
        guard fileManager.fileExists(atPath: dictionaryURL.path),
              let attrs = try? fileManager.attributesOfItem(atPath: dictionaryURL.path) else {
            return SudachiDictionaryFileState(exists: false, path: "", size: 0, downloadedAt: "")
        }

        let size = (attrs[.size] as? NSNumber)?.uint64Value ?? 0
        guard size >= SudachiCoreConfig.dictionaryMinimumValidSizeBytes else {
            return SudachiDictionaryFileState(exists: false, path: "", size: size, downloadedAt: "")
        }
        let modified = attrs[.modificationDate] as? Date ?? Date()
        return SudachiDictionaryFileState(
            exists: true,
            path: dictionaryURL.path,
            size: size,
            downloadedAt: iso8601.string(from: modified)
        )
    }

    @discardableResult
    nonisolated func removeDictionaryIfExists() throws -> Bool {
        guard fileManager.fileExists(atPath: dictionaryURL.path) else {
            return false
        }
        try fileManager.removeItem(at: dictionaryURL)
        return true
    }

    nonisolated func replaceDictionary(with sourceURL: URL) throws {
        try prepareStorageDirectory()
        if fileManager.fileExists(atPath: dictionaryURL.path) {
            try fileManager.removeItem(at: dictionaryURL)
        }
        try fileManager.copyItem(at: sourceURL, to: dictionaryURL)
    }
}
