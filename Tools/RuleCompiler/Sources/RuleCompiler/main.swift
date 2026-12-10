// SPDX-License-Identifier: GPL-3.0-only
import Foundation
import RuleCompilerKit

let usage = "RuleCompiler --sources <catalog.json> --output <directory> --safari-version <major> [--signing-key-file <32-byte-file>]"
do {
    var options: [String: String] = [:]
    let args = Array(CommandLine.arguments.dropFirst())
    if args == ["--help"] { print(usage); exit(0) }
    guard args.count % 2 == 0 else { throw CLIError.arguments }
    for index in stride(from: 0, to: args.count, by: 2) {
        let key = args[index]
        guard ["--sources", "--output", "--safari-version", "--signing-key-file"].contains(key), options[key] == nil else {
            throw CLIError.arguments
        }
        options[key] = args[index + 1]
    }
    guard let source = options["--sources"], let output = options["--output"],
          let version = options["--safari-version"].flatMap(Double.init) else { throw CLIError.arguments }
    let sourceURL = URL(fileURLWithPath: source)
    let catalog = try SourceCatalog.load(from: sourceURL)
    let records = try catalog.readRules(relativeTo: sourceURL.deletingLastPathComponent())
    let result = try CompilerPipeline.convert(records: records, safariVersion: version)
    let key = try options["--signing-key-file"].map { try Data(contentsOf: URL(fileURLWithPath: $0)) }
    try ArtifactWriter.write(result, catalog: catalog, safariVersion: version, output: URL(fileURLWithPath: output), signingKey: key)
    print("Compiled \(result.statistics.safariRules) Safari rules into four lists; \(result.statistics.advancedRules) advanced rules; \(result.unsupported.count) audited unsupported inputs. See coverage.json.")
} catch {
    FileHandle.standardError.write(Data("RuleCompiler failed: \(error)\n\(usage)\n".utf8))
    exit(1)
}
enum CLIError: Error { case arguments }
