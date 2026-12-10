import XCTest
@testable import RuleCompilerKit

final class CSSRuleCanonicalizerTests: XCTestCase {
    func testPipelineOrdersCompactedDomainCSSBeforeSharding() throws {
        let lines = (0..<12).map { "host\($0).example##.advert-\($0)" } + [
            "@@||generic-allowed.example^$generichide", "@@||all-allowed.example^$elemhide",
            "||ads.example^", "@@||ads.example/allowed^", "||ads.example/important^$important"
        ]
        let result = try CompilerPipeline.convert(lines: lines, safariVersion: 17)
        let rules = try XCTUnwrap(JSONSerialization.jsonObject(with: result.orderedRules) as? [[String: Any]])
        let domains = rules.compactMap { rule -> String? in
            guard (rule["action"] as? [String: Any])?["type"] as? String == "css-display-none" else { return nil }
            return ((rule["trigger"] as? [String: Any])?["if-domain"] as? [String])?.first
        }
        XCTAssertEqual(domains.count, 12)
        XCTAssertEqual(domains, domains.sorted(), "Compacted domain CSS must not inherit Dictionary iteration order.")
    }

    func testSortsOnlyAdjacentCSSRunsAndPreservesRawBarriersAndSlots() throws {
        let z = css("z"), a = css("a"), y = css("y"), b = css("b")
        let ignore = #"{ "trigger" : {"url-filter":"^ignore[,]\\\"$"}, "action":{"type":"ignore-previous-rules"} }"#
        let block = #"{"trigger":{"url-filter":"important"},"action":{"type":"block"}}"#
        let unknown = #"{"trigger":{"url-filter":"future"},"action":{"type":"future-action"}}"#
        let original = " \n[\t" + z + ", \n" + a + "," + ignore + "," + y + ",\t" + b + "," + block + "," + unknown + "]\r\n"
        let expected = " \n[\t" + a + ", \n" + z + "," + ignore + "," + b + ",\t" + y + "," + block + "," + unknown + "]\r\n"
        XCTAssertEqual(try CSSRuleCanonicalizer.canonicalize(Data(original.utf8)), Data(expected.utf8))
    }

    func testPreservesEscapesSelectorUnicodeNestedArraysAndDuplicateMultiplicity() throws {
        let special = #"{"trigger":{"url-filter":"z[,]}\\\"","if-domain":["z.example","a.example"],"nested":[["[,]",{"value":"\\\""}]]},"action":{"type":"css-display-none","selector":"[data-x=\"],}\\\"\"] .💚e\u0301"}}"#
        let ordinary = css("a")
        let original = "[" + special + "," + ordinary + "," + special + "]"
        let expected = "[" + ordinary + "," + special + "," + special + "]"
        let result = try CSSRuleCanonicalizer.canonicalize(Data(original.utf8))
        XCTAssertEqual(result, Data(expected.utf8))
        let rules = try XCTUnwrap(JSONSerialization.jsonObject(with: result) as? [[String: Any]])
        XCTAssertEqual(rules.count, 3)
        XCTAssertEqual((rules[1]["trigger"] as? [String: Any])?["if-domain"] as? [String], ["z.example", "a.example"])
    }

    func testAllPermutationsConvergeAndCanonicalizationIsIdempotent() throws {
        let a = css("a"), b = css("b"), c = css("c")
        let expected = Data(("[" + [a,b,c].joined(separator: ",") + "]").utf8)
        for values in [[a,b,c],[a,c,b],[b,a,c],[b,c,a],[c,a,b],[c,b,a]] {
            let once = try CSSRuleCanonicalizer.canonicalize(Data(("[" + values.joined(separator: ",") + "]").utf8))
            XCTAssertEqual(once, expected)
            XCTAssertEqual(try CSSRuleCanonicalizer.canonicalize(once), once)
        }
    }

    func testEmptyNonCSSAndSingletonRunsReturnTheirExactBytes() throws {
        let ignore = #"{"action":{"type":"ignore-previous-rules"},"trigger":{"url-filter":".*"}}"#
        for text in [" \n[]\t", "[" + ignore + "]", "[" + css("z") + "," + ignore + "," + css("a") + "]"] {
            let data = Data(text.utf8)
            XCTAssertEqual(try CSSRuleCanonicalizer.canonicalize(data), data)
        }
    }

    func testRejectsMalformedJSONAndNonObjectArrays() {
        for text in ["", "{}", "null", "[1]", "[[]]", "[{},null]", "[{]", "[{}] trailing", "[{\"action\":{\"type\":\"css-display-none\"}}", "[{},]", "[{\"trigger\":{\"if-domain\":[\"a.example\",]}}]", "[{\"action\":{\"type\":\"block\",}}]"] {
            XCTAssertThrowsError(try CSSRuleCanonicalizer.canonicalize(Data(text.utf8)), text)
        }
        XCTAssertThrowsError(try CSSRuleCanonicalizer.canonicalize(Data([0x5B,0xFF,0x5D])))
    }

    func testEveryShardsExceptionOrderAndImportantBarrierRemainIntact() throws {
        let result = try CompilerPipeline.convert(lines: (0..<12).map { "host\($0).example##.advert-\($0)" } + [
            "@@||generic-allowed.example^$generichide", "@@||all-allowed.example^$elemhide",
            "||ads.example^", "@@||ads.example/allowed^", "||ads.example/important^$important"
        ], safariVersion: 17)
        let ordered = try XCTUnwrap(JSONSerialization.jsonObject(with: result.orderedRules) as? [[String: Any]])
        func action(_ rule: [String: Any]) -> String? { (rule["action"] as? [String: Any])?["type"] as? String }
        let exceptions = ordered.filter { action($0) == "ignore-previous-rules" }
        let expected = try JSONSerialization.data(withJSONObject: exceptions, options: [.sortedKeys])
        let important = try XCTUnwrap(ordered.firstIndex { (($0["trigger"] as? [String: Any])?["url-filter"] as? String)?.contains("important") == true })
        let networkException = try XCTUnwrap(ordered.lastIndex { action($0) == "ignore-previous-rules" })
        XCTAssertGreaterThan(important, networkException)
        for index in 1...4 {
            let rules = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(result.shards[index])) as? [[String: Any]])
            XCTAssertEqual(try JSONSerialization.data(withJSONObject: rules.filter { action($0) == "ignore-previous-rules" }, options: [.sortedKeys]), expected)
            XCTAssertEqual(action(try XCTUnwrap(rules.last)), "block", "Owned diagnostic sentinel remains after exceptions.")
        }
        XCTAssertEqual(try CSSRuleCanonicalizer.canonicalize(result.orderedRules), result.orderedRules)
    }

    private func css(_ suffix: String) -> String {
        "{\"trigger\":{\"url-filter\":\"" + suffix + "\"},\"action\":{\"type\":\"css-display-none\",\"selector\":\"." + suffix + "\"}}"
    }

}
