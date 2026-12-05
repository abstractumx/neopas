import XCTest

/// Walks the app the way a new customer would, against the site the app is pointed at (the local
/// preview, which must be running). Run it from Xcode (Product → Test) or with `xcodebuild test`.
///
/// Sign in with Apple and the Apple Pay sheet need a real person, so signed-in checks use the
/// development server's test sign-in (launch argument `-uiTestSignIn YES`), which production refuses.
final class SmokeTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() {
        continueAfterFailure = false
    }

    /// Starts the app signed out, or signed in as a new account that may buy.
    private func launch(signedIn: Bool = false, name: String? = nil) {
        app.launchArguments = ["-uiTestReset", "YES"]   // start from no saved session
        if signedIn { app.launchArguments += ["-uiTestSignIn", "YES"] + (name.map { ["-uiTestName", $0] } ?? []) }
        app.launch()
    }

    func testSignedOutSeesOnlyAppleAndCannotBuy() throws {
        launch()
        let row = app.descendants(matching: .any).matching(identifier: "event-row").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "The events list did not load. Is the site running?")
        row.tap()
        XCTAssertTrue(app.staticTexts["Tickets"].waitForExistence(timeout: 10), "The event page did not open.")
        let toAccount = scrollTo(app.buttons["Sign in or create account"])
        XCTAssertFalse(app.buttons["Buy tickets"].exists)
        toAccount.tap()

        // The only way in is Apple: no e-mail, no password, no confirmation code.
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Apple'")).firstMatch.waitForExistence(timeout: 10),
                      "No Sign in with Apple. On screen: \(onScreen())")
        XCTAssertFalse(app.textFields["E-mail"].exists, "The e-mail form is still there.")
        XCTAssertFalse(app.secureTextFields["Password"].exists, "The password field is still there.")
    }

    func testSignedInBuyerReachesPayment() throws {
        launch(signedIn: true)
        let row = app.descendants(matching: .any).matching(identifier: "event-row").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "The events list did not load. Is the site running?")
        row.tap()
        XCTAssertTrue(app.staticTexts["Tickets"].waitForExistence(timeout: 10), "The event page did not open.")

        // Signed in and of age: buying leads to payment (or says payments are off).
        let buy = scrollTo(app.buttons.matching(NSPredicate(format: "label IN {'Buy tickets', 'Pay by card'}")).firstMatch)
        buy.tap()
        let stripePage = app.webViews.firstMatch
        let refusal = app.staticTexts.containing(NSPredicate(format: "label CONTAINS[c] 'not configured' OR label CONTAINS[c] 'not available' OR label CONTAINS[c] 'not set up' OR label CONTAINS[c] 'not on sale'")).firstMatch
        let payDeadline = Date().addingTimeInterval(25)
        while Date() < payDeadline && !stripePage.exists && !refusal.exists { usleep(300_000) }
        XCTAssertTrue(stripePage.exists || refusal.exists, "Buying neither opened the payment page nor explained why not. On screen: \(onScreen())")
        if stripePage.exists {
            XCTContext.runActivity(named: "Stripe's payment page opened") { _ in }
            app.buttons["Done"].firstMatch.tap()   // close the browser view; paying is a manual step
            // Closed without paying: no confirmation opens, and the page says nothing was charged.
            let note = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'nothing was charged'")).firstMatch
            XCTAssertTrue(note.waitForExistence(timeout: 20), "No word after closing the payment page. On screen: \(onScreen())")
        } else {
            XCTContext.runActivity(named: "Payments are off: \(refusal.label)") { _ in }
        }

        // Tickets tab answers for a signed-in account.
        app.tabBars.buttons["Tickets"].tap()
        XCTAssertTrue(app.staticTexts["No tickets yet"].waitForExistence(timeout: 15))
    }

    /// The early-bird festivals open from the Events tab; a signed-out visitor is asked to sign in to join.
    func testEarlyBirdsOpen() throws {
        launch()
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
        launch(signedIn: true, name: "QR Test")
        app.tabBars.buttons["Account"].tap()
        let tasteStep = app.staticTexts["Tell us what you like"]
        let verified = app.staticTexts["Account verified"]
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline && !tasteStep.exists && !verified.exists { usleep(300_000) }
        if tasteStep.exists { scrollTo(app.buttons["taste-skip"]).tap() }

        // Registered: the personal QR is one tap away, and says there is no pass yet.
        XCTAssertTrue(verified.waitForExistence(timeout: 20), "The account is not shown. On screen: \(onScreen())")
        let name = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'QR Test'")).firstMatch
        XCTAssertTrue(name.exists, "The account name is not shown. On screen: \(onScreen())")
        let qrButton = app.buttons["account-pass-qr"]
        XCTAssertTrue(scrollTo(qrButton).exists, "No pass QR on the account. On screen: \(onScreen())")
        qrButton.tap()
        XCTAssertTrue(app.staticTexts["No active pass yet"].waitForExistence(timeout: 15), "The pass QR did not load. On screen: \(onScreen())")
        app.buttons["Done"].tap()
    }

    /// Apple requires deleting the account inside the app. (A test account has no Apple ID to confirm with.)
    func testAccountCanBeDeletedInTheApp() throws {
        launch(signedIn: true, name: "Delete Me")
        app.tabBars.buttons["Account"].tap()
        let tasteStep = app.staticTexts["Tell us what you like"]
        let verified = app.staticTexts["Account verified"]
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline && !tasteStep.exists && !verified.exists { usleep(300_000) }
        if tasteStep.exists { scrollTo(app.buttons["taste-skip"]).tap() }
        XCTAssertTrue(verified.waitForExistence(timeout: 20), "The account is not shown. On screen: \(onScreen())")

        scrollTo(app.buttons["delete-account"]).tap()
        let confirm = app.sheets.buttons["Delete my account"].firstMatch.exists ? app.sheets.buttons["Delete my account"].firstMatch
            : app.buttons.matching(NSPredicate(format: "label == 'Delete my account' AND identifier != 'delete-account'")).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "No confirmation before deleting. On screen: \(onScreen())")
        confirm.tap()

        // Deleted and signed out: back to Sign in with Apple, with a word about it.
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'Your account is deleted'")).firstMatch.waitForExistence(timeout: 15),
                      "No confirmation of the deletion. On screen: \(onScreen())")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Apple'")).firstMatch.exists, "Not signed out after deleting.")
    }

    func testMapPinOpensTheEventAndLegendFilters() throws {
        launch()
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

    /// A saved event stays on the phone and is found again under Saved, also after the app restarts;
    /// the search field narrows the list to what was typed.
    func testSavedEventsAndSearch() throws {
        launch()
        let rows = app.descendants(matching: .any).matching(NSPredicate(format: "identifier IN {'event-row', 'discover-row'}"))
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 20), "The events list did not load. Is the site running?")
        let name = try XCTUnwrap(rows.firstMatch.label.components(separatedBy: ", ").first, "The first row has no name.")

        // Save it with the bookmark on its page.
        rows.firstMatch.tap()
        let save = app.buttons["save-event"]
        XCTAssertTrue(save.waitForExistence(timeout: 10), "No bookmark on the event page. On screen: \(onScreen())")
        XCTAssertEqual(save.label, "Save")
        save.tap()
        XCTAssertEqual(save.label, "Remove from saved")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Saved shows that event and nothing else.
        let savedSwitch = app.buttons["saved-filter"]
        XCTAssertTrue(savedSwitch.waitForExistence(timeout: 10), "No Saved switch on the Events tab. On screen: \(onScreen())")
        savedSwitch.tap()
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10), "The saved event is not listed. On screen: \(onScreen())")
        XCTAssertEqual(rows.count, 1, "Saved should list one event.")
        XCTAssertTrue(rows.firstMatch.label.contains(name), "Saved lists another event: \(rows.firstMatch.label)")

        // It is kept on the phone: still there after the app is closed and opened again.
        app.terminate()
        app.launchArguments = []
        app.launch()
        XCTAssertTrue(savedSwitch.waitForExistence(timeout: 20))
        savedSwitch.tap()
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 20), "The saved event was lost when the app restarted. On screen: \(onScreen())")
        XCTAssertTrue(rows.firstMatch.label.contains(name))
        savedSwitch.tap()

        // Search: nonsense finds nothing and says so; the event's name finds the event.
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10), "No search field on the Events tab. On screen: \(onScreen())")
        search.tap()
        search.typeText("zzqqxx")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS[c] 'No Results'")).firstMatch.waitForExistence(timeout: 10),
                      "A search with no match should say so. On screen: \(onScreen())")
        XCTAssertEqual(rows.count, 0)
        search.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6) + name)
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10), "Searching for '\(name)' found nothing. On screen: \(onScreen())")
        XCTAssertTrue(rows.firstMatch.label.contains(name), "The search for '\(name)' lists \(rows.firstMatch.label) first.")
    }

    func testEveryTabOpens() {
        launch()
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
}
