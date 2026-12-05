import SwiftUI

/// The passes on offer and, for a holder, their own pass: validity, monthly use, reservations.
struct PassesView: View {
    @Environment(AppSession.self) private var session
    @State private var offer: PassOffer?
    @State private var mine: MyPass?
    @State private var error: String?
    @State private var busyPlan: String?
    @State private var payment: WebPage?
    @State private var showAccount = false
    @State private var showQR = false

    var body: some View {
        NavigationStack {
            List {
                if let error { Section { Notice(text: error, error: true) } }
                if let mine { myPass(mine) }
                if let offer {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Label("One pass, events worldwide", systemImage: "wallet.pass").font(.headline)
                            Text("Reserve entry at \(offer.coverage.venues) venues, \(offer.coverage.upcomingEvents) upcoming events. Reservations can be cancelled until \(offer.cancelHours) hours before doors.")
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 4)
                        if !offer.enabled { Notice(text: "Passes are not on sale yet.") }
                    }
                    ForEach(offer.plans) { plan in
                        Section {
                            LabeledContent {
                                Text(plan.price.map { Format.money($0) } ?? "Price to come")
                            } label: {
                                Text(plan.name).font(.headline)
                                Text("\(plan.length) · up to \(plan.eventsPerMonth) events a month")
                            }
                            if plan.purchasable && mine == nil {
                                Button {
                                    if session.canBuy { Task { await buy(plan) } } else { showAccount = true }
                                } label: {
                                    if busyPlan == plan.id {
                                        ProgressView()
                                    } else {
                                        Label(session.canBuy ? "Buy this pass" : "Sign in to buy", systemImage: session.canBuy ? "creditcard" : "person.crop.circle")
                                    }
                                }
                                .disabled(busyPlan != nil)
                            }
                        }
                    }
                } else if error == nil {
                    ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
                }
            }
            .navigationTitle("Passes")
            .refreshable { await load() }
            .task(id: session.user?.id) { await load() }
            .onChange(of: session.wake) { Task { await load() } }
            .sheet(item: $payment, onDismiss: { Task { await load() } }) { SafariView(url: $0.url).ignoresSafeArea() }
            .sheet(isPresented: $showAccount) { AccountView(asSheet: true) }
            .fullScreenCover(isPresented: $showQR) { EntryCodeView(holderTitle: "My pass QR") }
        }
    }

    @ViewBuilder private func myPass(_ pass: MyPass) -> some View {
        Section("Your pass") {
            LabeledContent {
                Text(pass.validity)
            } label: {
                Label(pass.plan.name, systemImage: "checkmark.seal.fill")
            }
            Button { showQR = true } label: { Label("Show my pass QR at the door", systemImage: "qrcode") }
                .accessibilityIdentifier("show-pass-qr")
            ForEach(pass.usage) { month in
                LabeledContent(month.month, value: "\(month.used) used · \(month.remaining) left")
            }
        }
        if !pass.reservations.isEmpty {
            Section {
                ForEach(pass.reservations) { reservation in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(reservation.event.title)
                            Text("\(Format.day(reservation.event.date)) · \(reservation.event.venue)").font(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if reservation.cancellable {
                            Button("Cancel", role: .destructive) { Task { await cancel(reservation) } }.buttonStyle(.borderless)
                        }
                    }
                }
            } header: {
                Text("Reservations")
            } footer: {
                Text("At the door, show your pass QR (above) or the reservation's entry code in the Tickets tab.")
            }
        }
    }

    private func load() async {
        do {
            offer = try await session.api.get("/api/v1/passes")
            if let userId = session.user?.id {
                mine = try await session.api.get("/api/v1/me/pass")
                LocalStore.shared.save(mine, for: userId)
            } else {
                mine = nil
            }
            error = nil
        } catch {
            // No connection: show the pass saved on this phone.
            mine = session.user.flatMap { LocalStore.shared.pass(for: $0.id) }
            self.error = error.localizedDescription
        }
    }

    private func buy(_ plan: PassPlan) async {
        struct Body: Encodable { let plan: String }
        busyPlan = plan.id
        defer { busyPlan = nil }
        do {
            let checkout: Checkout = try await session.api.post("/api/v1/passes/checkout", body: Body(plan: plan.id))
            if let url = URL(string: checkout.url), url.scheme == "https" { payment = WebPage(url: url) }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func cancel(_ reservation: MyPass.Reservation) async {
        do {
            let _: Status = try await session.api.delete("/api/v1/events/\(reservation.event.slug)/pass-reservation")
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
