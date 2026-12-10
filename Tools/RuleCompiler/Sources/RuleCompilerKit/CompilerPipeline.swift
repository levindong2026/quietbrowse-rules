// SPDX-License-Identifier: GPL-3.0-only
import Foundation
import CryptoKit
import ContentBlockerConverter
import QuietBrowseCore

public enum CompilerError: Error {
    case invalidSourceDigest
    case invalidCatalog
    case unsupportedLicense(String)
    case truncatedRules(Int)
    case invalidSafariVersion
    case oversizedShard
    case invalidNativePopupLowering
}

public struct SourceRule: Sendable {
    public let source: String
    public let line: Int
    public let text: String
    public init(source: String, line: Int, text: String) {
        self.source = source; self.line = line; self.text = text
    }
}

public struct UnsupportedRule: Codable, Sendable {
    public let source: String
    public let line: Int
    public let rule: String
    public let reason: String
}

public struct ConversionStatistics: Codable, Sendable {
    public let inputRules: Int
    public let parsedRules: Int
    public let safariRules: Int
    public let advancedRules: Int
    public let converterErrors: Int
    public let discardedRules: Int
}

public struct CompiledRules {
    public let shards: [Int: Data]
    public let orderedRules: Data
    public let advancedRules: String
    public let unsupported: [UnsupportedRule]
    public let statistics: ConversionStatistics
    public let scriptletSerialization: ScriptletSerializationReport
    public let partialPageRules: PartialPageRuleReport
}

public struct ScriptletSerializationReport: Codable, Sendable {
    public let adapterVersion: String
    public let inputUboRules: Int
    public let acceptedUboRules: Int
    public let rejectedUboRules: Int
    public let canonicalizedUboRules: Int
    public let prepared: [PreparedRule]
    public struct PreparedRule: Codable, Sendable {
        public let source: String
        public let line: Int
        public let originalRule: String
        public let preparedRule: String
        public let canonicalized: Bool
    }
}

public enum CompilerPipeline {
    public static let engineRevision = "6b39503b2e12b676a9dc11069032aa818a188e88"
    /// All four content blockers together, each keeping one slot for its diagnostic sentinel.
    public static let maximumCombinedRules = 4 * (RuleLimits.maximumRulesPerShard - 1)

    public static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    public static func verifySource(_ data: Data, expectedSHA256: String) throws {
        guard digest(data) == expectedSHA256 else { throw CompilerError.invalidSourceDigest }
    }

    public static func convert(lines: [String], safariVersion: Double) throws -> CompiledRules {
        try convert(records: lines.enumerated().map { SourceRule(source: "input", line: $0.offset + 1, text: $0.element) }, safariVersion: safariVersion)
    }

    public static func convert(records: [SourceRule], safariVersion: Double) throws -> CompiledRules {
        guard safariVersion.isFinite, (17...99).contains(safariVersion) else { throw CompilerError.invalidSafariVersion }
        let version = SafariVersion(safariVersion)
        let converter = ContentBlockerConverter()
        let effective = records.filter {
            let text = $0.text.trimmingCharacters(in: .whitespacesAndNewlines)
            return !text.isEmpty && !text.hasPrefix("!") && !text.hasPrefix("[Adblock")
        }
        var unsupported: [UnsupportedRule] = []
        var prepared: [NativePopupRuleAdapter.Source] = []
        var serializationRecords: [ScriptletSerializationReport.PreparedRule] = []
        var partialRecords: [PartialPageRuleReport.Record] = []
        var inputUboRules = 0, rejectedUboRules = 0
        for record in effective {
            let isUbo = UboScriptletSerialization.isUbo(record.text)
            if isUbo { inputUboRules += 1 }
            let serialized: UboScriptletSerialization.Prepared
            do { serialized = try UboScriptletSerialization.prepare(record.text) }
            catch {
                if isUbo { rejectedUboRules += 1 }
                unsupported.append(UnsupportedRule(source: record.source, line: record.line, rule: record.text,
                    reason: "\(UboScriptletSerialization.version): \(error)"))
                continue
            }
            var single = converter.convertArray(rules: [serialized.text], safariVersion: version, advancedBlocking: true)
            var popup = NativePopupRuleAdapter.analyze(serialized.text, safariVersion: version, single: single)
            var text = serialized.text
            if popup?.unprovenException == true {
                // A popup exception that cannot be lowered natively would otherwise reject
                // the whole locale. Keep its other content types; never widen it to all types.
                guard let narrowed = PopupExceptionNarrowing.withoutPopup(text) else {
                    unsupported.append(UnsupportedRule(source: record.source, line: record.line, rule: record.text,
                        reason: "\(PopupExceptionNarrowing.version): popup-only exception without native lowering omitted"))
                    continue
                }
                text = narrowed
                single = converter.convertArray(rules: [text], safariVersion: version, advancedBlocking: true)
                popup = NativePopupRuleAdapter.analyze(text, safariVersion: version, single: single)
                unsupported.append(UnsupportedRule(source: record.source, line: record.line, rule: record.text,
                    reason: "\(PopupExceptionNarrowing.version): popup part of exception omitted; kept as \(text)"))
                if popup?.unprovenException == true { continue }
            }
            prepared.append(.init(record: record, text: text, popup: popup))
            if serialized.isUbo {
                serializationRecords.append(.init(source: record.source, line: record.line, originalRule: record.text,
                    preparedRule: serialized.text, canonicalized: serialized.canonicalized))
            }
            if single.errorsCount > 0 || single.sourceRulesCount == 0 || popup?.quarantineReason != nil {
                let partial = partialRecords.count < 128 ? PopupRuleAdapter.prepare(record.text) : nil
                if let partial {
                    partialRecords.append(.init(source:record.source,line:record.line,originalRule:record.text,advancedRule:partial))
                }
                unsupported.append(UnsupportedRule(source: record.source, line: record.line, rule: record.text,
                    reason: (single.errorsCount > 0 ? "Converter rejected syntax or Safari-incompatible options (\(single.errorsCount) error(s))" :
                        single.sourceRulesCount == 0 ? "Converter produced no parsed rule" : "") +
                        (popup?.quarantineReason.map { "; " + $0 } ?? "") +
                        (partial == nil ? "" : "; \(PopupRuleAdapter.version): \(PopupRuleAdapter.limitation)")))
            }
        }
        let result = try converter.convertArrayForSharding(rules: prepared.map(\.text), safariVersion: version, advancedBlocking: true, maximumRules: maximumCombinedRules)
        guard result.discardedSafariRules == 0 else { throw CompilerError.truncatedRules(result.discardedSafariRules) }
        let native = try NativePopupRuleAdapter.lower(prepared, originalJSON: Data(result.safariRulesJSON.utf8),
            converter: converter, safariVersion: version)
        let ordered = try CSSRuleCanonicalizer.canonicalize(native)
        let shards = try DiagnosticSentinels.attach(to: RuleSharder.shard(
            orderedRules: ordered, maximumRules: RuleLimits.maximumRulesPerShard - 1))
        guard shards.values.allSatisfy({ $0.count <= RuleLimits.maximumShardBytes }) else { throw CompilerError.oversizedShard }
        let vendorAdvanced = result.advancedRulesText ?? ""
        let advanced = partialRecords.isEmpty ? vendorAdvanced : vendorAdvanced +
            (vendorAdvanced.isEmpty || vendorAdvanced.hasSuffix("\n") ? "" : "\n") + partialRecords.map(\.advancedRule).joined(separator:"\n") + "\n"
        return CompiledRules(shards: shards, orderedRules: ordered, advancedRules: advanced,
            unsupported: unsupported, statistics: ConversionStatistics(inputRules: effective.count,
                parsedRules: result.sourceRulesCount, safariRules: try RuleValidator.validate(json: ordered, maximumRules: Int.max), advancedRules: result.advancedRulesCount + partialRecords.count,
                converterErrors: result.errorsCount, discardedRules: result.discardedSafariRules),
            scriptletSerialization: ScriptletSerializationReport(adapterVersion: UboScriptletSerialization.version,
                inputUboRules: inputUboRules, acceptedUboRules: serializationRecords.count, rejectedUboRules: rejectedUboRules,
                canonicalizedUboRules: serializationRecords.filter(\.canonicalized).count, prepared: serializationRecords),
            partialPageRules:.init(adapterVersion:PopupRuleAdapter.version,scope:PopupRuleAdapter.limitation,prepared:partialRecords))
    }
}

public struct SourceCatalog: Codable {
    public let schemaVersion: Int
    public let version: String
    public let publishedAt: Date
    public let locale: String
    public let resourceBaseURL: URL
    public let sources: [Source]

    public struct Source: Codable {
        public let name: String
        public let url: URL
        public let path: String
        public let version: String
        public let revision: String
        public let sha256: String
        public let license: String
        public let licenseURL: URL
        public let language: String
    }

    public static func load(from url: URL) throws -> SourceCatalog {
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        let catalog = try decoder.decode(Self.self, from: Data(contentsOf: url))
        guard catalog.schemaVersion == 1, !catalog.sources.isEmpty,
              catalog.version.range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"#, options: .regularExpression) != nil,
              catalog.locale == "en" || RuleLocale.enhancedIdentifiers.contains(catalog.locale),
              catalog.resourceBaseURL.scheme == "https", catalog.resourceBaseURL.host != nil,
              catalog.resourceBaseURL.user == nil, catalog.resourceBaseURL.password == nil,
              catalog.resourceBaseURL.query == nil, catalog.resourceBaseURL.fragment == nil else {
            throw CompilerError.invalidCatalog
        }
        return catalog
    }

    /// License expressions reviewed for redistribution in published rule data.
    /// Keep in step with Extensions/Enhanced/Resources/rule-metadata.js.
    public static let admittedLicenses: Set<String> = [
        "CC-BY-SA-3.0", "CC-BY-SA-4.0", "CC-BY-3.0", "CC-BY-4.0", "CC0-1.0", "MIT", "Unlicense", "Apache-2.0",
        "GPL-3.0-only AND LicenseRef-Dandelicence-1.4", "GPL-3.0-only", "CC-BY-3.0 AND GPL-3.0-only", "LGPL-3.0-only"
    ]

    public func readRules(relativeTo directory: URL) throws -> [SourceRule] {
        var rules: [SourceRule] = []
        for source in sources {
            guard Self.admittedLicenses.contains(source.license) else { throw CompilerError.unsupportedLicense(source.name) }
            guard source.url.scheme == "https", source.licenseURL.scheme == "https", !source.path.isEmpty else {
                throw CompilerError.invalidCatalog
            }
            let file = directory.appendingPathComponent(source.path)
            let data = try Data(contentsOf: file)
            try CompilerPipeline.verifySource(data, expectedSHA256: source.sha256)
            guard let text = String(data: data, encoding: .utf8) else { throw CompilerError.invalidCatalog }
            rules += text.components(separatedBy: .newlines).enumerated().map {
                SourceRule(source: source.name, line: $0.offset + 1, text: $0.element)
            }
        }
        return rules
    }
}

public struct CoverageReport: Encodable {
    public let engineRevision: String
    public let engineVersion: String
    public let safariVersion: Double
    public let sources: [SourceCatalog.Source]
    public let statistics: ConversionStatistics
    public let unsupported: [UnsupportedRule]
    public let advancedSHA256: String
    public let scriptletSerialization: ScriptletSerializationReport
    public let partialPageRules: PartialPageRuleReport
}

public enum ArtifactWriter {
    public static func write(_ result: CompiledRules, catalog: SourceCatalog, safariVersion: Double,
                             output: URL, signingKey: Data? = nil) throws {
        let manager = FileManager.default
        let encoder = JSONEncoder(); encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.sortedKeys, .prettyPrinted, .withoutEscapingSlashes]
        let shards = try (1...4).map { index -> RuleResource in
            guard let data = result.shards[index] else { throw CompilerError.invalidCatalog }
            return RuleResource(index: index, url: catalog.resourceBaseURL.appendingPathComponent("rules-\(index).json"),
                sha256: CompilerPipeline.digest(data), byteCount: data.count, ruleCount: try RuleValidator.validate(json: data))
        }
        let manifest = RuleManifest(version: catalog.version, publishedAt: catalog.publishedAt, locale: catalog.locale, shards: shards)
        let payload = try encoder.encode(manifest)
        let parent = output.deletingLastPathComponent()
        try manager.createDirectory(at: parent, withIntermediateDirectories: true)
        let staging = parent.appendingPathComponent(".compiler-\(UUID())", isDirectory: true)
        try manager.createDirectory(at: staging, withIntermediateDirectories: false)
        defer { try? manager.removeItem(at: staging) }
        for index in 1...4 { try result.shards[index]!.write(to: staging.appendingPathComponent("rules-\(index).json")) }
        try payload.write(to: staging.appendingPathComponent("manifest-payload.json"))
        let advanced = Data(result.advancedRules.utf8)
        try advanced.write(to: staging.appendingPathComponent("advanced.txt"))
        let coverage = CoverageReport(engineRevision: CompilerPipeline.engineRevision,
            engineVersion: ContentBlockerConverterVersion.library, safariVersion: safariVersion,
            sources: catalog.sources, statistics: result.statistics, unsupported: result.unsupported,
            advancedSHA256: CompilerPipeline.digest(advanced), scriptletSerialization: result.scriptletSerialization,partialPageRules:result.partialPageRules)
        try encoder.encode(coverage).write(to: staging.appendingPathComponent("coverage.json"))
        try encoder.encode(catalog).write(to: staging.appendingPathComponent("catalog.json"))
        if let signingKey {
            let key = try Curve25519.Signing.PrivateKey(rawRepresentation: signingKey)
            let envelope = try encoder.encode(Envelope(payload: payload, signature: key.signature(for: payload)))
            // Exercise the exact runtime verifier before publishing the signed artifacts.
            let verifier = try ManifestVerifier(publicKey: key.publicKey.rawRepresentation,
                allowedHosts: Set(shards.compactMap { $0.url.host }))
            _ = try verifier.verify(envelope: envelope)
            try envelope.write(to: staging.appendingPathComponent("manifest-envelope.json"))
            try Data(key.publicKey.rawRepresentation.base64EncodedString().utf8).write(to: staging.appendingPathComponent("public-key.txt"))
        }
        if manager.fileExists(atPath: output.path) {
            _ = try manager.replaceItemAt(output, withItemAt: staging)
        } else {
            try manager.moveItem(at: staging, to: output)
        }
    }

    private struct Envelope: Encodable { let payload: Data; let signature: Data }
}

/// Removes `popup`/`popunder` from a network exception's options. Returns nil when no
/// content-type option would remain, because the exception would then cover every type.
public enum PopupExceptionNarrowing {
    public static let version = "popup-exception-narrowing-v1"
    static let contentTypes: Set<String> = ["script", "image", "stylesheet", "object", "xmlhttprequest", "subdocument",
        "ping", "websocket", "webrtc", "media", "font", "other", "document", "elemhide", "generichide", "genericblock",
        "content", "urlblock", "jsinject", "extension", "css", "frame", "xhr", "doc", "ehide", "ghide", "1p", "3p"]

    public static func withoutPopup(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("@@"), let dollar = trimmed.lastIndex(of: "$") else { return nil }
        let options = trimmed[trimmed.index(after: dollar)...].split(separator: ",", omittingEmptySubsequences: false).map(String.init)
        let kept = options.filter { !["popup", "popunder", "~popup", "~popunder"].contains($0) }
        guard kept.count < options.count, kept.contains(where: { option in
            let name = option.hasPrefix("~") ? String(option.dropFirst()) : option
            return contentTypes.contains(name) && !["1p", "3p"].contains(name) && !option.hasPrefix("~")
        }) else { return nil }
        return String(trimmed[..<dollar]) + "$" + kept.joined(separator: ",")
    }
}
