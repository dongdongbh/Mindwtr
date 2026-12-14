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
        components.hourCycle = device.hourCycle
        return Locale(components: components)
    }
}
