import Foundation

public enum RuleLimits {
    public static let shardCount = 4
    public static let maximumRulesPerShard = 150_000
    public static let maximumShardBytes = 32 * 1024 * 1024
    public static let maximumEnvelopeBytes = 128 * 1024
    public static let maximumPayloadBytes = 64 * 1024
    public static let maximumEnhancedBytes = 1024 * 1024
    public static let maximumEnhancedSourceBytes = 512 * 1024
    public static let maximumEnhancedRecords = 10_000
}

public struct RuleResource: Codable, Sendable, Equatable {
    public let index: Int
    public let url: URL
    public let sha256: String
    public let byteCount: Int
    public let ruleCount: Int

    public init(index: Int, url: URL, sha256: String, byteCount: Int, ruleCount: Int) {
        self.index = index
        self.url = url
        self.sha256 = sha256
        self.byteCount = byteCount
        self.ruleCount = ruleCount
    }
}

public struct RuleManifest: Codable, Sendable, Equatable {
    public let schemaVersion: Int
    public let version: String
    public let publishedAt: Date
    public let locale: String
    public let shards: [RuleResource]
    public let enhanced: EnhancedRuleResource?
    var authenticatedEnvelope: Data? = nil

    enum CodingKeys: String, CodingKey {
        case schemaVersion, version, publishedAt, locale, shards, enhanced
    }

    public init(schemaVersion: Int = 1, version: String, publishedAt: Date, locale: String, shards: [RuleResource], enhanced: EnhancedRuleResource? = nil) {
        self.schemaVersion = schemaVersion
        self.version = version
        self.publishedAt = publishedAt
        self.locale = locale
        self.shards = shards
        self.enhanced = enhanced
    }

    public static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.schemaVersion == rhs.schemaVersion && lhs.version == rhs.version &&
        lhs.publishedAt == rhs.publishedAt && lhs.locale == rhs.locale && lhs.shards == rhs.shards && lhs.enhanced == rhs.enhanced
    }
}

public enum ManifestError: Error, Sendable, Equatable {
    case invalidPublicKey
    case invalidTrustedHosts
    case invalidEnvelope
    case invalidSignature
    case invalidPayload
    case unsupportedSchema
    case invalidVersion
    case invalidLocale
    case invalidShards
    case invalidResource
    case untrustedHost
}

public enum RuleStorageError: Error, Sendable, Equatable {
    case invalidStorageRoot
    case unverifiedManifest
    case invalidResources
    case contentMismatch(index: Int)
    case invalidJSON(index: Int)
    case ruleCountMismatch(index: Int)
    case versionCollision
    case foreignSnapshot
    case invalidActivePointer
    case unsafeFile
}

public struct RuleSnapshot: Sendable, Equatable {
    public let manifest: RuleManifest
    public let directory: URL

    public func resourceURL(for index: Int) throws -> URL {
        guard (1...RuleLimits.shardCount).contains(index) else {
            throw RuleStorageError.invalidResources
        }
        return directory.appendingPathComponent("rules-\(index).json")
    }
}
