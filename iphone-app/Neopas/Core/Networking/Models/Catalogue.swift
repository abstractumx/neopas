import Foundation

// Shapes of the website's JSON API, field for field (website/shared/types.ts).
// JSON keys are snake_case; the decoder converts them (official_url -> officialUrl).

struct Money: Codable, Hashable {
    /// Integer minor units (cents for EUR, whole units for JPY).
    let amount: Int
    let currency: String
}

struct GeoPoint: Codable, Hashable {
    let latitude: Double
    let longitude: Double
}

struct Venue: Codable, Hashable {
    let slug: String
    let name: String
    let type: String
    let city: String
    let country: String
    let address: String
    let genres: String
    let timezone: String
    let location: GeoPoint?
    let passAccepted: Bool
}

struct TicketType: Codable, Hashable, Identifiable {
    let id: String
    let name: String
    let price: Money
    let capacity: Int
    let remaining: Int
    /// Sold first to people on the event's early-bird list. Absent from older servers.
    let earlyBird: Bool?
    /// False while the sale phase does not allow this type yet. Absent from older servers.
    let onSale: Bool?

    var isEarlyBird: Bool { earlyBird ?? false }
    var canBeBought: Bool { remaining > 0 && (onSale ?? true) }
}

/// A festival's early window: people on its list buy before the public sale.
struct EarlyAccess: Codable, Hashable {
    let opensAt: String
    let publicSaleAt: String
    /// "upcoming" (not open yet), "early" (open for the list), "public" (open for everyone).
    let phase: String
}

/// Who the night is for: the organiser's own words, or anonymous facts about people who bought.
struct Audience: Codable, Hashable {
    /// "organiser" or "buyers".
    let source: String
    let age: String?
    let genres: [String]
    let style: String?
}

struct Event: Codable, Hashable, Identifiable {
    struct PassInfo: Codable, Hashable {
        let accepted: Bool
        let seatsRemaining: Int
    }
    var id: String { slug }
    let slug: String
    let title: String
    let description: String
    let lineup: String
    let date: String
    let endDate: String?
    let doors: String?
    let minAge: Int
    let tonight: Bool
    let past: Bool
    let onSale: Bool
    let currency: String
    let venue: Venue
    let ticketTypes: [TicketType]
    let pass: PassInfo
    let earlyAccess: EarlyAccess?
    let audience: Audience?

    /// The lowest price that can be bought now; when nothing can, the lowest price of all.
    var cheapest: Money? {
        let open = ticketTypes.filter(\.canBeBought)
        return (open.isEmpty ? ticketTypes : open).map(\.price).min { $0.amount < $1.amount }
    }
}

/// An event the site does not sell: information and a link to the official site, nothing else.
struct DiscoverListing: Codable, Hashable, Identifiable {
    var id: String { slug }
    let slug: String
    let name: String
    let type: String
    let city: String
    let country: String
    let location: GeoPoint?
    let genres: String
    let date: String
    let endDate: String?
    let officialUrl: String
}
