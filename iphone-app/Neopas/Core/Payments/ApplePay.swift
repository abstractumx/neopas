import PassKit
import StripeApplePay
import StripeCore

/// Pays one order with Apple Pay. The site creates the payment and holds the seats
/// (`POST /api/v1/checkout/apple-pay`); this shows Apple's sheet and lets Stripe confirm the
/// payment. Card details never reach the app or the site. The tickets are issued by the site
/// when Stripe tells it the money arrived, not by anything the app says.
@MainActor
final class ApplePayCheckout: NSObject, ApplePayContextDelegate {
    enum Outcome {
        case paid
        case cancelled
        case failed(String)
    }

    /// True when this iPhone can show the Apple Pay sheet (cards can also be added from the sheet).
    static var deviceCanPay: Bool { PKPaymentAuthorizationController.canMakePayments() }

    private var order: ApplePayOrder?
    private var waiting: CheckedContinuation<Outcome, Never>?

    func pay(_ order: ApplePayOrder) async -> Outcome {
        guard waiting == nil else { return .failed("A payment is already open.") }
        StripeAPI.defaultPublishableKey = order.publishableKey
        let request = StripeAPI.paymentRequest(
            withMerchantIdentifier: order.merchantId,
            country: order.merchantCountry,
            currency: order.amount.currency.uppercased()
        )
        request.paymentSummaryItems = [PKPaymentSummaryItem(label: order.label, amount: Self.decimal(order.amount))]
        guard let context = STPApplePayContext(paymentRequest: request, delegate: self) else {
            return .failed("Apple Pay is not available for this payment.")
        }
        self.order = order
        return await withCheckedContinuation { continuation in
            waiting = continuation
            context.presentApplePay()
        }
    }

    func applePayContext(_ context: STPApplePayContext, didCreatePaymentMethod paymentMethod: StripeAPI.PaymentMethod, paymentInformation: PKPayment) async throws -> String {
        guard let order else { throw APIError(code: "no_order", message: "The order was lost. Try again.", status: 0) }
        return order.clientSecret
    }

    func applePayContext(_ context: STPApplePayContext, didCompleteWith status: STPApplePayContext.PaymentStatus, error: Error?) {
        let outcome: Outcome
        switch status {
        case .success: outcome = .paid
        case .userCancellation: outcome = .cancelled
        case .error: outcome = .failed(error?.localizedDescription ?? "The payment did not go through. You were not charged.")
        @unknown default: outcome = .failed("The payment did not go through.")
        }
        order = nil
        waiting?.resume(returning: outcome)
        waiting = nil
    }

    /// Minor units to the decimal amount Apple Pay shows (1500 EUR cents → 15.00, 1500 JPY → 1500).
    static func decimal(_ money: Money) -> NSDecimalNumber {
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.currencyCode = money.currency.uppercased()
        return NSDecimalNumber(mantissa: UInt64(max(0, money.amount)), exponent: -Int16(f.maximumFractionDigits), isNegative: false)
    }
}
