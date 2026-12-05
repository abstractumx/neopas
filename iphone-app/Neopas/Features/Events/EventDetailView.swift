import PassKit
import SwiftUI

/// One event: what it is, who goes, the tickets on sale, a festival's early-bird list, and buying
/// (payment by Apple Pay or on Stripe's page), ending on the tickets' QR codes.
struct EventDetailView: View {
    /// A payment to confirm: what to wait for, and the orders the account had before it.
    struct Confirmation: Identifiable {
        let paymentRef: String
        let known: Set<String>
        var id: String { paymentRef }
    }

    @Environment(AppSession.self) private var session
    @Environment(SavedStore.self) private var saved
    @State var event: Event
    @State private var typeId: String?
    @State private var quantity = 1
    @State private var ageConfirmed = false
    @State private var busy = false
    @State private var message: String?
    @State private var failed = false
    @State private var payment: WebPage?
    @State private var showAccount = false
    @Environment(\.colorScheme) private var scheme
    @State private var applePayOffered = false
    @State private var applePay = ApplePayCheckout()
    /// An unpaid Apple Pay order for the current selection, reused if the sheet is closed and reopened
    /// so the same seats are not held twice.
    @State private var pending: (key: String, order: ApplePayOrder)?

    @State private var listError: String?
    /// The payment page that is open (its Stripe id) and the orders from before it.
    @State private var checkout: Confirmation?
    @State private var confirmation: Confirmation?

    private var selected: TicketType? {
        event.ticketTypes.first { $0.id == typeId && $0.canBeBought } ?? event.ticketTypes.first(where: \.canBeBought)
    }
    /// A festival's early window while it still matters: before the public sale.
    private var early: EarlyAccess? {
        guard let access = event.earlyAccess, access.phase != "public", !event.past else { return nil }
        return access
    }
    private var zone: String { event.venue.timezone }

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(event.title).font(.title2.bold())
                    Group {
                        Label(Format.day(event.date, to: event.endDate), systemImage: "calendar")
                        if let doors = event.doors, !doors.isEmpty { Label("Doors \(doors)", systemImage: "clock") }
                        Label("\(event.venue.name) · \(Format.place(event.venue.city, event.venue.country))", systemImage: "mappin.and.ellipse")
                        Label("Minimum age \(event.minAge). Bring a valid ID.", systemImage: "person.text.rectangle")
                    }
                    .font(.subheadline)
                    .imageScale(.small)
                    .foregroundStyle(.secondary)
                    let reasons = session.reasons(for: event.slug)
                    if !reasons.isEmpty {
                        Label("Matches \(Format.reasons(reasons))", systemImage: "sparkles")
                            .font(.subheadline).imageScale(.small).foregroundStyle(Color.accentColor)
                    }
                }
                .padding(.vertical, 4)
            }
            earlyBirds
            if !event.lineup.isEmpty { Section("Line-up") { Text(event.lineup) } }
            if !event.description.isEmpty { Section("About") { Text(event.description) } }
            crowd
            if !event.venue.address.isEmpty { Section("Where") { Label(event.venue.address, systemImage: "map") } }

            Section("Tickets") {
                ForEach(event.ticketTypes) { type in
                    Button { typeId = type.id; quantity = 1 } label: {
                        HStack {
                            Image(systemName: selected?.id == type.id ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(selected?.id == type.id ? Color.accentColor : Color.secondary)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(type.name).foregroundStyle(Color.primary)
                                if let note = note(type) { Text(note).font(.caption).foregroundStyle(.secondary) }
                            }
                            Spacer()
                            Text(type.remaining > 0 ? Format.money(type.price) : "Sold out").foregroundStyle(.secondary)
                        }
                    }
                    .disabled(!type.canBeBought || !session.canBuy)
                }
            }
            buying
            if let message { Section { Notice(text: message, error: failed) } }
        }
        .navigationTitle(event.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { SaveButton(isSaved: saved.has(event)) { saved.toggle(event) } }
        }
        .sheet(item: $payment, onDismiss: { Task { await reload(); await afterPaymentPage() } }) { SafariView(url: $0.url).ignoresSafeArea() }
        .sheet(item: $confirmation) { PurchaseConfirmationView(paymentRef: $0.paymentRef, eventSlug: event.slug, eventTitle: event.title, known: $0.known) }
        .sheet(isPresented: $showAccount) { AccountView(asSheet: true) }
        .task { await reload() }
    }

    /// Nothing looks purchasable before the visitor has an account that may buy.
    @ViewBuilder private var buying: some View {
        if event.past {
            Section { Notice(text: "This event is over.") }
        } else if !session.isSignedIn {
            Section {
                ActionButton(title: "Sign in or create account", systemImage: "person.crop.circle") { showAccount = true }.buttonRow()
            } footer: {
                Text("Sign in with Apple to buy tickets: no password, no e-mails.")
            }
        } else if !session.canBuy {
            Section {
                ActionButton(title: "Finish setting up my account", systemImage: "person.crop.circle.badge.checkmark") { showAccount = true }.buttonRow()
            } footer: {
                Text("Confirm that you are of legal age to buy tickets.")
            }
        } else if let early, early.phase == "upcoming" {
            Section {
                Notice(text: "Tickets are not on sale yet. People on the early-bird list can buy from \(Format.moment(early.opensAt, timezone: zone)), everyone from \(Format.moment(early.publicSaleAt, timezone: zone)).")
            }
        } else if let early, !session.hasEarlyAccess(to: event.slug) {
            Section {
                Notice(text: "Early-bird tickets are on sale now for people on the list. Join the list above to buy, or wait for the public sale on \(Format.moment(early.publicSaleAt, timezone: zone)).")
            }
        } else if let type = selected {
            Section {
                Stepper("Quantity: \(quantity)", value: $quantity, in: 1...max(1, min(10, type.remaining)))
                if event.minAge > 18 {
                    Toggle("I am \(event.minAge) or older", isOn: $ageConfirmed)
                }
                LabeledContent("Total") { Text(Format.money(type.price, times: quantity)).font(.headline).foregroundStyle(Color.primary) }
            }
            Section {
                VStack(spacing: 12) {
                    if applePayOffered {
                        PayWithApplePayButton(.buy) { Task { await buyWithApplePay(type) } }
                            .payWithApplePayButtonStyle(scheme == .dark ? .white : .black)
                            .frame(height: 50)
                            .clipShape(RoundedRectangle(cornerRadius: 12))
                            .disabled(busy)
                            .id(scheme)
                        ActionButton(title: "Pay by card", systemImage: "creditcard", prominent: false, busy: busy) { Task { await buy(type) } }
                    } else {
                        ActionButton(title: "Buy tickets", systemImage: "creditcard", busy: busy) { Task { await buy(type) } }
                    }
                    if event.pass.accepted && event.pass.seatsRemaining > 0 {
                        ActionButton(title: "Reserve with my pass", systemImage: "wallet.pass", prominent: false, busy: busy) { Task { await reserve() } }
                    }
                }
                .buttonRow()
            } footer: {
                Text("Secure payment by Stripe. Your tickets' QR codes appear as soon as you have paid, and stay in the Tickets tab.")
            }
        } else {
            Section { Notice(text: "Sold out.") }
        }
    }

    /// A festival's early-bird list: when it opens, and joining or leaving it.
    @ViewBuilder private var earlyBirds: some View {
        if let early {
            Section {
                LabeledContent("Early birds", value: early.phase == "early" ? "On sale now" : Format.moment(early.opensAt, timezone: zone))
                LabeledContent("Public sale", value: Format.moment(early.publicSaleAt, timezone: zone))
                if session.holdsPass {
                    Label("Your pass gives you early access", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                } else if session.earlyBirds.contains(event.slug) {
                    Label("You are on the list", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    Button(role: .destructive) { Task { await setList(false) } } label: { Label("Leave the list", systemImage: "minus.circle") }
                        .disabled(busy)
                } else if session.canBuy {
                    Button { Task { await setList(true) } } label: { Label("Join the early-bird list", systemImage: "bird") }
                        .disabled(busy)
                } else {
                    Button { showAccount = true } label: {
                        Label(session.isSignedIn ? "Finish setting up my account to join" : "Sign in to join the list", systemImage: "person.crop.circle")
                    }
                }
                if let listError { Notice(text: listError, error: true) }
            } header: {
                Text("Early birds")
            } footer: {
                Text("People on the list buy early-bird tickets before the public sale. Joining is free and you can leave any time. Times are the venue's local time.")
            }
        }
    }

    /// Who the night is for: the organiser's words, or what buyers told us about themselves (never names).
    @ViewBuilder private var crowd: some View {
        if let audience = event.audience, audience.age != nil || !audience.genres.isEmpty || audience.style?.isEmpty == false {
            let fromBuyers = audience.source == "buyers"
            Section {
                if let age = audience.age { LabeledContent("Age", value: (fromBuyers ? "Mostly " : "") + Format.ages(age)) }
                if !audience.genres.isEmpty { LabeledContent("Music", value: audience.genres.joined(separator: ", ")) }
                if let style = audience.style, !style.isEmpty { Text(style) }
            } header: {
                Text("The crowd")
            } footer: {
                Text((fromBuyers ? "From what people who bought tickets told us about themselves, without names." : "According to the organiser.")
                     + " For information only: everyone aged \(event.minAge) or over is welcome.")
            }
        }
    }

    /// The small line under a ticket type: who it is for, or when it goes on sale.
    private func note(_ type: TicketType) -> String? {
        guard type.remaining > 0 else { return nil }
        if type.onSale == false, let access = event.earlyAccess {
            let from = type.isEarlyBird ? access.opensAt : access.publicSaleAt
            return "On sale from \(Format.moment(from, timezone: zone))"
        }
        if type.onSale == false { return "Not on sale yet" }
        if type.isEarlyBird, early != nil { return "Early bird: for people on the list" }
        return type.isEarlyBird ? "Early bird" : nil
    }

    private func setList(_ joined: Bool) async {
        busy = true
        defer { busy = false }
        do {
            try await session.setEarlyBird(event.slug, joined: joined)
            listError = nil
            await reload()
        } catch {
            listError = error.localizedDescription
        }
    }

    private func reload() async {
        if let fresh: Event = try? await session.api.get("/api/v1/events/\(event.slug)") { event = fresh }
        if ApplePayCheckout.deviceCanPay, let methods: PaymentMethods = try? await session.api.get("/api/v1/payments") {
            applePayOffered = methods.applePay != nil
        }
    }

    private func buyWithApplePay(_ type: TicketType) async {
        if event.minAge > 18 && !ageConfirmed { return show("Confirm your age to continue.", failed: true) }
        busy = true
        defer { busy = false }
        do {
            let key = "\(type.id)x\(quantity)"
            let order: ApplePayOrder
            if let kept = pending, kept.key == key, let until = ISO8601DateFormatter.flexible(kept.order.expiresAt), until.timeIntervalSinceNow > 60 {
                order = kept.order
            } else {
                let body = CheckoutRequest(event: event.slug, ticketType: type.id, quantity: quantity, ageConfirmed: ageConfirmed)
                order = try await session.api.post("/api/v1/checkout/apple-pay", body: body)
                pending = (key, order)
            }
            message = nil
            let known = await knownOrders()
            switch await applePay.pay(order) {
            case .paid:
                pending = nil
                confirmation = Confirmation(paymentRef: order.paymentIntent, known: known)
                await reload()
            case .cancelled:
                break
            case .failed(let why):
                pending = nil
                show(why, failed: true)
            }
        } catch {
            show(error.localizedDescription, failed: true)
        }
    }

    private func buy(_ type: TicketType) async {
        if event.minAge > 18 && !ageConfirmed { return show("Confirm your age to continue.", failed: true) }
        busy = true
        defer { busy = false }
        do {
            let body = CheckoutRequest(event: event.slug, ticketType: type.id, quantity: quantity, ageConfirmed: ageConfirmed)
            let page: Checkout = try await session.api.post("/api/v1/checkout", body: body)
            guard let url = URL(string: page.url), url.scheme == "https" else { return show("The payment page could not be opened.", failed: true) }
            message = nil
            checkout = nil
            if let id = page.sessionId { checkout = Confirmation(paymentRef: id, known: await knownOrders()) }
            payment = WebPage(url: url)
        } catch {
            show(error.localizedDescription, failed: true)
        }
    }

    /// The payment page was closed. Paid: Stripe tells the site within seconds and the QR codes open.
    /// Closed without paying: nothing opens, and nothing was charged.
    private func afterPaymentPage() async {
        guard let open = checkout else { return }
        checkout = nil
        for _ in 0..<6 {
            if let orders: [MyOrder] = try? await session.api.get("/api/v1/me/tickets"),
               orders.contains(where: { $0.paymentRef == open.paymentRef || ($0.paymentRef == nil && $0.event.slug == event.slug && !open.known.contains($0.orderId)) }) {
                confirmation = open
                return
            }
            try? await Task.sleep(for: .seconds(1.5))
        }
        show("If you paid, your tickets' QR codes appear in the Tickets tab in a moment. If you closed the page before paying, nothing was charged.", failed: false)
    }

    /// The account's orders right now, to tell a new one apart (servers without `paymentRef`).
    private func knownOrders() async -> Set<String> {
        let orders: [MyOrder] = (try? await session.api.get("/api/v1/me/tickets")) ?? []
        return Set(orders.map(\.orderId))
    }

    private func reserve() async {
        busy = true
        defer { busy = false }
        struct Body: Encodable { let ageConfirmed: Bool }
        do {
            let _: ReservationResult = try await session.api.post("/api/v1/events/\(event.slug)/pass-reservation", body: Body(ageConfirmed: ageConfirmed))
            show("Reserved with your pass. Open the entry code from the Tickets tab at the door.", failed: false)
            await reload()
        } catch {
            show(error.localizedDescription, failed: true)
        }
    }

    private func show(_ text: String, failed: Bool) {
        message = text
        self.failed = failed
    }
}

extension ISO8601DateFormatter {
    /// Reads a server timestamp with or without fractional seconds.
    static func flexible(_ text: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: text) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: text)
    }
}
