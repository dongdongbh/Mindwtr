import XCTest
@testable import MindwtrNativeCore

final class NativeReadLaneTests: XCTestCase {
    private final class Box: @unchecked Sendable {
        private let lock = NSLock()
        private var stored: NativeReadLane.Request?
        var request: NativeReadLane.Request? {
            get { lock.withLock { stored } }
            set { lock.withLock { stored = newValue } }
        }
    }

    private func request(_ lane: NativeReadLane, holdsOrder: Bool = false) async -> (NativeReadLane.Request, Task<String, Error>) {
        let box = Box(), sequence = lane.sequence(holdsOrder: holdsOrder)
        let reply = Task {
            try await withCheckedThrowingContinuation { continuation in
                box.request = NativeReadLane.Request(method: "menuRead", argumentsJSON: "[]", sequence: sequence, continuation: continuation)
            }
        }
        while box.request == nil { await Task.yield() }
        return (box.request!, reply)
    }

    func testAReadWaitsBehindAnEarlierWriteUntilTheWriteStarts() async throws {
        let lane = NativeReadLane()
        lane.begin()
        let write = lane.sequence(holdsOrder: true)
        let (read, reply) = await request(lane)
        lane.offer(read)
        XCTAssertNil(lane.next())
        lane.started(write)
        XCTAssertTrue(lane.next() === read)
        read.finish(.success("lane"), as: .lane)
        let value = try await reply.value
        XCTAssertEqual(value, "lane")
        XCTAssertEqual(lane.end().reason, "order")
    }

    func testOnlyWritesHoldReadOrder() async throws {
        let lane = NativeReadLane()
        lane.begin()
        _ = lane.sequence(holdsOrder: false)
        let (read, _) = await request(lane)
        lane.offer(read)
        XCTAssertTrue(lane.next() === read)
        read.finish(.success("lane"), as: .lane)
    }

    func testAReadIssuedBeforeAWriteIsServedFirst() async throws {
        let lane = NativeReadLane()
        lane.begin()
        let (read, reply) = await request(lane)
        _ = lane.sequence(holdsOrder: true)
        lane.offer(read)
        XCTAssertTrue(lane.next() === read)
        read.finish(.success("lane"), as: .lane)
        let value = try await reply.value
        XCTAssertEqual(value, "lane")
    }

    func testAHandedBackReadIsServedByTheQueueExactlyOnce() async throws {
        let lane = NativeReadLane()
        lane.begin()
        let (read, reply) = await request(lane)
        lane.offer(read)
        XCTAssertTrue(lane.next() === read)
        lane.handBack(read, reason: "refused")
        XCTAssertTrue(read.claim(.queue))
        read.finish(.success("queue"), as: .queue)
        read.finish(.success("lane"), as: .lane)
        let value = try await reply.value
        XCTAssertEqual(value, "queue")
        let counts = lane.end()
        XCTAssertEqual(counts.fallback, 1)
        XCTAssertEqual(counts.reason, "refused")
    }

    func testTheQueueSkipsAReadTheLaneServed() async throws {
        let lane = NativeReadLane()
        lane.begin()
        let (read, reply) = await request(lane)
        lane.offer(read)
        XCTAssertTrue(lane.next() === read)
        XCTAssertFalse(read.claim(.queue))
        read.finish(.failure(CancellationError()), as: .queue)
        read.finish(.success("lane"), as: .lane)
        lane.noteServed()
        let value = try await reply.value
        XCTAssertEqual(value, "lane")
        let counts = lane.end()
        XCTAssertEqual(counts.served, 1)
        XCTAssertEqual(counts.reason, "none")
    }

    func testAQueueFailureBeforeTheLaneClaimsEndsTheReadAndTheLaneSkipsIt() async {
        let lane = NativeReadLane()
        lane.begin()
        let (read, reply) = await request(lane)
        lane.offer(read)
        read.finish(.failure(CancellationError()), as: .queue)
        XCTAssertNil(lane.next())
        do { _ = try await reply.value; XCTFail("The read must fail") } catch { XCTAssertTrue(error is CancellationError) }
    }

    func testAReadOfferedBeforeTheSyncStartsIsServedOnceTheLaneOpens() async throws {
        let lane = NativeReadLane()
        let (early, reply) = await request(lane)
        lane.offer(early)
        XCTAssertNil(lane.next())
        lane.begin()
        XCTAssertTrue(lane.next() === early)
        early.finish(.success("lane"), as: .lane)
        let value = try await reply.value
        XCTAssertEqual(value, "lane")
    }

    func testAReadLeftWaitingWhenASyncEndsCountsAsFallbackAndTheNextSyncCanServeIt() async throws {
        let lane = NativeReadLane()
        lane.begin()
        let (read, reply) = await request(lane)
        lane.offer(read)
        let counts = lane.end()
        XCTAssertEqual(counts.fallback, 1)
        XCTAssertEqual(counts.reason, "unserved")
        XCTAssertNil(lane.next())
        lane.begin()
        XCTAssertTrue(lane.next() === read)
        read.finish(.success("lane"), as: .lane)
        let value = try await reply.value
        XCTAssertEqual(value, "lane")
    }

    func testAReadTheQueueAlreadyClaimedIsNotServedByALaterSync() async throws {
        let lane = NativeReadLane()
        let (read, reply) = await request(lane)
        lane.offer(read)
        XCTAssertTrue(read.claim(.queue))
        read.finish(.success("queue"), as: .queue)
        lane.begin()
        XCTAssertNil(lane.next())
        let counts = lane.end()
        XCTAssertEqual(counts.fallback, 0)
        let value = try await reply.value
        XCTAssertEqual(value, "queue")
    }

    func testAWriteStopsOnlyTheSyncThatIsServingReads() {
        let lane = NativeReadLane()
        lane.requestStop()
        lane.begin()
        XCTAssertFalse(lane.takeStop())
        lane.requestStop()
        XCTAssertTrue(lane.takeStop())
        XCTAssertFalse(lane.takeStop())
        lane.requestStop()
        _ = lane.end()
        lane.begin()
        XCTAssertFalse(lane.takeStop())
    }
}
