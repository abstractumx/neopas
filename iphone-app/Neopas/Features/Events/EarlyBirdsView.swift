import SwiftUI

/// Festivals that sell early-bird tickets to the people on their list before the public sale.
struct EarlyBirdsView: View {
    @Environment(AppSession.self) private var session
    @State var events: [Event]

    var body: some View {
        List {
            Section {
                ForEach(events) { event in
                    NavigationLink(value: event) { row(event) }
                        .accessibilityIdentifier("early-bird-row")
                }
            } footer: {
                Text("Open a festival and join its list to buy early-bird tickets before the public sale. Joining is free and you can leave any time. Pass holders have early access without joining. Times are the venue's local time.")
            }
        }
        .navigationTitle("Early birds")
        .refreshable { await reload() }
        .task { await reload() }
        .overlay {
            if events.isEmpty {
                ContentUnavailableView("No early birds right now", systemImage: "bird",
                                       description: Text("Festivals with an early sale appear here."))
            }
        }
    }

    private func row(_ event: Event) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(event.title).font(.headline)
            Group {
                Label(Format.day(event.date, to: event.endDate), systemImage: "calendar")
                Label("\(event.venue.name) · \(event.venue.city)", systemImage: "mappin.and.ellipse")
                if let early = event.earlyAccess {
                    let zone = event.venue.timezone
                    if early.phase == "early" {
                        Label("On sale now for the list · public sale \(Format.moment(early.publicSaleAt, timezone: zone))", systemImage: "bird")
                    } else {
                        Label("The list buys from \(Format.moment(early.opensAt, timezone: zone))", systemImage: "bird")
                    }
                }
            }
            .font(.subheadline)
            .imageScale(.small)
            .foregroundStyle(.secondary)
            if session.holdsPass {
                Label("Included with your pass", systemImage: "checkmark.circle.fill").font(.subheadline).imageScale(.small).foregroundStyle(.green)
            } else if session.earlyBirds.contains(event.slug) {
                Label("You are on the list", systemImage: "checkmark.circle.fill").font(.subheadline).imageScale(.small).foregroundStyle(.green)
            }
        }
        .padding(.vertical, 4)
    }

    private func reload() async {
        if let found: [Event] = try? await session.api.get("/api/v1/early-birds") { events = found }
    }
}
