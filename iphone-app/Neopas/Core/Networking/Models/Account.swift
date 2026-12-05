import Foundation

// Shapes of the website's JSON API, field for field (website/shared/types.ts).
// JSON keys are snake_case; the decoder converts them (official_url -> officialUrl).

struct User: Codable, Hashable {
    let id: String
    let email: String
    let name: String
    let emailVerified: Bool
    let ageConfirmed: Bool
    let marketingOptIn: Bool
    /// What the person told us they like. Absent from older servers.
    let profile: Profile?
}

/// Optional answers used to suggest events: never required, changeable in Account.
struct Profile: Codable, Hashable {
    static let ageGroups = ["18-24", "25-34", "35-44", "45+"]

    var genres: [String] = []
    var ageGroup: String?
    var nightTypes: [String] = []
    var cities: [String] = []
    var completed = false
}

/// What is sent when the profile is saved.
struct ProfileInput: Encodable {
    let genres: [String]
    let ageGroup: String?
    let nightTypes: [String]
    let cities: [String]

    // Written by hand so "no age group" is sent as null (the synthesised version leaves it out).
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(genres, forKey: .genres)
        try c.encode(ageGroup, forKey: .ageGroup)
        try c.encode(nightTypes, forKey: .nightTypes)
        try c.encode(cities, forKey: .cities)
    }
    private enum CodingKeys: String, CodingKey { case genres, ageGroup, nightTypes, cities }
}

/// The genres and cities the catalogue has, to choose from (`GET /api/v1/filters`).
struct CatalogueChoices: Decodable {
    struct Country: Decodable { let cities: [String] }
    let genres: [String]?
    let cities: [String]?
    let countries: [Country]?

    var allCities: [String] { cities ?? Array(Set((countries ?? []).flatMap(\.cities))).sorted() }
}

/// Events that fit the profile, best first, each with why ("genre", "city", "night_type", "age").
struct Recommendations: Codable {
    struct Item: Codable { let slug: String; let reasons: [String] }
    let events: [Item]
}

struct EarlyBirdList: Codable { let events: [String] }
struct EarlyBirdState: Codable { let joined: Bool }

struct SessionInfo: Codable {
    let token: String
    let user: User
}

struct SignupRequest: Encodable {
    let email: String
    let password: String
    let name: String
    let ageConfirmed: Bool
    let marketingOptIn: Bool
}

struct VerificationSent: Codable {
    let status: String
    /// Only from a development server with no e-mail provider connected.
    let previewCode: String?
}
