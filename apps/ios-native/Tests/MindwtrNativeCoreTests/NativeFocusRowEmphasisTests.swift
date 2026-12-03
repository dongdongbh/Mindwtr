import XCTest
@testable import MindwtrNativeCore

final class NativeFocusRowEmphasisTests: XCTestCase {
    private let lightPresets = ["", "default", "sepia", "gruvbox-light"]
    private let darkPresets = ["", "default", "nord", "oled", "dracula", "gruvbox-dark"]

    func testStarredRowsGetTheAccentTintAndAOnePointBorderInEveryTheme() {
        for preset in lightPresets {
            XCTAssertEqual(NativeFocusRowEmphasis.tintOpacity(preset: preset, dark: false, increasedContrast: false), 0.10, preset)
            XCTAssertEqual(NativeFocusRowEmphasis.borderWidth(preset: preset, increasedContrast: false), 1, preset)
        }
        for preset in darkPresets {
            XCTAssertEqual(NativeFocusRowEmphasis.tintOpacity(preset: preset, dark: true, increasedContrast: false), 0.12, preset)
            XCTAssertEqual(NativeFocusRowEmphasis.borderWidth(preset: preset, increasedContrast: false), 1, preset)
        }
    }

    func testCatppuccinUsesALighterTintSoItsSecondaryTextKeepsFourPointFiveToOne() {
        XCTAssertEqual(NativeFocusRowEmphasis.tintOpacity(preset: "catppuccin-macchiato", dark: true, increasedContrast: false), 0.06)
    }

    func testAStarredRowIsHighlightedInEveryFocusSectionAndOtherRowsStayPlain() {
        XCTAssertTrue(NativeFocusRowEmphasis.highlights(row: ["id": "a", "isFocusedToday": true]))
        XCTAssertFalse(NativeFocusRowEmphasis.highlights(row: ["id": "b", "isFocusedToday": false]))
        XCTAssertFalse(NativeFocusRowEmphasis.highlights(row: ["id": "c"]))
    }

    func testEinkAndIncreasedContrastDrawNoTintAndATwoPointBorder() {
        XCTAssertEqual(NativeFocusRowEmphasis.tintOpacity(preset: "eink", dark: false, increasedContrast: false), 0)
        XCTAssertEqual(NativeFocusRowEmphasis.borderWidth(preset: "eink", increasedContrast: false), 2)
        for preset in lightPresets + darkPresets + ["catppuccin-macchiato"] {
            XCTAssertEqual(NativeFocusRowEmphasis.tintOpacity(preset: preset, dark: true, increasedContrast: true), 0, preset)
            XCTAssertEqual(NativeFocusRowEmphasis.borderWidth(preset: preset, increasedContrast: true), 2, preset)
        }
    }
}
