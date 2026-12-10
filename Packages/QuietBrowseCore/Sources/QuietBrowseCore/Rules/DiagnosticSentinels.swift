import Foundation

public enum DiagnosticSentinels {
    /// Added after exceptions so each installed list has an independent, fixed probe.
    public static func attach(to shards: [Int: Data], maximumRules: Int = RuleLimits.maximumRulesPerShard) throws -> [Int: Data] {
        guard Set(shards.keys) == Set(1...4), maximumRules > 0 else { throw RuleValidationError.invalidLimit }
        var result: [Int: Data] = [:]
        for index in 1...4 {
            var rules = try RuleValidator.decode(json: shards[index]!, maximumRules: maximumRules)
            guard rules.count < maximumRules else { throw RuleValidationError.insufficientCapacity }
            rules.append([
                "trigger": ["url-filter": "^https?://[^/]+/quietbrowse-test/shard-\(index)[.]txt$"],
                "action": ["type": "block"]
            ])
            let data = try JSONSerialization.data(withJSONObject: rules, options: [.sortedKeys, .withoutEscapingSlashes])
            _ = try RuleValidator.validate(json: data, maximumRules: maximumRules)
            result[index] = data
        }
        return result
    }
}
