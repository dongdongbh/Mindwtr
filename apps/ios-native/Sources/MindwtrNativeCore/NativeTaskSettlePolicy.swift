public enum NativeTaskSettleStep: Equatable, Sendable { case ready, wait, save, refuse }

public struct NativeOpenTask: Equatable, Sendable {
    public var coversList: Bool
    public var holdsUnsavedWork: Bool
    public var working: Bool
    public var needsDecision: Bool
    public var saveAttempted: Bool

    public init(coversList: Bool = false, holdsUnsavedWork: Bool = false, working: Bool = false,
                needsDecision: Bool = false, saveAttempted: Bool = false) {
        self.coversList = coversList
        self.holdsUnsavedWork = holdsUnsavedWork
        self.working = working
        self.needsDecision = needsDecision
        self.saveAttempted = saveAttempted
    }
}

public enum NativeTaskSettlePolicy {
    public static func step(_ task: NativeOpenTask?) -> NativeTaskSettleStep {
        guard let task else { return .ready }
        if task.coversList || task.needsDecision { return .refuse }
        if task.working { return .wait }
        guard task.holdsUnsavedWork else { return .ready }
        return task.saveAttempted ? .refuse : .save
    }
}

public struct NativeSettleQueue<Action> {
    private var listActions: [Action] = []
    private var navigation: (action: Action, expires: ContinuousClock.Instant?)?

    public init() {}

    public mutating func addListAction(_ action: Action) { listActions.append(action) }

    public mutating func setNavigation(_ action: Action, expires: ContinuousClock.Instant? = nil) {
        navigation = (action, expires)
    }

    public mutating func dropExpiredNavigation(now: ContinuousClock.Instant) {
        guard let held = navigation else { return }
        navigation = held.expires.map { now < $0 } ?? true ? (held.action, nil) : nil
    }

    public mutating func next() -> Action? {
        guard listActions.isEmpty else { return listActions.removeFirst() }
        defer { navigation = nil }
        return navigation?.action
    }

    public mutating func removeAll() {
        listActions = []
        navigation = nil
    }
}
