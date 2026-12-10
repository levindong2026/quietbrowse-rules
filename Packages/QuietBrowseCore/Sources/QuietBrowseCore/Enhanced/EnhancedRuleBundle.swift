import Foundation
import CryptoKit
import CoreFoundation

/// ABI 1 data admission. The shipped JS parsers additionally validate their grammar at use time.
enum EnhancedRuleBundle {
    static func validate(bytes: Data, descriptor: EnhancedRuleResource, manifest: RuleManifest) throws {
        guard descriptor.engineABI == 1 else { throw EnhancedRulesError.incompatibleEngine }
        guard bytes.count <= RuleLimits.maximumEnhancedBytes, bytes.count == descriptor.byteCount,
              digest(bytes) == descriptor.sha256, String(data: bytes, encoding: .utf8) != nil,
              !bytes.contains(0) else { throw EnhancedRulesError.rulesUnavailable }
        let bundle = try object(JSONSerialization.jsonObject(with: bytes))
        try keys(bundle, ["schemaVersion","engineABI","locale","version","isolated","main","coverage"])
        guard integer(bundle["engineABI"]) == 1 else { throw EnhancedRulesError.incompatibleEngine }
        try require(integer(bundle["schemaVersion"]) == 1 && bundle["locale"] as? String == manifest.locale && bundle["version"] as? String == manifest.version)
        let isolated = try object(bundle["isolated"])
        try keys(isolated, ["schemaVersion","sourceFormat","locale","sourceSHA256","license","sourceText"])
        let source = try string(isolated["sourceText"], maximum: RuleLimits.maximumEnhancedSourceBytes, empty: true)
        try require(source.utf8.count <= RuleLimits.maximumEnhancedSourceBytes && !source.contains("\0"))
        let sha = digest(Data(source.utf8))
        try require(integer(isolated["schemaVersion"]) == 1 && isolated["sourceFormat"] as? String == "abp-extended" && EnhancedRuleLicense.admits(isolated["license"] as? String ?? "", locale: manifest.locale) && isolated["locale"] as? String == manifest.locale && isolated["sourceSHA256"] as? String == sha)
        let lines = source.components(separatedBy: "\n").map { $0.hasSuffix("\r") ? String($0.dropLast()) : $0 }
        let records = lines.enumerated().filter { _, line in
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            return !trimmed.isEmpty && !trimmed.hasPrefix("!") && !trimmed.hasPrefix("[")
        }
        try require(records.count <= RuleLimits.maximumEnhancedRecords)
        let coverage = try object(bundle["coverage"])
        let counts = ["sourceRecords","parserAcceptedDOMRules","parserAcceptedStorageRules","parserAcceptedPageRules","partialPageRules","parsedGenericExceptions","parsedCosmeticExceptions","parsedElementHidingExceptions"]
        try keys(coverage, ["schemaVersion","sourceSHA256","pageInterventionKinds","unsupported","scope"] + counts)
        try require(integer(coverage["schemaVersion"]) == 1 && coverage["sourceSHA256"] as? String == sha)
        _ = try string(coverage["scope"], maximum: 4096)
        var numbers: [String: Int] = [:]
        for name in counts {
            guard let value = integer(coverage[name]), (0...10_000).contains(value) else { throw EnhancedRulesError.rulesUnavailable }
            numbers[name] = value
        }
        try require(numbers["sourceRecords"] == records.count)
        let unsupported = try array(coverage["unsupported"], maximum: 10_000)
        let recordIndices = Set(records.map { $0.offset + 1 })
        var unsupportedLines = Set<Int>()
        for input in unsupported {
            let row = try object(input); try keys(row, ["line","reason","rule"])
            guard let line = integer(row["line"]), recordIndices.contains(line), unsupportedLines.insert(line).inserted else { throw EnhancedRulesError.rulesUnavailable }
            _ = try string(row["reason"], maximum: 4096)
            try require(row["rule"] as? String == lines[line - 1])
        }
        try require(numbers["partialPageRules"]! <= unsupported.count)
        let accepted = counts.filter { !["sourceRecords","partialPageRules"].contains($0) }.reduce(0) { $0 + numbers[$1]! }
        try require(accepted + unsupported.count == records.count)
        let main = try object(bundle["main"]); try keys(main, ["schemaVersion","rules"])
        try require(integer(main["schemaVersion"]) == 1)
        let rules = try array(main["rules"], maximum: 10_000)
        try require(rules.count == numbers["parserAcceptedPageRules"]! + numbers["partialPageRules"]!)
        var kinds: [String: Int] = [:]
        var identifiers = Set<String>()
        for input in rules {
            let rule = try object(input); try keys(rule, ["id","domains","interventions"])
            let id = try string(rule["id"], maximum: 128)
            try require(identifiers.insert(id).inserted)
            for domain in try array(rule["domains"], maximum: 1024) {
                var token = try string(domain, maximum: 256)
                if token.hasPrefix("~") { token.removeFirst() }
                if token.hasPrefix("*.") { token = String(token.dropFirst(2)) }
                if token.hasSuffix(".*") { token = String(token.dropLast(2)) }
                try require(!token.isEmpty && token.utf8.count <= 253 && token.rangeOfCharacter(from: .whitespacesAndNewlines) == nil && !token.contains(where: { "/@:#?".contains($0) }))
            }
            let actions = try array(rule["interventions"], maximum: 16); try require(!actions.isEmpty)
            for input in actions {
                let action = try object(input)
                let id = try string(action["id"], maximum: 64)
                try validateAction(action, id: id)
                kinds[id, default: 0] += 1
            }
        }
        let declared = try object(coverage["pageInterventionKinds"])
        try require(Set(declared.keys) == Set(kinds.keys))
        for (key, value) in kinds { try require(integer(declared[key]) == value) }
    }

    private static func validateAction(_ value: [String: Any], id: String) throws {
        switch id {
        case "set-constant":
            try keys(value, ["id","path","value"], optional: ["runAt","as"])
            let path = try string(value["path"], maximum: 512)
            let parts = path.components(separatedBy: ".")
            try require(parts.count <= 16)
            for part in parts {
                try require(!part.isEmpty && part.utf16.count <= 128 && !["__proto__","constructor"].contains(part) && !part.hasPrefix("__quietbrowse") && part.rangeOfCharacter(from: .whitespacesAndNewlines.union(.controlCharacters)) == nil && !part.contains(where: { "()[]{};='\"\\".contains($0) }))
            }
            let token = try string(value["value"], maximum: 64, empty: true)
            let tokens = ["undefined","null","true","false","noopFunc","trueFunc","falseFunc","throwFunc","","''","\"\"","[]","{}"]
            let numeric = token.range(of: "^(?:0|[1-9][0-9]*)$", options: .regularExpression) != nil && (Int(token).map { $0 <= 32767 } ?? false)
            try require(tokens.contains(token) || numeric)
            try optionalEnum(value, "runAt", ["loading","interactive","complete"])
            try optionalEnum(value, "as", ["value","function","callback","resolved","rejected"])
        case "prevent-fetch", "prevent-xhr":
            try keys(value, ["id","conditions","responseBody"])
            try require(["empty","object","array"].contains(value["responseBody"] as? String ?? "?"))
            let conditions = try array(value["conditions"], maximum: 8); try require(!conditions.isEmpty)
            for input in conditions {
                let condition = try object(input); try keys(condition, ["property","pattern"], optional: ["negated","regex"])
                let properties = id == "prevent-fetch" ? ["url","method","mode","credentials","destination"] : ["url","method"]
                try require(properties.contains(condition["property"] as? String ?? "?"))
                _ = try string(condition["pattern"], maximum: 512)
                try optionalBool(condition, "negated"); try optionalBool(condition, "regex")
            }
        case "prevent-addEventListener":
            try keys(value, ["id","event","handler"])
            _ = try string(value["event"], maximum: 512); _ = try string(value["handler"], maximum: 512)
        case "abort-current-script", "abort-on-stack":
            try keys(value, ["id","path","pattern"])
            try require(["document.createElement","document.getElementsByTagName","HTMLElement.prototype.insertBefore","admiral","decodeURI"].contains(value["path"] as? String ?? "?"))
            let pattern = try string(value["pattern"], maximum: 512)
            try require(id != "abort-on-stack" || !pattern.hasPrefix("!"))
        case "remove-node-text":
            try keys(value, ["id","node","pattern"]); try require(value["node"] as? String == "script")
            _ = try string(value["pattern"], maximum: 512)
        case "prevent-window-open":
            try keys(value, ["id","pattern","thirdParty","matchCase"])
            try require(boolean(value["thirdParty"]) && boolean(value["matchCase"]))
            let pattern = try string(value["pattern"], maximum: 512)
            try require(pattern.hasPrefix("/^https?:\\/\\/") && pattern.hasSuffix("/"))
        case "json-edit":
            try keys(value, ["id","syntax","steps"]); try require(value["syntax"] as? String == "ubo-legacy-predicate-v1")
            let steps = try array(value["steps"], maximum: 4); try require(steps.count == 4)
            for (index, input) in steps.enumerated() {
                let step = try object(input)
                let type = ["descendant-key","child-key","wildcard-child","legacy-filter"][index]
                try keys(step, index == 2 ? ["type"] : index == 3 ? ["type","key","equals"] : ["type","key"])
                try require(step["type"] as? String == type)
                if index != 2 {
                    let key = try string(step["key"], maximum: 64)
                    try require(key.range(of: "^[A-Za-z_$][A-Za-z0-9_$]*$", options: .regularExpression) != nil)
                }
                if index == 3 { _ = try string(step["equals"], maximum: 256, empty: true) }
            }
        default: throw EnhancedRulesError.rulesUnavailable
        }
    }

    static func digest(_ bytes: Data) -> String { SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() }
    private static func require(_ value: Bool) throws { if !value { throw EnhancedRulesError.rulesUnavailable } }
    private static func object(_ value: Any?) throws -> [String: Any] {
        guard let result = value as? [String: Any] else { throw EnhancedRulesError.rulesUnavailable }; return result
    }
    private static func keys(_ value: [String: Any], _ required: [String], optional: [String] = []) throws {
        try require(Set(required).isSubset(of: Set(value.keys)) && Set(value.keys).isSubset(of: Set(required + optional)))
    }
    private static func array(_ value: Any?, maximum: Int) throws -> [Any] {
        guard let result = value as? [Any], result.count <= maximum else { throw EnhancedRulesError.rulesUnavailable }; return result
    }
    private static func string(_ value: Any?, maximum: Int, empty: Bool = false) throws -> String {
        guard let text = value as? String, (empty || !text.isEmpty), text.utf16.count <= maximum, !text.contains("\0") else { throw EnhancedRulesError.rulesUnavailable }; return text
    }
    private static func integer(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite,
              number.doubleValue.rounded() == number.doubleValue, number.doubleValue >= 0, number.doubleValue <= Double(Int.max) else { return nil }
        return number.intValue
    }
    private static func boolean(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber else { return false }; return CFGetTypeID(number) == CFBooleanGetTypeID()
    }
    private static func optionalBool(_ value: [String: Any], _ key: String) throws { if let input = value[key] { try require(boolean(input)) } }
    private static func optionalEnum(_ value: [String: Any], _ key: String, _ allowed: [String]) throws {
        if let input = value[key] { try require(allowed.contains(input as? String ?? "?")) }
    }
}
