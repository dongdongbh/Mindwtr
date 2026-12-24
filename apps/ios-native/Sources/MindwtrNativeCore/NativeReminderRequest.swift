import CoreFoundation
import Foundation
import UserNotifications


enum NativeReminderRequest {
    private static let invalid = "Native reminder alarm is invalid"
    private static let snoozeBase = 1_073_741_824


    static func ownedID(identifier: String, metadata: Any?, namespace: String) -> Int? {
        guard validNamespace(namespace), let value = metadata as? [String: Any],
              Set(value.keys) == Set(["version", "namespace", "id"]),
              integer(value["version"], within: 1...1) == 1, value["namespace"] as? String == namespace,
              let id = integer(value["id"], within: 1...2_147_483_647),
              identifier == "mindwtr-native:\(namespace):\(id)" else { return nil }
        return id
    }

    static func validNamespace(_ namespace: String) -> Bool {
        !namespace.isEmpty && namespace.utf8.count <= 255 && namespace.utf8.allSatisfy { byte in
            (65...90).contains(byte) || (97...122).contains(byte) || (48...57).contains(byte)
                || byte == 46 || byte == 45 || byte == 95
        }
    }

    static func make(alarm: [String: Any], namespace: String) throws -> UNNotificationRequest {
        guard validNamespace(namespace),
              let key = alarm["key"] as? String, !key.isEmpty,
              let id = integer(alarm["id"], within: 1...2_147_483_647),
              let milliseconds = integerNumber(alarm["fireAtMs"]), abs(milliseconds) <= 8_640_000_000_000_000,
              let repeatKind = alarm["repeat"] as? String,
              let details = alarm["details"] as? [String: Any],
              let title = details["title"] as? String, let message = details["message"] as? String,
              let tag = details["tag"] as? String,
              let sound = details["play_sound"] as? NSNumber, CFGetTypeID(sound) == CFBooleanGetTypeID(),
              let data = details["data"] as? [String: String], let ownerKey = data["alarmKey"], !ownerKey.isEmpty else {
            throw HostFailure(invalid)
        }

        if key.hasPrefix("snooze:") {

            guard key.range(of: #"\Asnooze:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z"#,
                            options: .regularExpression) != nil,
                  id >= snoozeBase, repeatKind == "once", alarm["calendar"] == nil, !ownerKey.hasPrefix("snooze:") else {
                throw HostFailure(invalid)
            }
        } else {
            guard id < snoozeBase, ownerKey == key else { throw HostFailure(invalid) }
        }


        let absolute = try absoluteComponents(milliseconds)
        let trigger: UNCalendarNotificationTrigger
        switch repeatKind {
        case "once":
            trigger = try localTrigger(alarm["calendar"], firingAt: milliseconds)
                ?? UNCalendarNotificationTrigger(dateMatching: absolute, repeats: false)
        case "daily", "weekly":
            guard let slot = alarm["calendar"] as? [String: Any],
                  Set(slot.keys) == (repeatKind == "daily" ? Set(["hour", "minute"]) : Set(["hour", "minute", "weekday"])),
                  let hour = integer(slot["hour"], within: 0...23), let minute = integer(slot["minute"], within: 0...59) else {
                throw HostFailure(invalid)
            }
            var components = DateComponents()
            components.hour = hour; components.minute = minute; components.second = 0
            if repeatKind == "weekly" {
                guard let weekday = integer(slot["weekday"], within: 0...6) else { throw HostFailure(invalid) }
                components.weekday = weekday + 1
            }

            trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: true)
        default:
            throw HostFailure(invalid)
        }

        let content = UNMutableNotificationContent()
        content.title = title; content.body = message; content.threadIdentifier = tag
        content.sound = sound.boolValue ? .default : nil
        content.userInfo = [
            "data": data,
            "mindwtrNativeReminder": ["version": 1, "namespace": namespace, "id": id] as [String: Any],
        ]

        if let original = alarm["details"] as? NSDictionary, JSONSerialization.isValidJSONObject(original),
           let encoded = try? JSONSerialization.data(withJSONObject: original), encoded.count <= 60_000,
           let json = String(data: encoded, encoding: .utf8) {
            content.userInfo["mindwtrNativeResponse"] = [
                "version": 1, "publication": UUID().uuidString.lowercased(), "details": json,
            ] as [String: Any]
            content.categoryIdentifier = NativeReminderResponse.categoryIdentifier(details: original, data: data as NSDictionary)
        }
        return UNNotificationRequest(identifier: "mindwtr-native:\(namespace):\(id)", content: content, trigger: trigger)
    }

    private static func integerNumber(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.isFinite, number.doubleValue.rounded() == number.doubleValue else { return nil }
        return number.doubleValue
    }

    private static func integer(_ value: Any?, within range: ClosedRange<Int>) -> Int? {
        guard let number = integerNumber(value), number >= Double(range.lowerBound), number <= Double(range.upperBound) else { return nil }
        return Int(number)
    }

    private static func localTrigger(_ calendar: Any?, firingAt milliseconds: Double) throws -> UNCalendarNotificationTrigger? {
        guard let calendar else { return nil }
        guard let moment = calendar as? [String: Any], Set(moment.keys) == Set(["month", "day", "hour", "minute", "second"]),
              let month = integer(moment["month"], within: 1...12), let day = integer(moment["day"], within: 1...31),
              let hour = integer(moment["hour"], within: 0...23), let minute = integer(moment["minute"], within: 0...59),
              let second = integer(moment["second"], within: 0...59) else { throw HostFailure(invalid) }
        let components = DateComponents(month: month, day: day, hour: hour, minute: minute, second: second)
        let trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
        return trigger.nextTriggerDate() == Date(timeIntervalSince1970: milliseconds / 1_000) ? trigger : nil
    }

    private static func absoluteComponents(_ milliseconds: Double) throws -> DateComponents {
        guard let utc = TimeZone(secondsFromGMT: 0) else { throw HostFailure(invalid) }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = utc
        let date = Date(timeIntervalSince1970: milliseconds / 1_000)
        var components = calendar.dateComponents([.era, .year, .month, .day, .hour, .minute, .second, .nanosecond], from: date)
        components.calendar = calendar; components.timeZone = utc
        guard let era = components.era, (0...1).contains(era), let year = components.year, year >= 1,
              let month = components.month, (1...12).contains(month), let day = components.day, (1...31).contains(day),
              let hour = components.hour, (0...23).contains(hour), let minute = components.minute, (0...59).contains(minute),
              let second = components.second, (0...59).contains(second),
              let nanosecond = components.nanosecond, (0...999_999_999).contains(nanosecond),
              components.isValidDate(in: calendar), let represented = calendar.date(from: components), represented == date else {
            throw HostFailure(invalid)
        }
        return components
    }
}
