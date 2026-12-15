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

    func testStarredRowsDropTheHighlightInTodaysFocusAndKeepItInOtherFocusSections() {
        let starred: [String: Any] = ["id": "a", "isFocusedToday": true]
        let plain: [String: Any] = ["id": "b", "isFocusedToday": false]
        let unmarked: [String: Any] = ["id": "c"]

        XCTAssertFalse(NativeFocusRowEmphasis.highlights(row: starred, sectionKey: "focus"))
        XCTAssertFalse(NativeFocusRowEmphasis.highlights(row: plain, sectionKey: "focus"))
        for sectionKey in ["schedule", "reviewDue", "next", "upcoming"] {
            XCTAssertTrue(NativeFocusRowEmphasis.highlights(row: starred, sectionKey: sectionKey), sectionKey)
            XCTAssertFalse(NativeFocusRowEmphasis.highlights(row: plain, sectionKey: sectionKey), sectionKey)
            XCTAssertFalse(NativeFocusRowEmphasis.highlights(row: unmarked, sectionKey: sectionKey), sectionKey)
        }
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
