import XCTest
@testable import RuleCompilerKit

final class PopupRuleAdapterTests: XCTestCase {
    private let popup = [
        #"/^https?:\/\/(35|104)\.(\d){1,3}\.(\d){1,3}\.(\d){1,3}\//$popup,third-party"#,
        #"/^https?:\/\/146\.59\.211\.(\d){1,3}.*/$popup,third-party"#,
        #"/^https?:\/\/.*\.(club|xyz|top|casa)\//$popup,domain=databasegdriveplayer.co|dood.la|dood.so|dood.to|dood.video|dood.watch|dood.ws|doodcdn.com|fmovies.world|masafun.com|strtpe.link|voe-unblock.com"#
    ]
    func testActualPublicPopupRecordsReachAdvancedButRemainWholeRecordUnsupported() throws {
        let base = ["||ads.example^", "||stats.example^", "||more.example^", "||four.example^"]
        let records = (base + popup).enumerated().map { SourceRule(source:"EasyList",line:$0.offset + 1,text:$0.element) }
        let result = try CompilerPipeline.convert(records:records,safariVersion:17)
        let advanced = result.advancedRules.components(separatedBy:.newlines).filter { !$0.isEmpty }
        for row in popup { XCTAssertTrue(advanced.contains(row), "The genuine public source row must reach the partial page adapter.") }
        XCTAssertEqual(result.unsupported.map(\.rule),popup)
        XCTAssertEqual(result.unsupported.map(\.source),["EasyList","EasyList","EasyList"])
        XCTAssertEqual(result.unsupported.map(\.line),[5,6,7])
        XCTAssertEqual(result.statistics.advancedRules,advanced.count)
        XCTAssertEqual(result.partialPageRules.prepared.map(\.originalRule),popup)
        XCTAssertEqual(result.partialPageRules.prepared.map(\.line),[5,6,7])
        XCTAssertTrue(result.partialPageRules.scope.contains("window.open only"))
        XCTAssertTrue(result.unsupported.allSatisfy { $0.reason.contains("window.open only") })
        let baseline = try CompilerPipeline.convert(lines:base,safariVersion:17)
        XCTAssertEqual(result.orderedRules,baseline.orderedRules)
        XCTAssertEqual(result.shards,baseline.shards)
    }
    func testOnlyFinitePopupSyntaxIsPreparedAndOtherInputsStayUnsupported() {
        for line in ["||ads.invalid^$popup", #"/^https?:\/\/(a+)+/$popup"#,
            #"/^https?:\/\/.*.*/$popup"#, #"/^https?:\/\/\d{1,99}/$popup"#,
            #"/^https?:\/\/\d{1,3}\d{1,3}/$popup"#,
            #"/^https?:\/\/ads/$popup,script"#, #"/^https?:\/\/ads/$popup,popup"#,
            #"/^https?:\/\/ads/$popup,domain="#, #"/^https?:\/\/ads/$popup,domain=bad*host"#,
            #"@@/^https?:\/\/ads/$popup"#, #"/^https?:\/\/ads/$popup,third-party=1"#,
            #"/^https?:\/\/ads/$popup,domain=ok.invalid,domain=another.invalid"#] {
            XCTAssertNil(PopupRuleAdapter.prepare(line),line)
        }
        for row in popup { XCTAssertEqual(PopupRuleAdapter.prepare(row),row) }
    }
    func testPartialRecordCapIsExplicitWithoutDeletingUnsupportedRecords() throws {
        let base = ["||ads.example^", "||stats.example^", "||more.example^", "||four.example^"]
        let result = try CompilerPipeline.convert(lines:base + Array(repeating:popup[0],count:129),safariVersion:17)
        XCTAssertEqual(result.partialPageRules.prepared.count,128)
        XCTAssertEqual(result.unsupported.count,129)
        XCTAssertEqual(result.statistics.advancedRules,128)
        XCTAssertFalse(try XCTUnwrap(result.unsupported.last).reason.contains("window.open only"))
    }
    func testCandidateDomainsUseTheFinal253ByteHostnameBoundary() {
        let prefix = #"/^https?:\/\/promo\.xyz\//$popup,domain="#
        let valid = String(repeating:"a",count:253)
        XCTAssertEqual(PopupRuleAdapter.prepare(prefix + valid),prefix + valid)
        XCTAssertEqual(PopupRuleAdapter.prepare(prefix + "~" + valid),prefix + "~" + valid)
        XCTAssertNil(PopupRuleAdapter.prepare(prefix + valid + "a"))
        XCTAssertNil(PopupRuleAdapter.prepare(prefix + "~" + valid + "a"))
    }
}
