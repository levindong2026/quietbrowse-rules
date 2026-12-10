import Foundation
import CryptoKit

public struct ManifestVerifier: Sendable {
    private let publicKey: Data
    private let allowedHosts: Set<String>

    public init(publicKey: Data, allowedHosts: Set<String>) throws {
        guard (try? Curve25519.Signing.PublicKey(rawRepresentation: publicKey)) != nil else {
            throw ManifestError.invalidPublicKey
        }
        guard !allowedHosts.isEmpty, allowedHosts.allSatisfy({ !$0.isEmpty && !$0.contains("/") && !$0.contains(":") }) else {
            throw ManifestError.invalidTrustedHosts
        }
        self.publicKey = publicKey
        self.allowedHosts = Set(allowedHosts.map { $0.lowercased() })
    }

    public func verify(envelope: Data) throws -> RuleManifest {
        guard envelope.count <= RuleLimits.maximumEnvelopeBytes,
              let signed = try? JSONDecoder().decode(SignedEnvelope.self, from: envelope),
              !signed.payload.isEmpty, signed.payload.count <= RuleLimits.maximumPayloadBytes,
              signed.signature.count == 64 else {
            throw ManifestError.invalidEnvelope
        }
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: publicKey)
        guard key.isValidSignature(signed.signature, for: signed.payload) else {
            throw ManifestError.invalidSignature
        }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        guard var manifest = try? decoder.decode(RuleManifest.self, from: signed.payload) else {
            throw ManifestError.invalidPayload
        }
        guard let object = try? JSONSerialization.jsonObject(with: signed.payload) as? [String: Any] else { throw ManifestError.invalidPayload }
        if manifest.schemaVersion == 1 {
            guard object["enhanced"] == nil else { throw ManifestError.invalidPayload }
        } else if manifest.schemaVersion == 2 {
            guard Set(object.keys) == Set(["schemaVersion","version","publishedAt","locale","shards","enhanced"]),
                  let extra = object["enhanced"] as? [String: Any],
                  Set(extra.keys) == Set(["url","sha256","byteCount","engineABI"]) else { throw ManifestError.invalidPayload }
        }
        try validateMetadata(manifest)
        manifest.authenticatedEnvelope = envelope
        return manifest
    }

    static func isSafeVersion(_ version: String) -> Bool {
        let bytes = Array(version.utf8)
        guard (1...64).contains(bytes.count), let first = bytes.first, isAlphanumeric(first) else { return false }
        return bytes.allSatisfy { isAlphanumeric($0) || $0 == 45 || $0 == 46 || $0 == 95 }
    }

    private static func isAlphanumeric(_ byte: UInt8) -> Bool {
        (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte)
    }

    private func validateMetadata(_ manifest: RuleManifest) throws {
        guard [1, 2].contains(manifest.schemaVersion) else { throw ManifestError.unsupportedSchema }
        guard Self.isSafeVersion(manifest.version) else { throw ManifestError.invalidVersion }
        guard manifest.locale == "en" || RuleLocale.enhancedIdentifiers.contains(manifest.locale) else {
            throw ManifestError.invalidLocale
        }
        guard manifest.shards.count == RuleLimits.shardCount,
              Set(manifest.shards.map(\.index)) == Set(1...RuleLimits.shardCount) else {
            throw ManifestError.invalidShards
        }
        guard manifest.publishedAt.timeIntervalSince1970.isFinite else { throw ManifestError.invalidPayload }
        if manifest.schemaVersion == 2 {
            guard EnhancedRuleLocale(rawValue: manifest.locale) != nil else { throw ManifestError.invalidLocale }
            guard let extra = manifest.enhanced else { throw ManifestError.unsupportedSchema }
            guard extra.engineABI == 1 else { throw EnhancedRulesError.incompatibleEngine }
            guard (2...RuleLimits.maximumEnhancedBytes).contains(extra.byteCount), Self.isDigest(extra.sha256),
                  extra.url.scheme == "https", extra.url.user == nil, extra.url.password == nil,
                  extra.url.query == nil, extra.url.fragment == nil, extra.url.port == nil || extra.url.port == 443,
                  extra.url.path == "/v2/rules/\(manifest.version)/extra.json",
                  URLComponents(url: extra.url, resolvingAgainstBaseURL: false)?.percentEncodedPath == "/v2/rules/\(manifest.version)/extra.json" else { throw ManifestError.invalidResource }
            guard let host = extra.url.host?.lowercased(), allowedHosts.contains(host) else { throw ManifestError.untrustedHost }
        }
        for part in manifest.shards {
            guard (2...RuleLimits.maximumShardBytes).contains(part.byteCount),
                  (0...RuleLimits.maximumRulesPerShard).contains(part.ruleCount),
                  part.sha256.utf8.count == 64,
                  part.sha256.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
                  part.url.scheme?.lowercased() == "https",
                  part.url.user == nil, part.url.password == nil,
                  part.url.fragment == nil, part.url.port == nil || part.url.port == 443,
                  part.url.absoluteString.utf8.count <= 8192 else {
                throw ManifestError.invalidResource
            }
            guard let host = part.url.host?.lowercased(), allowedHosts.contains(host) else {
                throw ManifestError.untrustedHost
            }
        }
    }

    static func isDigest(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    public func verifyEnhancedRules(manifest: RuleManifest, bytes: Data) throws -> VerifiedEnhancedRules {
        guard let envelope = manifest.authenticatedEnvelope,
              try verify(envelope: envelope) == manifest else { throw EnhancedRulesError.rulesUnavailable }
        guard manifest.schemaVersion == 2, let descriptor = manifest.enhanced else { throw EnhancedRulesError.legacySnapshot }
        try EnhancedRuleBundle.validate(bytes: bytes, descriptor: descriptor, manifest: manifest)
        return VerifiedEnhancedRules(manifest: manifest, descriptor: descriptor, bytes: bytes)
    }

    private struct SignedEnvelope: Decodable {
        let payload: Data
        let signature: Data
    }
}
