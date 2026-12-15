import Foundation
import JavaScriptCore

public enum NativeBase64 {
    public static func encode(_ data: Data) -> String {
        data.base64EncodedString()
    }

    public static func decode(_ text: String) -> Data? {
        let utf8 = Array(text.utf8)
        let count = utf8.count
        guard count % 4 == 0 else { return nil }
        if count == 0 { return Data() }
        let padding: Int
        if utf8[count - 1] == 61 {
            padding = utf8[count - 2] == 61 ? 2 : 1
        } else {
            padding = 0
        }
        let dataEnd = count - padding
        for index in 0..<dataEnd {
            let byte = utf8[index]
            let valid = (byte >= 65 && byte <= 90)
                || (byte >= 97 && byte <= 122)
                || (byte >= 48 && byte <= 57)
                || byte == 43
                || byte == 47
            if !valid { return nil }
        }
        return Data(base64Encoded: text)
    }

    public static func encodeJSValue(_ value: JSValue, in context: JSContext) -> String? {
        guard value.isObject else { return nil }
        let ctx = context.jsGlobalContextRef
        let ref = value.jsValueRef
        var exception: JSValueRef?
        let typedType = JSValueGetTypedArrayType(ctx, ref, &exception)
        guard exception == nil && typedType != kJSTypedArrayTypeNone else { return nil }
        if typedType == kJSTypedArrayTypeArrayBuffer {
            let length = JSObjectGetArrayBufferByteLength(ctx, ref, &exception)
            guard exception == nil else { return nil }
            if length == 0 { return "" }
            guard let ptr = JSObjectGetArrayBufferBytesPtr(ctx, ref, &exception), exception == nil else { return nil }
            return Data(bytes: ptr, count: length).base64EncodedString()
        }
        let byteLength = JSObjectGetTypedArrayByteLength(ctx, ref, &exception)
        guard exception == nil else { return nil }
        if byteLength == 0 { return "" }
        let byteOffset = JSObjectGetTypedArrayByteOffset(ctx, ref, &exception)
        guard exception == nil,
              let basePtr = JSObjectGetTypedArrayBytesPtr(ctx, ref, &exception),
              exception == nil else { return nil }
        return Data(bytes: basePtr.advanced(by: byteOffset), count: byteLength).base64EncodedString()
    }

    public static func decodeToJSValue(_ value: JSValue, in context: JSContext) -> JSValue? {
        guard value.isString, let text = value.toString(), let data = decode(text) else { return nil }
        let ctx = context.jsGlobalContextRef
        var exception: JSValueRef?
        guard let arrayRef = JSObjectMakeTypedArray(ctx, kJSTypedArrayTypeUint8Array, data.count, &exception),
              exception == nil else { return nil }
        if !data.isEmpty {
            guard let dest = JSObjectGetTypedArrayBytesPtr(ctx, arrayRef, &exception),
                  exception == nil else { return nil }
            data.withUnsafeBytes { raw in
                if let base = raw.baseAddress {
                    memcpy(dest, base, data.count)
                }
            }
        }
        return JSValue(jsValueRef: arrayRef, in: context)
    }
}
