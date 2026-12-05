import XCTest

/// Walks the app the way a new customer would, against the site the app is pointed at (the local
/// preview, which must be running). Run it from Xcode (Product → Test) or with `xcodebuild test`.
///
/// Not covered, because they need a real person: Sign in with Apple and the Apple Pay sheet.
final class SmokeTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() {
        continueAfterFailure = false
        app.launchArguments = ["-uiTestReset", "YES"]   // start signed out
        app.launch()
    }

    func testBrowseSignUpConfirmAndReachPayment() throws {
        // 1. Events load and one opens.
        let row = app.descendants(matching: .any).matching(identifier: "event-row").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "The events list did not load. Is the site running?")
        row.tap()

        // 2. Signed out: nothing is purchasable, only the way to an account.
        XCTAssertTrue(app.staticTexts["Tickets"].waitForExistence(timeout: 10), "The event page did not open.")
        let toAccount = scrollTo(app.buttons["Sign in or create account"])
        XCTAssertFalse(app.buttons["Buy tickets"].exists)
        toAccount.tap()

        // 3. Create an account with e-mail.
        let createTab = app.segmentedControls.buttons["Create account"]
        XCTAssertTrue(createTab.waitForExistence(timeout: 10))
        createTab.tap()
        type("UI Test", into: app.textFields["Name"])
        type("uitest-\(Int(Date().timeIntervalSince1970))@example.com", into: app.textFields["E-mail"])
        type("Ui-test-pass-4821", into: app.secureTextFields["Password"])
        switchOn("I am of legal age (18 or over)")
        scrollTo(app.buttons["account-submit"]).tap()   // not the "Create account" segment above it

        // 4. The preview shows the code it would have e-mailed; enter it.
        let preview = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Your code is'")).firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 20), "The confirmation step did not appear. On screen: \(onScreen())")
        let digits = preview.label.components(separatedBy: CharacterSet.decimalDigits.inverted).first { $0.count == 6 }
        let code = try XCTUnwrap(digits, "No 6-digit code in: \(preview.label)")
        type(code, into: app.textFields["000000"])
        app.buttons["Confirm my account"].tap()

        // 5. The optional taste questions (a site without profiles goes straight to the account).
        let tasteSave = app.buttons["taste-save"]
        let tasteStep = app.staticTexts["Tell us what you like"]   // the Save row exists only once scrolled to
        let confirmed = app.staticTexts["E-mail confirmed"]
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline && !tasteStep.exists && !confirmed.exists { usleep(300_000) }
        if tasteStep.exists {
            XCTAssertTrue(scrollTo(app.buttons["taste-skip"]).exists, "The taste step has no way to skip it.")
            let firstGenre = app.cells.buttons.firstMatch
            if firstGenre.exists { firstGenre.tap() }
            switchOn("Festivals")
            scrollTo(tasteSave).tap()
        }
        XCTAssertTrue(confirmed.waitForExistence(timeout: 20), "The account was not confirmed. On screen: \(onScreen())")
        app.buttons["Done"].tap()

        // 6. Back on the event: buying is offered now and leads to payment (or says payments are off).
        let buy = scrollTo(app.buttons.matching(NSPredicate(format: "label IN {'Buy tickets', 'Pay by card'}")).firstMatch)
        buy.tap()
        let stripePage = app.webViews.firstMatch
        let refusal = app.staticTexts.containing(NSPredicate(format: "label CONTAINS[c] 'not configured' OR label CONTAINS[c] 'not available' OR label CONTAINS[c] 'not set up' OR label CONTAINS[c] 'not on sale'")).firstMatch
        let payDeadline = Date().addingTimeInterval(25)
        while Date() < payDeadline && !stripePage.exists && !refusal.exists { usleep(300_000) }
        XCTAssertTrue(stripePage.exists || refusal.exists, "Buying neither opened the payment page nor explained why not.")
        if stripePage.exists {
            XCTContext.runActivity(named: "Stripe's payment page opened") { _ in }
            app.buttons["Done"].firstMatch.tap()   // close the browser view; paying is a manual step
        } else {
            XCTContext.runActivity(named: "Payments are off: \(refusal.label)") { _ in }
        }

        // 7. Tickets tab answers for a signed-in account.
        app.tabBars.buttons["Tickets"].tap()
        XCTAssertTrue(app.staticTexts["No tickets yet"].waitForExistence(timeout: 15))
    }

    /// The early-bird festivals open from the Events tab; a signed-out visitor is asked to sign in to join.
    func testEarlyBirdsOpen() throws {
        let link = app.buttons["early-birds-link"].firstMatch
        let rows = app.descendants(matching: .any).matching(identifier: "event-row").firstMatch
        XCTAssertTrue(rows.waitForExistence(timeout: 20), "The events list did not load. Is the site running?")
        guard link.waitForExistence(timeout: 5) else {
            throw XCTSkip("The site has no festival with an early sale right now.")
        }
        link.tap()
        let festival = app.descendants(matching: .any).matching(identifier: "early-bird-row").firstMatch
        XCTAssertTrue(festival.waitForExistence(timeout: 15), "The early-bird list is empty.")
        festival.tap()
        XCTAssertTrue(app.staticTexts["Public sale"].waitForExistence(timeout: 15), "The event page does not show the early window.")
        XCTAssertTrue(app.buttons["Sign in to join the list"].exists, "Signed out, the page should offer to sign in to join.")
        XCTAssertFalse(app.buttons["Buy tickets"].exists)
    }

    func testRegisteredAccountHasAPersonalPassQR() throws {
        app.tabBars.buttons["Account"].tap()
        let createTab = app.segmentedControls.buttons["Create account"]
        XCTAssertTrue(createTab.waitForExistence(timeout: 15))
        createTab.tap()
        type("QR Test", into: app.textFields["Name"])
        type("uitest-qr-\(Int(Date().timeIntervalSince1970))@example.com", into: app.textFields["E-mail"])
        type("Ui-test-pass-4821", into: app.secureTextFields["Password"])
        switchOn("I am of legal age (18 or over)")
        scrollTo(app.buttons["account-submit"]).tap()
        let preview = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Your code is'")).firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 20), "The confirmation step did not appear. On screen: \(onScreen())")
        let digits = preview.label.components(separatedBy: CharacterSet.decimalDigits.inverted).first { $0.count == 6 }
        type(try XCTUnwrap(digits), into: app.textFields["000000"])
        app.buttons["Confirm my account"].tap()
        let tasteStep = app.staticTexts["Tell us what you like"]
        let qrButton = app.buttons["account-pass-qr"]
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline && !tasteStep.exists && !qrButton.exists { usleep(300_000) }
        if tasteStep.exists { scrollTo(app.buttons["taste-skip"]).tap() }

        // Registered: the personal QR is one tap away, and says there is no pass yet.
        XCTAssertTrue(app.staticTexts["E-mail confirmed"].waitForExistence(timeout: 20), "The account was not confirmed. On screen: \(onScreen())")
        let name = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'QR Test'")).firstMatch
        XCTAssertTrue(name.exists, "The account name is not shown. On screen: \(onScreen())")
        XCTAssertTrue(scrollTo(qrButton).exists, "No pass QR on the account. On screen: \(onScreen())")
        qrButton.tap()
        XCTAssertTrue(app.staticTexts["No active pass yet"].waitForExistence(timeout: 15), "The pass QR did not load. On screen: \(onScreen())")
        app.buttons["Done"].tap()
    }

    func testMapPinOpensTheEventAndLegendFilters() throws {
        app.tabBars.buttons["Map"].tap()
        // Information-only listings (festivals worldwide) are on the map; tapping one opens it.
        let first = app.buttons.matching(identifier: "map-pin-discover").firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 20), "No information-only listing on the map. Were the discover listings published?")
        // Zoomed out, pins in busy regions overlap: tap one that no other pin covers.
        let pins = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'map-pin-'")).allElementsBoundByIndex
        let frames = pins.map(\.frame)
        let screen = app.windows.firstMatch.frame
        let free = pins.indices.first { i in
            pins[i].identifier == "map-pin-discover" && screen.contains(frames[i])
                && !frames.indices.contains { $0 != i && frames[$0].intersects(frames[i]) }
        }
        let pin = try XCTUnwrap(free.map { pins[$0] }, "Every information-only pin is covered by another one.")
        pin.tap()
        XCTAssertTrue(app.staticTexts["Not sold here. Tickets on the official site."].waitForExistence(timeout: 10), "Tapping a pin did not open the listing.")
        XCTAssertFalse(app.buttons["Buy tickets"].exists)
        app.buttons["Done"].tap()

        // The legend is also a filter: hiding festivals removes their pins.
        let festivals = app.buttons["Festivals"]
        XCTAssertTrue(festivals.waitForExistence(timeout: 5))
        festivals.tap()
        XCTAssertEqual(festivals.value as? String, "hidden")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS ', Festival, '")).firstMatch.exists, "Festival pins are still shown.")
        festivals.tap()
        XCTAssertEqual(festivals.value as? String, "shown")
    }

    func testEveryTabOpens() {
        for (tab, proof) in [("Map", "On sale here"), ("Passes", "One pass, events worldwide"), ("Tickets", "Your tickets"), ("Account", "Sign in with Apple")] {
            app.tabBars.buttons[tab].tap()
            let shown = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", proof)).firstMatch
            XCTAssertTrue(shown.waitForExistence(timeout: 20), "\(tab): '\(proof)' is not on screen.")
        }
    }

    /// List rows are created only when they come on screen: scroll until the element is there.
    private func scrollTo(_ element: XCUIElement) -> XCUIElement {
        for _ in 0..<6 where !(element.exists && element.isHittable) { app.swipeUp() }
        XCTAssertTrue(element.waitForExistence(timeout: 5), "Not on screen after scrolling: \(element)")
        return element
    }

    /// What the person would read right now; makes a failure explain itself.
    private func onScreen() -> String {
        let texts = app.staticTexts.allElementsBoundByIndex.prefix(25).map(\.label)
        let fields = (app.textFields.allElementsBoundByIndex + app.secureTextFields.allElementsBoundByIndex).map { "[\($0.value as? String ?? "")]" }
        return (texts + fields).joined(separator: " | ")
    }

    private func type(_ text: String, into field: XCUIElement) {
        XCTAssertTrue(field.waitForExistence(timeout: 10), "Missing field: \(field)")
        field.tap()
        field.typeText(text)
    }

    /// A SwiftUI toggle is one accessibility element; the control itself is nested inside it.
    private func switchOn(_ label: String) {
        let row = app.switches[label].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "Missing switch: \(label)")
        if (row.value as? String) == "1" { return }
        let inner = row.switches.firstMatch
        if inner.exists { inner.tap() } else { row.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap() }
        if (row.value as? String) != "1" { row.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap() }
    }
}
