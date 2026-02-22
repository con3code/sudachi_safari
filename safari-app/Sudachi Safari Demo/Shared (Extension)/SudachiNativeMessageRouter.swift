import Foundation

private enum NativeMessageAction: String {
    case ping = "ping"
    case ensureDictionary = "ensure_dictionary"
    case dictionaryStatus = "dictionary_status"
    case readDictionaryChunk = "read_dictionary_chunk"
}

final class SudachiNativeMessageRouter {
    private let storage = SudachiDictionaryStorage()
    private let chunkReadLock = NSLock()
    private var cachedDictionaryPath: String?
    private var cachedDictionarySize: UInt64 = 0
    private var cachedDictionaryHandle: FileHandle?

    deinit {
        invalidateCachedHandle()
    }

    func handle(message: Any?) async -> [String: Any] {
        guard
            let request = message as? [String: Any],
            let actionRaw = request["action"] as? String,
            let action = NativeMessageAction(rawValue: actionRaw)
        else {
            return failure(action: nil, error: "Message must be an object with an 'action' key.")
        }

        do {
            switch action {
            case .ping:
                return success(action: action)
            case .ensureDictionary:
                let dictionary = try await SudachiDictionaryRepository.shared.ensureFullDictionary()
                return success(action: action, payload: [
                    "dictionary": dictionary
                ])
            case .dictionaryStatus:
                let dictionary = try await SudachiDictionaryRepository.shared.dictionaryStatus()
                return success(action: action, payload: [
                    "dictionary": dictionary,
                    "preferred_engine": SudachiEngine.full.rawValue,
                    "persistent_cache_enabled": SudachiSettingsStore.shared.persistentCacheEnabled
                ])
            case .readDictionaryChunk:
                let offset = (request["offset"] as? NSNumber)?.uint64Value ?? 0
                let length = max(1, (request["length"] as? NSNumber)?.intValue ?? (1024 * 1024))
                let payload = try readDictionaryChunk(offset: offset, length: length)
                return success(action: action, payload: payload)
            }
        } catch {
            return failure(action: action, error: error.localizedDescription)
        }
    }

    private func readDictionaryChunk(offset: UInt64, length: Int) throws -> [String: Any] {
        chunkReadLock.lock()
        defer { chunkReadLock.unlock() }

        let state = storage.currentState()
        guard state.exists, !state.path.isEmpty else {
            throw NSError(domain: "SudachiNativeMessageRouter", code: 1, userInfo: [NSLocalizedDescriptionKey: "dictionary is missing"])
        }

        let totalSize = state.size
        guard offset <= totalSize else {
            throw NSError(domain: "SudachiNativeMessageRouter", code: 2, userInfo: [NSLocalizedDescriptionKey: "offset out of range"])
        }

        let maxChunk = 1024 * 1024
        let requested = min(max(length, 1), maxChunk)
        let remaining = Int(totalSize - offset)
        let readSize = min(requested, remaining)

        let handle = try dictionaryHandle(for: state)

        do {
            try handle.seek(toOffset: offset)
        } catch {
            invalidateCachedHandle()
            throw error
        }

        let chunk: Data
        do {
            chunk = try handle.read(upToCount: readSize) ?? Data()
        } catch {
            invalidateCachedHandle()
            throw error
        }
        let nextOffset = offset + UInt64(chunk.count)

        return [
            "offset": NSNumber(value: offset),
            "next_offset": NSNumber(value: nextOffset),
            "total_size": NSNumber(value: totalSize),
            "bytes_read": chunk.count,
            "chunk_base64": chunk.base64EncodedString(),
            "eof": nextOffset >= totalSize
        ]
    }

    private func dictionaryHandle(for state: SudachiDictionaryFileState) throws -> FileHandle {
        if let handle = cachedDictionaryHandle,
           cachedDictionaryPath == state.path,
           cachedDictionarySize == state.size {
            return handle
        }

        invalidateCachedHandle()
        let fileURL = URL(fileURLWithPath: state.path)
        let handle = try FileHandle(forReadingFrom: fileURL)
        cachedDictionaryHandle = handle
        cachedDictionaryPath = state.path
        cachedDictionarySize = state.size
        return handle
    }

    private func invalidateCachedHandle() {
        if let handle = cachedDictionaryHandle {
            try? handle.close()
        }
        cachedDictionaryHandle = nil
        cachedDictionaryPath = nil
        cachedDictionarySize = 0
    }

    private func success(action: NativeMessageAction, payload: [String: Any] = [:]) -> [String: Any] {
        var response: [String: Any] = [
            "ok": true,
            "action": action.rawValue
        ]
        for (key, value) in payload {
            response[key] = value
        }
        return response
    }

    private func failure(action: NativeMessageAction?, error: String) -> [String: Any] {
        var response: [String: Any] = [
            "ok": false,
            "error": error
        ]
        if let action {
            response["action"] = action.rawValue
        }
        return response
    }
}
