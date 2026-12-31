import Foundation

/// Compiled with App/MousseAnswer.swift alone and run on the Mac (.github/workflows/ci.yml): the app has no test target.
@main
struct MousseAnswerTests {
    static func main() throws {
        // An object reaches the page as it came, with a null in it as one.
        let object = try mousseAnswer(#"{"conversationId":"c1","under":null}"#)
        check(object?["conversationId"] as? String == "c1" && object?["under"] is NSNull, "an object")
        let empty = try mousseAnswer("{}")
        check(empty?.isEmpty == true, "an empty object")
        // null is an answer, and no failure.
        let nothing = try mousseAnswer("null")
        check(nothing == nil, "null")
        // What can't be read is never taken for null.
        for reply in ["", "nul", "[]", #""null""#, "false", #"{"a":"#] {
            do {
                _ = try mousseAnswer(reply)
                check(false, "it took \(reply)")
            } catch {}
        }
        print("MousseAnswer: all checks passed")
    }

    private static func check(_ holds: Bool, _ what: String) {
        guard !holds else { return }
        print("MousseAnswer: failed: \(what)")
        exit(1)
    }
}
