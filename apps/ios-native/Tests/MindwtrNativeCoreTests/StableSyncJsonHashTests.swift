import JavaScriptCore
import XCTest
@testable import MindwtrNativeCore

final class StableSyncJsonHashTests: XCTestCase {
    private let goldenCases: [(name: String, input: String, digest: String)] = [
        ("empty", "", "811c9dc59e3779b9"),
        ("single-a", "a", "e40c292cf89b99aa"),
        ("empty-obj", "{}", "5465b825fabc98ff"),
        ("empty-doc", #"{"areas":[],"people":[],"projects":[],"sections":[],"settings":{},"tasks":[]}"#, "f5d77c4565f9d4de"),
        ("bmp-non-ascii", "é中文日本語한국어—€", "9e07bc9e49d3b772"),
        ("emoji-surrogates", "😀🚀👩🏽‍💻", "e3df9da7779ab91f"),
        ("controls-and-seps", "\u{0000}\u{0001}\u{001f}\n\r\t\"\\\u{2028}\u{2029}", "45480068df76f337"),
        ("high-bmp", "\u{fffe}\u{ffff}", "3e7c963a7fdc6648"),
        ("long-unicode", String(repeating: "abcé😀", count: 20_000), "3f36db0512638c96"),
    ]

    func testSwiftHashMatchesJavaScriptForAllVectors() {
        for item in goldenCases {
            XCTAssertEqual(StableSyncJsonHash.hash(item.input), item.digest, item.name)
        }
    }

    func testJSValueHashMatchesJavaScriptIncludingLoneSurrogates() {
        let context = JSContext()!
        for item in goldenCases {
            let value = JSValue(object: item.input, in: context)!
            XCTAssertEqual(StableSyncJsonHash.hashJSValue(value, in: context), item.digest, item.name)
        }
        let loneSurrogates = context.evaluateScript(#""\ud800\udfff""#)!
        XCTAssertEqual(StableSyncJsonHash.hashJSValue(loneSurrogates, in: context), "f7241ea0e172ad08")
        let nonString = JSValue(int32: 42, in: context)!
        XCTAssertNil(StableSyncJsonHash.hashJSValue(nonString, in: context))
    }
}
