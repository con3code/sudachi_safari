import Foundation

final class SudachiSettingsStore {
    static let shared = SudachiSettingsStore()

    private let defaults: UserDefaults

    private init(defaults: UserDefaults? = UserDefaults(suiteName: SudachiCoreConfig.sharedAppGroupID)) {
        self.defaults = defaults ?? .standard
        self.defaults.register(defaults: [
            SudachiCoreConfig.persistentCacheEnabledKey: true
        ])
    }

    var preferredEngine: SudachiEngine {
        get {
            SudachiEngine(rawValueOrDefault: defaults.string(forKey: SudachiCoreConfig.preferredEngineKey))
        }
        set {
            defaults.set(newValue.rawValue, forKey: SudachiCoreConfig.preferredEngineKey)
        }
    }

    var persistentCacheEnabled: Bool {
        get {
            defaults.bool(forKey: SudachiCoreConfig.persistentCacheEnabledKey)
        }
        set {
            defaults.set(newValue, forKey: SudachiCoreConfig.persistentCacheEnabledKey)
        }
    }
}
