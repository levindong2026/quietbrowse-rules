// SPDX-License-Identifier: GPL-3.0-only
import Foundation
import ContentBlockerConverter

/// Corrects the pinned converter's document lowering only while popup source
/// identity is still available. Unproven popup contexts never enter native JSON.
enum NativePopupRuleAdapter {
    static let version = "native-popup-v1"
    static let markerDomain = "quietbrowse-compiler.invalid"

    enum Phase: Int, CaseIterable, Hashable {
        case ordinaryBlock, ordinaryException, importantBlock, importantException
    }
    struct Analysis {
        let phase: Phase?
        let quarantineReason: String?
        var unprovenException = false
    }
    struct Source {
        let record: SourceRule
        let text: String
        let popup: Analysis?
    }

    static func analyze(_ text: String, safariVersion: SafariVersion, single: ConversionResult) -> Analysis? {
        guard text.contains("popup") || text.contains("popunder") else { return nil }
        let parsed = RuleFactory.createRules(lines: [text], for: safariVersion)
        let popup = parsed.compactMap { $0 as? NetworkRule }.filter { $0.isOptionEnabled(option: .popup) }
        let parts = try? NetworkRuleParser.parseRuleText(ruleText: text.trimmingCharacters(in: .whitespacesAndNewlines))
        let options = parts?.options?.split(separator: ",", omittingEmptySubsequences: false).map(String.init) ?? []
        // Failed network syntax can still have an explicit popup modifier. Its
        // original unsupported/partial record is retained, never sent natively.
        guard !popup.isEmpty || parsed.isEmpty && options.contains("popup") else { return nil }
        let reason = "\(version): popup context, combined modifiers or syntax not proven for native popup lowering; original record quarantined"
        let unprovenException = popup.contains(where: \.isWhiteList) || parts?.whitelist == true
        guard parsed.count == 1, let rule = popup.first else {
            return .init(phase: nil, quarantineReason: reason, unprovenException: unprovenException)
        }
        // These are cancellation controls, not native actions. The complete
        // badfilter set is passed to every isolated popup conversion below.
        if rule.isBadfilter { return .init(phase: nil, quarantineReason: nil) }
        let allowed: Set<String> = ["popup", "important", "match-case", "third-party", "~third-party"]
        let names = options.map { option in
            let name = String(option.split(separator: "=", maxSplits: 1).first ?? "")
            return name.hasPrefix("~") ? String(name.dropFirst()) : name
        }
        guard options.contains("popup"), Set(names).count == names.count,
              options.allSatisfy({ allowed.contains($0) || $0.hasPrefix("domain=") && $0.count > 7 }),
              rule.enabledOptions == .popup, rule.disabledOptions.isEmpty, rule.requestMethods.isEmpty,
              rule.permittedContentType == .document, rule.restrictedContentType.isEmpty else {
            return .init(phase: nil, quarantineReason: reason, unprovenException: unprovenException)
        }
        // Parsed syntax alone does not prove native lowering. In particular the
        // existing regex window.open partial records can still fail conversion.
        let native = (try? JSONSerialization.jsonObject(with: Data(single.safariRulesJSON.utf8))) as? [[String: Any]]
        guard single.errorsCount == 0, single.discardedSafariRules == 0, single.safariRulesCount > 0,
              let native, native.count == single.safariRulesCount,
              native.allSatisfy({ row in
                  (row["trigger"] as? [String: Any])?["resource-type"] as? [String] == ["document"] &&
                  (row["action"] as? [String: Any])?["type"] as? String == (rule.isWhiteList ? "ignore-previous-rules" : "block")
              }) else {
            return .init(phase: nil, quarantineReason: reason, unprovenException: unprovenException)
        }
        let phase: Phase = rule.isImportant
            ? (rule.isWhiteList ? .importantException : .importantBlock)
            : (rule.isWhiteList ? .ordinaryException : .ordinaryBlock)
        return .init(phase: phase, quarantineReason: nil)
    }

    static func lower(_ sources: [Source], originalJSON: Data,
                      converter: ContentBlockerConverter, safariVersion: SafariVersion) throws -> Data {
        guard sources.contains(where: { $0.popup != nil }) else { return originalJSON }
        // Dropping an unimplemented exception while keeping a possibly
        // overlapping block would broaden blocking. Reject the complete
        // candidate; neither a guessed overlap nor a guessed initiator is safe.
        guard !sources.contains(where: { $0.popup?.unprovenException == true }) else {
            throw CompilerError.invalidNativePopupLowering
        }
        let badfilters = sources.filter { source in
            source.text.contains("badfilter") && RuleFactory.createRules(lines: [source.text], for: safariVersion)
                .contains { ($0 as? NetworkRule)?.isBadfilter == true }
        }.map(\.text)
        var replacements: [Phase: [[String: Any]]] = [:]
        for source in sources {
            guard let phase = source.popup?.phase else { continue }
            let converted = converter.convertArray(rules: [source.text] + badfilters,
                safariVersion: safariVersion, advancedBlocking: false)
            guard converted.errorsCount == 0, converted.discardedSafariRules == 0 else {
                throw CompilerError.invalidNativePopupLowering
            }
            if converted.safariRulesCount == 0 {
                // The dependency encodes a zero-rule result as a dummy ignore
                // for domain.com. It is not a source exception or replacement.
                guard converted.safariRulesJSON == ConversionResult.EMPTY_RESULT_JSON else {
                    throw CompilerError.invalidNativePopupLowering
                }
                continue
            }
            for var row in try decode(converted.safariRulesJSON) {
                guard var trigger = row["trigger"] as? [String: Any],
                      trigger["resource-type"] as? [String] == ["document"],
                      (row["action"] as? [String: Any])?["type"] as? String ==
                        ([Phase.ordinaryException, .importantException].contains(phase) ? "ignore-previous-rules" : "block") else {
                    throw CompilerError.invalidNativePopupLowering
                }
                trigger["resource-type"] = ["popup"]
                row["trigger"] = trigger
                replacements[phase, default: []].append(row)
            }
        }
        // All popup sources, including quarantine and cancellation controls, are
        // excluded. No recognized popup can retain the incorrect document form.
        let nativeSources = sources.filter { $0.popup == nil }.map(\.text)
        if replacements.values.allSatisfy(\.isEmpty) {
            let converted = try converter.convertArrayForSharding(rules: nativeSources, safariVersion: safariVersion, maximumRules: CompilerPipeline.maximumCombinedRules)
            guard converted.discardedSafariRules == 0 else { throw CompilerError.truncatedRules(converted.discardedSafariRules) }
            // A fully cancelled/quarantined candidate has no native rule. Do
            // not promote the dependency's zero-result dummy into four lists.
            guard converted.safariRulesCount > 0 else { throw CompilerError.invalidNativePopupLowering }
            return Data(converted.safariRulesJSON.utf8)
        }
        guard !sources.contains(where: { $0.text.lowercased().contains(markerDomain) }) else {
            throw CompilerError.invalidNativePopupLowering
        }
        var markerTexts: [String] = [], markerData: [Phase: Data] = [:]
        for phase in Phase.allCases {
            let pattern = "|https://\(markerDomain)/\(version)/phase-\(phase.rawValue)|"
            let text = ([Phase.ordinaryException, .importantException].contains(phase) ? "@@" : "") + pattern +
                ([Phase.importantBlock, .importantException].contains(phase) ? "$important" : "")
            let converted = converter.convertArray(rules: [text], safariVersion: safariVersion)
            let rows = try decode(converted.safariRulesJSON)
            guard converted.errorsCount == 0, converted.discardedSafariRules == 0, rows.count == 1 else {
                throw CompilerError.invalidNativePopupLowering
            }
            markerTexts.append(text); markerData[phase] = try encode(rows[0])
        }
        let converted = try converter.convertArrayForSharding(rules: nativeSources + markerTexts, safariVersion: safariVersion, maximumRules: CompilerPipeline.maximumCombinedRules)
        guard converted.discardedSafariRules == 0 else { throw CompilerError.truncatedRules(converted.discardedSafariRules) }
        let rows = try decode(converted.safariRulesJSON), encoded = try rows.map(encode)
        var positions: [Int: Phase] = [:], previous = -1
        for phase in Phase.allCases {
            let found = encoded.indices.filter { encoded[$0] == markerData[phase] }
            guard found.count == 1, let position = found.first, position > previous else {
                throw CompilerError.invalidNativePopupLowering
            }
            positions[position] = phase; previous = position
        }
        var ordered: [[String: Any]] = []
        for (index, row) in rows.enumerated() {
            if let phase = positions[index] { ordered.append(contentsOf: replacements[phase] ?? []) }
            else { ordered.append(row) }
        }
        let result = try encode(ordered)
        guard !String(decoding: result, as: UTF8.self).contains(markerDomain) else {
            throw CompilerError.invalidNativePopupLowering
        }
        return result
    }

    private static func decode(_ string: String) throws -> [[String: Any]] {
        guard let rows = try JSONSerialization.jsonObject(with: Data(string.utf8)) as? [[String: Any]] else {
            throw CompilerError.invalidNativePopupLowering
        }
        return rows
    }
    private static func encode(_ value: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
    }
}
