import Foundation

/// A client's JSON reply for the page: an object, or nil for `null`, which is an answer too: "nothing is known of that".
/// Capacitor carries objects only, so nil goes as no data, and the page reads that as null again (src/ui/groups/native.ts).
/// Throws on a reply that is neither: one that can't be read must not pass for null.
func mousseAnswer(_ reply: String) throws -> [String: Any]? {
    let read = try JSONSerialization.jsonObject(with: Data(reply.utf8), options: .fragmentsAllowed)
    if read is NSNull { return nil }
    guard let object = read as? [String: Any] else { throw CocoaError(.propertyListReadCorrupt) }
    return object
}
