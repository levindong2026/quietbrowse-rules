import Foundation

public enum EnhancedBridgeError: String, Error, Equatable, Sendable {
    case messageTooLarge, invalidMessage, unsupportedVersion, unsupportedRequest
}

public enum EnhancedBridgeRequest: Equatable, Sendable {
    case configuration
    case probe
    case setPreferences(EnhancedPreferences)

    public static func decode(_ data: Data) throws -> Self {
        guard data.count <= 4096 else { throw EnhancedBridgeError.messageTooLarge }
        let wire: Wire
        do { wire = try JSONDecoder().decode(Wire.self, from: data) }
        catch { throw EnhancedBridgeError.invalidMessage }
        guard wire.schemaVersion == 1 else { throw EnhancedBridgeError.unsupportedVersion }
        switch wire.type {
        case "configuration.get": return .configuration
        case "diagnostic.probe": return .probe
        case "preferences.set":
            guard let preferences = wire.preferences else { throw EnhancedBridgeError.invalidMessage }
            return .setPreferences(preferences)
        default: throw EnhancedBridgeError.unsupportedRequest
        }
    }

    private struct Wire: Decodable {
        let schemaVersion: Int
        let type: String
        let preferences: EnhancedPreferences?
        init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: EnhancedJSONKey.self)
            type = try values.decode(String.self, forKey: EnhancedJSONKey("type"))
            let expected: Set<String> = type == "preferences.set" ? ["schemaVersion", "type", "preferences"] : ["schemaVersion", "type"]
            guard Set(values.allKeys.map(\.stringValue)) == expected else {
                throw EnhancedBridgeError.invalidMessage
            }
            schemaVersion = try values.decode(Int.self, forKey: EnhancedJSONKey("schemaVersion"))
            preferences = type == "preferences.set" ? try values.decode(EnhancedPreferences.self, forKey: EnhancedJSONKey("preferences")) : nil
        }
    }
}

struct EnhancedJSONKey: CodingKey {
    let stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

public struct EnhancedStoragePolicy: Codable, Equatable, Sendable {
    public let local: Bool
    public let session: Bool
    public let cookie: Bool
    public init(local: Bool, session: Bool, cookie: Bool) {
        self.local = local; self.session = session; self.cookie = cookie
    }
    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: EnhancedJSONKey.self)
        guard Set(values.allKeys.map(\.stringValue)) == ["local", "session", "cookie"] else {
            throw EnhancedBridgeError.invalidMessage
        }
        local = try values.decode(Bool.self, forKey: EnhancedJSONKey("local"))
        session = try values.decode(Bool.self, forKey: EnhancedJSONKey("session"))
        cookie = try values.decode(Bool.self, forKey: EnhancedJSONKey("cookie"))
    }
}

public enum EnhancedRuleLocale: String, Encodable, Sendable {
    /// Canonical protocol identifiers. Availability still comes from the
    /// configured published feeds and authenticated snapshot metadata.
    case en
    case bs, zh, hr, cs, da, nl, et, fi, fr, de, el, he, hi, hu, `is`, id, it
    case ja, ko, mk, ms, cnr, no, pl, ro, ru, sr, sk, es, th, vi
    case pt, ar, uk, sv, tr

    /// Inputs come from verified metadata; this lookup does not authenticate them.
    /// Only an absent active snapshot may fall back to the bundled locale.
    public static func selected(active: String?, bundled: String) -> Self? {
        Self(rawValue: active ?? bundled)
    }
}

public struct EnhancedBridgeConfiguration: Encodable, Sendable {
    public let schemaVersion = 1
    public let preferenceEnabled: Bool
    /// Native configuration cannot prove website access or that a content script is running.
    public let websitePermission = "unverified"
    public let storagePolicy: EnhancedStoragePolicy
    public let engineVersion: String
    public let ruleLocale: EnhancedRuleLocale
    public init(preferenceEnabled: Bool, storagePolicy: EnhancedStoragePolicy, engineVersion: String,
                ruleLocale: EnhancedRuleLocale = .en) {
        self.preferenceEnabled = preferenceEnabled; self.storagePolicy = storagePolicy; self.engineVersion = engineVersion
        self.ruleLocale = ruleLocale
    }
}

public struct EnhancedBridgeService: Sendable {
    public let store: EnhancedPreferencesStore
    public let engineVersion: String
    public let ruleLocale: EnhancedRuleLocale
    public init(store: EnhancedPreferencesStore, engineVersion: String, ruleLocale: EnhancedRuleLocale = .en) {
        self.store = store; self.engineVersion = engineVersion
        self.ruleLocale = ruleLocale
    }

    public func respond(to data: Data, at date: Date) throws -> Data {
        switch try EnhancedBridgeRequest.decode(data) {
        case .configuration:
            return try configuration()
        case .probe:
            try store.recordProbe(at: date)
            return try JSONEncoder().encode(ProbeReply(schemaVersion: 1, probeRecorded: true))
        case .setPreferences(let preferences):
            try store.save(preferences)
            return try configuration()
        }
    }

    private func configuration() throws -> Data {
        let preference = try store.load()
        return try JSONEncoder().encode(EnhancedBridgeConfiguration(preferenceEnabled: preference.enabled,
            storagePolicy: preference.storagePolicy, engineVersion: engineVersion, ruleLocale: ruleLocale))
    }

    private struct ProbeReply: Encodable { let schemaVersion: Int; let probeRecorded: Bool }
}
