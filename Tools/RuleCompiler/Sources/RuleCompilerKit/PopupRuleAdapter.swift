// SPDX-License-Identifier: GPL-3.0-only
import Foundation

/// Preserves bounded public popup records for the page adapter. This is not a
/// complete $popup implementation: links, forms, redirects and named targets
/// remain unsupported, and the original coverage record must be retained.
public enum PopupRuleAdapter {
    public static let version = "quietbrowse-window-open-partial-v1"
    public static let limitation = "window.open only; link, form, named-target and redirect popup paths remain unsupported"

    public static func prepare(_ text: String) -> String? {
        let line = text.trimmingCharacters(in:.whitespacesAndNewlines)
        guard line.utf8.count <= 4096, line.hasPrefix("/"), let split = line.lastIndex(of:"$") else { return nil }
        let mask = String(line[..<split]), modifiers = line[line.index(after:split)...].split(separator:",",omittingEmptySubsequences:false).map(String.init)
        guard modifiers.first == "popup", mask.utf8.count <= 512, mask.hasPrefix(#"/^https?:\/\/"#), mask.hasSuffix("/") else { return nil }
        var seen = Set<String>()
        for modifier in modifiers {
            let name = String(modifier.split(separator:"=",maxSplits:1,omittingEmptySubsequences:false)[0])
            guard seen.insert(name).inserted else { return nil }
            if ["popup","third-party","match-case"].contains(modifier) { continue }
            guard modifier.hasPrefix("domain=") else { return nil }
            let domains = modifier.dropFirst(7).split(separator:"|",omittingEmptySubsequences:false)
            guard !domains.isEmpty, domains.count <= 128, domains.allSatisfy({
                ($0.hasPrefix("~") ? $0.dropFirst().utf8.count : $0.utf8.count) <= 253 &&
                    $0.range(of:#"^(?:~)?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$"#,options:[.regularExpression,.caseInsensitive]) != nil
            }) else { return nil }
        }
        let original = String(mask.dropFirst().dropLast())
        let atom = try! NSRegularExpression(pattern:#"\((\\d)\)\{([1-3]),([1-3])\}"#)
        let body = atom.stringByReplacingMatches(in:original,range:NSRange(original.startIndex...,in:original),withTemplate:"$1{$2,$3}")
        guard validBody(body) else { return nil }
        return line
    }

    private static func validBody(_ body: String) -> Bool {
        let prefix = #"^https?:\/\/"#
        guard body.hasPrefix(prefix), body.utf8.allSatisfy({ $0 < 128 }) else { return false }
        var tail = String(body.dropFirst(prefix.count)), stars = 0, repeats = 0, pipes = 0
        let repeatPattern = try! NSRegularExpression(pattern:#"^\\d\{([1-3]),([1-3])\}"#)
        while !tail.isEmpty {
            if tail.hasPrefix(".*") { stars += 1; guard stars <= 1 else { return false }; tail.removeFirst(2); continue }
            if let match = repeatPattern.firstMatch(in:tail,range:NSRange(tail.startIndex...,in:tail)) {
                let low = Int((tail as NSString).substring(with:match.range(at:1)))!, high = Int((tail as NSString).substring(with:match.range(at:2)))!
                repeats += 1; guard low <= high, repeats <= 3 else { return false }
                tail.removeFirst(match.range.length)
                guard tail.isEmpty || tail.hasPrefix(#"\."#) || tail.hasPrefix(#"\/"#) || tail.hasPrefix(".*") || tail == "$" else { return false }
                continue
            }
            if tail.hasPrefix("(") {
                guard let end = tail.firstIndex(of:")") else { return false }
                let choices = tail[tail.index(after:tail.startIndex)..<end].split(separator:"|",omittingEmptySubsequences:false)
                pipes += choices.count - 1
                guard choices.count >= 2, pipes <= 8, choices.allSatisfy({
                    (1...64).contains($0.count) && $0.range(of:#"^[a-z0-9_-]+$"#,options:[.regularExpression,.caseInsensitive]) != nil
                }) else { return false }
                tail = String(tail[tail.index(after:end)...]); continue
            }
            if tail.hasPrefix(#"\"#) {
                guard tail.count >= 2, "./?=&:#@!-".contains(tail[tail.index(after:tail.startIndex)]) else { return false }
                tail.removeFirst(2); continue
            }
            if tail == "$" { tail = ""; continue }
            guard tail.prefix(1).range(of:#"^[a-z0-9_:/=&%#,@!~-]$"#,options:[.regularExpression,.caseInsensitive]) != nil else { return false }
            tail.removeFirst()
        }
        return true
    }
}

public struct PartialPageRuleReport: Codable, Sendable {
    public let adapterVersion: String
    public let scope: String
    public let prepared: [Record]
    public struct Record: Codable, Sendable {
        public let source: String
        public let line: Int
        public let originalRule: String
        public let advancedRule: String
    }
}
