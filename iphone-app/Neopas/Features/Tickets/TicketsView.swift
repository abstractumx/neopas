import SwiftUI

/// Everything the signed-in person bought or reserved, with the code to show at the door.
struct TicketsView: View {
    @Environment(AppSession.self) private var session
    @State private var orders: [MyOrder] = []
    @State private var error: String?
    @State private var loaded = false
    @State private var offline = false
    @State private var showAccount = false
    @State private var entry: MyOrder?

    var body: some View {
        NavigationStack {
            Group {
                if !session.isSignedIn {
                    ContentUnavailableView {
                        Label("Your tickets", systemImage: "ticket")
                    } description: {
                        Text("Sign in to see the tickets you bought.")
                    } actions: {
                        Button("Sign in or create account") { showAccount = true }.buttonStyle(.borderedProminent)
                    }
                } else if loaded && orders.isEmpty && error == nil {
                    ContentUnavailableView("No tickets yet", systemImage: "ticket",
                                           description: Text("Tickets you buy appear here, ready to show at the door."))
                } else {
                    List {
                        if let error { Section { Notice(text: error, error: true) } }
                        if offline {
                            Section { Notice(text: "No connection: showing the tickets saved on this phone. Pass entry codes need a connection.") }
                        }
                        ForEach(orders) { order in section(order) }
                    }
                }
            }
            .navigationTitle("Tickets")
            .refreshable { await load() }
            .task(id: session.user?.id) { await load() }
            .onChange(of: session.wake) { Task { await load() } }
            .sheet(isPresented: $showAccount) { AccountView(asSheet: true) }
            .fullScreenCover(item: $entry) { order in EntryCodeView(eventSlug: order.event.slug, title: order.event.title) }
        }
    }

    private func section(_ order: MyOrder) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(order.event.title).font(.headline)
                Group {
                    Label("\(order.event.venue) · \(order.event.city)", systemImage: "mappin.and.ellipse")
                    Label(order.ticketName, systemImage: "ticket")
                }
                .font(.subheadline)
                .imageScale(.small)
                .foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
            ForEach(order.tickets) { ticket in
                if ticket.status == "used" {
                    Label("Used", systemImage: "checkmark.circle").foregroundStyle(.secondary)
                } else if ticket.passEntry {
                    // A pass entry has no fixed QR: the live code is opened at the door.
                    if order.event.past {
                        Label("Not used", systemImage: "xmark.circle").foregroundStyle(.secondary)
                    } else {
                        Button { entry = order } label: { Label("Show entry code", systemImage: "qrcode.viewfinder") }
                    }
                } else if let image = Format.qr(ticket.code) {
                    VStack(spacing: 8) {
                        Image(uiImage: image).interpolation(.none).resizable().scaledToFit()
                            .padding(12).background(Color.white, in: RoundedRectangle(cornerRadius: 12)).frame(maxWidth: 260)
                            .accessibilityLabel("QR code of ticket \(ticket.code)")
                        Text(ticket.code).font(.footnote.monospaced()).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                }
            }
        } header: {
            Text(Format.day(order.event.date, to: order.event.endDate) + (order.event.past ? " · Past" : ""))
        } footer: {
            if order.tickets.contains(where: { $0.passEntry && $0.status != "used" }) && !order.event.past {
                Text("Pass entry. The code works on the day of the event, at the door.")
            }
        }
    }

    private func load() async {
        guard let userId = session.user?.id else { orders = []; return }
        // What this phone already has, shown at once and without a connection.
        let saved = LocalStore.shared.orders(for: userId)
        if orders.isEmpty || orders.first.map({ o in !saved.contains { $0.orderId == o.orderId } }) == true { orders = saved }
        do {
            let fresh: [MyOrder] = try await session.api.get("/api/v1/me/tickets")
            orders = fresh
            LocalStore.shared.save(fresh, for: userId)
            error = nil
            offline = false
        } catch let failure as APIError where failure.status == 0 && !orders.isEmpty {
            error = nil
            offline = true
        } catch {
            self.error = error.localizedDescription
        }
        loaded = true
    }
}
