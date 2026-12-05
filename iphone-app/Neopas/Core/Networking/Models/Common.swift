import Foundation

// Shapes of the website's JSON API, field for field (website/shared/types.ts).
// JSON keys are snake_case; the decoder converts them (official_url -> officialUrl).

struct Empty: Codable {}
struct Status: Codable { let status: String }
