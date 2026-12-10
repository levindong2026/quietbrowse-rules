import XCTest
@testable import RuleCompilerKit

final class UboScriptletSerializationTests: XCTestCase {
    func testActualPinnedJSONPathRetainsItsInnerQuotes() throws {
        let source = #"mensjournal.com##+js(json-edit, ..props.children.*[?.key=="admiral-script"])"#
        let result = try CompilerPipeline.convert(lines: [source], safariVersion: 17)
        XCTAssertEqual(result.advancedRules, #"mensjournal.com#%#//scriptlet("ubo-json-edit", "..props.children.*[?.key==\"admiral-script\"]")"#)
        XCTAssertEqual(result.statistics.advancedRules, 1)
        XCTAssertEqual(result.statistics.converterErrors, 0)
        XCTAssertTrue(result.unsupported.isEmpty)
    }
}

extension UboScriptletSerializationTests {
    private func decoded(_ source: String) throws -> [String] {
        let value = try UboScriptletSerialization.prepare(source).text
        let range = try XCTUnwrap(value.range(of: "//scriptlet("))
        return try UboScriptletSerialization.decodeQuotedArguments(String(value[range.upperBound...].dropLast()))
    }
    func testStringDataQuotesBackslashesCommasAndEmptyArguments() throws {
        let cases: [(String, [String])] = [
            (#"test, /\d{4}\.js/"#, ["ubo-test", #"/\d{4}\.js/"#]),
            (#"test, /\\d/"#, ["ubo-test", #"/\\d/"#]),
            (#"test, one\,two"#, ["ubo-test", "one,two"]),
            (#"test, 'one, two'"#, ["ubo-test", "one, two"]),
            (#"test, "one, two""#, ["ubo-test", "one, two"]),
            (#"test, 'a\'b'"#, ["ubo-test", "a'b"]),
            (#"test, "a\"b""#, ["ubo-test", "a\"b"]),
            (#"test, 'ends\\'"#, ["ubo-test", #"ends\\"#]),
            (#"test, one\\, two"#, ["ubo-test", #"one\\"#, "two"]),
            (#"test, 'literal \, comma'"#, ["ubo-test", #"literal \, comma"#]),
            (#"test, `literal ${notExecuted()}`"#, ["ubo-test", "literal ${notExecuted()}"]),
            (#"test, , value,"#, ["ubo-test", "", "value", ""]),
            (#"test, '..props[?.key=="admiral-script"]'"#, ["ubo-test", #"..props[?.key=="admiral-script"]"#])
        ]
        for (arguments, expected) in cases { XCTAssertEqual(try decoded("fixture.test##+js(\(arguments))"), expected, arguments) }
    }
    func testValidExistingConversionBytesAreRetained() throws {
        let cases = [#"fixture.test##+js(acs, document.createElement, admiral)"#,
                     #"fixture.test##+js(aost, decodeURI, /(?=^(?!.*\.js))/)"#,
                     #"fixture.test##+js(rmnt, script, '"data-adm-url"')"#]
        for source in cases {
            let result = try UboScriptletSerialization.prepare(source)
            XCTAssertFalse(result.canonicalized)
            XCTAssertTrue(result.isUbo)
        }
    }
    func testExceptionDomainsAndAdGuardInputsArePreserved() throws {
        let source = #"fixture.test,~news.fixture.test#@#+js(test, "a,b")"#
        let prepared = try UboScriptletSerialization.prepare(source)
        XCTAssertTrue(prepared.text.hasPrefix("fixture.test,~news.fixture.test#@%#//scriptlet("))
        XCTAssertEqual(try decoded(source), ["ubo-test", "a,b"])
        let adguard = #"fixture.test#%#//scriptlet("ubo-test", "value")"#
        XCTAssertEqual(try UboScriptletSerialization.prepare(adguard).text, adguard)
        XCTAssertFalse(try UboScriptletSerialization.prepare(adguard).isUbo)
        XCTAssertEqual(try UboScriptletSerialization.prepare("||network.test^").text, "||network.test^")
    }
    func testStrictQuotedDecoderRejectsAdjacentFragmentsAndExpressions() {
        for source in [#""test", "a""b""#, #""test", process.exit()"#, #""test", "a", "#, #""test", 'unterminated"#] {
            XCTAssertThrowsError(try UboScriptletSerialization.decodeQuotedArguments(source), source)
        }
    }
    func testMalformedUboIsUnsupportedWithoutVendorFallbackAndValidCatalogContinues() throws {
        let invalid = #"fixture.test##+js(test, "unterminated)"#
        let result = try CompilerPipeline.convert(records: [
            .init(source: "fixture-public", line: 7, text: invalid),
            .init(source: "fixture-public", line: 8, text: "||ads.fixture.test^"),
            .init(source: "fixture-public", line: 9, text: #"fixture.test##+js(test, valid)"#),
            // A network-rule fixture needs four entries for four nonempty
            // Safari shards; this is unrelated to rejecting the bad scriptlet.
            .init(source: "fixture-public", line: 10, text: "||stats.fixture.test^"),
            .init(source: "fixture-public", line: 11, text: "||media.fixture.test^"),
            .init(source: "fixture-public", line: 12, text: "||track.fixture.test^")
        ], safariVersion: 17)
        XCTAssertEqual(result.unsupported.count, 1)
        XCTAssertEqual(result.unsupported.first?.source, "fixture-public")
        XCTAssertEqual(result.unsupported.first?.line, 7)
        XCTAssertEqual(result.unsupported.first?.rule, invalid)
        XCTAssertTrue(result.unsupported.first?.reason.contains(UboScriptletSerialization.version) == true)
        XCTAssertEqual(result.statistics.inputRules, 6)
        XCTAssertEqual(result.statistics.parsedRules, 5)
        XCTAssertEqual(result.statistics.converterErrors, 0)
        XCTAssertEqual(result.statistics.advancedRules, 1)
        XCTAssertEqual(result.scriptletSerialization.inputUboRules, 2)
        XCTAssertEqual(result.scriptletSerialization.acceptedUboRules, 1)
        XCTAssertEqual(result.scriptletSerialization.rejectedUboRules, 1)
        XCTAssertFalse(result.advancedRules.contains("unterminated"))
    }
    func testBoundsAndControlCharactersAreRejected() {
        let bodies = ["", "1bad, x", "test, 'a'junk", "test, a\nb", "test, a\tb", "test, \"a\tb\"", "test, 'a\tb'", "test, `a\tb`", "test, 'unclosed", "test, `unclosed",
                      "test, " + String(repeating: "x", count: 2049),
                      "test, " + Array(repeating: "a", count: 32).joined(separator: ", "),
                      "test, " + String(repeating: "x", count: 4097)]
        for body in bodies { XCTAssertThrowsError(try UboScriptletSerialization.prepare("fixture.test##+js(\(body))"), body.prefix(50).description) }
        XCTAssertThrowsError(try UboScriptletSerialization.prepare("fixture.test##+js"))
        XCTAssertThrowsError(try UboScriptletSerialization.prepare("fixture.test##+js(test)trailing"))
    }
    func testOnlyUnquotedEdgeHorizontalWhitespaceIsTrimmed() throws {
        let cases: [(String, [String])] = [
            ("\t test \t, \tvalue\t", ["ubo-test", "value"]),
            ("test\t,\t \t,\tvalue \t,\t", ["ubo-test", "", "value", ""]),
            ("test, \t'value' \t, \t\"value\"\t", ["ubo-test", "value", "value"]),
            ("test, ' value ', \" value \"", ["ubo-test", " value ", " value "])
        ]
        for (arguments, expected) in cases {
            XCTAssertEqual(try decoded("fixture.test##+js(\(arguments))"), expected)
        }
    }
    func testAdapterProvenanceRetainsOriginalLocationAndExplicitVersion() throws {
        let original = #"fixture.test##+js(json-edit, ..props.children.*[?.key=="admiral-script"])"#
        let result = try CompilerPipeline.convert(records: [.init(source: "EasyPrivacy-fixture", line: 17959, text: original)], safariVersion: 17)
        let record = try XCTUnwrap(result.scriptletSerialization.prepared.first)
        XCTAssertEqual(result.scriptletSerialization.adapterVersion, "quietbrowse-ubo-quoted-data-v1")
        XCTAssertEqual(result.scriptletSerialization.canonicalizedUboRules, 1)
        XCTAssertEqual(record.source, "EasyPrivacy-fixture"); XCTAssertEqual(record.line, 17959)
        XCTAssertEqual(record.originalRule, original); XCTAssertTrue(record.canonicalized)
        XCTAssertEqual(record.preparedRule, result.advancedRules)
        let data = try JSONEncoder().encode(result.scriptletSerialization)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(json["rejectedUboRules"] as? Int, 0)
        XCTAssertEqual(json["acceptedUboRules"] as? Int, 1)
    }
}

extension UboScriptletSerializationTests {
    func testScriptletMarkerInsideCosmeticDataIsNotReclassified() throws {
        for rule in [#"fixture.test##div:has-text(##+js(test))"#, #"fixture.test#$#div::after { content: '##+js(test)'; }"#] {
            let result = try UboScriptletSerialization.prepare(rule)
            XCTAssertFalse(result.isUbo)
            XCTAssertEqual(result.text, rule)
        }
    }
}
