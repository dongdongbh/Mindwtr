import Foundation
import JavaScriptCore
import XCTest
@testable import MindwtrNativeCore

final class NativeBase64Tests: XCTestCase {
    private let fullByteRange = Data((0..<256).map { UInt8($0) })
    private let fullByteRangeBase64 =
        "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0BBQkNERUZHSElKS0xNTk9QUVJTVFVWV1hZWltcXV5fYGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn+AgYKDhIWGh4iJiouMjY6PkJGSk5SVlpeYmZqbnJ2en6ChoqOkpaanqKmqq6ytrq+wsbKztLW2t7i5uru8vb6/wMHCw8TFxsfIycrLzM3Oz9DR0tPU1dbX2Nna29zd3t/g4eLj5OXm5+jp6uvs7e7v8PHy8/T19vf4+fr7/P3+/w=="

    func testSwiftBase64MatchesGoldenVectorsAndFullByteRange() {
        let cases: [(Data, String)] = [
            (Data(), ""),
            (Data([0xab]), "qw=="),
            (Data([0xab, 0xcd]), "q80="),
            (Data([0xab, 0xcd, 0xef]), "q83v"),
            (fullByteRange, fullByteRangeBase64),
        ]
        for (bytes, expectedBase64) in cases {
            XCTAssertEqual(NativeBase64.encode(bytes), expectedBase64)
            XCTAssertEqual(NativeBase64.decode(expectedBase64), bytes)
        }
    }

    func testSwiftBase64RejectsMalformedInputs() {
        let malformed = ["abc", "ey*0", "e=J0", "====", "eyJ0\n", "eyJ0\n   ", "AA==    ", "eyJ0ZX\u{00e9}0"]
        for text in malformed {
            XCTAssertNil(NativeBase64.decode(text), text)
        }
    }

    func testJSValueBase64HandlesUint8ArrayArrayBufferAndSubarray() {
        let context = JSContext()!
        let cases: [([UInt8], String)] = [
            ([], ""),
            ([0xab], "qw=="),
            ([0xab, 0xcd], "q80="),
            ([0xab, 0xcd, 0xef], "q83v"),
            (Array(fullByteRange), fullByteRangeBase64),
        ]
        for (bytes, expectedBase64) in cases {
            let list = bytes.map(String.init).joined(separator: ",")
            let uint8 = context.evaluateScript("new Uint8Array([\(list)])")!
            XCTAssertEqual(NativeBase64.encodeJSValue(uint8, in: context), expectedBase64)
            let buffer = context.evaluateScript("new Uint8Array([\(list)]).buffer")!
            XCTAssertEqual(NativeBase64.encodeJSValue(buffer, in: context), expectedBase64)
            let decoded = NativeBase64.decodeToJSValue(JSValue(object: expectedBase64, in: context)!, in: context)
            XCTAssertNotNil(decoded)
            context.setObject(decoded, forKeyedSubscript: "__decoded" as NSString)
            let roundtrip = context.evaluateScript("Array.from(__decoded)")!.toArray() as? [NSNumber]
            XCTAssertEqual(roundtrip?.map { $0.uint8Value }, bytes)
        }
        let subarray = context.evaluateScript("new Uint8Array([1, 2, 3, 0xab, 0xcd, 0xef, 9]).subarray(3, 6)")!
        XCTAssertEqual(NativeBase64.encodeJSValue(subarray, in: context), "q83v")
        XCTAssertNil(NativeBase64.decodeToJSValue(JSValue(object: "eyJ0\n   ", in: context)!, in: context))
    }
}
