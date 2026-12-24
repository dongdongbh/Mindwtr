import XCTest
@testable import MindwtrNativeCore

private final class FakeBackgroundScheduler: NativeBackgroundSyncScheduling {
    var submitted: [(String, Date, Bool)] = []
    var cancelled: [String] = []
    func submit(identifier: String, earliestBeginDate: Date, requiresNetworkConnectivity: Bool) throws {
        submitted.append((identifier, earliestBeginDate, requiresNetworkConnectivity))
    }
    func cancel(identifier: String) { cancelled.append(identifier) }
}

final class NativeBackgroundSyncTests: XCTestCase {
    private var defaults: UserDefaults!
    private var scheduler: FakeBackgroundScheduler!
    private var clock = Date(timeIntervalSince1970: 1_000_000)

    override func setUp() {
        super.setUp()
        defaults = UserDefaults(suiteName: "NativeBackgroundSyncTests-\(UUID().uuidString)")
        scheduler = FakeBackgroundScheduler()
    }

    private func makeSync(calendar: Calendar = .autoupdatingCurrent) -> NativeBackgroundSync {
        NativeBackgroundSync(scheduler: scheduler, defaults: defaults, calendar: calendar, now: { [unowned self] in self.clock })
    }

    func testScheduleUsesRNIdentifierAndFifteenMinuteIntervalAndCancelsWhenUnwanted() {
        let sync = makeSync()
        sync.schedule(true)
        XCTAssertEqual(scheduler.submitted.map { $0.0 }, ["com.expo.modules.backgroundtask.processing"])
        XCTAssertEqual(scheduler.submitted.first?.1, clock.addingTimeInterval(15 * 60))
        XCTAssertEqual(scheduler.submitted.first?.2, true)
        sync.schedule(false)
        XCTAssertEqual(scheduler.cancelled, ["com.expo.modules.backgroundtask.processing"])
    }

    func testBackendMatchesNativeAutomaticSyncBackends() {
        XCTAssertEqual(NativeBackgroundSync.backend(stored: " webdav ", cloudProvider: nil, cloudKitAvailable: false, dropboxAvailable: true), "webdav")
        XCTAssertEqual(NativeBackgroundSync.backend(stored: "cloud", cloudProvider: nil, cloudKitAvailable: false, dropboxAvailable: true), "selfhosted")
        XCTAssertEqual(NativeBackgroundSync.backend(stored: "cloud", cloudProvider: " selfhosted ", cloudKitAvailable: false, dropboxAvailable: true), "selfhosted")
        XCTAssertEqual(NativeBackgroundSync.backend(stored: "cloud", cloudProvider: " dropbox ", cloudKitAvailable: false, dropboxAvailable: true), "dropbox")
        XCTAssertNil(NativeBackgroundSync.backend(stored: "cloud", cloudProvider: "dropbox", cloudKitAvailable: true, dropboxAvailable: false))
        XCTAssertEqual(NativeBackgroundSync.backend(stored: " cloudkit ", cloudProvider: nil, cloudKitAvailable: true, dropboxAvailable: true), "cloudkit")
        XCTAssertNil(NativeBackgroundSync.backend(stored: "cloudkit", cloudProvider: nil, cloudKitAvailable: false, dropboxAvailable: true))
        for stored in [nil, "off", "file", "dropbox"] {
            XCTAssertNil(NativeBackgroundSync.backend(stored: stored, cloudProvider: nil, cloudKitAvailable: true, dropboxAvailable: true))
        }
    }

    func testRunBackendIsUnknownUntilTheRunReadsIt() {
        let run = makeSync().begin { _ in }
        XCTAssertEqual(run.backend, "unknown")
        run.backend = "cloudkit"
        run.end(.skipped)
        XCTAssertEqual(run.backend, "cloudkit")
    }

    func testRunCompletesExactlyOnceAndReschedules() {
        let sync = makeSync()
        var completions: [Bool] = []
        let run = sync.begin { completions.append($0) }
        XCTAssertTrue(run.end(.finished))
        XCTAssertFalse(run.end(.expired))
        XCTAssertFalse(run.end(.failed))
        XCTAssertEqual(completions, [true])
        XCTAssertEqual(run.outcome, .finished)
        XCTAssertEqual(scheduler.submitted.count, 1)
    }

    func testExpiryCancelsWorkCompletesUnsuccessfullyAndIgnoresLateFinish() {
        let sync = makeSync()
        var completions: [Bool] = []
        var cancels = 0
        let run = sync.begin { completions.append($0) }
        XCTAssertTrue(run.onCancel { cancels += 1 })
        XCTAssertTrue(run.end(.expired))
        XCTAssertFalse(run.end(.finished))
        XCTAssertEqual(completions, [false])
        XCTAssertEqual(cancels, 1)
        XCTAssertEqual(scheduler.submitted.count, 1)
    }

    func testWorkAttachedAfterExpiryIsCancelledAtOnce() {
        let run = makeSync().begin { _ in }
        run.end(.expired)
        var cancels = 0
        XCTAssertFalse(run.onCancel { cancels += 1 })
        XCTAssertEqual(cancels, 1)
    }

    func testFinishedRunDoesNotCancelWork() {
        let run = makeSync().begin { _ in }
        var cancels = 0
        run.onCancel { cancels += 1 }
        run.end(.finished)
        XCTAssertEqual(cancels, 0)
    }

    func testDeadlineExpiresRunAndCountsAsFailure() {
        let sync = makeSync()
        let completed = expectation(description: "completed")
        let reported = expectation(description: "reported")
        var cancels = 0
        let run = sync.begin { success in XCTAssertFalse(success); completed.fulfill() }
        run.onCancel { cancels += 1 }
        run.armDeadline(after: 0.01) { reported.fulfill() }
        wait(for: [completed, reported], timeout: 2)
        XCTAssertEqual(run.outcome, .expired)
        XCTAssertEqual(cancels, 1)
        XCTAssertTrue(sync.coolingDown)
    }

    func testDeadlineAfterFinishDoesNothing() {
        let sync = makeSync()
        let run = sync.begin { _ in }
        run.end(.finished)
        let reported = expectation(description: "not reported")
        reported.isInverted = true
        run.armDeadline(after: 0.01) { reported.fulfill() }
        wait(for: [reported], timeout: 0.2)
        XCTAssertEqual(run.outcome, .finished)
    }

    func testFailureCooldownDoublesUpToTwoHoursAndSuccessClearsIt() {
        let sync = makeSync()
        XCTAssertFalse(sync.coolingDown)
        for (failures, minutes) in [(1, 15.0), (2, 30.0), (3, 60.0), (4, 120.0), (5, 120.0)] {
            sync.begin { _ in }.end(.failed)
            clock = clock.addingTimeInterval(minutes * 60 - 1)
            XCTAssertTrue(sync.coolingDown, "failures=\(failures)")
            clock = clock.addingTimeInterval(1)
            XCTAssertFalse(sync.coolingDown, "failures=\(failures)")
        }
        sync.begin { _ in }.end(.finished)
        sync.begin { _ in }.end(.failed)
        clock = clock.addingTimeInterval(15 * 60)
        XCTAssertFalse(sync.coolingDown)
    }

    func testSkippedRunKeepsFailureRecord() {
        let sync = makeSync()
        sync.begin { _ in }.end(.failed)
        sync.begin { _ in }.end(.skipped)
        XCTAssertTrue(sync.coolingDown)
    }

    func testUnwantedRunCancelsScheduleWhenItEnds() {
        let sync = makeSync()
        let run = sync.begin { _ in }
        run.unwanted()
        run.end(.skipped)
        XCTAssertTrue(scheduler.submitted.isEmpty)
        XCTAssertEqual(scheduler.cancelled, [NativeBackgroundSync.identifier])
    }

    func testDueBadgeOnlyModeSchedulesNextLocalMidnightWithoutNetworkAcrossDSTAndReschedulesOnRunEnd() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        clock = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 8, hour: 10, minute: 30)))
        let expectedRollover = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 9, hour: 0, minute: 0, second: 1)))
        let sync = makeSync(calendar: calendar)
        sync.schedule(.dueBadge)
        XCTAssertEqual(scheduler.submitted.count, 1)
        XCTAssertEqual(scheduler.submitted.first?.0, NativeBackgroundSync.identifier)
        XCTAssertEqual(scheduler.submitted.first?.1, expectedRollover)
        XCTAssertEqual(scheduler.submitted.first?.2, false)
        let run = sync.begin { _ in }
        run.setScheduleMode(.dueBadge)
        clock = expectedRollover
        run.end(.finished)
        let nextRollover = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 10, hour: 0, minute: 0, second: 1)))
        XCTAssertEqual(scheduler.submitted.count, 2)
        XCTAssertEqual(scheduler.submitted.last?.1, nextRollover)
        XCTAssertEqual(scheduler.submitted.last?.2, false)
    }

    func testSyncAndDueBadgeModeUsesFifteenMinutesByDayAndCapsToMidnightNearRollover() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        let sync = makeSync(calendar: calendar)
        clock = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 15, hour: 14, minute: 0)))
        sync.schedule(.syncAndDueBadge)
        XCTAssertEqual(scheduler.submitted.last?.1, clock.addingTimeInterval(15 * 60))
        XCTAssertEqual(scheduler.submitted.last?.2, true)
        clock = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 15, hour: 23, minute: 55)))
        let midnight = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 16, hour: 0, minute: 0, second: 1)))
        sync.schedule(.syncAndDueBadge)
        XCTAssertEqual(scheduler.submitted.last?.1, midnight)
        XCTAssertEqual(scheduler.submitted.last?.2, true)
    }
}
