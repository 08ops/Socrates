import XCTest

/// The app finds Socrates on the network (the workflow runs it on the same Mac), pairs with the code Socrates
/// shows and opens the library. The workflow passes the code as TEST_RUNNER_PAIR_CODE.
final class PairingTests: XCTestCase {
    func testFindsPairsAndOpensTheLibrary() throws {
        let code = ProcessInfo.processInfo.environment["PAIR_CODE"] ?? ""
        XCTAssertEqual(code.count, 6, "no pairing code from the workflow")
        let app = XCUIApplication()
        app.launch()

        // One computer found: the app goes straight to it, and it asks for the code.
        let pair = app.webViews.buttons["Pair"]
        XCTAssertTrue(pair.waitForExistence(timeout: 30), "didn't reach the pairing page")
        snap(app, "2-pairing")
        let field = app.webViews.textFields.firstMatch
        field.tap()
        field.typeText(code)
        pair.tap()

        let library = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == 'Library'")).firstMatch
        XCTAssertTrue(library.waitForExistence(timeout: 30), "didn't open the library")
        sleep(2)
        snap(app, "3-library")

        // Paired for good: opened again, it goes straight to the library.
        app.terminate()
        app.launch()
        XCTAssertTrue(library.waitForExistence(timeout: 30), "the pairing wasn't kept")
        XCTAssertFalse(app.webViews.buttons["Pair"].exists)
        snap(app, "4-reopened")
    }

    private func snap(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
