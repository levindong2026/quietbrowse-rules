// swift-tools-version: 6.0
import PackageDescription
let package = Package(
    name: "RuleCompiler",
    platforms: [.macOS(.v14)],
    products: [.executable(name: "RuleCompiler", targets: ["RuleCompiler"])],
    dependencies: [
        .package(path: "../../Packages/QuietBrowseCore"),
        .package(path: "Vendor/SafariConverterLib")
    ],
    targets: [
        .target(name: "RuleCompilerKit", dependencies: ["QuietBrowseCore", .product(name: "ContentBlockerConverter", package: "SafariConverterLib")]),
        .executableTarget(name: "RuleCompiler", dependencies: ["RuleCompilerKit"]),
        .testTarget(name: "RuleCompilerTests", dependencies: ["RuleCompilerKit"])
    ]
)
