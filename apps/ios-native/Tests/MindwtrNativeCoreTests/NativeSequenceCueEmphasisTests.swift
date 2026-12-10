import XCTest
@testable import MindwtrNativeCore

final class NativeSequenceCueEmphasisTests: XCTestCase {
    func testOnlyTheAvailableNextActionIsHighlighted() {
        XCTAssertTrue(NativeSequenceCueEmphasis.highlights(cue: "available", selecting: false))
        XCTAssertFalse(NativeSequenceCueEmphasis.highlights(cue: "later", selecting: false))
        XCTAssertFalse(NativeSequenceCueEmphasis.highlights(cue: "", selecting: false))
        XCTAssertFalse(NativeSequenceCueEmphasis.highlights(cue: nil, selecting: false))
    }

    func testSelectionModeHidesTheHighlight() {
        XCTAssertFalse(NativeSequenceCueEmphasis.highlights(cue: "available", selecting: true))
    }

    func testEinkKeepsThePlainRow() {
        XCTAssertEqual(NativeSequenceCueEmphasis.style(preset: "eink", dark: false), .plain)
    }

    func testNamedPresetsUseTheThemeTintAtRNOpacities() {
        for (preset, dark) in [("nord", true), ("sepia", false), ("catppuccin-macchiato", true), ("gruvbox-light", false), ("oled", true)] {
            XCTAssertEqual(NativeSequenceCueEmphasis.style(preset: preset, dark: dark), .tint(fill: 20.0 / 255, border: 85.0 / 255), preset)
        }
    }

    func testDefaultLightUsesTheRNBlueWash() {
        for preset in ["", "default"] {
            XCTAssertEqual(NativeSequenceCueEmphasis.style(preset: preset, dark: false), .blue(fill: 0.05, border: 0.24), preset)
        }
    }

    func testDefaultDarkUsesTheRNBlueWash() {
        for preset in ["", "default"] {
            XCTAssertEqual(NativeSequenceCueEmphasis.style(preset: preset, dark: true), .blue(fill: 0.08, border: 0.34), preset)
        }
    }
}
