import Foundation

public struct EnhancedRuleResource: Codable, Sendable, Equatable {
    public let url: URL
    public let sha256: String
    public let byteCount: Int
    public let engineABI: Int
    public init(url: URL, sha256: String, byteCount: Int, engineABI: Int) {
        self.url = url; self.sha256 = sha256; self.byteCount = byteCount; self.engineABI = engineABI
    }
}

public enum EnhancedRulesError: String, Error, Equatable, Sendable {
    case rulesUnavailable, installationPending, incompatibleEngine, legacySnapshot
}

/// Authenticated bounded data; browser execution and site behavior are separate verdicts.
public struct VerifiedEnhancedRules: Sendable, Equatable {
    public let manifest: RuleManifest
    public let descriptor: EnhancedRuleResource
    public let bytes: Data
    internal init(manifest: RuleManifest, descriptor: EnhancedRuleResource, bytes: Data) {
        self.manifest = manifest; self.descriptor = descriptor; self.bytes = bytes
    }
}
