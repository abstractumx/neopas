import SwiftUI

/// Right after paying: waits for Stripe's confirmation to reach the site, then shows the new tickets'
/// QR codes. This is the ticket confirmation: NEOPAS sends no e-mail. The tickets are also saved on
/// the phone (Tickets tab, works offline) and on the account (they come back on a new phone).
struct PurchaseConfirmationView: View {
    /// The payment to wait for: a payment page's `sessionId` (`cs_…`) or an Apple Pay `paymentIntent` (`pi_…`).
    let paymentRef: String
    let eventSlug: String
    let eventTitle: String
    /// Orders the account had before this payment. Used only with a server that does not send `paymentRef` yet.
    var known: Set<String> = []

    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var order: MyOrder?
    @State private var waitedOut = false

    var body: some View {
        NavigationStack {
            List {
                if let order {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Label("Ticket confirmed", systemImage: "checkmark.seal.fill")
                                .font(.title2.bold()).foregroundStyle(.green)
                            Text(order.event.title).font(.headline)
                            Group {
                                Label(Format.day(order.event.date, to: order.event.endDate), systemImage: "calendar")
                                Label("\(order.event.venue) · \(order.event.city)", systemImage: "mappin.and.ellipse")
                                Label(order.quantity == 1 ? order.ticketName : "\(order.quantity) × \(order.ticketName)", systemImage: "ticket")
                            }
                            .font(.subheadline).imageScale(.small).foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 4)
                    }
                    ForEach(Array(order.tickets.enumerated()), id: \.element.id) { index, ticket in
                        Section {
                            TicketQR(code: ticket.code)
                        } header: {
                            if order.tickets.count > 1 { Text("Ticket \(index + 1) of \(order.tickets.count)") }
                        }
                    }
                    Section {
                        Text("Show this QR code at the door with a photo ID. It is saved in the Tickets tab, also without a connection, and on your account if you change phone.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                } else if waitedOut {
                    Section {
                        Notice(text: "Stripe has not confirmed this payment to us yet. If you paid, your tickets appear in the Tickets tab within a few minutes. If you closed the payment page before paying, nothing was charged.")
                        Button { Task { await wait() } } label: { Label("Check again", systemImage: "arrow.clockwise") }
                    }
                } else {
                    Section {
                        HStack(spacing: 12) {
                            ProgressView()
                            Text("Confirming your payment…")
                        }
                        .padding(.vertical, 8)
                    } footer: {
                        Text(eventTitle)
                    }
                }
            }
            .navigationTitle(order == nil ? "Payment" : "Your tickets")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } } }
            .task { await wait() }
        }
    }

    /// Asks for the account's orders until this payment's order is there (about 30 seconds at most).
    private func wait() async {
        waitedOut = false
        for attempt in 0..<20 {
            if let found = await find() {
                order = found
                return
            }
            if Task.isCancelled { return }
            try? await Task.sleep(for: .seconds(attempt < 5 ? 1 : 2))
        }
        waitedOut = true
    }

    private func find() async -> MyOrder? {
        guard let userId = session.user?.id, let orders: [MyOrder] = try? await session.api.get("/api/v1/me/tickets") else { return nil }
        let match = orders.first { $0.paymentRef == paymentRef }
            ?? orders.first { $0.paymentRef == nil && $0.event.slug == eventSlug && !known.contains($0.orderId) }
        if match != nil { LocalStore.shared.save(orders, for: userId) }
        return match
    }
}

/// A ticket's QR code and its code underneath, as staff scan it at the door.
struct TicketQR: View {
    let code: String

    var body: some View {
        if let image = Format.qr(code) {
            VStack(spacing: 8) {
                Image(uiImage: image).interpolation(.none).resizable().scaledToFit()
                    .padding(12).background(Color.white, in: RoundedRectangle(cornerRadius: 12)).frame(maxWidth: 260)
                    .accessibilityLabel("QR code of ticket \(code)")
                    .accessibilityIdentifier("ticket-qr")
                Text(code).font(.footnote.monospaced()).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
        }
    }
}
