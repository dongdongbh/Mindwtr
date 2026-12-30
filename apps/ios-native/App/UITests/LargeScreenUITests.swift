import XCTest

extension FoundationUITests {
    private var largeSeed: String {
        seedDocument(tasks: (1...14).map { seedTask("large-\($0)", "Large task \($0)") }
            + [seedTask("large-next", "Large next", status: "next", ["projectId": "large-project", "isFocusedToday": true]),
               seedTask("large-waiting", "Large waiting", status: "waiting"), seedTask("large-someday", "Large someday", status: "someday"),
               seedTask("large-reference", "Large reference", status: "reference")],
            projects: [seedProject("large-project", "Large project")])
    }

    private func largeWait(_ element: XCUIElement, _ timeout: TimeInterval = 20, _ line: UInt = #line) {
        guard !element.waitForExistence(timeout: timeout) else { return }
        largeShot("missing")
        XCTFail("Missing \(element)", line: line)
    }

    private func largeShot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name; shot.lifetime = .keepAlways; add(shot)
    }

    private func largePose(_ app: XCUIApplication, _ angle: Double, _ orientation: UIDeviceOrientation) {
        XCUIDevice.shared.orientation = orientation
        XCUIDevice.shared.hinge?.angle = angle
        Thread.sleep(forTimeInterval: 2.5)
    }

    private func largeKey(_ usage: UInt32) {
        typealias Make = @convention(c) (AnyClass, Selector, UInt32, UInt32, Double) -> AnyObject
        typealias Send = @convention(c) (AnyObject, Selector, AnyObject, UnsafeMutableRawPointer?) -> Bool
        let make = NSSelectorFromString("deviceEventWithPage:usage:duration:"), send = NSSelectorFromString("performDeviceEvent:error:")
        guard let type = NSClassFromString("XCDeviceEvent"), let maker = class_getClassMethod(type, make),
              let sender = class_getInstanceMethod(XCUIDevice.self, send) else { return XCTFail("No hardware key support") }
        let event = unsafeBitCast(method_getImplementation(maker), to: Make.self)(type, make, 0x07, usage, 0.05)
        XCTAssertTrue(unsafeBitCast(method_getImplementation(sender), to: Send.self)(XCUIDevice.shared, send, event, nil))
    }

    private var largeTwoPanes: (Double, UIDeviceOrientation) {
        XCUIDevice.shared.hinge == nil ? (0, .landscapeLeft) : (.pi, .portrait)
    }

    private func largeApp(_ seed: String, fail: Int = 0, extra: [String] = []) throws -> XCUIApplication {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .phone && XCUIDevice.shared.hinge == nil, "Needs an iPad or a folding phone")
        continueAfterFailure = false
        let (app, _) = seededApp(seed, arguments: extra + ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"])
        if fail > 0 { failCommit(app, "draftCommit", count: fail) }
        XCUIDevice.shared.orientation = largeTwoPanes.1
        XCUIDevice.shared.hinge?.angle = largeTwoPanes.0
        app.launch()
        largeWait(app.buttons["tab-focus"], 60)
        largeWait(app.buttons["task-title-large-1"], 30)
        return app
    }

    private func largeType(_ app: XCUIApplication, _ text: String) {
        let title = app.textFields["task-editor-title"]
        largeWait(title)
        title.tap()
        title.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        title.typeText(text)
    }

    private func largeSettled(_ title: XCUIElement, _ value: String, _ line: UInt = #line) {
        expectation(for: NSPredicate(format: "value == %@", value), evaluatedWith: title)
        waitForExpectations(timeout: 20)
    }

    private func largeColor(_ element: XCUIElement, x: CGFloat = 0.5, y: CGFloat = 0.5) throws -> [Int] {
        let image = element.screenshot().image
        let spot = UIGraphicsImageRenderer(size: CGSize(width: 1, height: 1)).image { _ in
            image.draw(at: CGPoint(x: -image.size.width * x, y: -image.size.height * y))
        }
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = try XCTUnwrap(CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(try XCTUnwrap(spot.cgImage), in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return pixel.prefix(3).map(Int.init)
    }

    func testLargeOpenRowKeepsTheColorOfItsStar() throws {
        let app = try largeApp(largeSeed)
        app.buttons["tab-focus"].tap()
        let star = app.buttons["task-focus-large-next"]
        largeWait(star)
        let before = try largeColor(star)
        app.buttons["task-title-large-next"].tap()
        largeWait(app.textFields["task-editor-title"])
        XCTAssertTrue(app.buttons["task-title-large-next"].isSelected)
        Thread.sleep(forTimeInterval: 1)
        largeShot("open-row-star")
        let after = try largeColor(star)
        for (left, right) in zip(before, after) { XCTAssertEqual(left, right, accuracy: 4, "\(before) became \(after)") }
    }

    func testLargeListAndTaskShareTheWindowAndARowTapSavesTheDraft() throws {
        let app = try largeApp(largeSeed)
        largeWait(app.descendants(matching: .any)["task-pane-placeholder"].firstMatch)
        largeShot("two-panes-placeholder")
        app.buttons["task-title-large-1"].tap()
        let title = app.textFields["task-editor-title"]
        largeSettled(title, "Large task 1")
        let row = app.buttons["task-title-large-1"], other = app.buttons["task-title-large-2"]
        XCTAssertTrue(row.isHittable && other.isHittable)
        XCTAssertTrue(row.isSelected)
        XCTAssertFalse(other.isSelected)
        largeType(app, " edited")
        largeSettled(title, "Large task 1 edited")
        largeShot("two-panes-draft")
        other.tap()
        largeSettled(title, "Large task 2")
        expectation(for: NSPredicate(format: "label == %@", "Large task 1 edited"), evaluatedWith: row)
        waitForExpectations(timeout: 20)
        XCTAssertTrue(other.isSelected)
        XCTAssertFalse(row.isSelected)
        largeShot("two-panes-second-task")
        let last = app.buttons["task-title-large-14"]
        for _ in 0..<5 where !(last.exists && last.isHittable) {
            let rows = (1...14).map { app.buttons["task-title-large-\($0)"] }.filter { $0.exists && $0.isHittable }
            let middle = CGVector(dx: 0.5, dy: 0.5)
            rows[rows.count - 2].coordinate(withNormalizedOffset: middle).press(forDuration: 0.05,
                thenDragTo: rows[1].coordinate(withNormalizedOffset: middle))
            Thread.sleep(forTimeInterval: 1)
        }
        let place = last.frame.minY
        last.tap()
        largeSettled(title, "Large task 14")
        XCTAssertEqual(last.frame.minY, place, accuracy: 1)
        largeShot("two-panes-scrolled")
        app.buttons["task-view-close"].tap()
        largeWait(app.descendants(matching: .any)["task-pane-placeholder"].firstMatch)
        app.terminate()
    }

    func testLargeRefusedSaveKeepsTheFirstTaskOpen() throws {
        let app = try largeApp(largeSeed, fail: 3)
        app.buttons["task-title-large-1"].tap()
        let title = app.textFields["task-editor-title"]
        largeSettled(title, "Large task 1")
        largeType(app, " kept")
        app.buttons["task-title-large-2"].tap()
        largeWait(app.staticTexts["task-view-error"], 30)
        XCTAssertEqual(title.value as? String, "Large task 1 kept")
        largeShot("refused-save")
        app.buttons["tab-focus"].tap()
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(title.value as? String, "Large task 1 kept")
        XCTAssertTrue(app.staticTexts["task-view-error"].exists)
        app.terminate()
    }

    func testLargeListActionSavesTheDraftAndKeepsTheTaskOpen() throws {
        let app = try largeApp(largeSeed)
        app.buttons["task-title-large-1"].tap()
        let title = app.textFields["task-editor-title"]
        largeSettled(title, "Large task 1")
        largeType(app, " starred")
        app.buttons["tab-focus"].tap()
        largeWait(app.descendants(matching: .any)["task-pane-placeholder"].firstMatch)
        app.buttons["tab-inbox"].tap()
        largeWait(app.buttons["task-title-large-1"])
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 starred")
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1 starred")
        largeType(app, " again")
        app.buttons["task-status-large-2"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        largeWait(app.buttons["task-status-next"].firstMatch)
        largeShot("row-status-menu")
        app.buttons["task-status-next"].firstMatch.tap()
        XCTAssertTrue(app.buttons["task-title-large-2"].waitForNonExistence(timeout: 20))
        largeSettled(title, "Large task 1 starred again")
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 starred again")
        largeShot("list-action-keeps-task")
        app.terminate()
    }

    func testLargeKeyboardMovesOpensAndCloses() throws {
        try XCTSkipIf(XCUIDevice.shared.hinge != nil, "The iPhone Duo simulator drops hardware key events")
        let app = try largeApp(largeSeed)
        largeKey(0x51)
        largeKey(0x51)
        largeShot("keyboard-cursor")
        largeKey(0x28)
        let title = app.textFields["task-editor-title"]
        largeSettled(title, "Large task 2")
        largeKey(0x29)
        largeWait(app.descendants(matching: .any)["task-pane-placeholder"].firstMatch)
        for _ in 0..<14 { largeKey(0x51) }
        largeKey(0x28)
        largeSettled(title, "Large task 14")
        largeShot("keyboard-last-row")
        largeType(app, " typed")
        largeSettled(title, "Large task 14 typed")
        largeKey(0x29)
        largeWait(app.buttons["task-editor-discard"].firstMatch)
        largeShot("keyboard-escape-draft")
        app.buttons["task-editor-keep-editing"].firstMatch.tap()
        XCTAssertEqual(title.value as? String, "Large task 14 typed")
        app.terminate()
    }

    func testLargeEveryPoseShowsEveryDestination() throws {
        let app = try largeApp(largeSeed)
        let folds = XCUIDevice.shared.hinge != nil
        let poses: [(String, Double, UIDeviceOrientation)] = folds
            ? [("open", .pi, .portrait), ("open-tall", .pi, .landscapeLeft), ("closed", 0, .portrait), ("closed-wide", 0, .landscapeLeft)]
            : [("portrait", 0, .portrait), ("landscape", 0, .landscapeLeft)]
        for (name, angle, orientation) in poses {
            largePose(app, angle, orientation)
            app.buttons["tab-focus"].tap()
            largeWait(app.buttons["task-title-large-next"])
            largeShot(name + "-focus")
            let menu = app.buttons["tab-menu"], sidebar = app.scrollViews["window-sidebar"].exists
            for id in ["tab-inbox", "capture-open"] { XCTAssertTrue(app.buttons[id].isHittable, name + " " + id) }
            for (id, marker) in [("projects", "project-row-large-project"), ("waiting", "task-title-large-waiting"), ("someday", "task-title-large-someday"),
                                 ("reference", "task-title-large-reference"), ("contexts", ""), ("calendar", ""), ("board", ""),
                                 ("history", ""), ("trash", ""), ("settings", "")] {
                if !sidebar { menu.tap() }
                let entry = app.buttons["menu-" + id]
                largeWait(entry)
                if id == "projects", !sidebar { largeShot(name + "-menu") }
                entry.tap()
                Thread.sleep(forTimeInterval: 1.5)
                if marker.hasPrefix("task-title") { largeWait(app.buttons[marker]) }
                largeShot(name + "-" + id)
            }
            app.buttons["tab-inbox"].tap()
            largeWait(app.buttons["task-title-large-1"])
            app.buttons["task-title-large-1"].tap()
            largeWait(app.textFields["task-editor-title"])
            largeShot(name + "-task")
            app.buttons["task-view-close"].tap()
            app.buttons["capture-open"].tap()
            Thread.sleep(forTimeInterval: 1.5)
            largeShot(name + "-capture")
            app.buttons["capture-close"].firstMatch.tap()
        }
        XCUIDevice.shared.orientation = .portrait
        app.terminate()
    }

    func testLargeFoldAndTurnKeepTheTextFocusAndOpenTask() throws {
        let app = try largeApp(largeSeed)
        let folds = XCUIDevice.shared.hinge != nil
        app.buttons["task-title-large-3"].tap()
        let title = app.textFields["task-editor-title"]
        largeSettled(title, "Large task 3")
        largeType(app, " typed")
        let poses: [(String, Double, UIDeviceOrientation)] = folds
            ? [("closed", 0, .portrait), ("open", .pi, .portrait), ("open-tall", .pi, .landscapeLeft), ("bent-tall", .pi * 0.6, .landscapeLeft),
               ("bent", .pi * 0.6, .portrait), ("closed-wide", 0, .landscapeLeft), ("open-again", .pi, .portrait)]
            : [("portrait", 0, .portrait), ("landscape", 0, .landscapeLeft), ("portrait-again", 0, .portrait)]
        for (index, pose) in poses.enumerated() {
            largePose(app, pose.1, pose.2)
            largeShot("fold-" + pose.0)
            let focused = title.value(forKey: "hasKeyboardFocus") as? Bool ?? false
            XCTAssertTrue(focused, pose.0)
            title.typeText("\(index)")
            XCTAssertEqual(title.value as? String, "Large task 3 typed" + (0...index).map(String.init).joined(), pose.0)
        }
        XCUIDevice.shared.orientation = .portrait
        app.terminate()
    }

    func testLargeFoldAndTurnKeepThePlaceInTheList() throws {
        let app = try largeApp(seedDocument(tasks: (1...60).map { seedTask("large-\($0)", "Large task \($0)") }))
        let folds = XCUIDevice.shared.hinge != nil, row = app.buttons["task-title-large-40"]
        for _ in 0..<30 where !row.isHittable {
            let visible = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'task-title-large-'")).allElementsBoundByIndex.filter(\.isHittable)
            guard visible.count > 4 else { return XCTFail("The list shows \(visible.count) rows") }
            visible[visible.count - 3].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
                .press(forDuration: 0.05, thenDragTo: visible[1].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)), withVelocity: .default, thenHoldForDuration: 0.2)
        }
        row.tap()
        largeSettled(app.textFields["task-editor-title"], "Large task 40")
        largeShot("place-before")
        let away: [(Double, UIDeviceOrientation)] = folds ? [(0, .portrait), (.pi * 0.6, .portrait), (0, .landscapeLeft)] : [(0, .portrait)]
        for (index, pose) in away.enumerated() {
            largePose(app, pose.0, pose.1)
            largePose(app, .pi, folds ? .portrait : .landscapeLeft)
            largeShot("place-after-\(index)")
            XCTAssertTrue(row.isHittable, "\(index)")
        }
        XCUIDevice.shared.orientation = .portrait
        app.terminate()
    }

    func testLargeBentFoldKeepsControlsOffTheFold() throws {
        try XCTSkipIf(XCUIDevice.shared.hinge == nil, "Needs a folding phone")
        let app = try largeApp(largeSeed)
        app.buttons["task-title-large-1"].tap()
        largeWait(app.textFields["task-editor-title"])
        for (name, orientation, fold) in [("bent", UIDeviceOrientation.portrait, CGRect(x: 456, y: 0, width: 39, height: 669)),
                                          ("bent-tall", .landscapeLeft, CGRect(x: 0, y: 456, width: 669, height: 39))] {
            largePose(app, .pi * 0.6, orientation)
            func check(_ stage: String) {
                largeShot(name + "-" + stage)
                let crossing = app.buttons.allElementsBoundByIndex.filter { $0.exists && $0.isHittable && $0.frame.intersects(fold) }
                XCTAssertTrue(crossing.isEmpty, "\(name) \(stage) \(crossing.map { "\($0.identifier) \($0.frame)" })")
            }
            check("task")
            app.buttons["capture-open"].tap()
            Thread.sleep(forTimeInterval: 1.5)
            check("capture")
            app.buttons["capture-close"].firstMatch.tap()
            app.buttons["tab-menu"].tap()
            Thread.sleep(forTimeInterval: 1.5)
            check("menu")
            app.buttons["menu-dismiss"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.04)).tap()
            XCTAssertTrue(app.buttons["menu-dismiss"].waitForNonExistence(timeout: 10), name)
            if name == "bent" {
                app.buttons["task-status-large-2"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                largeWait(app.buttons["task-complete"].firstMatch)
                app.buttons["task-complete"].firstMatch.tap()
                let undo = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'task-' AND identifier ENDSWITH '-undo'")).firstMatch
                largeWait(undo)
                let message = undo.frame
                largeShot("bent-message")
                XCTAssertFalse(message.isEmpty || message.intersects(fold), "\(message)")
            }
        }
        XCUIDevice.shared.orientation = .portrait
        app.terminate()
    }

    func testLargeOpenFieldCardSurvivesAFoldAndATurn() throws {
        let app = try largeApp(largeSeed)
        app.buttons["task-title-large-1"].tap()
        largeWait(app.buttons["task-editor-row-dueDate"])
        app.buttons["task-editor-row-dueDate"].tap()
        let card = app.buttons["task-editor-sheet-dismiss"]
        largeWait(card)
        largeShot("field-card")
        let folds = XCUIDevice.shared.hinge != nil
        let poses: [(Double, UIDeviceOrientation)] = folds ? [(0, .portrait), (.pi, .landscapeLeft), (.pi, .portrait)] : [(0, .portrait), (0, .landscapeLeft)]
        for (index, pose) in poses.enumerated() {
            largePose(app, pose.0, pose.1)
            XCTAssertTrue(card.exists, "\(index)")
            largeShot("field-card-\(index)")
        }
        if folds { app.navigationBars.buttons.firstMatch.tap() } else { largeKey(0x29) }
        XCTAssertTrue(card.waitForNonExistence(timeout: 10))
        XCTAssertEqual(app.textFields["task-editor-title"].value as? String, "Large task 1")
        app.terminate()
    }

    func testLargeSidebarHidesAndComesBack() throws {
        let app = try largeApp(largeSeed)
        try XCTSkipIf(app.frame.width < 1_100, "Needs a window at least 1,100 points wide")
        let sidebar = app.scrollViews["window-sidebar"]
        if !sidebar.exists { app.buttons["sidebar-toggle"].tap() }
        largeWait(sidebar)
        app.buttons["sidebar-toggle"].tap()
        XCTAssertTrue(sidebar.waitForNonExistence(timeout: 10))
        XCTAssertTrue(app.buttons["tab-menu"].isHittable)
        largeShot("sidebar-hidden")
        app.terminate()
        app.launch()
        largeWait(app.buttons["tab-menu"], 60)
        XCTAssertFalse(sidebar.exists)
        app.buttons["sidebar-toggle"].tap()
        largeWait(sidebar)
        app.terminate()
    }

    func testLargeNavigationStaysBesideAGuidedFlow() throws {
        let app = try largeApp(largeSeed)
        app.buttons["inbox-process-primary"].tap()
        largeWait(app.descendants(matching: .any)["process-inbox-progress"].firstMatch)
        largeShot("guided-process")
        XCTAssertTrue(app.buttons["tab-focus"].isHittable)
        app.buttons["tab-focus"].tap()
        largeWait(app.buttons["task-title-large-next"])
        XCTAssertFalse(app.buttons["process-inbox-close"].exists)
        app.terminate()
    }

    func testLargeTheSideBarSavesTheTypedProcessInboxTitleFirst() throws {
        let app = try largeApp(largeSeed)
        app.buttons["inbox-process-primary"].tap()
        let title = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'process-inbox-title' AND (elementType == 49 OR elementType == 52)")).firstMatch
        largeWait(title, 30)
        let opened = title.value as? String ?? ""
        title.tap(); title.typeText("typed")
        let typed = title.value as? String ?? ""
        XCTAssertNotEqual(typed, opened)
        app.buttons["tab-focus"].tap()
        XCTAssertTrue(app.buttons["process-inbox-close"].waitForNonExistence(timeout: 20))
        app.buttons["tab-inbox"].tap()
        largeWait(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'task-title-' AND label CONTAINS %@", typed)).firstMatch, 20)
        app.terminate()
    }

    func testLargeProjectAndBoardOpenTheTaskBesideThem() throws {
        let app = try largeApp(largeSeed)
        func open(_ id: String) {
            if !app.scrollViews["window-sidebar"].exists { app.buttons["tab-menu"].tap() }
            largeWait(app.buttons["menu-" + id])
            app.buttons["menu-" + id].tap()
        }
        open("projects")
        largeWait(app.staticTexts["Large project"].firstMatch)
        app.staticTexts["Large project"].firstMatch.tap()
        largeWait(app.buttons["task-title-large-next"])
        app.buttons["task-title-large-next"].tap()
        let title = app.textFields["task-editor-title"]
        largeSettled(title, "Large next")
        largeShot("project-task")
        largeType(app, " moved")
        open("board")
        let card = app.buttons["board-task-large-1"].firstMatch
        largeWait(card)
        XCTAssertFalse(title.exists)
        card.tap()
        largeSettled(title, "Large task 1")
        largeShot("board-task")
        XCTAssertEqual(card.isHittable, app.frame.width >= 1_100)
        app.terminate()
    }

    func testLargeAPersonTopicOpensBesideThePage() throws {
        let app = try largeApp(seedDocument(tasks: [seedTask("large-1", "Large task 1"),
            seedTask("large-waits", "Large waits", status: "waiting", ["assignedTo": "Ana"]),
            seedTask("large-topic", "Large topic", status: "next", ["assignedTo": "Ana"])]))
        if !app.scrollViews["window-sidebar"].exists { app.buttons["tab-menu"].tap() }
        largeWait(app.buttons["menu-waiting"]); app.buttons["menu-waiting"].tap()
        boardTap(app, "waiting-person-Ana")
        boardTap(app, "waiting-person-page")
        let topic = app.buttons["task-title-large-topic"]
        largeWait(topic); topic.tap()
        largeSettled(app.textFields["task-editor-title"], "Large topic")
        XCTAssertTrue(topic.isHittable)
        XCTAssertTrue(app.scrollViews["person-page"].exists)
        largeShot("person-topic-beside")
        boardTap(app, "person-back")
        XCTAssertTrue(app.staticTexts["waiting-title"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["waiting-person-Ana"].isSelected)
        app.terminate()
    }

    func testLargeRightToLeftKeepsTheHardwareEdge() throws {
        try XCTSkipIf(XCUIDevice.shared.hinge == nil, "Needs a folding phone")
        let (app, _) = seededApp(largeSeed, arguments: ["-AppleLanguages", "(ar)", "-AppleLocale", "ar_EG"])
        XCUIDevice.shared.orientation = .portrait
        XCUIDevice.shared.hinge?.angle = .pi
        app.launch()
        largeWait(app.buttons["task-title-large-1"], 60)
        XCTAssertGreaterThan(app.buttons["tab-focus"].frame.minX, 800)
        app.buttons["task-title-large-1"].tap()
        largeWait(app.textFields["task-editor-title"])
        largeShot("right-to-left")
        XCTAssertGreaterThan(app.buttons["task-title-large-1"].frame.minX, app.textFields["task-editor-title"].frame.maxX)
        largePose(app, .pi * 0.6, .portrait)
        largeShot("right-to-left-bent")
        XCTAssertGreaterThanOrEqual(app.buttons["task-title-large-1"].frame.minX, 495)
        XCTAssertLessThanOrEqual(app.buttons["task-view-close"].frame.maxX, 456)
        app.terminate()
    }

    func testLargeClosedPanelTakesNoMoreTaps() throws {
        let app = try largeApp(largeSeed)
        let sweep = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "inbox-mind-sweep-")).firstMatch
        for (open, close) in [(sweep, "mind-sweep-close"), (app.buttons["inbox-sort-open"], "inbox-sort-dismiss"),
                              (app.buttons["area-open"], "area-dismiss")] {
            for _ in 0..<2 {
                largeWait(open)
                open.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                let closing = app.buttons[close]
                largeWait(closing, 5)
                closing.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: close == "mind-sweep-close" ? 0.5 : 0.04)).tap()
            }
        }
        for (tab, row) in [("tab-focus", "task-title-large-next"), ("tab-inbox", "task-title-large-2")] {
            app.buttons[tab].tap()
            largeWait(app.buttons[row].firstMatch, 10)
            app.buttons[row].firstMatch.tap()
            largeWait(app.textFields["task-editor-title"], 5)
            app.buttons["task-view-close"].tap()
            app.buttons[row].firstMatch.tap()
            largeWait(app.textFields["task-editor-title"], 5)
        }
        app.terminate()
    }

    func testLargeNavigationStaysAboveTheKeyboard() throws { try largeNavigationAboveKeyboard(wordSuggestions: true) }
    func testLargeNavigationStaysAboveTheKeyboardWithoutWordSuggestions() throws { try largeNavigationAboveKeyboard(wordSuggestions: false) }

    private func largeNavigationAboveKeyboard(wordSuggestions: Bool) throws {
        let app = try largeApp(largeSeed, extra: ["-KeyboardPrediction", wordSuggestions ? "YES" : "NO"])
        let poses: [(String, Double, UIDeviceOrientation)] = XCUIDevice.shared.hinge != nil
            ? [("open", .pi, .portrait), ("closed", 0, .portrait)] : [("landscape", 0, .landscapeLeft), ("portrait", 0, .portrait)]
        for (name, angle, orientation) in poses {
            largePose(app, angle, orientation)
            let review = app.buttons["tab-review"].exists ? "tab-review" : "menu-review"
            for (tab, arrival) in [("tab-focus", "focus-title"), (review, "review-title")] where name != "closed" || tab == "tab-focus" {
                app.buttons["tab-inbox"].tap()
                largeWait(app.buttons["task-title-large-1"])
                app.buttons["task-title-large-1"].tap()
                largeWait(app.textFields["task-editor-title"])
                app.textFields["task-editor-title"].tap()
                largeWait(app.keyboards.firstMatch)
                Thread.sleep(forTimeInterval: 1)
                largeShot("keyboard-rail-" + name)
                app.buttons[tab].tap()
                largeWait(app.staticTexts[arrival])
                XCTAssertFalse(app.textFields["task-editor-title"].exists, name)
            }
        }
        XCUIDevice.shared.orientation = .portrait
        app.terminate()
    }

    func testLargeCalendarMonthSearchTakesTextSideways() throws {
        let app = try largeApp(seedDocument(tasks: [seedTask("large-1", "Large task 1")],
            settings: ["calendar": ["viewMode": "month"]]))
        defer { XCUIDevice.shared.orientation = .portrait }
        largeMenu(app, "calendar")
        largeWait(app.buttons["calendar-today"])
        app.buttons["calendar-today"].tap()
        let search = app.textFields["calendar-query"]
        largeWait(search)
        search.tap()
        largeWait(app.keyboards.firstMatch)
        search.typeText("Large")
        XCTAssertEqual(search.value as? String, "Large")
        XCTAssertTrue(search.isHittable, "The search field must stay above the keyboard")
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
            XCUIDevice.shared.orientation = orientation
            expectation(for: NSPredicate { _, _ in (app.frame.width > app.frame.height) == orientation.isLandscape }, evaluatedWith: app)
            waitForExpectations(timeout: 20)
            expectation(for: NSPredicate { _, _ in search.value(forKey: "hasKeyboardFocus") as? Bool == true }, evaluatedWith: app)
            waitForExpectations(timeout: 10)
            app.typeText("!")
        }
        XCTAssertEqual(search.value as? String, "Large!!")
        XCTAssertTrue(search.isHittable, "The search field must stay above the keyboard after a turn")
        app.terminate()
    }

    func testLargeTurnedClosedRailStaysOffTheCamera() throws {
        try XCTSkipIf(XCUIDevice.shared.hinge == nil, "Needs a folding phone")
        let app = try largeApp(largeSeed), statusArea: CGFloat = 82
        for (name, orientation, top, bottom) in [("camera-top", UIDeviceOrientation.landscapeLeft, statusArea, CGFloat(0)),
                                                 ("camera-bottom", .landscapeRight, 0, statusArea)] {
            largePose(app, 0, orientation)
            largeShot(name)
            XCTAssertGreaterThanOrEqual(app.buttons["tab-focus"].frame.minY, top, name)
            XCTAssertLessThanOrEqual(app.buttons["tab-menu"].frame.maxY, app.windows.firstMatch.frame.height - bottom, name)
        }
        XCUIDevice.shared.orientation = .portrait
        app.terminate()
    }

    private func largeMenu(_ app: XCUIApplication, _ id: String) {
        if !app.scrollViews["window-sidebar"].exists { app.buttons["tab-menu"].tap() }
        largeWait(app.buttons["menu-" + id])
        app.buttons["menu-" + id].tap()
    }

    private var largeProjectsSeed: String {
        seedDocument(tasks: [seedTask("large-1", "Large task 1"), seedTask("large-a", "Large a", status: "next", ["projectId": "large-one"]),
                             seedTask("large-b", "Large b", status: "next", ["projectId": "large-two"])],
                     projects: [seedProject("large-one", "Large one"), seedProject("large-two", "Large two")])
    }

    func testLargeBackOutOfAProjectSavesTheDraftAndClosesTheTask() throws {
        let app = try largeApp(largeProjectsSeed)
        let title = app.textFields["task-editor-title"]
        largeMenu(app, "projects")
        largeWait(app.staticTexts["Large one"].firstMatch)
        app.staticTexts["Large one"].firstMatch.tap()
        largeWait(app.buttons["task-title-large-a"])
        app.buttons["task-title-large-a"].tap()
        largeSettled(title, "Large a")
        largeType(app, " saved")
        app.buttons["project-back"].tap()
        largeWait(app.staticTexts["Large two"].firstMatch)
        XCTAssertFalse(title.exists)
        largeShot("back-out-of-project")
        app.staticTexts["Large two"].firstMatch.tap()
        largeWait(app.buttons["task-title-large-b"])
        XCTAssertFalse(title.exists)
        app.buttons["project-back"].tap()
        largeWait(app.staticTexts["Large one"].firstMatch)
        app.staticTexts["Large one"].firstMatch.tap()
        largeWait(app.buttons["task-title-large-a"])
        XCTAssertEqual(app.buttons["task-title-large-a"].label, "Large a saved")
        app.terminate()
    }

    func testLargeRefusedSaveStaysInTheProject() throws {
        let app = try largeApp(largeProjectsSeed, fail: 3)
        let title = app.textFields["task-editor-title"]
        largeMenu(app, "projects")
        largeWait(app.staticTexts["Large one"].firstMatch)
        app.staticTexts["Large one"].firstMatch.tap()
        largeWait(app.buttons["task-title-large-a"])
        app.buttons["task-title-large-a"].tap()
        largeSettled(title, "Large a")
        largeType(app, " kept")
        app.buttons["project-back"].tap()
        largeWait(app.staticTexts["task-view-error"], 30)
        XCTAssertEqual(title.value as? String, "Large a kept")
        XCTAssertTrue(app.buttons["task-title-large-a"].exists)
        XCTAssertTrue(app.buttons["project-back"].exists)
        largeShot("refused-back")
        app.terminate()
    }

    func testLargeArrivingLinkSavesTheDraftFirst() throws {
        let app = try largeApp(largeSeed)
        let title = app.textFields["task-editor-title"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " saved")
        task454OpenInRunningApp("mindwtr-native-dev://open?task=large-2")
        largeSettled(title, "Large task 2")
        largeShot("link-arrived")
        app.buttons["task-view-close"].tap()
        app.buttons["tab-inbox"].tap()
        largeWait(app.buttons["task-title-large-1"])
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 saved")
        app.terminate()
    }

    func testLargeArrivingLinkWaitsWhenTheSaveIsRefused() throws {
        let app = try largeApp(largeSeed, fail: 3)
        let title = app.textFields["task-editor-title"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " kept")
        task454OpenInRunningApp("mindwtr-native-dev://open?task=large-2")
        largeWait(app.staticTexts["task-view-error"], 30)
        XCTAssertEqual(title.value as? String, "Large task 1 kept")
        largeShot("refused-link")
        app.terminate()
    }

    func testLargeSortingAndCaptureKeepTheTaskOpen() throws {
        let app = try largeApp(largeSeed)
        let title = app.textFields["task-editor-title"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " kept")
        app.buttons["inbox-sort-open"].tap()
        largeWait(app.buttons["inbox-sort-title"])
        app.buttons["inbox-sort-title"].tap()
        if app.buttons["inbox-sort-dismiss"].waitForExistence(timeout: 2) {
            app.buttons["inbox-sort-dismiss"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.04)).tap()
        }
        XCTAssertTrue(app.buttons["inbox-sort-dismiss"].waitForNonExistence(timeout: 10))
        XCTAssertEqual(title.value as? String, "Large task 1 kept")
        largeShot("sorted-with-task")
        app.buttons["capture-open"].tap()
        largeWait(app.textViews["capture-input"])
        app.textViews["capture-input"].typeText("Large captured")
        app.buttons["capture-save"].tap()
        XCTAssertTrue(app.textViews["capture-input"].waitForNonExistence(timeout: 20))
        XCTAssertEqual(title.value as? String, "Large task 1 kept")
        largeShot("captured-with-task")
        app.terminate()
    }

    private func largeFullScreen(_ app: XCUIApplication) {
        let window = app.windows.firstMatch, zoom = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Zoom-button"]
        window.coordinate(withNormalizedOffset: CGVector(dx: 0.997, dy: 0.996)).press(forDuration: 0.3,
            thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.8)), withVelocity: .slow, thenHoldForDuration: 0.5)
        Thread.sleep(forTimeInterval: 2)
        XCTAssertLessThan(window.frame.width, 1_000)
        window.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 26, dy: 35)).tap()
        largeWait(zoom)
        zoom.tap()
        Thread.sleep(forTimeInterval: 2)
        XCTAssertGreaterThan(window.frame.width, 1_000)
    }

    func testLargeResizedWindowKeepsTheTextAndTheOpenTask() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "Needs a window that can be resized")
        let app = try largeApp(largeSeed, extra: ["-AutomaticMinimizationEnabled", "NO"])
        largeFullScreen(app)
        let title = app.textFields["task-editor-title"]
        app.buttons["task-title-large-3"].tap()
        largeSettled(title, "Large task 3")
        largeType(app, " typed")
        app.keyboards.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'keyboard'")).allElementsBoundByIndex.last?.tap()
        let keyboard = app.keyboards.firstMatch
        expectation(for: NSPredicate { _, _ in !keyboard.exists || keyboard.frame.height < 1 }, evaluatedWith: app)
        waitForExpectations(timeout: 10)
        let wide = app.windows.firstMatch.frame.width
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.997, dy: 0.996)).press(forDuration: 0.3,
            thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.95)), withVelocity: .slow, thenHoldForDuration: 0.5)
        Thread.sleep(forTimeInterval: 2)
        largeShot("window-narrow")
        let narrow = app.windows.firstMatch.frame.width
        XCTAssertLessThan(narrow, 600)
        XCTAssertEqual(title.value as? String, "Large task 3 typed")
        XCTAssertFalse(app.buttons["task-title-large-3"].isHittable)
        XCTAssertTrue(app.buttons["task-view-close"].isHittable)
        XCTAssertGreaterThan(app.buttons["task-view-close"].frame.minY - app.windows.firstMatch.frame.minY, 44)
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.994)).press(forDuration: 0.3,
            thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: wide / narrow, dy: 1.05)), withVelocity: .slow, thenHoldForDuration: 0.5)
        Thread.sleep(forTimeInterval: 2)
        largeShot("window-wide-again")
        XCTAssertGreaterThan(app.windows.firstMatch.frame.width, 1_000)
        XCTAssertEqual(title.value as? String, "Large task 3 typed")
        for height in [0.485, 0.99] {
            XCTAssertEqual(try largeColor(app.windows.firstMatch, x: 0.965, y: 0.23), try largeColor(app.windows.firstMatch, x: 0.965, y: height),
                           "the task pane ends above \(height) of the window")
        }
        app.buttons["task-title-large-5"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        largeSettled(title, "Large task 5")
        app.buttons["task-title-large-3"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        largeSettled(title, "Large task 3 typed")
        app.terminate()
    }

    func testLargeSaveKeepsTheTaskOpenAndTheCloseDialogClosesIt() throws {
        let app = try largeApp(largeSeed)
        let title = app.textFields["task-editor-title"], save = app.buttons["task-editor-save"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " saved")
        largeWait(save)
        save.tap()
        XCTAssertTrue(save.waitForNonExistence(timeout: 20))
        largeSettled(title, "Large task 1 saved")
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 saved")
        largeShot("saved-and-open")
        largeType(app, " twice")
        app.buttons["task-view-close"].tap()
        largeWait(app.buttons["task-editor-save-close"].firstMatch)
        app.buttons["task-editor-save-close"].firstMatch.tap()
        largeWait(app.descendants(matching: .any)["task-pane-placeholder"].firstMatch)
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 saved twice")
        app.terminate()
    }

    func testLargeTryAgainKeepsTheTaskOpen() throws {
        let app = try largeApp(largeSeed, fail: 3)
        let title = app.textFields["task-editor-title"], failure = app.staticTexts["task-view-error"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " kept")
        app.buttons["task-editor-save"].tap()
        largeWait(failure, 30)
        for _ in 1...4 where failure.exists {
            app.buttons["Try again"].firstMatch.tap()
            _ = failure.waitForNonExistence(timeout: 5)
        }
        XCTAssertFalse(failure.exists)
        XCTAssertTrue(app.buttons["task-editor-save"].waitForNonExistence(timeout: 20))
        largeSettled(title, "Large task 1 kept")
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 kept")
        app.terminate()
    }

    func testLargeTryAgainAfterCloseAndSaveClosesTheTask() throws {
        let app = try largeApp(largeSeed, fail: 3)
        let title = app.textFields["task-editor-title"], failure = app.staticTexts["task-view-error"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " closed")
        app.buttons["task-view-close"].tap()
        largeWait(app.buttons["task-editor-save-close"].firstMatch)
        app.buttons["task-editor-save-close"].firstMatch.tap()
        largeWait(failure, 30)
        for _ in 1...4 where failure.exists {
            app.buttons["Try again"].firstMatch.tap()
            _ = failure.waitForNonExistence(timeout: 5)
        }
        largeWait(app.descendants(matching: .any)["task-pane-placeholder"].firstMatch)
        Thread.sleep(forTimeInterval: 2)
        XCTAssertFalse(title.exists)
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 closed")
        app.terminate()
    }

    func testLargeAScreenChangeDuringASaveRunsAfterTheListAction() throws {
        let app = try largeApp(largeSeed, extra: ["--native-save-busy-hold"])
        let title = app.textFields["task-editor-title"], focus = app.buttons["tab-focus"], inbox = app.buttons["tab-inbox"]
        let row = app.buttons["task-title-large-next"], star = app.buttons["task-focus-large-next"]
        focus.tap()
        largeWait(row)
        row.tap()
        largeSettled(title, "Large next")
        let starred = star.label
        largeType(app, " first")
        star.tap()
        inbox.tap()
        largeWait(app.buttons["task-title-large-1"])
        largeWait(app.descendants(matching: .any)["task-pane-placeholder"].firstMatch)
        focus.tap()
        largeWait(row)
        XCTAssertEqual(row.label, "Large next first")
        XCTAssertNotEqual(star.label, starred)
        largeShot("action-then-screen")
        inbox.tap()
        largeWait(app.buttons["task-title-large-1"])
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " second")
        app.buttons["task-editor-save"].tap()
        focus.tap()
        largeWait(row)
        largeWait(app.descendants(matching: .any)["task-pane-placeholder"].firstMatch)
        inbox.tap()
        largeWait(app.buttons["task-title-large-1"])
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 second")
        app.terminate()
    }

    private func largeConnectSync(_ app: XCUIApplication) throws -> String {
        let server = try localWebDAV(), collection = try localWebDAVCollection()
        largeMenu(app, "settings")
        task442Reveal(app, app.buttons["settings-sync"], in: app.scrollViews["settings-scroll"])
        app.buttons["settings-sync"].tap()
        largeWait(app.buttons["sync-option-webdav"])
        app.buttons["sync-option-webdav"].tap()
        let page = app.scrollViews["sync-screen"]
        for (field, text) in [(app.textFields["sync-url"], collection), (app.textFields["sync-username"], server.user),
                              (app.secureTextFields["sync-password"], server.password)] {
            revealPagedElement(app, field, in: page)
            field.tap()
            field.typeText(text + "\n")
            XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        }
        revealPagedElement(app, app.buttons["sync-save"], in: page)
        boardTap(app, "sync-save")
        boardEnabled(app.buttons["sync-back"], timeout: 60)
        let deadline = Date().addingTimeInterval(60)
        while try largeRemote(collection) == nil, Date() < deadline { Thread.sleep(forTimeInterval: 1) }
        app.buttons["tab-inbox"].tap()
        largeWait(app.buttons["task-title-large-1"])
        return collection
    }

    private func largeRemoteRequest(_ collection: String, body: Data? = nil) throws -> Data? {
        let server = try localWebDAV()
        var request = URLRequest(url: try XCTUnwrap(URL(string: collection + "data.json")), timeoutInterval: 10)
        request.httpMethod = body == nil ? "GET" : "PUT"
        request.httpBody = body
        request.setValue("Basic " + Data((server.user + ":" + server.password).utf8).base64EncodedString(), forHTTPHeaderField: "Authorization")
        let done = expectation(description: "Remote library")
        nonisolated(unsafe) var found: Data?
        URLSession.shared.dataTask(with: request) { data, response, _ in
            if let status = (response as? HTTPURLResponse)?.statusCode, 200..<300 ~= status { found = data ?? Data() }
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 15)
        return found
    }

    private func largeRemote(_ collection: String) throws -> [String: Any]? {
        try largeRemoteRequest(collection).flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }

    private func largeRemoteHas(_ collection: String, _ title: String) throws {
        let deadline = Date().addingTimeInterval(90)
        func arrived() throws -> Bool {
            (try largeRemote(collection)?["tasks"] as? [[String: Any]] ?? []).contains { $0["title"] as? String == title }
        }
        while try !arrived() {
            guard Date() < deadline else { return XCTFail("No sync sent \(title)") }
            Thread.sleep(forTimeInterval: 1)
        }
    }

    private func largeChangeRemote(_ collection: String, _ id: String, _ change: [String: Any]) throws {
        var library = try XCTUnwrap(try largeRemote(collection))
        var tasks = try XCTUnwrap(library["tasks"] as? [[String: Any]])
        let index = try XCTUnwrap(tasks.firstIndex { $0["id"] as? String == id })
        let revision: [String: Any] = ["rev": (tasks[index]["rev"] as? Int ?? 0) + 50, "revBy": "another-device", "updatedAt": seedRecent(0)]
        tasks[index].merge(revision.merging(change) { $1 }) { $1 }
        library["tasks"] = tasks
        XCTAssertNotNil(try largeRemoteRequest(collection, body: JSONSerialization.data(withJSONObject: library)))
    }

    private func largeLeaveAndReturn(_ app: XCUIApplication) {
        Thread.sleep(forTimeInterval: 31)
        let other = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        other.activate()
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 20) || app.state == .runningBackgroundSuspended)
        app.activate()
        largeWait(app.buttons["tab-inbox"])
    }

    private func largeRemoteTitle(_ index: Int) -> [String: Any] { ["title": "Large task 1 remote \(index)"] }

    func testLargeASyncRenewsTheCleanTaskAndNeverADraft() throws {
        _ = try localWebDAV()
        let app = try largeApp(largeSeed)
        let collection = try largeConnectSync(app), title = app.textFields["task-editor-title"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        try largeChangeRemote(collection, "large-1", largeRemoteTitle(1))
        largeLeaveAndReturn(app)
        expectation(for: NSPredicate(format: "value == %@", "Large task 1 remote 1"), evaluatedWith: title)
        waitForExpectations(timeout: 60)
        largeShot("sync-renewed-task")

        try largeChangeRemote(collection, "large-1", ["deletedAt": seedRecent(0)])
        largeLeaveAndReturn(app)
        XCTAssertTrue(app.descendants(matching: .any)["task-pane-placeholder"].firstMatch.waitForExistence(timeout: 60))
        XCTAssertFalse(title.exists)
        largeShot("sync-removed-task")

        app.buttons["task-title-large-2"].tap()
        largeSettled(title, "Large task 2")
        largeType(app, " typed")
        try largeChangeRemote(collection, "large-2", ["title": "Large task 2 remote"])
        app.buttons["capture-open"].tap()
        largeWait(app.textViews["capture-input"])
        app.textViews["capture-input"].typeText("Large captured")
        app.buttons["capture-save"].tap()
        largeLeaveAndReturn(app)
        XCTAssertEqual(title.value as? String, "Large task 2 typed")
        largeShot("sync-kept-draft")
        app.buttons["task-editor-save"].tap()
        XCTAssertTrue(app.buttons["task-editor-save"].waitForNonExistence(timeout: 20))
        try largeRemoteHas(collection, "Large captured")
        app.terminate()
    }

    func testLargeASyncThatWaitsBehindTheTaskShowsWhenTheListReturns() throws {
        _ = try localWebDAV()
        let app = try largeApp(largeSeed)
        try XCTSkipIf(XCUIDevice.shared.hinge == nil, "Needs a folding phone")
        let collection = try largeConnectSync(app), title = app.textFields["task-editor-title"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largePose(app, 0, .portrait)
        XCTAssertFalse(app.buttons["task-title-large-2"].exists && app.buttons["task-title-large-2"].isHittable)
        try largeChangeRemote(collection, "large-1", largeRemoteTitle(2))
        app.buttons["capture-open"].tap()
        largeWait(app.textViews["capture-input"])
        app.textViews["capture-input"].typeText("Large captured")
        app.buttons["capture-save"].tap()
        XCTAssertTrue(app.textViews["capture-input"].waitForNonExistence(timeout: 20))
        XCTAssertEqual(title.value as? String, "Large task 1")
        largeShot("sync-while-covered")
        largePose(app, .pi, .portrait)
        expectation(for: NSPredicate(format: "value == %@", "Large task 1 remote 2"), evaluatedWith: title)
        waitForExpectations(timeout: 30)
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 remote 2")
        try largeRemoteHas(collection, "Large captured")
        largeShot("sync-after-unfold")
        app.terminate()
    }

    func testLargeAReminderSavesTheDraftAndOpensItsTask() throws {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm"
        let due = Date().addingTimeInterval(120)
        let app = try largeApp(seedDocument(
            tasks: [seedTask("large-1", "Large task 1"), seedTask("large-due", "Large due", status: "next", ["dueDate": formatter.string(from: due)])],
            settings: ["notificationsEnabled": true]))
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard"), title = app.textFields["task-editor-title"]
        largeMenu(app, "settings")
        task442Reveal(app, app.buttons["settings-notifications"], in: app.scrollViews["settings-scroll"])
        app.buttons["settings-notifications"].tap()
        let allowed = app.switches["notifications-notificationsEnabled"]
        largeWait(allowed)
        for _ in 0..<2 {
            boardEnabled(allowed, timeout: 30)
            allowed.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
            if system.buttons["Allow"].waitForExistence(timeout: 5) { system.buttons["Allow"].tap() }
        }
        boardEnabled(allowed, timeout: 30)
        XCTAssertEqual(allowed.value as? String, "1")
        app.buttons["tab-inbox"].tap()
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " kept")
        let banner = system.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Large due")).firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 150))
        largeShot("reminder-banner")
        banner.tap()
        largeSettled(title, "Large due")
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 kept")
        largeShot("reminder-opened")
        app.terminate()
    }

    func testLargeFilteringAndFoldingKeepTheDraft() throws {
        let app = try largeApp(seedDocument(tasks: [
            seedTask("large-1", "Large task 1"), seedTask("large-next", "Large next", status: "next", ["isFocusedToday": true]),
            seedTask("large-away", "Large away", status: "next", ["contexts": ["@away"], "isFocusedToday": true])]))
        let title = app.textFields["task-editor-title"], row = app.buttons["task-title-large-next"]
        app.buttons["tab-focus"].tap()
        largeWait(row)
        row.tap()
        largeSettled(title, "Large next")
        largeType(app, " kept")
        app.buttons["focus-section-focus"].tap()
        XCTAssertTrue(row.waitForNonExistence(timeout: 10))
        XCTAssertEqual(title.value as? String, "Large next kept")
        largeShot("folded-with-task")
        app.buttons["focus-section-focus"].tap()
        largeWait(row)
        for id in ["focus-filters-open", "focus-filter-tokens", "focus-filter-token-@away", "focus-filter-picker-back", "focus-controls-close"] {
            largeWait(app.buttons[id])
            app.buttons[id].tap()
        }
        XCTAssertTrue(row.waitForNonExistence(timeout: 10))
        XCTAssertEqual(title.value as? String, "Large next kept")
        largeShot("filtered-with-task")
        app.buttons["task-editor-save"].tap()
        XCTAssertTrue(app.buttons["task-editor-save"].waitForNonExistence(timeout: 20))
        largeSettled(title, "Large next kept")
        app.terminate()
    }

    func testLargeAnotherProjectKeepsTheText() throws {
        let app = try largeApp(largeProjectsSeed), title = app.textFields["task-editor-title"]
        largeMenu(app, "projects")
        largeWait(app.staticTexts["Large one"].firstMatch)
        app.staticTexts["Large one"].firstMatch.tap()
        largeWait(app.buttons["task-title-large-a"])
        app.buttons["task-title-large-a"].tap()
        largeSettled(title, "Large a")
        largeType(app, " text")
        task454OpenInRunningApp("mindwtr-native-dev://open?project=large-two")
        largeWait(app.buttons["task-title-large-b"])
        XCTAssertFalse(title.exists)
        task454OpenInRunningApp("mindwtr-native-dev://open?project=large-one")
        largeWait(app.buttons["task-title-large-a"])
        XCTAssertEqual(app.buttons["task-title-large-a"].label, "Large a text")
        app.terminate()
    }

    func testLargeTheNavigationLeavesEverySettingsPage() throws {
        let app = try largeApp(largeSeed)
        for page in ["sync", "notifications", "general", "gtd", "data", "manage", "about"] {
            largeMenu(app, "settings")
            let row = app.buttons["settings-" + page]
            task442Reveal(app, row, in: app.scrollViews["settings-scroll"])
            row.tap()
            XCTAssertTrue(row.waitForNonExistence(timeout: 20), page)
            largeWait(app.buttons["tab-inbox"])
            if page == "sync" { largeShot("sync-page-with-navigation") }
            app.buttons["tab-inbox"].tap()
            largeWait(app.buttons["task-title-large-1"])
            largeMenu(app, "settings")
            XCTAssertTrue(app.scrollViews["settings-scroll"].waitForExistence(timeout: 20), page)
            app.buttons["tab-inbox"].tap()
            largeWait(app.buttons["task-title-large-1"])
        }
        app.terminate()
    }

    func testLargeARowTappedDuringASaveOpensAfterIt() throws {
        let app = try largeApp(largeSeed, extra: ["--native-save-busy-hold"]), title = app.textFields["task-editor-title"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " saved")
        app.buttons["task-editor-save"].tap()
        app.buttons["task-title-large-3"].tap()
        largeSettled(title, "Large task 3")
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 saved")
        app.terminate()
    }

    private func largeSwipeDone(_ app: XCUIApplication, _ id: String) {
        let row = app.buttons["task-title-" + id]
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5))
            .press(forDuration: 0.02, thenDragTo: row.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)), withVelocity: .fast, thenHoldForDuration: 0)
        app.buttons["task-swipe-done-" + id].firstMatch.tap()
    }

    func testLargeAListActionDuringASaveIsKeptWhenAnotherRowIsTapped() throws {
        let app = try largeApp(largeSeed, extra: ["--native-save-long-hold"]), title = app.textFields["task-editor-title"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " saved")
        app.buttons["task-title-large-3"].tap()
        largeSwipeDone(app, "large-2")
        app.buttons["task-title-large-4"].tap()
        largeShot("queued-taps")
        largeSettled(title, "Large task 4")
        let open = app.buttons["task-title-large-6"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        for _ in 0..<3 where !app.buttons["task-title-large-1"].isHittable {
            open.press(forDuration: 0.05, thenDragTo: open.withOffset(CGVector(dx: 0, dy: 200)))
        }
        XCTAssertTrue(app.buttons["task-title-large-2"].waitForNonExistence(timeout: 10))
        XCTAssertEqual(app.buttons["task-title-large-1"].label, "Large task 1 saved")
        XCTAssertEqual(title.value as? String, "Large task 4")
        largeShot("queued-action")
        app.terminate()
    }

    func testLargeSaveAndListActionsKeepThePaneInPlace() throws {
        let notes = (1...24).map { "Line \($0)" }.joined(separator: "\n\n")
        let app = try largeApp(seedDocument(tasks: [seedTask("large-1", "Large task 1", ["description": notes])]
            + (2...6).map { seedTask("large-\($0)", "Large task \($0)") },
            settings: ["gtd": ["taskEditor": ["defaultsVersion": 5, "hidden": [String]()]]]), extra: ["--native-save-busy-hold"])
        let title = app.textFields["task-editor-title"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        let pane = app.scrollViews["task-editor-scroll"], location = app.textFields["task-editor-location"]
        let more = app.buttons["task-more-fields"]
        for _ in 0..<8 where !more.isHittable && !location.isHittable { pane.swipeUp(velocity: .slow) }
        if !location.exists { more.tap() }
        for _ in 0..<12 where !location.isHittable || location.frame.maxY > pane.frame.maxY - 100 { pane.swipeUp(velocity: .slow) }
        Thread.sleep(forTimeInterval: 1)
        let place = location.frame.minY
        location.tap()
        XCTAssertGreaterThan(location.frame.minY, more.frame.minY)
        location.typeText("Desk one")
        Thread.sleep(forTimeInterval: 1)
        largeShot("draft-notice")

        func staysInPlace(_ value: String, _ action: () -> Void) {
            action()
            let end = Date().addingTimeInterval(4.5)
            while Date() < end {
                XCTAssertFalse(app.descendants(matching: .any)["task-view-loading"].exists)
                XCTAssertEqual(location.exists ? location.value as? String : nil, value)
            }
            XCTAssertTrue(app.buttons["task-editor-save"].waitForNonExistence(timeout: 10))
            XCTAssertTrue(location.isHittable)
            XCTAssertEqual(location.frame.minY, place, accuracy: 1)
            XCTAssertFalse(app.staticTexts["Draft saved on this device"].exists)
        }

        staysInPlace("Desk one") { app.buttons["task-editor-save"].tap() }
        largeShot("save-in-place")
        location.tap()
        location.typeText(" two")
        staysInPlace("Desk one two") { largeSwipeDone(app, "large-2") }
        XCTAssertTrue(app.buttons["task-title-large-2"].waitForNonExistence(timeout: 10))
        largeShot("list-action-in-place")
        app.terminate()
    }

    func testLargeAChecklistItemOnARowComesBackAfterOneRefusedSaveOfTheOpenTask() throws {
        let app = try largeApp(seedDocument(tasks: [seedTask("large-1", "Large task in the Inbox"), seedTask("large-3", "Large task 1", status: "waiting"),
            seedTask("large-2", "Large task 2", status: "waiting", ["checklist": [["id": "check-1", "title": "First step", "isCompleted": false]]])]),
            extra: ["--native-save-refused"])
        let title = app.textFields["task-editor-title"]
        largeMenu(app, "waiting")
        largeWait(app.buttons["task-inline-checklist-large-2"], 30)
        app.buttons["task-title-large-3"].tap()
        largeSettled(title, "Large task 1")
        app.buttons["task-inline-checklist-large-2"].tap()
        let input = app.descendants(matching: .any).matching(identifier: "task-inline-checklist-input-large-2").firstMatch
        largeWait(input)
        largeType(app, " kept")
        input.tap()
        input.typeText("Passport\n")
        largeWait(app.staticTexts["task-view-error"], 30)
        largeShot("row-item-refused")
        XCTAssertEqual(input.value as? String, "Passport")
        XCTAssertEqual(title.value as? String, "Large task 1 kept")
        if !title.isHittable { app.scrollViews["task-editor-scroll"].swipeDown() }
        title.tap()
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(app.keyboards.firstMatch.exists, "No new save attempt closes the keyboard")
        title.typeText(" x")
        XCTAssertTrue((title.value as? String ?? "").contains("x"))
        let settles = (staleSyncAppLog(app.launchArguments[1]) ?? []).filter { $0.contains("ios-open-task-settle") }
        XCTAssertEqual(settles.count, 1, "The open task is saved only once for the item")
        app.terminate()
    }

    func testLargeAChecklistTickOnARowGoesBackAfterARefusedSaveOfTheOpenTask() throws {
        for (open, name) in [("large-2", "Large task 2"), ("large-3", "Large task 1")] {
            let app = try largeApp(seedDocument(tasks: [seedTask("large-1", "Large task in the Inbox"), seedTask("large-3", "Large task 1", status: "waiting"),
                seedTask("large-2", "Large task 2", status: "waiting", ["checklist": [["id": "check-1", "title": "First step", "isCompleted": false]]])]),
                extra: ["--native-save-refused"])
            let title = app.textFields["task-editor-title"], step = app.buttons["task-inline-checklist-toggle-large-2-check-1"]
            largeMenu(app, "waiting")
            largeWait(app.buttons["task-inline-checklist-large-2"], 30)
            app.buttons["task-title-" + open].tap()
            largeSettled(title, name)
            app.buttons["task-inline-checklist-large-2"].tap()
            largeWait(step, 30)
            largeType(app, " kept")
            step.tap()
            largeWait(app.staticTexts["task-view-error"], 30)
            expectation(for: NSPredicate(format: "selected == false"), evaluatedWith: step); waitForExpectations(timeout: 10)
            largeShot("row-tick-refused-" + open)
            Thread.sleep(forTimeInterval: 3)
            XCTAssertFalse(step.isSelected, "The refused tick stays off")
            XCTAssertEqual(title.value as? String, name + " kept")
            XCTAssertTrue(app.staticTexts["task-view-error"].exists)
            let settles = (staleSyncAppLog(app.launchArguments[1]) ?? []).filter { $0.contains("ios-open-task-settle") }
            XCTAssertEqual(settles.count, 1, "The open task is saved only once for the tick")
            app.terminate()
        }
    }

    func testLargeAChecklistTickOnARowSavesTheEditsOfTheOpenTaskFirst() throws {
        let app = try largeApp(seedDocument(tasks: [seedTask("large-1", "Large task in the Inbox"), seedTask("large-3", "Large task 1", status: "waiting"),
            seedTask("large-2", "Large task 2", status: "waiting", ["checklist": [["id": "check-1", "title": "First step", "isCompleted": false],
                                                                               ["id": "check-2", "title": "Second step", "isCompleted": false]]])]))
        let title = app.textFields["task-editor-title"]
        func step(_ number: Int) -> XCUIElement { app.buttons["task-inline-checklist-toggle-large-2-check-\(number)"] }
        func ticked(_ element: XCUIElement) {
            expectation(for: NSPredicate(format: "selected == true"), evaluatedWith: element); waitForExpectations(timeout: 30)
        }
        largeMenu(app, "waiting")
        largeWait(app.buttons["task-inline-checklist-large-2"], 30)
        for (open, name, suffix, number) in [("large-3", "Large task 1", " kept", 1), ("large-2", "Large task 2", " also", 2)] {
            app.buttons["task-title-" + open].tap()
            largeSettled(title, name)
            if !step(number).exists { app.buttons["task-inline-checklist-large-2"].tap() }
            largeWait(step(number), 30)
            largeType(app, suffix)
            step(number).tap()
            ticked(step(number))
            largeWait(app.buttons.matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "task-title-" + open, name + suffix)).firstMatch, 30)
            XCTAssertTrue(step(number).isSelected, "Step \(number) keeps its tick")
            XCTAssertFalse(app.staticTexts["task-view-error"].exists)
        }
        XCTAssertTrue(step(1).isSelected)
        app.terminate(); app.launch()
        largeMenu(app, "waiting")
        largeWait(app.buttons["task-inline-checklist-large-2"], 30)
        app.buttons["task-inline-checklist-large-2"].tap()
        for number in 1...2 { largeWait(step(number), 30); XCTAssertTrue(step(number).isSelected, "Step \(number) after a restart") }
        for name in ["Large task 1 kept", "Large task 2 also"] {
            XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch.exists)
        }
        app.terminate()
    }

    func testLargeARowTappedDuringARefusedSaveIsDropped() throws {
        let app = try largeApp(largeSeed, fail: 3, extra: ["--native-save-busy-hold"]), title = app.textFields["task-editor-title"]
        app.buttons["task-title-large-1"].tap()
        largeSettled(title, "Large task 1")
        largeType(app, " kept")
        app.buttons["task-editor-save"].tap()
        app.buttons["task-title-large-3"].tap()
        largeWait(app.staticTexts["task-view-error"], 30)
        Thread.sleep(forTimeInterval: 4)
        XCTAssertEqual(title.value as? String, "Large task 1 kept")
        XCTAssertTrue(app.staticTexts["task-view-error"].exists)
        app.terminate()
    }
}
