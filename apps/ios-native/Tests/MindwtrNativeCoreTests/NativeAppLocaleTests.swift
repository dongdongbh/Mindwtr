import XCTest
@testable import MindwtrNativeCore

final class NativeAppLocaleTests: XCTestCase {
    private let december = DateComponents(calendar: Calendar(identifier: .gregorian), year: 2026, month: 12, day: 14).date!

    private func monthName(_ locale: Locale) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.setLocalizedDateFormatFromTemplate("MMMM")
        return formatter.string(from: december)
    }

    func testAppLanguageNamesTheMonthAndTheDeviceKeepsItsRegion() {
        let locale = NativeAppLocale.locale(language: "zh", device: Locale(identifier: "en_US"))
        XCTAssertEqual(locale.language.languageCode?.identifier, "zh")
        XCTAssertEqual(locale.language.script?.identifier, "Hans")
        XCTAssertEqual(locale.region?.identifier, "US")
        XCTAssertEqual(monthName(locale), "十二月")
    }

    func testTraditionalChineseAndGermanReplaceAnEnglishDevice() {
        XCTAssertEqual(NativeAppLocale.locale(language: "zh-Hant", device: Locale(identifier: "en_US")).language.script?.identifier, "Hant")
        XCTAssertEqual(monthName(NativeAppLocale.locale(language: "de", device: Locale(identifier: "en_US"))), "Dezember")
    }

    func testTheDeviceKeepsItsCalendarAndDigits() {
        let locale = NativeAppLocale.locale(language: "fa", device: Locale(identifier: "en_US"))
        XCTAssertEqual(locale.calendar.identifier, .gregorian)
        XCTAssertEqual(locale.numberingSystem.identifier, "latn")
    }

    func testTheDeviceKeepsItsClock() {
        var twentyFourHour = Locale.Components(identifier: "en_US")
        twentyFourHour.hourCycle = .zeroToTwentyThree
        XCTAssertEqual(NativeAppLocale.locale(language: "zh", device: Locale(components: twentyFourHour)).hourCycle, .zeroToTwentyThree)
        XCTAssertEqual(NativeAppLocale.locale(language: "de", device: Locale(identifier: "en_US")).hourCycle, .oneToTwelve)
    }

    func testNoAppLanguageKeepsTheDeviceLocale() {
        XCTAssertEqual(NativeAppLocale.locale(language: "", device: Locale(identifier: "de_DE")).identifier, "de_DE")
    }
}
