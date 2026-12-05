import Foundation

// Shapes of the website's JSON API, field for field (website/shared/types.ts).
// JSON keys are snake_case; the decoder converts them (official_url -> officialUrl).

struct PassPlan: Codable, Identifiable {
    let id: String
    let name: String
    let months: Int
    /// Never expires (then `months` is a formality). Absent from older servers.
    var lifetime: Bool? = nil
    let price: Money?
    let eventsPerMonth: Int
    let purchasable: Bool

    var length: String { lifetime == true ? "For life" : "\(months) months" }
}

struct PassOffer: Codable {
    struct Coverage: Codable {
        let venues: Int
        let upcomingEvents: Int
    }
    let enabled: Bool
    let plans: [PassPlan]
    let coverage: Coverage
    let cancelHours: Int
}

struct MyPass: Codable {
    struct Plan: Codable { let id: String; let name: String; let months: Int; var lifetime: Bool? = nil }
    struct Usage: Codable, Identifiable {
        var id: String { month }
        let month: String
        let used: Int
        let remaining: Int
    }
    struct Reservation: Codable, Identifiable {
        struct EventInfo: Codable { let slug: String; let title: String; let date: String; let venue: String; let city: String }
        let id: String
        let event: EventInfo
        let ticketCode: String
        let status: String
        let cancellable: Bool
    }
    let plan: Plan
    let validFrom: String
    let validUntil: String
    let eventsPerMonth: Int
    let usage: [Usage]
    let reservations: [Reservation]

    /// "Valid for life" or "Valid until 5 Mar 2027".
    var validity: String { plan.lifetime == true ? "Valid for life" : "Valid until \(Format.day(String(validUntil.prefix(10))))" }
}

/// A pass holder's entry code for one event: works for under a minute, then a new one is fetched.
struct PassEntryCode: Codable {
    let code: String
    let validSeconds: Int
}

struct ReservationResult: Codable { let id: String }

/// The account's own live pass QR: staff scan it at the door to find the pass and the night's reservation.
struct PassCode: Codable {
    struct Info: Codable { let name: String; let lifetime: Bool; let validUntil: String }
    let code: String
    let validSeconds: Int
    let pass: Info?
}
