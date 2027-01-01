// swift-tools-version: 5.7
import PackageDescription

let package = Package(
    name: "Potok",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "Potok"),
        .testTarget(name: "PotokTests", dependencies: ["Potok"]),
        .testTarget(name: "PotokGUIHarnessTests", dependencies: ["Potok"])
    ]
)
