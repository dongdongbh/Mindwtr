import Foundation

public enum NativeWatchSelection {
    private static let devNamespace = "tech.dongdongbh.mindwtr.native.dev"

    public static func admits(_ selection: NativeLaunchSelection?, bundleIdentifier: String?) -> Bool {
        switch selection {
        case .production?:
            return bundleIdentifier == NativeLaunchSelection.productionNamespace
        case let .standard(_, _, namespace)?:
            return bundleIdentifier == devNamespace && namespace == devNamespace
        case .isolated?, .rehearsal?, nil:
            return false
        }
    }

    public static func minuteRefresh(watchAppAbsent: Bool, intakeOwed: Bool) -> Bool {
        !watchAppAbsent || intakeOwed
    }
}

public enum NativeWatchAppLock {
    public static func admitsIntake(concealed: Bool, active: Bool, recoveryPending: Bool) -> Bool {
        !concealed && !active && !recoveryPending
    }

    public static func admitsPublication(enabled: Bool?, concealed: Bool, active: Bool, recoveryPending: Bool) -> Bool {
        enabled == false && admitsIntake(concealed: concealed, active: active, recoveryPending: recoveryPending)
    }
}
