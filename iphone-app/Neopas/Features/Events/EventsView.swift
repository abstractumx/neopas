import SwiftUI

/// Upcoming events on sale, with the same quick filters as the website, the way into the
/// early-bird festivals, the events that fit what the person said they like, and festivals and
/// clubs worldwide that we do not sell (name, dates, place and a link to their official site).
/// A search field and the Saved switch narrow all of it to what the person is looking for.
struct EventsView: View {
    /// The way into the early-bird festivals, as a navigation value.
    private struct EarlyBirdsRoute: Hashable {}
    /// What the list was loaded for; it loads again when this changes.
    private struct Reload: Hashable {
        let filter: Filter
        let everything: Bool
    }

    enum Filter: String, CaseIterable { case all = "All", tonight = "Tonight", clubs = "Clubs", festivals = "Festivals" }

    @Environment(AppSession.self) private var session
    @Environment(SavedStore.self) private var saved
    @State private var filter = Filter.all
    /// What the person typed in the search field.
    @State private var query = ""
    /// Only the events saved on this phone.
    @State private var savedOnly = false
    @State private var events: [Event] = []
    @State private var next: String?
    @State private var loading = false
    @State private var error: String?
    /// Festivals whose early window has not turned into the public sale yet.
    @State private var early: [Event] = []
    @State private var forYou: [Event] = []
    /// Information-only listings: not sold here, tickets on the organiser's own site.
    @State private var worldwide: [DiscoverListing] = []

    private var needle: String { query.trimmingCharacters(in: .whitespaces) }
    /// Searching, or looking at the saved ones: the list shows results only, from every event.
    private var narrowing: Bool { savedOnly || !needle.isEmpty }
    private var showsEarly: Bool { !narrowing && !early.isEmpty && (filter == .all || filter == .festivals) }
    private var showsForYou: Bool { !narrowing && !forYou.isEmpty && filter == .all }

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
                } else if narrowing && shownEvents.isEmpty && shownWorldwide.isEmpty && !loading {
                    Group {
                        if !needle.isEmpty {
                            ContentUnavailableView.search(text: needle)
                        } else if saved.keys.isEmpty {
                            ContentUnavailableView("Nothing saved yet", systemImage: "bookmark",
                                                   description: Text("Open an event and tap the bookmark to keep it here. Saved events stay on this phone."))
                        } else {
                            ContentUnavailableView("No saved events here", systemImage: "bookmark",
                                                   description: Text("None of your saved events is in this list."))
                        }
                    }
                    .listRowSeparator(.hidden)
                } else if !narrowing && events.isEmpty && !loading && shownWorldwide.isEmpty {
                    ContentUnavailableView("No events on sale yet", systemImage: "calendar",
                                           description: Text("New dates appear here as soon as they go on sale."))
                        .listRowSeparator(.hidden)
                } else if !narrowing && events.isEmpty && !loading {
                    Notice(text: "Tickets in the app are coming soon. Meanwhile, here are festivals and clubs around the world, each with a link to its official site.")
                        .listRowSeparator(.hidden)
                }
                Section {
                    ForEach(shownEvents) { event in
                        NavigationLink(value: event) { EventRow(event: event, reasons: session.reasons(for: event.slug), saved: saved.has(event)) }
                            .accessibilityIdentifier("event-row")
                            .swipeActions { SaveSwipe(isSaved: saved.has(event)) { saved.toggle(event) } }
                            .task { if event.id == events.last?.id { await load(more: true) } }
                    }
                } header: {
                    if showsForYou && !events.isEmpty { Text("All events") }
                }
                if loading {
                    ProgressView().frame(maxWidth: .infinity).listRowSeparator(.hidden)
                }
                if !shownWorldwide.isEmpty {
                    Section {
                        ForEach(shownWorldwide) { listing in
                            NavigationLink(value: listing) { WorldwideRow(listing: listing, saved: saved.has(listing)) }
                                .accessibilityIdentifier("discover-row")
                                .swipeActions { SaveSwipe(isSaved: saved.has(listing)) { saved.toggle(listing) } }
                        }
                    } header: {
                        Text("Worldwide")
                    } footer: {
                        Text("Not sold here: tickets on each organiser's official site.")
                    }
                }
            }
            .listStyle(.plain)
            .navigationTitle(savedOnly ? "Saved" : "Events")
            .searchable(text: $query, prompt: "Name, city, country or music")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { savedOnly.toggle() } label: {
                        Label("Saved", systemImage: savedOnly ? "bookmark.fill" : "bookmark")
                    }
                    .accessibilityIdentifier("saved-filter")
                    .accessibilityValue(savedOnly ? "on" : "off")
                    .accessibilityHint("Shows only the events you saved")
                }
            }
            .navigationDestination(for: Event.self) { EventDetailView(event: $0) }
            .navigationDestination(for: DiscoverListing.self) { DiscoverDetailView(listing: $0) }
            .navigationDestination(for: EarlyBirdsRoute.self) { _ in EarlyBirdsView(events: early) }
            .refreshable { await reload() }
            .task(id: Reload(filter: filter, everything: narrowing)) { await reload() }
            .task(id: session.recommendations.map(\.slug)) { await loadForYou() }
            .onChange(of: session.wake) { Task { await reload() } }
        }
    }

    /// The first page; then, for a search or the saved list, the other pages too, because they look
    /// through every event and not only the ones scrolled to so far.
    private func reload() async {
        await load(more: false)
        for _ in 0..<20 where narrowing && next != nil && !Task.isCancelled { await load(more: true) }
    }

    /// The events on sale that fit the search and the Saved switch.
    private var shownEvents: [Event] {
        guard narrowing else { return events }
        return events.filter { event in
            (!savedOnly || saved.has(event))
                && Search.matches(needle, in: [event.title, event.lineup, event.venue.name, event.venue.genres, Format.place(event.venue.city, event.venue.country)])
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
        if !more { await loadWorldwide() }
    }

    /// The worldwide listings that fit the chosen filter (clubs, festivals, or those on tonight),
    /// the search and the Saved switch.
    private var shownWorldwide: [DiscoverListing] {
        let ofKind: [DiscoverListing] = switch filter {
        case .all: worldwide
        case .clubs: worldwide.filter { EventCategory(type: $0.type) == .club }
        case .festivals: worldwide.filter { EventCategory(type: $0.type) == .festival }
        case .tonight: worldwide.filter { $0.date <= Self.today && Self.today <= ($0.endDate ?? $0.date) }
        }
        guard narrowing else { return ofKind }
        return ofKind.filter { listing in
            (!savedOnly || saved.has(listing))
                && Search.matches(needle, in: [listing.name, listing.genres, Format.place(listing.city, listing.country)])
        }
    }

    private static var today: String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: Date())
    }

    /// All information-only listings, soonest first (a failure keeps the last list).
    private func loadWorldwide() async {
        var items: [DiscoverListing] = []
        var cursor: String?
        do {
            for _ in 0..<10 {
                let page: (items: [DiscoverListing], next: String?) = try await session.api.page("/api/v1/discover", query: ["limit": "100", "cursor": cursor])
                items += page.items
                guard let next = page.next else { break }
                cursor = next
            }
            worldwide = items.sorted { ($0.date, $0.name) < ($1.date, $1.name) }
        } catch {}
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
    /// Saved on this phone: marked with a bookmark.
    var saved = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(event.title).font(.headline)
                if saved { SavedMark() }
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

/// A festival or club we do not sell: what, when, where, and that tickets are on its official site.
private struct WorldwideRow: View {
    let listing: DiscoverListing
    var saved = false

    var body: some View {
        let category = EventCategory(type: listing.type)
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: category.symbol)
                .foregroundStyle(category.color)
                .frame(width: 28, height: 28)
                .background(Circle().strokeBorder(category.color, lineWidth: 1.5))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(listing.name).font(.headline)
                    if saved { SavedMark() }
                }
                Text(Format.day(listing.date, to: listing.endDate)).font(.subheadline).foregroundStyle(.secondary)
                Text("\(Format.place(listing.city, listing.country)) · \(category.singular)").font(.subheadline).foregroundStyle(.secondary)
                Text("Tickets on the official site").font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
    }
}

/// The small bookmark next to the name of an event saved on this phone.
private struct SavedMark: View {
    var body: some View {
        Image(systemName: "bookmark.fill")
            .font(.caption)
            .foregroundStyle(Color.accentColor)
            .accessibilityLabel("Saved")
    }
}

/// Swiping a row saves the event, or removes it from the saved ones.
private struct SaveSwipe: View {
    let isSaved: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            Label(isSaved ? "Remove" : "Save", systemImage: isSaved ? "bookmark.slash" : "bookmark")
        }
        .tint(.accentColor)
    }
}

/// Search as people type it: every word has to appear somewhere, whatever its case or accents.
enum Search {
    static func matches(_ query: String, in fields: [String]) -> Bool {
        query.split(whereSeparator: \.isWhitespace).allSatisfy { word in
            fields.contains { $0.range(of: word, options: [.caseInsensitive, .diacriticInsensitive]) != nil }
        }
    }
}
