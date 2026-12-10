import Foundation

public struct EnhancedPreferences: Codable, Equatable, Sendable {
    public let schemaVersion: Int
    public let enabled: Bool
    public let storagePolicy: EnhancedStoragePolicy

    public static let initial = EnhancedPreferences(enabled: true,
        storagePolicy: EnhancedStoragePolicy(local: false, session: false, cookie: false))

    public init(enabled: Bool, storagePolicy: EnhancedStoragePolicy) {
        schemaVersion = 1; self.enabled = enabled; self.storagePolicy = storagePolicy
    }

    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: EnhancedJSONKey.self)
        guard Set(values.allKeys.map(\.stringValue)) == ["schemaVersion", "enabled", "storagePolicy"] else {
            throw EnhancedBridgeError.invalidMessage
        }
        schemaVersion = try values.decode(Int.self, forKey: EnhancedJSONKey("schemaVersion"))
        guard schemaVersion == 1 else { throw EnhancedBridgeError.unsupportedVersion }
        enabled = try values.decode(Bool.self, forKey: EnhancedJSONKey("enabled"))
        storagePolicy = try values.decode(EnhancedStoragePolicy.self, forKey: EnhancedJSONKey("storagePolicy"))
    }
}

public enum EnhancedPreferencesError: Error { case invalidFile }

/// These files contain local preferences and a probe timestamp, never page data.
/// Keep the probe separate so an extension process cannot overwrite a host preference update.
public struct EnhancedPreferencesStore: Sendable {
    public let root: URL
    public init(root: URL) { self.root = root }

    public func load() throws -> EnhancedPreferences {
        guard let data = try read("preferences.json") else { return .initial }
        let value = try JSONDecoder().decode(EnhancedPreferences.self, from: data)
        guard value.schemaVersion == 1 else { throw EnhancedPreferencesError.invalidFile }
        return value
    }

    public func save(_ value: EnhancedPreferences) throws {
        guard value.schemaVersion == 1 else { throw EnhancedPreferencesError.invalidFile }
        try write(JSONEncoder().encode(value), name: "preferences.json")
    }

    public func recordProbe(at date: Date) throws {
        guard date.timeIntervalSince1970.isFinite else { throw EnhancedPreferencesError.invalidFile }
        try write(JSONEncoder().encode(Probe(schemaVersion: 1, date: date)), name: "probe.json")
    }

    public func lastProbe() throws -> Date? {
        guard let data = try read("probe.json") else { return nil }
        let value = try JSONDecoder().decode(Probe.self, from: data)
        guard value.schemaVersion == 1, value.date.timeIntervalSince1970.isFinite else {
            throw EnhancedPreferencesError.invalidFile
        }
        return value.date
    }

    /// Read-only evidence of a recent native handler contact, never a website-permission verdict.
    public func recentProbe(at now: Date) throws -> Date? {
        guard let date = try lastProbe() else { return nil }
        let age = now.timeIntervalSince(date)
        return age.isFinite && age >= 0 && age < 86_400 ? date : nil
    }

    private struct Probe: Codable { let schemaVersion: Int; let date: Date }

    private func read(_ name: String) throws -> Data? {
        let file = root.appendingPathComponent(name)
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        let size = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard size.isRegularFile == true, let count = size.fileSize, count <= 16_384 else {
            throw EnhancedPreferencesError.invalidFile
        }
        let data = try Data(contentsOf: file)
        guard data.count <= 16_384 else { throw EnhancedPreferencesError.invalidFile }
        return data
    }

    private func write(_ data: Data, name: String) throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try data.write(to: root.appendingPathComponent(name), options: .atomic)
    }
}
