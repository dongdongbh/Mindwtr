import Foundation
import JavaScriptCore

public enum StableSyncJsonHash {
    private static let initialLeft: UInt32 = 0x811c9dc5
    private static let initialRight: UInt32 = 0x9e3779b9
    private static let leftPrime: UInt32 = 0x01000193
    private static let rightPrime: UInt32 = 0x85ebca6b

    public static func hashUTF16(_ units: UnsafeBufferPointer<UInt16>) -> String {
        var left = initialLeft
        var right = initialRight
        var index: UInt32 = 0
        for codeUnit in units {
            let code = UInt32(codeUnit)
            left ^= code
            left = left &* leftPrime
            right ^= code &+ index
            right = right &* rightPrime
            right ^= right >> 13
            index &+= 1
        }
        return String(format: "%08x%08x", left, right)
    }

    public static func hash(_ value: String) -> String {
        let units = Array(value.utf16)
        return units.withUnsafeBufferPointer { hashUTF16($0) }
    }

    public static func hashJSValue(_ value: JSValue, in context: JSContext) -> String? {
        guard value.isString,
              let jsString = JSValueToStringCopy(context.jsGlobalContextRef, value.jsValueRef, nil) else {
            return nil
        }
        defer { JSStringRelease(jsString) }
        let length = JSStringGetLength(jsString)
        if length == 0 {
            return hashUTF16(UnsafeBufferPointer(start: nil, count: 0))
        }
        guard let pointer = JSStringGetCharactersPtr(jsString) else {
            return nil
        }
        return hashUTF16(UnsafeBufferPointer(start: pointer, count: length))
    }
}
