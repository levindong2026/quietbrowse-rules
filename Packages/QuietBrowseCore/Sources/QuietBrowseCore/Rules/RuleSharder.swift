import Foundation

public enum RuleSharder {
    public static func shard(orderedRules: Data, shardCount: Int = RuleLimits.shardCount,
                             maximumRules: Int = RuleLimits.maximumRulesPerShard) throws -> [Int: Data] {
        guard (1...64).contains(shardCount), maximumRules > 0 else { throw RuleValidationError.invalidLimit }
        let rules = try RuleValidator.decode(json: orderedRules, maximumRules: Int.max)
        let exceptionCount = rules.filter(isException).count
        let ordinaryCount = rules.count - exceptionCount
        let ordinaryPerShard = ordinaryCount / shardCount + (ordinaryCount % shardCount == 0 ? 0 : 1)
        guard exceptionCount <= maximumRules,
              ordinaryPerShard <= maximumRules - exceptionCount else {
            throw RuleValidationError.insufficientCapacity
        }
        var shards = Array(repeating: [[String: Any]](), count: shardCount)
        var ordinal = 0
        for rule in rules {
            if isException(rule) {
                for index in shards.indices { shards[index].append(rule) }
            } else {
                shards[ordinal % shardCount].append(rule)
                ordinal += 1
            }
        }
        var result: [Int: Data] = [:]
        for (index, shard) in shards.enumerated() {
            guard !shard.isEmpty else { throw RuleValidationError.emptyShard }
            let data = try JSONSerialization.data(withJSONObject: shard, options: [.sortedKeys, .withoutEscapingSlashes])
            _ = try RuleValidator.validate(json: data, maximumRules: maximumRules)
            result[index + 1] = data
        }
        return result
    }

    private static func isException(_ rule: [String: Any]) -> Bool {
        (rule["action"] as? [String: Any])?["type"] as? String == "ignore-previous-rules"
    }
}
