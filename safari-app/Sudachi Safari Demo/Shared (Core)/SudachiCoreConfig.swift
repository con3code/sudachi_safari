import Foundation

enum SudachiCoreConfig {
    static let sharedAppGroupID = "group.com.con3.Sudachi-Safari-Demo"
    static let preferredEngineKey = "preferred_engine"
    static let persistentCacheEnabledKey = "persistent_cache_enabled"
    static let dictionaryDirectoryName = "SudachiDict"
    static let dictionaryFileName = "system_full.dic"
    static let dictionaryMinimumValidSizeBytes: UInt64 = 1_000_000
}

enum SudachiEngine: String {
    case wasm
    case full

    init(rawValueOrDefault value: String?) {
        self = value == SudachiEngine.wasm.rawValue ? .wasm : .full
    }
}
