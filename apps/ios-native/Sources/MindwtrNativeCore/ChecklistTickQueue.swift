public struct ChecklistTick: Equatable, Sendable {
    public let itemID: String
    public let completed: Bool

    public init(itemID: String, completed: Bool) { self.itemID = itemID; self.completed = completed }

    func isFor(_ otherID: String) -> Bool { itemID.utf8.elementsEqual(otherID.utf8) }
}

public struct ChecklistTickQueue: Equatable, Sendable {
    public private(set) var waiting: [ChecklistTick] = []
    private var sentSinceLastRead: [ChecklistTick] = []

    public init() {}

    public var isEmpty: Bool { waiting.isEmpty && sentSinceLastRead.isEmpty }

    public func completed(_ itemID: String) -> Bool? {
        (sentSinceLastRead + waiting).last { $0.isFor(itemID) }?.completed
    }

    public mutating func submit(_ tick: ChecklistTick) {
        waiting.removeAll { $0.isFor(tick.itemID) }
        waiting.append(tick)
    }

    public mutating func take() -> ChecklistTick? {
        guard !waiting.isEmpty else { return nil }
        let tick = waiting.removeFirst()
        refuse(tick)
        sentSinceLastRead.append(tick)
        return tick
    }

    public mutating func refuse(_ tick: ChecklistTick) { sentSinceLastRead.removeAll { $0.isFor(tick.itemID) } }

    public mutating func refuseWaiting() { waiting = [] }

    public mutating func checklistRead() { sentSinceLastRead = [] }
}
