// SPDX-License-Identifier: GPL-3.0-only
import Foundation

/// Stabilizes the converter's unordered cosmetic groups without crossing an
/// order-sensitive action. Every JSON rule and separator keeps its exact bytes.
enum CSSRuleCanonicalizer {
    enum Failure: Error { case invalidRuleArray }

    static func canonicalize(_ data: Data) throws -> Data {
        guard let rules = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            throw Failure.invalidRuleArray
        }
        let bytes = Array(data)
        let ranges = try ruleRanges(bytes)
        guard ranges.count == rules.count else { throw Failure.invalidRuleArray }
        var order = Array(rules.indices)
        var start = 0
        while start < rules.count {
            guard isCSS(rules[start]) else { start += 1; continue }
            var end = start + 1
            while end < rules.count && isCSS(rules[end]) { end += 1 }
            let sorted = (start..<end).sorted {
                bytes[ranges[$0]].lexicographicallyPrecedes(bytes[ranges[$1]])
            }
            order.replaceSubrange(start..<end, with: sorted)
            start = end
        }
        guard order.enumerated().contains(where: { $0.offset != $0.element }) else { return data }
        var result = Data()
        result.reserveCapacity(data.count)
        var previousEnd = 0
        for (slot, range) in ranges.enumerated() {
            result.append(contentsOf: bytes[previousEnd..<range.lowerBound])
            result.append(contentsOf: bytes[ranges[order[slot]]])
            previousEnd = range.upperBound
        }
        result.append(contentsOf: bytes[previousEnd..<bytes.count])
        return result
    }

    private static func isCSS(_ rule: [String: Any]) -> Bool {
        (rule["action"] as? [String: Any])?["type"] as? String == "css-display-none"
    }

    /// Locate elements only after Foundation has validated the complete array.
    /// A delimiter inside a quoted or escaped string is never structural.
    private static func ruleRanges(_ bytes: [UInt8]) throws -> [Range<Int>] {
        var ranges: [Range<Int>] = []
        var depth = 0, start: Int?
        var quoted = false, escaped = false
        var previousSignificant: UInt8?
        for (index, byte) in bytes.enumerated() {
            if quoted {
                if escaped { escaped = false }
                else if byte == 0x5C { escaped = true }
                else if byte == 0x22 { quoted = false }
                continue
            }
            if byte == 0x20 || byte == 0x09 || byte == 0x0A || byte == 0x0D { continue }
            // Foundation accepts trailing commas; converter JSON must remain
            // strict, including inside nested trigger arrays or objects.
            if (byte == 0x5D || byte == 0x7D) && previousSignificant == 0x2C {
                throw Failure.invalidRuleArray
            }
            previousSignificant = byte
            switch byte {
            case 0x22: quoted = true
            case 0x5B, 0x7B:
                if depth == 1 { start = index }
                depth += 1
            case 0x5D, 0x7D:
                depth -= 1
                if depth == 1, let lower = start {
                    ranges.append(lower..<(index + 1))
                    start = nil
                }
            default: break
            }
        }
        guard depth == 0, !quoted, start == nil else { throw Failure.invalidRuleArray }
        return ranges
    }
}
