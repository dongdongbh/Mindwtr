import Foundation

public final class NativeSyncProgressRelay: @unchecked Sendable {
    public typealias Handler = @Sendable (_ phase: String, _ completed: Int, _ total: Int) -> Void
    private let lock = NSLock()
    private var handler: Handler?

    public init() {}

    public func set(_ value: Handler?) {
        lock.lock(); handler = value; lock.unlock()
    }

    @discardableResult
    public func deliver(_ json: String) -> Bool {
        guard json.utf8.count <= 256,
              let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              Set(object.keys) == ["phase", "completed", "total"],
              let phase = object["phase"] as? String, ["attachments", "documents"].contains(phase),
              let completedNumber = object["completed"] as? NSNumber, let totalNumber = object["total"] as? NSNumber,
              CFGetTypeID(completedNumber) != CFBooleanGetTypeID(), CFGetTypeID(totalNumber) != CFBooleanGetTypeID(),
              completedNumber.doubleValue == Double(completedNumber.intValue), totalNumber.doubleValue == Double(totalNumber.intValue),
              case let completed = completedNumber.intValue, case let total = totalNumber.intValue,
              completed >= 0, total >= 0, completed <= total, total <= 1_000_000 else { return false }
        lock.lock(); let current = handler; lock.unlock()
        current?(phase, completed, total)
        return true
    }
}
