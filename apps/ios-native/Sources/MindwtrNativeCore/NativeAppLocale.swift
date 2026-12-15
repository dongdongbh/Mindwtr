import Foundation

public enum NativeAppLocale {
    public static func locale(language: String, device: Locale = .autoupdatingCurrent) -> Locale {
        guard !language.isEmpty else { return device }
        var components = Locale.Components(locale: device)
        var appLanguage = Locale.Language.Components(identifier: language == "zh" ? "zh-Hans" : language)
        appLanguage.region = device.language.region ?? device.region
        components.languageComponents = appLanguage
        components.calendar = device.calendar.identifier
        components.numberingSystem = device.numberingSystem
        components.hourCycle = hourCycle(for: device)
        return Locale(components: components)
    }

    public static func phoneIdentifier(
        _ device: Locale = .autoupdatingCurrent,
        hourFormat: String? = nil
    ) -> String {
        let identifier = device.identifier
        guard !identifier.contains("hours=") else { return identifier }
        let twentyFourHour = usesTwentyFourHourClock(device, hourFormat: hourFormat)
        return identifier + (identifier.contains("@") ? ";" : "@") + "hours=" + (twentyFourHour ? "h23" : "h12")
    }

    internal static func usesTwentyFourHourClock(_ device: Locale, hourFormat: String? = nil) -> Bool {
        if let format = hourFormat ?? DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: device) {
            var inQuotes = false
            for character in format {
                if character == "'" {
                    inQuotes.toggle()
                } else if !inQuotes, character == "H" || character == "k" {
                    return true
                } else if !inQuotes, character == "h" || character == "K" {
                    return false
                }
            }
        }
        return device.hourCycle == .zeroToTwentyThree || device.hourCycle == .oneToTwentyFour
    }

    private static func hourCycle(for device: Locale) -> Locale.HourCycle {
        let twentyFourHour = usesTwentyFourHourClock(device)
        let reported = device.hourCycle
        let reportedTwentyFourHour = reported == .zeroToTwentyThree || reported == .oneToTwentyFour
        return reportedTwentyFourHour == twentyFourHour ? reported : (twentyFourHour ? .zeroToTwentyThree : .oneToTwelve)
    }
}
