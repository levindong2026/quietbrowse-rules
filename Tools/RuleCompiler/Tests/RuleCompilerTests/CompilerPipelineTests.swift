import XCTest
@testable import RuleCompilerKit

final class CompilerPipelineTests: XCTestCase {
    func testEveryCompiledListBlocksOnlyItsOwnDiagnosticSentinelAfterExceptions() throws {
        let result = try CompilerPipeline.convert(lines: ["||ads.example^", "@@||allowed.example^", "||stats.example^", "||more.example^", "||fourth.example^"], safariVersion: 17)
        for index in 1...4 {
            let data = try XCTUnwrap(result.shards[index])
            let rules = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
            let last = try XCTUnwrap(rules.last)
            let pattern = try XCTUnwrap((last["trigger"] as? [String: Any])?["url-filter"] as? String)
            let expression = try NSRegularExpression(pattern: pattern)
            let matches = Set((1...4).filter { candidate in
                let url = "https://test.example/quietbrowse-test/shard-\(candidate).txt"
                return expression.firstMatch(in: url, range: NSRange(url.startIndex..., in: url)) != nil
            })
            XCTAssertEqual(matches, [index], "Each list must have its own independent probe after all exceptions.")
            XCTAssertEqual((last["action"] as? [String: Any])?["type"] as? String, "block")
        }
    }

    func testSourceDigestIsCheckedBeforeConversion() throws {
        let source = Data("abc".utf8)
        XCTAssertNoThrow(try CompilerPipeline.verifySource(source, expectedSHA256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"))
        XCTAssertThrowsError(try CompilerPipeline.verifySource(source, expectedSHA256: String(repeating: "0", count: 64)))
    }
    func testUnsupportedRuleHasSourceLocationAndReason() throws {
        let result = try CompilerPipeline.convert(lines: ["||ads.example^", "||bad.example^$made-up-option", "example.test##.advert", "||stats.example^", "||more.example^"], safariVersion: 17)
        XCTAssertEqual(result.unsupported.map(\.line), [2])
        XCTAssertFalse(try XCTUnwrap(result.unsupported.first).reason.isEmpty)
        XCTAssertEqual(result.shards.count, 4)
    }
    func testConversionPreservesExceptionAndImportantOrder() throws {
        let result = try CompilerPipeline.convert(lines: [
            "||ads.example^", "@@||ads.example/allowed^", "||ads.example/important^$important",
            "||stats.example^$third-party", "example.test##.advert", "||media.example^$image"
        ], safariVersion: 17)
        let ordered = try XCTUnwrap(JSONSerialization.jsonObject(with: result.orderedRules) as? [[String: Any]])
        let exception = try XCTUnwrap(ordered.firstIndex { ($0["action"] as? [String: Any])?["type"] as? String == "ignore-previous-rules" })
        let important = try XCTUnwrap(ordered.firstIndex { (($0["trigger"] as? [String: Any])?["url-filter"] as? String)?.contains("important") == true })
        XCTAssertGreaterThan(important, exception)
    }
}
