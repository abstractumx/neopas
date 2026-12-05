import MapKit
import SwiftUI

/// What kind of night an event is: a festival or a club night. Colour and symbol on the map;
/// the legend filters by it.
enum EventCategory: String, CaseIterable, Identifiable {
    case festival, club

    /// From the API's `type`: "festival" or "club".
    init(type: String) {
        self = type.lowercased() == "festival" ? .festival : .club
    }

    var id: String { rawValue }
    var title: String {
        switch self {
        case .festival: "Festivals"
        case .club: "Clubs"
        }
    }
    var singular: String {
        switch self {
        case .festival: "Festival"
        case .club: "Club"
        }
    }
    var symbol: String {
        switch self {
        case .festival: "tent.fill"
        case .club: "music.note.house.fill"
        }
    }
    var color: Color {
        switch self {
        case .festival: .orange
        case .club: .indigo
        }
    }
}

/// Where the events are: festivals and clubs, each with its own colour and symbol.
/// Venues we sell are filled; information-only listings are hollow ("Tickets on the official site").
/// Tap a pin to open the event.
struct MapScreen: View {
    struct Pin: Identifiable {
        enum Kind { case sale([Event]), discover(DiscoverListing) }
        let id: String
        let name: String
        let coordinate: CLLocationCoordinate2D
        let category: EventCategory
        let kind: Kind
        var onSale: Bool { if case .sale = kind { return true } else { return false } }
    }
    struct Selection: Identifiable {
        let pin: Pin
        var id: String { pin.id }
    }

    @Environment(AppSession.self) private var session
    @State private var pins: [Pin] = []
    @State private var hidden: Set<EventCategory> = []
    @State private var selected: Selection?
    @State private var loading = false
    @State private var error: String?
    @State private var position: MapCameraPosition = .automatic

    private var visiblePins: [Pin] { pins.filter { !hidden.contains($0.category) } }

    var body: some View {
        NavigationStack {
            Map(position: $position) {
                ForEach(visiblePins) { pin in
                    Annotation(pin.name, coordinate: pin.coordinate, anchor: .center) {
                        Button { selected = Selection(pin: pin) } label: {
                            PinBadge(category: pin.category, onSale: pin.onSale)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(pin.name), \(pin.category.singular), \(pin.onSale ? "on sale here" : "tickets on the official site")")
                        .accessibilityIdentifier(pin.onSale ? "map-pin-sale" : "map-pin-discover")
                    }
                    .annotationTitles(.hidden)
                }
            }
            .mapStyle(.standard(pointsOfInterest: .excludingAll))
            .mapControls {
                MapCompass()
                MapScaleView()
            }
            .safeAreaInset(edge: .bottom) { legend }
            .navigationTitle("Map")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    if loading {
                        ProgressView()
                    } else {
                        Button { Task { await load() } } label: { Image(systemName: "arrow.clockwise") }
                            .accessibilityLabel("Refresh the map")
                    }
                }
            }
            .sheet(item: $selected) { selection in
                NavigationStack {
                    Group {
                        switch selection.pin.kind {
                        case .sale(let events):
                            if events.count == 1 {
                                EventDetailView(event: events[0])
                            } else {
                                List(events) { event in
                                    NavigationLink(value: event) { EventRow(event: event) }
                                }
                                .navigationTitle(selection.pin.name)
                                .navigationBarTitleDisplayMode(.inline)
                                .navigationDestination(for: Event.self) { EventDetailView(event: $0) }
                            }
                        case .discover(let listing):
                            DiscoverDetailView(listing: listing)
                        }
                    }
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) { Button("Done") { selected = nil } }
                    }
                }
                .presentationDetents([.medium, .large])
            }
            .task { await load() }
            .onChange(of: session.wake) { Task { await load() } }
        }
    }

    /// The legend: one chip per category (tap to show or hide it, with how many are on the map),
    /// then what filled and hollow pins mean.
    private var legend: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let error { Notice(text: error, error: true) }
            HStack(spacing: 8) {
                ForEach(EventCategory.allCases) { category in
                    let shown = !hidden.contains(category)
                    Button {
                        if shown { hidden.insert(category) } else { hidden.remove(category) }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: category.symbol)
                                .foregroundStyle(shown ? category.color : .secondary)
                            Text(category.title)
                            Text("\(pins.filter { $0.category == category }.count)")
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                        .font(.caption.weight(.medium))
                        .padding(.horizontal, 10).padding(.vertical, 6)
                        .background(Capsule().fill(shown ? category.color.opacity(0.15) : Color.secondary.opacity(0.08)))
                        .overlay(Capsule().strokeBorder(shown ? category.color.opacity(0.6) : Color.secondary.opacity(0.3)))
                        .opacity(shown ? 1 : 0.6)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(category.title)
                    .accessibilityValue(shown ? "shown" : "hidden")
                    .accessibilityHint("Shows or hides them on the map")
                }
            }
            HStack(spacing: 16) {
                Label { Text("On sale here") } icon: { Circle().fill(Color.secondary).frame(width: 10, height: 10) }
                Label { Text("Tickets on the official site") } icon: { Circle().strokeBorder(Color.secondary, lineWidth: 1.5).frame(width: 10, height: 10) }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.bar)
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            let events: [Event] = try await all("/api/v1/events")
            let listings: [DiscoverListing] = try await all("/api/v1/discover")
            var result: [Pin] = Dictionary(grouping: events, by: \.venue.slug).compactMap { slug, list in
                guard let at = list[0].venue.location else { return nil }
                return Pin(id: "venue-\(slug)", name: list[0].venue.name, coordinate: .init(latitude: at.latitude, longitude: at.longitude),
                           category: EventCategory(type: list[0].venue.type), kind: .sale(list))
            }
            result += listings.compactMap { listing in
                guard let at = listing.location else { return nil }
                return Pin(id: "discover-\(listing.slug)", name: listing.name, coordinate: .init(latitude: at.latitude, longitude: at.longitude),
                           category: EventCategory(type: listing.type), kind: .discover(listing))
            }
            pins = result
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// Follows `next_cursor` to the end (bounded, in case a server misbehaves).
    private func all<T: Decodable>(_ path: String) async throws -> [T] {
        var items: [T] = []
        var cursor: String?
        for _ in 0..<20 {
            let page: (items: [T], next: String?) = try await session.api.page(path, query: ["limit": "100", "cursor": cursor])
            items += page.items
            guard let next = page.next else { break }
            cursor = next
        }
        return items
    }
}

/// A map pin: the category's symbol in its colour. Filled when we sell the event, hollow when
/// tickets are only on the organiser's own site.
private struct PinBadge: View {
    let category: EventCategory
    let onSale: Bool

    var body: some View {
        Image(systemName: category.symbol)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(onSale ? Color.white : category.color)
            .frame(width: 30, height: 30)
            .background(Circle().fill(onSale ? category.color : Color(.systemBackground)))
            .overlay(Circle().strokeBorder(onSale ? Color.white : category.color, lineWidth: 2))
            .shadow(color: .black.opacity(0.25), radius: 2, y: 1)
            .contentShape(Circle().inset(by: -6))
    }
}

/// An event we do not sell: name, dates, place and one link to the organiser's own site.
struct DiscoverDetailView: View {
    let listing: DiscoverListing
    @Environment(SavedStore.self) private var saved
    @State private var page: WebPage?

    var body: some View {
        let category = EventCategory(type: listing.type)
        List {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(listing.name).font(.title2.bold())
                    Group {
                        Label { Text(category.singular) } icon: { Image(systemName: category.symbol).foregroundStyle(category.color) }
                        Label(Format.day(listing.date, to: listing.endDate), systemImage: "calendar")
                        Label(Format.place(listing.city, listing.country), systemImage: "mappin.and.ellipse")
                        if !listing.genres.isEmpty { Label(listing.genres, systemImage: "music.note") }
                    }
                    .font(.subheadline)
                    .imageScale(.small)
                    .foregroundStyle(.secondary)
                }
                .padding(.vertical, 4)
            }
            Section {
                // Third-party address: opened only when it is https, and in the system browser view.
                if let url = URL(string: listing.officialUrl), url.scheme == "https" {
                    Button { page = WebPage(url: url) } label: { Label("Open the official site", systemImage: "safari") }
                }
            } footer: {
                Text("Not sold here. Tickets on the official site.")
            }
        }
        .navigationTitle(listing.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { SaveButton(isSaved: saved.has(listing)) { saved.toggle(listing) } }
        }
        .sheet(item: $page) { SafariView(url: $0.url).ignoresSafeArea() }
    }
}
