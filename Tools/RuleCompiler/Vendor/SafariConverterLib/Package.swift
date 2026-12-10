// swift-tools-version:5.6
// Vendored AdguardTeam/SafariConverterLib at 6b39503b2e12b676a9dc11069032aa818a188e88 (GPL-3.0).
// Local change: ContentBlockerConverter.convertArrayForSharding, which lets the
// RuleCompiler fill four content blockers instead of stopping at one blocker's limit.
// Tests and command-line tools are omitted.
import PackageDescription

let package = Package(
    name: "ContentBlockerConverter",
    products: [
        .library(name: "ContentBlockerConverter", targets: ["ContentBlockerConverter"]),
    ],
    dependencies: [
        .package(url: "https://github.com/gumob/PunycodeSwift.git", exact: "3.0.0"),
        .package(url: "https://github.com/ameshkov/swift-psl", "1.1.0"..<"2.0.0"),
    ],
    targets: [
        .target(
            name: "ContentBlockerConverter",
            dependencies: [
                .product(name: "Punycode", package: "PunycodeSwift"),
                .product(name: "PublicSuffixList", package: "swift-psl"),
            ],
            plugins: ["GenerateVersion"]
        ),
        .plugin(name: "GenerateVersion", capability: .buildTool()),
    ]
)
