import XCTest
@testable import MindwtrNativeCore

final class NativeVoiceConsentTests: XCTestCase {
    func testTurningOnACloudProviderAsks() {
        XCTAssertEqual(NativeVoiceSettingsChange.enabled(true).cloudConsentProvider(enabled: false, provider: .gemini), .gemini)
        XCTAssertEqual(NativeVoiceSettingsChange.enabled(true).cloudConsentProvider(enabled: false, provider: .openai), .openai)
        XCTAssertEqual(NativeVoiceSettingsChange.useOpenAI.cloudConsentProvider(enabled: true, provider: .whisper), .openai)
        XCTAssertEqual(NativeVoiceSettingsChange.useGemini.cloudConsentProvider(enabled: true, provider: .openai), .gemini)
    }

    func testOnDeviceSpeechAndChangesThatSendNothingNewAskNothing() {
        XCTAssertNil(NativeVoiceSettingsChange.enabled(true).cloudConsentProvider(enabled: false, provider: .whisper))
        XCTAssertNil(NativeVoiceSettingsChange.enabled(true).cloudConsentProvider(enabled: false, provider: .parakeet))
        XCTAssertNil(NativeVoiceSettingsChange.enabled(false).cloudConsentProvider(enabled: true, provider: .gemini))
        XCTAssertNil(NativeVoiceSettingsChange.useWhisper.cloudConsentProvider(enabled: true, provider: .gemini))
        XCTAssertNil(NativeVoiceSettingsChange.useOpenAI.cloudConsentProvider(enabled: false, provider: .whisper))
        XCTAssertNil(NativeVoiceSettingsChange.useGemini.cloudConsentProvider(enabled: true, provider: .gemini))
        XCTAssertNil(NativeVoiceSettingsChange.language("de").cloudConsentProvider(enabled: true, provider: .openai))
        XCTAssertNil(NativeVoiceSettingsChange.model("gpt-4o-transcribe").cloudConsentProvider(enabled: true, provider: .openai))
    }
}
