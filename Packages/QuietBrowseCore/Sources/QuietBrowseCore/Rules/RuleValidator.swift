import Foundation

public enum RuleValidationError: Error, Equatable, Sendable {
    case invalidLimit
    case invalidJSON
    case emptyList
    case tooManyRules
    case invalidRule(index: Int)
    case insufficientCapacity
    case emptyShard
}

public enum RuleValidator {
    /// Structural validation. WebKit performs the authoritative regex/schema compilation.
    public static func validate(json: Data, maximumRules: Int = RuleLimits.maximumRulesPerShard) throws -> Int {
        try decode(json: json, maximumRules: maximumRules).count
    }

    static func decode(json: Data, maximumRules: Int) throws -> [[String: Any]] {
        guard maximumRules > 0 else { throw RuleValidationError.invalidLimit }
        guard let rules = try? JSONSerialization.jsonObject(with: json) as? [[String: Any]] else {
            throw RuleValidationError.invalidJSON
        }
        guard !rules.isEmpty else { throw RuleValidationError.emptyList }
        guard rules.count <= maximumRules else { throw RuleValidationError.tooManyRules }
        for (index, rule) in rules.enumerated() {
            guard let trigger = rule["trigger"] as? [String: Any],
                  let filter = trigger["url-filter"] as? String, !filter.isEmpty,
                  filter.utf8.allSatisfy({ $0 < 128 }),
                  let action = rule["action"] as? [String: Any], let type = action["type"] as? String,
                  ["block", "block-cookies", "css-display-none", "ignore-previous-rules", "make-https", "redirect", "modify-headers"].contains(type) else {
                throw RuleValidationError.invalidRule(index: index)
            }
            if type == "css-display-none", (action["selector"] as? String)?.isEmpty != false {
                throw RuleValidationError.invalidRule(index: index)
            }
            for pair in [("if-domain", "unless-domain"), ("if-top-url", "unless-top-url"), ("if-frame-url", "unless-frame-url")] {
                if trigger[pair.0] != nil && trigger[pair.1] != nil { throw RuleValidationError.invalidRule(index: index) }
                for key in [pair.0, pair.1] where trigger[key] != nil {
                    guard let values = trigger[key] as? [String], !values.isEmpty, values.allSatisfy({ !$0.isEmpty }) else {
                        throw RuleValidationError.invalidRule(index: index)
                    }
                }
            }
            if let load = trigger["load-type"] {
                guard let values = load as? [String], !values.isEmpty,
                      values.allSatisfy({ ["first-party", "third-party"].contains($0) }) else {
                    throw RuleValidationError.invalidRule(index: index)
                }
            }
            if let resources = trigger["resource-type"] {
                guard let values = resources as? [String], !values.isEmpty,
                      values.allSatisfy({ ["document", "image", "style-sheet", "script", "font", "raw", "svg-document", "media", "popup", "ping", "fetch", "websocket", "other"].contains($0) }) else {
                    throw RuleValidationError.invalidRule(index: index)
                }
            }
        }
        return rules
    }
}
