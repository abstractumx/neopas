import Foundation
import Observation

/// The events a person saved to find again. Kept on this phone only: never sent to the site, and not
/// tied to an account, so saving works signed out. Each one is remembered by kind and slug.
@MainActor
@Observable
final class SavedStore {
    private static let defaultsKey = "savedEvents"
    private(set) var keys: Set<String>

    init() {
        #if DEBUG
        // Automated checks start with nothing saved: launch argument `-uiTestReset YES`.
        if UserDefaults.standard.bool(forKey: "uiTestReset") { UserDefaults.standard.removeObject(forKey: Self.defaultsKey) }
        #endif
        keys = Set(UserDefaults.standard.stringArray(forKey: Self.defaultsKey) ?? [])
    }

    func has(_ event: Event) -> Bool { keys.contains(Self.key(event)) }
    func has(_ listing: DiscoverListing) -> Bool { keys.contains(Self.key(listing)) }

    func toggle(_ event: Event) { toggle(Self.key(event)) }
    func toggle(_ listing: DiscoverListing) { toggle(Self.key(listing)) }

    /// Forgets every saved event (the account was deleted: nothing of the person stays on the phone).
    func clear() {
        keys = []
        UserDefaults.standard.removeObject(forKey: Self.defaultsKey)
    }

    private func toggle(_ key: String) {
        if keys.contains(key) { keys.remove(key) } else { keys.insert(key) }
        UserDefaults.standard.set(keys.sorted(), forKey: Self.defaultsKey)
    }

    // An event we sell and a listing we do not could share a slug: the kind keeps them apart.
    private static func key(_ event: Event) -> String { "event:\(event.slug)" }
    private static func key(_ listing: DiscoverListing) -> String { "discover:\(listing.slug)" }
}
