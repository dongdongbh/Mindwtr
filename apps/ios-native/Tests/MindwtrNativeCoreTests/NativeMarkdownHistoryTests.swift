import XCTest
@testable import MindwtrNativeCore

final class NativeMarkdownHistoryTests: XCTestCase {
    func testTypedTextStaysWhenAnAssistReplyArrivesLate() {
        var history = NativeMarkdownHistory()
        history.record(NativeMarkdownEdit(text: "a", start: 1, end: 1))
        let ticket = history.ticket(expecting: "a[")
        history.record(NativeMarkdownEdit(text: "a[", start: 2, end: 2))
        XCTAssertNil(history.applyAssist(ticket, current: "a[x", reply: ["changed": true, "value": "a[]", "start": 2, "end": 2]))
        XCTAssertEqual(history.depth, 2)
    }

    func testAnAssistReplaceReplacesTheTypedCharacterWithoutItsOwnUndoStep() {
        var history = NativeMarkdownHistory()
        history.record(NativeMarkdownEdit(text: "a", start: 1, end: 1))
        let ticket = history.ticket(expecting: "a[")
        let edit = history.applyAssist(ticket, current: "a[", reply: ["changed": true, "value": "a[]", "start": 2, "end": 2])
        XCTAssertEqual(edit, NativeMarkdownEdit(text: "a[]", start: 2, end: 2))
        XCTAssertEqual(history.depth, 1)
        XCTAssertEqual(history.undo(), NativeMarkdownEdit(text: "a", start: 1, end: 1))
        XCTAssertFalse(history.canUndo)
    }

    func testAnUnchangedAssistReplyOrAnExternalChangeAppliesNothing() {
        var history = NativeMarkdownHistory()
        let unchanged = history.ticket(expecting: "ab")
        XCTAssertNil(history.applyAssist(unchanged, current: "ab", reply: ["changed": false, "value": "ab", "start": 2, "end": 2]))
        let stale = history.ticket(expecting: "ab")
        history.externalChange()
        XCTAssertNil(history.applyAssist(stale, current: "ab", reply: ["changed": true, "value": "ab]", "start": 2, "end": 2]))
    }

    func testAnUnreadableReplyAppliesNothing() {
        var history = NativeMarkdownHistory()
        let ticket = history.ticket(expecting: "a")
        for reply: [String: Any] in [[:], ["changed": true, "value": "a", "start": 2, "end": 2],
                                     ["changed": true, "value": "a", "start": 1, "end": 0], ["changed": true, "value": 1, "start": 0, "end": 0]] {
            XCTAssertNil(history.applyAssist(ticket, current: "a", reply: reply))
        }
    }

    func testAToolbarReplyAppliesOnlyToTheTextItWasAskedFor() {
        var history = NativeMarkdownHistory()
        let before = NativeMarkdownEdit(text: "pack the boxes", start: 5, end: 8)
        let ticket = history.ticket(expecting: before.text)
        let edit = history.applyToolbar(ticket, current: before.text, before: before, reply: ["value": "pack **the** boxes", "start": 7, "end": 10])
        XCTAssertEqual(edit, NativeMarkdownEdit(text: "pack **the** boxes", start: 7, end: 10))
        XCTAssertEqual(history.undo(), before)
        let typed = history.ticket(expecting: before.text)
        XCTAssertNil(history.applyToolbar(typed, current: before.text + "x", before: before, reply: ["value": "pack **the** boxes", "start": 7, "end": 10]))

        let late = history.ticket(expecting: before.text)
        history.record(before)
        XCTAssertNil(history.applyToolbar(late, current: before.text, before: before, reply: ["value": "pack **the** boxes", "start": 7, "end": 10]))
    }

    func testHistoryKeepsRNsLastHundredStepsAndSkipsARepeatedStep() {
        var history = NativeMarkdownHistory()
        for index in 0..<120 { history.record(NativeMarkdownEdit(text: String(index), start: 0, end: 0)) }
        history.record(NativeMarkdownEdit(text: "119", start: 0, end: 0))
        XCTAssertEqual(history.depth, NativeMarkdownHistory.limit)
        XCTAssertEqual(history.undo()?.text, "119")
        history.reset()
        XCTAssertFalse(history.canUndo)
    }

    func testBackspaceInAPairJustInsertedLeavesTheOpenerAndASecondBackspaceDeletesItAsInRN() {
        for pair in ["()", "[]", "``"] {
            for prefix in ["", "note ", "😀"] {
                var history = NativeMarkdownHistory()
                let open = String(pair.prefix(1)), caret = prefix.utf16.count + 1
                history.record(NativeMarkdownEdit(text: prefix, start: caret - 1, end: caret - 1))
                let ticket = history.ticket(expecting: prefix + open)
                XCTAssertEqual(history.applyAssist(ticket, current: prefix + open, reply: ["changed": true, "value": prefix + pair, "start": caret, "end": caret]),
                               NativeMarkdownEdit(text: prefix + pair, start: caret, end: caret))
                let paired = NativeMarkdownEdit(text: prefix + pair, start: caret, end: caret)
                XCTAssertEqual(history.backspaceInJustInsertedPair(paired, deleting: NSRange(location: caret - 1, length: 1), replacement: ""),
                               NativeMarkdownEdit(text: prefix + open, start: caret, end: caret))
                XCTAssertNil(history.backspaceInJustInsertedPair(NativeMarkdownEdit(text: prefix + open, start: caret, end: caret),
                                                                deleting: NSRange(location: caret - 1, length: 1), replacement: ""))
                XCTAssertEqual(history.undo(), paired)
            }
        }
    }

    func testOnlyABackspaceRightAfterThePairInsertionKeepsTheOpener() {
        let paired = NativeMarkdownEdit(text: "a[]", start: 2, end: 2), backspace = NSRange(location: 1, length: 1)
        func armed() -> NativeMarkdownHistory {
            var history = NativeMarkdownHistory()
            let ticket = history.ticket(expecting: "a[")
            _ = history.applyAssist(ticket, current: "a[", reply: ["changed": true, "value": "a[]", "start": 2, "end": 2])
            return history
        }
        var history = NativeMarkdownHistory()
        XCTAssertNil(history.backspaceInJustInsertedPair(paired, deleting: backspace, replacement: ""))
        history = armed()
        XCTAssertNil(history.backspaceInJustInsertedPair(paired, deleting: NSRange(location: 2, length: 0), replacement: "x"))
        XCTAssertNil(history.backspaceInJustInsertedPair(NativeMarkdownEdit(text: "a[]", start: 3, end: 3), deleting: NSRange(location: 2, length: 1), replacement: ""))
        XCTAssertNil(history.backspaceInJustInsertedPair(NativeMarkdownEdit(text: "a[]", start: 1, end: 2), deleting: NSRange(location: 1, length: 1), replacement: ""))
        XCTAssertNil(history.backspaceInJustInsertedPair(NativeMarkdownEdit(text: "b[]", start: 2, end: 2), deleting: backspace, replacement: ""))
        history.record(paired)
        XCTAssertNil(history.backspaceInJustInsertedPair(paired, deleting: backspace, replacement: ""))
        history = armed()
        history.externalChange()
        XCTAssertNil(history.backspaceInJustInsertedPair(paired, deleting: backspace, replacement: ""))
        history = NativeMarkdownHistory()
        let continued = history.ticket(expecting: "- milk\n")
        _ = history.applyAssist(continued, current: "- milk\n", reply: ["changed": true, "value": "- milk\n- ", "start": 9, "end": 9])
        XCTAssertNil(history.backspaceInJustInsertedPair(NativeMarkdownEdit(text: "- milk\n- ", start: 9, end: 9),
                                                        deleting: NSRange(location: 8, length: 1), replacement: ""))
        let skipped = history.ticket(expecting: "a]]")
        _ = history.applyAssist(skipped, current: "a]]", reply: ["changed": true, "value": "a]", "start": 2, "end": 2])
        XCTAssertNil(history.backspaceInJustInsertedPair(NativeMarkdownEdit(text: "a]", start: 2, end: 2), deleting: backspace, replacement: ""))
    }

    func testEditsClampToTheTextInUTF16Units() {
        XCTAssertEqual(NativeMarkdownEdit(text: "😀", start: 5, end: -1), NativeMarkdownEdit(text: "😀", start: 0, end: 2))
        XCTAssertEqual(NativeMarkdownEdit(reply: ["value": "😀[]", "start": 3, "end": 3]), NativeMarkdownEdit(text: "😀[]", start: 3, end: 3))
    }

    func testAReferenceReplacesItsQueryAndConsumesTheAutoPairedCloser() {
        let token = "[[Call Lee](mindwtr://task/t1)]]"
        XCTAssertEqual(NativeMarkdownHistory.referenceInsertion("See [[Ca]] now", start: 4, end: 8, token: token),
                       NativeMarkdownEdit(text: "See " + token + " now", start: 4 + token.utf16.count, end: 4 + token.utf16.count))
        XCTAssertEqual(NativeMarkdownHistory.referenceInsertion("See [[Ca now", start: 4, end: 8, token: token),
                       NativeMarkdownEdit(text: "See " + token + " now", start: 4 + token.utf16.count, end: 4 + token.utf16.count))
        XCTAssertEqual(NativeMarkdownHistory.referenceInsertion("😀[[C]]", start: 2, end: 5, token: token)?.text, "😀" + token)
        XCTAssertEqual(NativeMarkdownHistory.referenceInsertion("See [[Ca] now", start: 4, end: 8, token: token),
                       NativeMarkdownEdit(text: "See " + token + " now", start: 4 + token.utf16.count, end: 4 + token.utf16.count))
        XCTAssertEqual(NativeMarkdownHistory.referenceInsertion("See [[Ca]]] now", start: 4, end: 8, token: token)?.text, "See " + token + "] now")
        XCTAssertNil(NativeMarkdownHistory.referenceInsertion("ab", start: 1, end: 3, token: token))
    }

    func testAReferenceInsertIsOneUndoStepAndRefusesAStaleTicket() {
        var history = NativeMarkdownHistory()
        let before = NativeMarkdownEdit(text: "[[Ca]]", start: 4, end: 4)
        let stale = history.ticket(expecting: "[[C]]")
        XCTAssertNil(history.applyReference(stale, before: before, start: 0, end: 4, token: "[[x]]"))
        let edit = history.applyReference(history.ticket(expecting: before.text), before: before, start: 0, end: 4, token: "[[x]]")
        XCTAssertEqual(edit?.text, "[[x]]")
        XCTAssertEqual(history.undo(), before)
    }

    func testPastedImagesGoOnTheirOwnLinesAtTheCaretAndReplaceTheSelection() {
        let image = { (id: String) in "![Image](mindwtr://attachment/\(id))" }
        XCTAssertEqual(NativeMarkdownHistory.imageInsertion("", start: 0, end: 0, attachmentIDs: ["a"]),
                       NativeMarkdownEdit(text: image("a"), start: image("a").utf16.count, end: image("a").utf16.count))
        let middle = NativeMarkdownHistory.imageInsertion("See this now", start: 4, end: 8, attachmentIDs: ["a", "b"])
        let inserted = image("a") + "\n\n" + image("b")
        XCTAssertEqual(middle, NativeMarkdownEdit(text: "See \n" + inserted + "\n now", start: 5 + inserted.utf16.count, end: 5 + inserted.utf16.count))
        XCTAssertEqual(NativeMarkdownHistory.imageInsertion("a\nb", start: 2, end: 2, attachmentIDs: ["a"])?.text, "a\n" + image("a") + "\nb")
        XCTAssertEqual(NativeMarkdownHistory.imageInsertion("😀", start: 2, end: 2, attachmentIDs: ["a"])?.text, "😀\n" + image("a"))
        XCTAssertNil(NativeMarkdownHistory.imageInsertion("ab", start: 1, end: 1, attachmentIDs: []))
        XCTAssertNil(NativeMarkdownHistory.imageInsertion("ab", start: 1, end: 3, attachmentIDs: ["a"]))
    }

    func testAPastedImageInsertIsOneUndoStep() {
        var history = NativeMarkdownHistory()
        let before = NativeMarkdownEdit(text: "ab", start: 1, end: 1)
        let edit = history.applyImages(before: before, attachmentIDs: ["a"])
        XCTAssertEqual(edit?.text, "a\n![Image](mindwtr://attachment/a)\nb")
        XCTAssertEqual(history.undo(), before)
        XCTAssertNil(history.applyImages(before: before, attachmentIDs: []))
        XCTAssertFalse(history.canUndo)
    }

    func testPastedRichTextKeepsItsWebLinksAsMarkdown() {
        let rich = NSMutableAttributedString(string: "Read the [draft] at ")
        rich.append(NSAttributedString(string: "Docs [v2]", attributes: [NSAttributedString.Key("NSLink"): URL(string: "https://example.com/a?b=1")!]))
        rich.append(NSAttributedString(string: " or "))
        rich.append(NSAttributedString(string: "mail", attributes: [NSAttributedString.Key("NSLink"): "mailto:lee@example.com"]))
        rich.append(NSAttributedString(string: " \u{FFFC}and "))
        rich.append(NSAttributedString(string: "run", attributes: [NSAttributedString.Key("NSLink"): URL(string: "javascript:alert(1)")!]))
        rich.append(NSAttributedString(string: " "))
        rich.append(NSAttributedString(string: "\u{FFFC}", attributes: [NSAttributedString.Key("NSLink"): URL(string: "https://example.com/pic.png")!]))
        XCTAssertEqual(NativeMarkdownHistory.linkMarkdown(rich),
                       "Read the [draft] at [Docs \\[v2\\]](https://example.com/a?b=1) or [mail](mailto:lee@example.com) and run [Image](https://example.com/pic.png)")
        XCTAssertNil(NativeMarkdownHistory.linkMarkdown(NSAttributedString(string: "Plain text only")))
    }
}

