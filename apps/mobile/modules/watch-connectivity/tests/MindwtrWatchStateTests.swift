#if os(iOS)
import WatchConnectivity
import XCTest
@testable import MindwtrWatchPayloadValidation

final class MindwtrWatchStateTests: XCTestCase {
    func testWatchStateChangeAsksTheAppToCheckTheWatchAgain() {
        let posted = expectation(forNotification: MindwtrWatchConnectivityReceiver.watchStateNotification, object: nil)
        let delegate: WCSessionDelegate = MindwtrWatchConnectivityReceiver.shared
        delegate.sessionWatchStateDidChange?(WCSession.default)
        wait(for: [posted], timeout: 2)
    }
}
#endif
