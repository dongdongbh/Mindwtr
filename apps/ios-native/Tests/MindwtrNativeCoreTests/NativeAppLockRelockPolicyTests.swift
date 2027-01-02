import XCTest
@testable import MindwtrNativeCore

final class NativeAppLockRelockPolicyTests: XCTestCase {
    private let start = ContinuousClock.now

    private func at(_ seconds: Double) -> ContinuousClock.Instant { start.advanced(by: .seconds(seconds)) }

    func testOnlyWarmUnlockedDepartureMayResumeWithinDelay() {
        var policy = NativeAppLockRelockPolicy()
        XCTAssertFalse(policy.resume(delayMinutes: 5, now: at(100)))
        policy.leave(unlocked: false, now: at(100))
        XCTAssertFalse(policy.resume(delayMinutes: 5, now: at(101)))
        policy.leave(unlocked: true, now: at(100))
        policy.leave(unlocked: false, now: at(150))
        XCTAssertTrue(policy.resume(delayMinutes: 1, now: at(159.99)))
        XCTAssertFalse(policy.resume(delayMinutes: 1, now: at(160)))
    }
    func testExpirationImmediateInvalidAndBackwardClockRequireAuthentication() {
        for (delay, now) in [(0, 101.0), (1, 160.0), (5, 400.0), (15, 1000.0), (2, 101.0), (5, 99.0)] {
            var policy = NativeAppLockRelockPolicy()
            policy.leave(unlocked: true, now: at(100))
            XCTAssertFalse(policy.resume(delayMinutes: delay, now: at(now)))
        }
    }
    func testDefaultClockMeasuresTheTimeAway() {
        var policy = NativeAppLockRelockPolicy()
        policy.leave(unlocked: true)
        XCTAssertTrue(policy.resume(delayMinutes: 1))
        policy.leave(unlocked: true, now: ContinuousClock.now.advanced(by: .seconds(-61)))
        XCTAssertFalse(policy.resume(delayMinutes: 1))
    }
    func testReadFailureOrLockSettingChangeClearsWarmSession() {
        var policy = NativeAppLockRelockPolicy()
        policy.leave(unlocked: true, now: at(100))
        policy.reset()
        XCTAssertFalse(policy.resume(delayMinutes: 15, now: at(101)))
    }

    func testAStartShowsTheLockScreenOnlyWhenAppLockIsOnOrTheStartStopped() {
        for (lockEnabled, busy, shown) in [
            (nil, true, false), (false, true, false), (true, true, true),
            (nil, false, true), (false, false, true), (true, false, true),
        ] as [(Bool?, Bool, Bool)] {
            XCTAssertEqual(NativeAppLockRelockPolicy.showsLockScreen(lockEnabled: lockEnabled, busy: busy), shown,
                           "lock \(String(describing: lockEnabled)), busy \(busy)")
        }
    }
}
