import XCTest
import ContentBlockerConverter
@testable import RuleCompilerKit

final class NativePopupLoweringTests: XCTestCase {
    private let base = ["||ads.example^", "||stats.example^", "||more.example^", "||fourth.example^"]
    private func rules(_ result: CompiledRules) throws -> [[String: Any]] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: result.orderedRules) as? [[String: Any]])
    }
    private func resourceTypes(_ row: [String: Any]) -> [String]? { (row["trigger"] as? [String: Any])?["resource-type"] as? [String] }
    private func filter(_ row: [String: Any]) -> String { (row["trigger"] as? [String: Any])?["url-filter"] as? String ?? "" }
    private func action(_ row: [String: Any]) -> String { (row["action"] as? [String: Any])?["type"] as? String ?? "" }

    func testActualEasyList1317PopupDoesNotTargetOrdinaryDocumentNavigation() throws {
        // Public pinned EasyList 98b33220... line 1317, retained verbatim.
        let records = base.enumerated().map { SourceRule(source: "fixture", line: $0.offset + 1, text: $0.element) } +
            [SourceRule(source: "EasyList", line: 1317, text: "&popunder=$popup")]
        let result = try CompilerPipeline.convert(records: records, safariVersion: 17)
        let popup = try XCTUnwrap(try rules(result).first { filter($0) == "&popunder=" })
        XCTAssertEqual(resourceTypes(popup), ["popup"], "A popup source must never become an ordinary document block")
        XCTAssertEqual(result.statistics.inputRules, 5)
        XCTAssertEqual(result.statistics.parsedRules, 5)
        XCTAssertTrue(result.unsupported.isEmpty)
    }

    func testIdenticalPopupAndDocumentPatternsKeepTheirSourceResourceTypes() throws {
        let result = try CompilerPipeline.convert(lines: base + ["&popunder=$popup", "&popunder=$document"], safariVersion: 17)
        let matching = try rules(result).filter { filter($0) == "&popunder=" }
        XCTAssertEqual(matching.count, 2)
        XCTAssertEqual(matching.compactMap(resourceTypes).filter { $0 == ["popup"] }.count, 1)
        XCTAssertEqual(matching.compactMap(resourceTypes).filter { $0 == ["document"] }.count, 1)
    }

    func testUnprovenComplexPopupRecordsAreQuarantinedWithOriginalSourceLocations() throws {
        let complex = ["&context=$popup,subdocument", "&domain=$popup,image", "&mixed=$popup,script", "&duplicate=$popup,popup"]
        let records = (base + complex).enumerated().map { SourceRule(source: "public-fixture", line: $0.offset + 1, text: $0.element) }
        let result = try CompilerPipeline.convert(records: records, safariVersion: 17)
        XCTAssertEqual(result.orderedRules, try CompilerPipeline.convert(lines: base, safariVersion: 17).orderedRules)
        XCTAssertEqual(result.unsupported.map(\.rule), complex)
        XCTAssertEqual(result.unsupported.map(\.source), Array(repeating: "public-fixture", count: 4))
        XCTAssertEqual(result.unsupported.map(\.line), [5, 6, 7, 8])
        XCTAssertTrue(result.unsupported.allSatisfy { $0.reason.contains("popup") })
        XCTAssertEqual(result.statistics.inputRules, 8)
    }

    func testPopupExceptionsAndImportantRulesKeepTheirVendorPhaseOrderAndProbes() throws {
        let result = try CompilerPipeline.convert(lines: base + [
            "example.test##.advert", "@@||cosmetic.example^$elemhide",
            "||popup-order.example/base^$popup", "@@||popup-order.example/allowed^$popup",
            "||popup-order.example/important^$popup,important", "@@||popup-order.example/important/allowed^$popup,important",
            "@@||document-allow.example^$document"
        ], safariVersion: 17)
        let ordered = try rules(result)
        let ordinary = try XCTUnwrap(ordered.firstIndex { filter($0).contains("base") && resourceTypes($0) == ["popup"] })
        let normalException = try XCTUnwrap(ordered.firstIndex { filter($0).contains("allowed") && !filter($0).contains("important") && action($0) == "ignore-previous-rules" && resourceTypes($0) == ["popup"] })
        let important = try XCTUnwrap(ordered.firstIndex { filter($0).contains("important") && action($0) == "block" && resourceTypes($0) == ["popup"] })
        let importantException = try XCTUnwrap(ordered.firstIndex { filter($0).contains("important") && action($0) == "ignore-previous-rules" && resourceTypes($0) == ["popup"] })
        let document = try XCTUnwrap(ordered.lastIndex { ((($0["trigger"] as? [String: Any])?["if-domain"] as? [String]) ?? []).contains("*document-allow.example") })
        XCTAssertLessThan(ordinary, normalException); XCTAssertLessThan(normalException, important)
        XCTAssertLessThan(important, importantException); XCTAssertLessThan(importantException, document)
        XCTAssertFalse(String(decoding: result.orderedRules, as: UTF8.self).contains("quietbrowse-compiler.invalid"))
        XCTAssertFalse(result.advancedRules.contains("quietbrowse-compiler.invalid"))
        XCTAssertEqual(result.statistics.inputRules, 11)
        XCTAssertEqual(result.statistics.safariRules, ordered.count)
        for index in 1...4 {
            let shard = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(result.shards[index])) as? [[String: Any]])
            XCTAssertTrue(filter(try XCTUnwrap(shard.last)).contains("shard-\(index)"))
            XCTAssertEqual(action(try XCTUnwrap(shard.last)), "block")
        }
    }

    func testCrossSourceBadfilterPreservesPinnedCancellationAndUnrelatedImportantRules() throws {
        // The pinned vendor does not compare isImportant in negatesBadfilter.
        // Preserve that existing policy; this resource-type fix does not redefine it.
        let input = base + ["&popunder=$popup", "&popunder=$popup,important", "&unrelated=$popup,important", "&popunder=$popup,badfilter"]
        let records = input.enumerated().map { SourceRule(source: "source-\($0.offset)", line: 100 + $0.offset, text: $0.element) }
        let ordinaryCancelled = try CompilerPipeline.convert(records: records, safariVersion: 17)
        XCTAssertFalse(try rules(ordinaryCancelled).contains { filter($0) == "&popunder=" })
        XCTAssertFalse(String(decoding: ordinaryCancelled.orderedRules, as: UTF8.self).contains("domain.com"), "The converter zero-result dummy must not become a real exception")
        let remaining = try XCTUnwrap(try rules(ordinaryCancelled).first { filter($0) == "&unrelated=" })
        XCTAssertEqual(resourceTypes(remaining), ["popup"])
        let bothCancelled = try CompilerPipeline.convert(records: records + [SourceRule(source: "different-source", line: 900, text: "&unrelated=$popup,important,badfilter")], safariVersion: 17)
        XCTAssertFalse(try rules(bothCancelled).contains { filter($0) == "&unrelated=" })
    }

    func testCaseSensitiveSimplePopupKeepsCaseConstraint() throws {
        let result = try CompilerPipeline.convert(lines: base + ["CaseSensitivePopup$popup,match-case"], safariVersion: 17)
        let row = try XCTUnwrap(try rules(result).first { filter($0) == "CaseSensitivePopup" })
        XCTAssertEqual(resourceTypes(row), ["popup"])
        XCTAssertEqual((row["trigger"] as? [String: Any])?["url-filter-is-case-sensitive"] as? Bool, true)
    }
    func testReservedMarkerSourceCollisionRejectsCandidate() {
        XCTAssertThrowsError(try CompilerPipeline.convert(lines: base + ["&popunder=$popup", "||quietbrowse-compiler.invalid^"], safariVersion: 17))
    }

    func testZeroNativeAfterPopupCancellationRejectsVendorDummy() {
        XCTAssertThrowsError(try CompilerPipeline.convert(lines: ["&popunder=$popup", "&popunder=$popup,badfilter"], safariVersion: 17),
            "A cancelled zero-native candidate must not materialize the vendor domain.com dummy")
    }

    func testZeroNativeAfterPopupQuarantineRejectsVendorDummy() {
        XCTAssertThrowsError(try CompilerPipeline.convert(lines: ["&context=$popup,script"], safariVersion: 17),
            "A quarantined zero-native candidate must not materialize the vendor domain.com dummy")
    }

    func testUnprovenPopupExceptionKeepsItsOtherTypesAndIsReported() throws {
        // Narrowing replaces the former whole-locale rejection: the popup part is
        // omitted (and reported), the script part still applies.
        for block in ["&popunder=$popup", "&popunder=$popup,important"] {
            let result = try CompilerPipeline.convert(lines: base + [block, "@@&popunder=allow$popup,script"], safariVersion: 17)
            let narrowed = result.unsupported.filter { $0.reason.hasPrefix(PopupExceptionNarrowing.version) }
            XCTAssertEqual(narrowed.map(\.rule), ["@@&popunder=allow$popup,script"])
            XCTAssertTrue(narrowed[0].reason.hasSuffix("kept as @@&popunder=allow$script"))
            let rules = try JSONSerialization.jsonObject(with: result.orderedRules) as! [[String: Any]]
            XCTAssertTrue(rules.contains { rule in
                (rule["action"] as? [String: Any])?["type"] as? String == "ignore-previous-rules" &&
                (rule["trigger"] as? [String: Any])?["resource-type"] as? [String] == ["script"]
            })
        }
    }

    func testPopupOnlyExceptionIsOmittedRatherThanWidened() throws {
        XCTAssertNil(PopupExceptionNarrowing.withoutPopup("@@|blob:$popup,domain=example.com"))
        XCTAssertNil(PopupExceptionNarrowing.withoutPopup("@@||example.com^$popup,~script"))
        XCTAssertEqual(PopupExceptionNarrowing.withoutPopup("@@||ads.example^$image,popup,script,domain=a.example"),
                       "@@||ads.example^$image,script,domain=a.example")
    }

    func testActualPublicPopupExceptionContextsRetainVendorOutputExceptResourceType() throws {
        let witnesses: [(Int, String)] = [
            (82604, "@@^utm_source=aff^$popup,domain=gamble.co.uk|gokkeninonlinecasino.nl|top5casinosites.co.uk"),
            (82608, "@@||ad.doubleclick.net/ddm/$popup,domain=billiger.de|creditcard.com.au|debitcards.com.au|finder.com|finder.com.au|findershopping.com.au|guide-epargne.be|legacy.com|mail.yahoo.com|nytimes.com|spaargids.be|whatphone.com.au"),
            (82644, "@@||www.google.*/search?q=*&oq=*&aqs=chrome.*&sourceid=chrome&$popup,third-party")
        ]
        for (line, source) in witnesses {
            let isolated = ContentBlockerConverter().convertArray(rules: [source], safariVersion: SafariVersion(17), advancedBlocking: true)
            XCTAssertEqual(isolated.errorsCount, 0, source)
            var expected = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(isolated.safariRulesJSON.utf8)) as? [[String: Any]])
            XCTAssertGreaterThan(isolated.safariRulesCount, 0)
            for index in expected.indices {
                var trigger = try XCTUnwrap(expected[index]["trigger"] as? [String: Any])
                XCTAssertEqual(trigger["resource-type"] as? [String], ["document"])
                trigger["resource-type"] = ["popup"]; expected[index]["trigger"] = trigger
            }
            let records = base.enumerated().map { SourceRule(source: "fixture", line: $0.offset + 1, text: $0.element) } +
                [SourceRule(source: "EasyList", line: line, text: source)]
            let result = try CompilerPipeline.convert(records: records, safariVersion: 17)
            let actual = try rules(result).filter { resourceTypes($0) == ["popup"] }
            XCTAssertTrue(NSArray(array: actual).isEqual(to: expected), "All vendor domain/party/case/frame fields must remain exact")
            XCTAssertTrue(result.unsupported.isEmpty)
        }
    }

}
