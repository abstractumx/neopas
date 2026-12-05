import Foundation

// Shapes of the website's JSON API, field for field (website/shared/types.ts).
// JSON keys are snake_case; the decoder converts them (official_url -> officialUrl).

struct CheckoutRequest: Encodable {
    let event: String
    let ticketType: String
    let quantity: Int
    let ageConfirmed: Bool
}

struct Checkout: Codable {
    let url: String
    /// Stripe's id for this payment page (`cs_…`): the order it becomes carries it as `paymentRef`.
    let sessionId: String?
}

/// Which ways to pay the site offers right now (`GET /api/v1/payments`).
struct PaymentMethods: Codable {
    struct ApplePay: Codable {
        let merchantId: String
        let merchantCountry: String
        let publishableKey: String
    }
    let checkoutPage: Bool
    let applePay: ApplePay?
}

/// A payment prepared for Apple Pay: the seats are held until `expiresAt`.
struct ApplePayOrder: Codable {
    let paymentIntent: String
    let clientSecret: String
    let amount: Money
    let label: String
    let merchantId: String
    let merchantCountry: String
    let publishableKey: String
    let expiresAt: String
}

struct MyOrder: Codable, Identifiable {
    struct EventInfo: Codable {
        let slug: String
        let title: String
        let date: String
        let endDate: String?
        let doors: String?
        let venue: String
        let city: String
        let past: Bool
    }
    struct Ticket: Codable, Identifiable {
        var id: String { code }
        let code: String
        let status: String
        /// An entry reserved with a pass: no fixed QR, only the live code works at the door.
        let passEntry: Bool
    }
    var id: String { orderId }
    let orderId: String
    /// The Stripe payment the order came from: the payment page's `sessionId` or the Apple Pay
    /// `paymentIntent`. Lets the app show the new tickets right after paying. Absent from older servers.
    let paymentRef: String?
    let quantity: Int
    let amount: Money
    let ticketName: String
    let event: EventInfo
    let tickets: [Ticket]
}
