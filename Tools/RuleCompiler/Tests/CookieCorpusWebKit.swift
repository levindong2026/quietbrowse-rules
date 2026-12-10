// Standalone macOS WebKit acceptance of exact unsigned candidate rule files.
import Foundation
import WebKit
import AppKit

@main @MainActor
enum CookieCorpusWebKit {
    static func main() async throws {
        guard CommandLine.arguments.count == 2 else { throw CocoaError(.fileReadInvalidFileName) }
        _ = NSApplication.shared
        let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("QuietBrowse-Cookie-\(UUID())")
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temporary) }
        guard let store = WKContentRuleListStore(url: temporary) else { throw CocoaError(.fileReadUnknown) }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        var counts: [Int] = []
        for index in 1...4 {
            let data = try Data(contentsOf: folder.appendingPathComponent("rules-\(index).json"))
            let rows = try JSONSerialization.jsonObject(with: data) as! [[String: Any]]
            guard (1...150_000).contains(rows.count), data.count <= 32 * 1024 * 1024 else { throw CocoaError(.fileReadTooLarge) }
            counts.append(rows.count)
            guard let list = try await store.compileContentRuleList(forIdentifier: "cookie-\(index)", encodedContentRuleList: String(decoding: data, as: UTF8.self)) else { throw CocoaError(.fileReadUnknown) }
            configuration.userContentController.add(list)
        }
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
        defer { web.stopLoading(); configuration.userContentController.removeAllContentRuleLists() }
        web.loadHTMLString("""
        <!doctype html><meta charset="utf-8">
        <div id="CookieConsent">Cookie notice <button id="accept">Accept all cookies</button></div>
        <div id="onetrust-banner-sdk">Cookie consent panel</div>
        <main id="article"><h1>Normal article</h1><p id="body-text">Readable article content.</p></main>
        <form id="login"><label>Email<input id="email" type="email" required></label><label>Password<input id="password" type="password" required></label><button id="sign-in">Sign in</button></form>
        <p id="result"></p><script>
        window.accepted=0;accept.onclick=()=>accepted++;
        login.onsubmit=e=>{e.preventDefault();result.textContent='normal login submitted';};
        </script>
        """, baseURL: URL(string: "https://quietbrowse-cookie-fixture.invalid/"))
        for _ in 0..<200 {
            if let ready = try? await web.evaluateJavaScript("document.readyState==='complete' && !!document.querySelector('#login')") as? Bool, ready { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        let result = try await web.evaluateJavaScript("""
        (()=>{email.value='reader@example.test';password.value='normal-password';login.requestSubmit();return {
          cookie:getComputedStyle(document.querySelector('#CookieConsent')).display,
          onetrust:getComputedStyle(document.querySelector('#onetrust-banner-sdk')).display,
          article:getComputedStyle(document.querySelector('#article')).display,
          body:document.querySelector('#body-text').textContent,
          login:getComputedStyle(document.querySelector('#login')).display,
          result:document.querySelector('#result').textContent,accepted,
          cookieState:document.cookie
        };})()
        """) as! [String: Any]
        let accepted = result["cookie"] as? String == "none" && result["onetrust"] as? String == "none" && result["article"] as? String == "block" && result["body"] as? String == "Readable article content." && result["login"] as? String == "block" && result["result"] as? String == "normal login submitted" && result["accepted"] as? Int == 0 && result["cookieState"] as? String == ""
        let report: [String: Any] = ["accepted": accepted, "shardCounts": counts, "result": result, "scope": "Exact four candidate files compiled in real macOS WebKit; synthetic local HTML; not iOS Safari or live-site acceptance"]
        print(String(decoding: try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys, .prettyPrinted]), as: UTF8.self))
        if !accepted { exit(1) }
    }
}
