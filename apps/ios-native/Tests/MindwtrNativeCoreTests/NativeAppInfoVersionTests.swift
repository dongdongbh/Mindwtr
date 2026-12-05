import XCTest
@testable import MindwtrNativeCore

final class NativeAppInfoVersionTests: XCTestCase {
    private func version(release: String?) -> String {
        var info: [String: Any] = ["CFBundleShortVersionString": "1.4.0"]
        if let release { info["MindwtrReleaseVersion"] = release }
        return NativeAppInfo.displayVersion(info: info)
    }

    func testReleaseCandidateTagIsShownWithoutItsLeadingV() {
        XCTAssertEqual(version(release: "v1.4.0-rc.1"), "1.4.0-rc.1")
    }

    func testStableTagIsShownWithoutItsLeadingV() {
        XCTAssertEqual(version(release: "v1.4.0"), "1.4.0")
    }

    func testMissingOrEmptyReleaseFallsBackToTheBundleVersion() {
        XCTAssertEqual(version(release: nil), "1.4.0")
        XCTAssertEqual(version(release: ""), "1.4.0")
        XCTAssertEqual(version(release: "   "), "1.4.0")
    }

    func testUnexpandedBuildSettingFallsBackToTheBundleVersion() {
        XCTAssertEqual(version(release: "$(MINDWTR_RELEASE_VERSION)"), "1.4.0")
    }
}
