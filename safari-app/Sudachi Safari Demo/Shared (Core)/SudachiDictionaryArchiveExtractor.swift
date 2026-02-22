import Foundation
import zlib

enum SudachiDictionaryArchiveError: Error, LocalizedError {
    case unzipFailed(Int32)
    case noDictionaryInArchive
    case invalidZipArchive
    case unsupportedCompressionMethod(UInt16)
    case encryptedZipEntry
    case invalidZipEntry

    var errorDescription: String? {
        switch self {
        case .unzipFailed(let status):
            return "ZIP展開に失敗しました (status: \(status))"
        case .noDictionaryInArchive:
            return "ZIP内に辞書が見つかりません"
        case .invalidZipArchive:
            return "ZIP形式が不正です"
        case .unsupportedCompressionMethod(let method):
            return "未対応のZIP圧縮方式です (method: \(method))"
        case .encryptedZipEntry:
            return "暗号化ZIPには対応していません"
        case .invalidZipEntry:
            return "ZIPエントリが不正です"
        }
    }
}

final class SudachiDictionaryArchiveExtractor {
    private struct ZipCentralEntry {
        let fileName: String
        let compressionMethod: UInt16
        let generalPurposeBitFlag: UInt16
        let compressedSize: UInt32
        let uncompressedSize: UInt32
        let localHeaderOffset: UInt32
    }

    private let fileManager: FileManager

    nonisolated init(fileManager: FileManager = .default) {
        self.fileManager = fileManager
    }

    nonisolated func extractDictionary(from zipURL: URL, destinationURL: URL, workingDirectory: URL) throws {
        let extractedDir = workingDirectory.appendingPathComponent("tmp_extract_\(UUID().uuidString)", isDirectory: true)
        try fileManager.createDirectory(at: extractedDir, withIntermediateDirectories: true)
        defer {
            try? fileManager.removeItem(at: extractedDir)
        }

#if os(macOS)
        let unzip = Process()
        unzip.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        unzip.arguments = ["-x", "-k", zipURL.path, extractedDir.path]
        try unzip.run()
        unzip.waitUntilExit()
        guard unzip.terminationStatus == 0 else {
            throw SudachiDictionaryArchiveError.unzipFailed(unzip.terminationStatus)
        }
#else
        try extractZipOnPortableRuntime(zipURL: zipURL, extractedDir: extractedDir)
#endif

        let dicFiles = (fileManager.enumerator(at: extractedDir, includingPropertiesForKeys: nil)?
            .allObjects as? [URL] ?? [])
            .filter { $0.lastPathComponent.lowercased() == SudachiCoreConfig.dictionaryFileName || $0.pathExtension.lowercased() == "dic" }

        guard let source = dicFiles.first(where: { $0.lastPathComponent.lowercased().contains("full") }) ?? dicFiles.first else {
            throw SudachiDictionaryArchiveError.noDictionaryInArchive
        }

        if fileManager.fileExists(atPath: destinationURL.path) {
            try fileManager.removeItem(at: destinationURL)
        }
        try fileManager.copyItem(at: source, to: destinationURL)
    }

    nonisolated private func extractZipOnPortableRuntime(zipURL: URL, extractedDir: URL) throws {
        let archiveData = try Data(contentsOf: zipURL)
        let entries = try parseCentralDirectory(from: archiveData)
        guard let selected = selectDictionaryEntry(from: entries) else {
            throw SudachiDictionaryArchiveError.noDictionaryInArchive
        }

        let payload = try readEntryPayload(from: archiveData, entry: selected)
        let outputURL = extractedDir.appendingPathComponent(selected.fileName, isDirectory: false)
        let outputDir = outputURL.deletingLastPathComponent()
        try fileManager.createDirectory(at: outputDir, withIntermediateDirectories: true)
        try payload.write(to: outputURL, options: .atomic)
    }

    nonisolated private func parseCentralDirectory(from data: Data) throws -> [ZipCentralEntry] {
        guard let eocdOffset = findEndOfCentralDirectoryOffset(in: data) else {
            throw SudachiDictionaryArchiveError.invalidZipArchive
        }

        let totalEntries = Int(readUInt16LE(from: data, offset: eocdOffset + 10))
        let centralDirectorySize = Int(readUInt32LE(from: data, offset: eocdOffset + 12))
        let centralDirectoryOffset = Int(readUInt32LE(from: data, offset: eocdOffset + 16))

        guard centralDirectoryOffset >= 0,
              centralDirectorySize >= 0,
              centralDirectoryOffset + centralDirectorySize <= data.count else {
            throw SudachiDictionaryArchiveError.invalidZipArchive
        }

        var entries: [ZipCentralEntry] = []
        var cursor = centralDirectoryOffset
        for _ in 0..<totalEntries {
            guard cursor + 46 <= data.count else {
                throw SudachiDictionaryArchiveError.invalidZipArchive
            }
            let sig = readUInt32LE(from: data, offset: cursor)
            guard sig == 0x02014b50 else {
                throw SudachiDictionaryArchiveError.invalidZipArchive
            }

            let generalPurposeBitFlag = readUInt16LE(from: data, offset: cursor + 8)
            let compressionMethod = readUInt16LE(from: data, offset: cursor + 10)
            let compressedSize = readUInt32LE(from: data, offset: cursor + 20)
            let uncompressedSize = readUInt32LE(from: data, offset: cursor + 24)
            let fileNameLength = Int(readUInt16LE(from: data, offset: cursor + 28))
            let extraLength = Int(readUInt16LE(from: data, offset: cursor + 30))
            let commentLength = Int(readUInt16LE(from: data, offset: cursor + 32))
            let localHeaderOffset = readUInt32LE(from: data, offset: cursor + 42)

            let fileNameStart = cursor + 46
            let fileNameEnd = fileNameStart + fileNameLength
            let next = fileNameEnd + extraLength + commentLength
            guard fileNameEnd <= data.count, next <= data.count else {
                throw SudachiDictionaryArchiveError.invalidZipArchive
            }

            let nameData = data[fileNameStart..<fileNameEnd]
            let fileName = String(data: nameData, encoding: .utf8) ?? ""

            entries.append(
                ZipCentralEntry(
                    fileName: fileName,
                    compressionMethod: compressionMethod,
                    generalPurposeBitFlag: generalPurposeBitFlag,
                    compressedSize: compressedSize,
                    uncompressedSize: uncompressedSize,
                    localHeaderOffset: localHeaderOffset
                )
            )
            cursor = next
        }

        return entries
    }

    nonisolated private func selectDictionaryEntry(from entries: [ZipCentralEntry]) -> ZipCentralEntry? {
        let dictionaryEntries = entries.filter { entry in
            let lower = entry.fileName.lowercased()
            return lower.hasSuffix(".dic") || lower.contains("/\(SudachiCoreConfig.dictionaryFileName)")
        }
        guard !dictionaryEntries.isEmpty else {
            return nil
        }
        return dictionaryEntries.first(where: { $0.fileName.lowercased().contains("full") }) ?? dictionaryEntries.first
    }

    nonisolated private func readEntryPayload(from archiveData: Data, entry: ZipCentralEntry) throws -> Data {
        if (entry.generalPurposeBitFlag & 0x0001) != 0 {
            throw SudachiDictionaryArchiveError.encryptedZipEntry
        }

        let localOffset = Int(entry.localHeaderOffset)
        guard localOffset + 30 <= archiveData.count else {
            throw SudachiDictionaryArchiveError.invalidZipEntry
        }
        let localSig = readUInt32LE(from: archiveData, offset: localOffset)
        guard localSig == 0x04034b50 else {
            throw SudachiDictionaryArchiveError.invalidZipEntry
        }

        let fileNameLength = Int(readUInt16LE(from: archiveData, offset: localOffset + 26))
        let extraLength = Int(readUInt16LE(from: archiveData, offset: localOffset + 28))
        let payloadStart = localOffset + 30 + fileNameLength + extraLength
        let payloadEnd = payloadStart + Int(entry.compressedSize)
        guard payloadStart >= 0, payloadEnd <= archiveData.count, payloadStart <= payloadEnd else {
            throw SudachiDictionaryArchiveError.invalidZipEntry
        }

        let compressedPayload = archiveData[payloadStart..<payloadEnd]

        switch entry.compressionMethod {
        case 0:
            return Data(compressedPayload)
        case 8:
            return try inflateRawDeflate(compressedPayload, expectedSize: Int(entry.uncompressedSize))
        default:
            throw SudachiDictionaryArchiveError.unsupportedCompressionMethod(entry.compressionMethod)
        }
    }

    nonisolated private func inflateRawDeflate(_ compressed: Data.SubSequence, expectedSize: Int) throws -> Data {
        let compressedData = Data(compressed)
        if compressedData.isEmpty {
            return Data()
        }

        var stream = z_stream()
        let initStatus = inflateInit2_(&stream, -MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard initStatus == Z_OK else {
            throw SudachiDictionaryArchiveError.unzipFailed(initStatus)
        }
        defer {
            _ = inflateEnd(&stream)
        }

        let outputChunkSize = max(64 * 1024, min(max(expectedSize, 0), 2 * 1024 * 1024))
        var output = Data()
        var status: Int32 = Z_OK

        try compressedData.withUnsafeBytes { inputRawBuffer in
            guard let inputBase = inputRawBuffer.bindMemory(to: Bytef.self).baseAddress else {
                throw SudachiDictionaryArchiveError.invalidZipEntry
            }

            stream.next_in = UnsafeMutablePointer<Bytef>(mutating: inputBase)
            stream.avail_in = uInt(compressedData.count)

            var chunk = [UInt8](repeating: 0, count: outputChunkSize)
            repeat {
                let produced = try chunk.withUnsafeMutableBufferPointer { buffer -> Int in
                    guard let base = buffer.baseAddress else {
                        throw SudachiDictionaryArchiveError.invalidZipEntry
                    }
                    stream.next_out = base
                    stream.avail_out = uInt(buffer.count)

                    status = inflate(&stream, Z_NO_FLUSH)
                    if status != Z_OK && status != Z_STREAM_END {
                        throw SudachiDictionaryArchiveError.unzipFailed(status)
                    }

                    return buffer.count - Int(stream.avail_out)
                }
                if produced > 0 {
                    output.append(contentsOf: chunk[0..<produced])
                }
            } while status != Z_STREAM_END
        }

        return output
    }

    nonisolated private func findEndOfCentralDirectoryOffset(in data: Data) -> Int? {
        let signature: UInt32 = 0x06054b50
        let minRecordSize = 22
        guard data.count >= minRecordSize else {
            return nil
        }
        let maxComment = 65535
        let searchWindow = min(data.count, minRecordSize + maxComment)
        let start = data.count - searchWindow
        guard start >= 0 else {
            return nil
        }

        var idx = data.count - minRecordSize
        while idx >= start {
            if readUInt32LE(from: data, offset: idx) == signature {
                return idx
            }
            idx -= 1
        }
        return nil
    }

    nonisolated private func readUInt16LE(from data: Data, offset: Int) -> UInt16 {
        let b0 = UInt16(data[offset])
        let b1 = UInt16(data[offset + 1]) << 8
        return b0 | b1
    }

    nonisolated private func readUInt32LE(from data: Data, offset: Int) -> UInt32 {
        let b0 = UInt32(data[offset])
        let b1 = UInt32(data[offset + 1]) << 8
        let b2 = UInt32(data[offset + 2]) << 16
        let b3 = UInt32(data[offset + 3]) << 24
        return b0 | b1 | b2 | b3
    }
}
