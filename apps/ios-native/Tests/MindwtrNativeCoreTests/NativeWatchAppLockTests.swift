import Foundation
import XCTest
@testable import MindwtrNativeCore

final class NativeWatchAppLockTests: XCTestCase {
    func testUnlockedAppWithAppLockOnSavesWatchCapturesButPublishesNoTasks() {
        XCTAssertTrue(NativeWatchAppLock.admitsIntake(concealed: false, active: false, recoveryPending: false))
        XCTAssertFalse(NativeWatchAppLock.admitsPublication(enabled: true, concealed: false, active: false, recoveryPending: false))
    }

    func testAppLockOffSavesAndPublishes() {
        XCTAssertTrue(NativeWatchAppLock.admitsIntake(concealed: false, active: false, recoveryPending: false))
        XCTAssertTrue(NativeWatchAppLock.admitsPublication(enabled: false, concealed: false, active: false, recoveryPending: false))
    }

    func testLockedConcealedUnlockingOrRecoveringAppRefusesBoth() {
        for enabled in [true, false, nil] as [Bool?] {
            for (concealed, active, recovery) in [(true, false, false), (false, true, false), (false, false, true)] {
                XCTAssertFalse(NativeWatchAppLock.admitsIntake(concealed: concealed, active: active, recoveryPending: recovery))
                XCTAssertFalse(NativeWatchAppLock.admitsPublication(enabled: enabled, concealed: concealed, active: active, recoveryPending: recovery))
            }
        }
    }

    func testConcealedContextPassesTheWatchValidatorAndCarriesNoTasks() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let context = try NativeWatchSnapshot.concealed(now: now).applicationContext()
        XCTAssertEqual(Set(context.keys), Set(["protocolVersion", "generatedAt", "focus", "pomodoro"]))
        XCTAssertEqual((context["focus"] as? [Any])?.count, 0)
        let pomodoro = try XCTUnwrap(context["pomodoro"] as? [String: Any])
        XCTAssertNil(pomodoro["taskId"]); XCTAssertNil(pomodoro["taskTitle"])
        XCTAssertEqual(pomodoro["isRunning"] as? Bool, false)
        XCTAssertEqual(context["generatedAt"] as? String, "2027-01-15T08:00:00.000Z")
    }
}
