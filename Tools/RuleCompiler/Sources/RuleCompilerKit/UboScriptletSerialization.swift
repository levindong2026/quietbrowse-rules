// SPDX-License-Identifier: GPL-3.0-only
import Foundation
import ContentBlockerConverter

/// Independently authored filter-data adapter; no rule argument is executed.
public enum UboScriptletSerialization {
    public static let version = "quietbrowse-ubo-quoted-data-v1"
    public struct Prepared {
        public let text: String
        public let isUbo: Bool
        public let canonicalized: Bool
    }
    public enum Invalid: Error, CustomStringConvertible {
        case syntax(String)
        public var description: String { switch self { case let .syntax(message): return message } }
    }
    private static let markers = ["#@#+js", "##+js"]
    private static func marker(in text: String) -> (Range<String.Index>, Bool)? {
        let candidates = markers.compactMap { marker -> (Range<String.Index>, Bool)? in
            guard let range = text.range(of: marker, options: .caseInsensitive) else { return nil }
            return (range, marker == "#@#+js")
        }
        guard let first = candidates.min(by: { $0.0.lowerBound < $1.0.lowerBound }),
              !text[..<first.0.lowerBound].contains("#") else { return nil }
        return first
    }
    public static func isUbo(_ text: String) -> Bool { marker(in: text) != nil }
    private static func fail(_ message: String) throws -> Never { throw Invalid.syntax(message) }
    private static func space(_ byte: UInt8) -> Bool { byte == 32 || byte == 9 }

    /// uBO uses the currently active separator (comma, or a complete wrapper)
    /// for escaping: an odd run before that separator loses exactly one slash.
    /// Other escapes, including regex escapes and pairs of slashes, remain data.
    private static func arguments(_ text: String) throws -> [String] {
        let bytes = Array(text.utf8)
        guard bytes.count <= 4096 else { try fail("argument source limit") }
        var at = 0, values: [String] = []
        func skipSpace() { while at < bytes.count && space(bytes[at]) { at += 1 } }
        skipSpace()
        if at == bytes.count { try fail("missing scriptlet name") }
        while at < bytes.count {
            guard values.count < 32 else { try fail("argument count limit") }
            skipSpace()
            let quote: UInt8? = at < bytes.count && [UInt8(34), 39, 96].contains(bytes[at]) ? bytes[at] : nil
            if quote != nil { at += 1 }
            let separator = quote ?? 44
            var value: [UInt8] = [], closed = false
            while at < bytes.count {
                let byte = bytes[at]
                // Unquoted horizontal boundary whitespace is trimmed below.
                // A TAB inside the resulting value, or inside a wrapper,
                // remains an unsupported control character.
                guard byte >= 32 || (quote == nil && byte == 9) else { try fail("control character in argument") }
                if byte == 92 {
                    let begin = at
                    while at < bytes.count && bytes[at] == 92 { at += 1 }
                    let count = at - begin
                    if at < bytes.count && bytes[at] == separator && count % 2 == 1 {
                        value.append(contentsOf: repeatElement(UInt8(92), count: count - 1))
                        value.append(separator); at += 1
                    } else { value.append(contentsOf: repeatElement(UInt8(92), count: count)) }
                } else if byte == separator {
                    if quote != nil { at += 1; closed = true }
                    break
                } else { value.append(byte); at += 1 }
                guard value.count <= 2048 else { try fail("argument length limit") }
            }
            if quote != nil {
                guard closed else { try fail("unclosed argument wrapper") }
                skipSpace()
                guard at == bytes.count || bytes[at] == 44 else { try fail("data after argument wrapper") }
            } else {
                while let last = value.last, space(last) { value.removeLast() }
                guard value.allSatisfy({ $0 >= 32 }) else { try fail("control character in argument") }
            }
            guard value.count <= 2048, let string = String(bytes: value, encoding: .utf8) else { try fail("invalid argument encoding/limit") }
            values.append(string)
            if at == bytes.count { break }
            guard bytes[at] == 44 else { try fail("missing argument separator") }
            at += 1; skipSpace()
            if at == bytes.count {
                guard values.count < 32 else { try fail("argument count limit") }
                values.append(""); break
            }
        }
        return values
    }
    /// Strict validation of the AdGuard quoted-data boundary. Unlike the
    /// upstream parser, adjacent quoted fragments are not valid arguments.
    static func decodeQuotedArguments(_ text: String) throws -> [String] {
        let bytes = Array(text.utf8)
        guard bytes.count <= 16_384 else { try fail("quoted source limit") }
        var at = 0, result: [String] = []
        func skipSpace() { while at < bytes.count && space(bytes[at]) { at += 1 } }
        skipSpace()
        while at < bytes.count {
            guard result.count < 32, [UInt8(34), 39].contains(bytes[at]) else { try fail("arguments must be quoted") }
            let quote = bytes[at]; at += 1
            var value: [UInt8] = [], closed = false
            while at < bytes.count {
                let byte = bytes[at]; at += 1
                if byte == quote { closed = true; break }
                guard byte >= 32 else { try fail("quoted control character") }
                if byte == 92 {
                    guard at < bytes.count else { try fail("unterminated quoted escape") }
                    if bytes[at] == quote || bytes[at] == 92 { value.append(bytes[at]); at += 1 }
                    else { value.append(byte) }
                } else { value.append(byte) }
                guard value.count <= 2048 else { try fail("decoded argument limit") }
            }
            guard closed, let string = String(bytes: value, encoding: .utf8) else { try fail("unclosed argument/encoding") }
            result.append(string); skipSpace()
            if at == bytes.count { return result }
            guard bytes[at] == 44 else { try fail("unexpected quoted argument token") }
            at += 1; skipSpace()
            guard at < bytes.count else { try fail("trailing quoted comma") }
        }
        try fail("missing quoted arguments")
    }
    public static func prepare(_ original: String) throws -> Prepared {
        guard let (range, exception) = marker(in: original) else { return Prepared(text: original, isUbo: false, canonicalized: false) }
        guard original.utf8.count <= 65_536 else { try fail("rule length limit") }
        let suffix = original[range.upperBound...]
        guard suffix.first == "(", suffix.last == ")" else { try fail("invalid scriptlet call boundary") }
        let raw = String(suffix.dropFirst().dropLast())
        var values = try arguments(raw)
        guard let name = values.first, !name.isEmpty, name.utf8.count <= 128,
              name.range(of: #"^[A-Za-z_][A-Za-z0-9_.-]*$"#, options: .regularExpression) != nil else { try fail("invalid scriptlet name") }
        values[0] = "ubo-" + name
        let prefix = String(original[..<range.lowerBound]) + (exception ? "#@%#//scriptlet(" : "#%#//scriptlet(")
        let candidate = RuleConverter.convertRule(ruleText: original)
        if candidate.count == 1, let text = candidate[0], text.hasPrefix(prefix), text.hasSuffix(")") {
            let content = String(text.dropFirst(prefix.count).dropLast())
            if let decoded = try? decodeQuotedArguments(content), decoded == values {
                return Prepared(text: text, isUbo: true, canonicalized: false)
            }
        }
        let quoted = try values.map { value -> String in
            let encoded = try JSONSerialization.data(withJSONObject: [value], options: [.withoutEscapingSlashes])
            guard let array = String(data: encoded, encoding: .utf8) else { try fail("serialization encoding") }
            return String(array.dropFirst().dropLast())
        }.joined(separator: ", ")
        guard try decodeQuotedArguments(quoted) == values else { try fail("serialization roundtrip failed") }
        return Prepared(text: prefix + quoted + ")", isUbo: true, canonicalized: true)
    }
}
