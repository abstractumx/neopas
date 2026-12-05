import SwiftUI

/// Upcoming events on sale, with the same quick filters as the website, the way into the
/// early-bird festivals, and the events that fit what the person said they like.
struct EventsView: View {
    /// The way into the early-bird festivals, as a navigation value.
    private struct EarlyBirdsRoute: Hashable {}

    enum Filter: String, CaseIterable { case all = "All", tonight = "Tonight", clubs = "Clubs", festivals = "Festivals" }

    @Environment(AppSession.self) private var session
    @State private var filter = Filter.all
    @State private var events: [Event] = []
    @State private var next: String?
    @State private var loading = false
    @State private var error: String?
    /// Festivals whose early window has not turned into the public sale yet.
    @State private var early: [Event] = []
    @State private var forYou: [Event] = []

    private var showsEarly: Bool { !early.isEmpty && (filter == .all || filter == .festivals) }
    private var showsForYou: Bool { !forYou.isEmpty && filter == .all }

    var body: some View {
        NavigationStack {
            List {
                Picker("Show", selection: $filter) {
                    ForEach(Filter.allCases, id: \.self) { Text($0.rawValue) }
                }
                .pickerStyle(.segmented)
                .listRowSeparator(.hidden)

                if showsEarly {
                    // A value link like the event rows: a festival opened from the early-bird list then goes
                    // on top of it (a view link here would put the event underneath the list).
                    NavigationLink(value: EarlyBirdsRoute()) {
                        Label {
                            Text("Early birds").font(.headline)
                            Text(early.count == 1 ? "1 festival: buy before the public sale" : "\(early.count) festivals: buy before the public sale")
                                .font(.subheadline).foregroundStyle(.secondary)
                        } icon: {
                            Image(systemName: "bird")
                        }
                    }
                    .accessibilityIdentifier("early-birds-link")
                }
                if showsForYou {
                    Section("For you") {
                        ForEach(forYou) { event in
                            NavigationLink(value: event) { EventRow(event: event, reasons: session.reasons(for: event.slug)) }
                        }
                    }
                }

                if let error, events.isEmpty {
                    ContentUnavailableView {
                        Label("Events could not be loaded", systemImage: "wifi.exclamationmark")
                    } description: {
                        Text(error)
                    } actions: {
                        Button("Try again") { Task { await load(more: false) } }
                    }
                    .listRowSeparator(.hidden)
                } else if events.isEmpty && !loading {
                    ContentUnavailableView("No events on sale yet", systemImage: "calendar",
                                           description: Text("New dates appear here as soon as they go on sale."))
                        .listRowSeparator(.hidden)
                }
                Section {
                    ForEach(events) { event in
                        NavigationLink(value: event) { EventRow(event: event, reasons: session.reasons(for: event.slug)) }
                            .accessibilityIdentifier("event-row")
                            .task { if event.id == events.last?.id { await load(more: true) } }
                    }
                } header: {
                    if showsForYou && !events.isEmpty { Text("All events") }
                }
                if loading {
                    ProgressView().frame(maxWidth: .infinity).listRowSeparator(.hidden)
                }
            }
            .listStyle(.plain)
            .navigationTitle("Events")
            .navigationDestination(for: Event.self) { EventDetailView(event: $0) }
            .navigationDestination(for: EarlyBirdsRoute.self) { _ in EarlyBirdsView(events: early) }
            .refreshable { await load(more: false) }
            .task(id: filter) { await load(more: false) }
            .task(id: session.recommendations.map(\.slug)) { await loadForYou() }
            .onChange(of: session.wake) { Task { await load(more: false) } }
        }
    }

    private func load(more: Bool) async {
        if more && next == nil { return }
        loading = true
        defer { loading = false }
        do {
            let page: (items: [Event], next: String?) = try await session.api.page("/api/v1/events", query: [
                "limit": "30",
                "cursor": more ? next : nil,
                "tonight": filter == .tonight ? "true" : nil,
                "type": filter == .clubs ? "club" : filter == .festivals ? "festival" : nil,
            ])
            events = more ? events + page.items : page.items
            next = page.next
            error = nil
        } catch {
            if !more { events = [] }
            self.error = error.localizedDescription
        }
        // Optional extra: a site that does not have early birds yet simply shows none.
        if !more, let found: [Event] = try? await session.api.get("/api/v1/early-birds") { early = found }
    }

    /// The first few suggested events, in the site's order (best match first).
    private func loadForYou() async {
        var found: [Event] = []
        for item in session.recommendations.prefix(5) {
            if let event: Event = try? await session.api.get("/api/v1/events/\(item.slug)"), !event.past { found.append(event) }
        }
        forYou = found
    }
}

struct EventRow: View {
    let event: Event
    /// Why this event fits the person ("genre", "city", ...); empty when it is not a suggestion.
    var reasons: [String] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(event.title).font(.headline)
                if event.tonight { Tag(text: "Tonight") }
                if event.earlyAccess?.phase == "early" { Tag(text: "Early birds") }
            }
            Group {
                Label(Format.day(event.date, to: event.endDate), systemImage: "calendar")
                Label("\(event.venue.name) · \(event.venue.city)", systemImage: "mappin.and.ellipse")
                if let early = event.earlyAccess, early.phase == "upcoming" {
                    Label("Early birds from \(Format.moment(early.opensAt, timezone: event.venue.timezone))", systemImage: "bird")
                } else if let price = event.cheapest {
                    Label("From \(Format.money(price))", systemImage: "ticket")
                }
            }
            .font(.subheadline)
            .imageScale(.small)
            .foregroundStyle(.secondary)
            if !reasons.isEmpty {
                Label("Matches \(Format.reasons(reasons))", systemImage: "sparkles")
                    .font(.subheadline)
                    .imageScale(.small)
                    .foregroundStyle(Color.accentColor)
            }
        }
        .padding(.vertical, 4)
    }
}

/// A short word in a tinted capsule next to a title ("Tonight", "Early birds").
struct Tag: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Color.accentColor.opacity(0.15), in: Capsule())
            .foregroundStyle(Color.accentColor)
    }
}
