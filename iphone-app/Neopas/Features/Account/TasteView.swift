import SwiftUI

/// The optional questions about what the person likes: music, age group, kind of night, cities.
/// Used right after an account is confirmed and from Account → My taste. Nothing here is required
/// and nothing limits what the person can buy: the answers only choose what is suggested first.
struct TasteSections: View {
    @Binding var taste: Profile
    let choices: CatalogueChoices?

    /// What the catalogue offers, plus anything already chosen that it no longer has (so it can be removed).
    private var genres: [String] { merged(choices?.genres ?? [], taste.genres) }
    private var cities: [String] { merged(choices?.allCities ?? [], taste.cities) }

    var body: some View {
        Section {
            if genres.isEmpty {
                Text("The list of genres could not be loaded.").foregroundStyle(.secondary)
            }
            ForEach(genres, id: \.self) { genre in
                ChoiceRow(title: Format.title(genre), chosen: taste.genres.contains(genre)) { toggle(genre, in: \.genres) }
            }
        } header: {
            Text("Music you like")
        }
        Section {
            Picker("Age group", selection: $taste.ageGroup) {
                Text("Prefer not to say").tag(String?.none)
                ForEach(Profile.ageGroups, id: \.self) { Text(Format.ages($0)).tag(String?.some($0)) }
            }
        } footer: {
            Text("Only the group, never your date of birth.")
        }
        Section("Kind of night") {
            Toggle("Clubs", isOn: night("club"))
            Toggle("Festivals", isOn: night("festival"))
        }
        Section {
            NavigationLink {
                ChoiceList(title: "Cities", all: cities, chosen: $taste.cities)
            } label: {
                LabeledContent("Cities") {
                    Text(taste.cities.isEmpty ? "Any" : taste.cities.joined(separator: ", ")).lineLimit(1)
                }
            }
        } header: {
            Text("Where you go out")
        } footer: {
            Text("All of this is optional. We use it only to suggest events and to show, without names, who goes to them. Change or clear it any time in Account.")
        }
    }

    private func merged(_ offered: [String], _ mine: [String]) -> [String] {
        offered + mine.filter { !offered.contains($0) }
    }

    private func toggle(_ value: String, in list: WritableKeyPath<Profile, [String]>) {
        if let index = taste[keyPath: list].firstIndex(of: value) {
            taste[keyPath: list].remove(at: index)
        } else {
            taste[keyPath: list].append(value)
        }
    }

    private func night(_ type: String) -> Binding<Bool> {
        Binding {
            taste.nightTypes.contains(type)
        } set: { on in
            taste.nightTypes.removeAll { $0 == type }
            if on { taste.nightTypes.append(type) }
        }
    }
}

/// A row that is ticked when chosen, the way Settings shows a choice among several.
struct ChoiceRow: View {
    let title: String
    let chosen: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text(title).foregroundStyle(Color.primary)
                Spacer()
                if chosen { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.accentColor) }
            }
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

/// A searchable list to tick several of many (the cities).
struct ChoiceList: View {
    let title: String
    let all: [String]
    @Binding var chosen: [String]
    @State private var search = ""

    private var shown: [String] {
        search.isEmpty ? all : all.filter { $0.localizedCaseInsensitiveContains(search) }
    }

    var body: some View {
        List(shown, id: \.self) { item in
            ChoiceRow(title: item, chosen: chosen.contains(item)) {
                if let index = chosen.firstIndex(of: item) { chosen.remove(at: index) } else { chosen.append(item) }
            }
        }
        .searchable(text: $search)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .overlay {
            if shown.isEmpty { ContentUnavailableView.search(text: search) }
        }
    }
}

/// Account → My taste: the same questions, with Save.
struct TasteView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var taste = Profile()
    @State private var choices: CatalogueChoices?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Form {
            if let error { Section { Notice(text: error, error: true) } }
            TasteSections(taste: $taste, choices: choices)
            Section {
                ActionButton(title: "Save", busy: busy) { Task { await save() } }
                    .accessibilityIdentifier("taste-save")
                    .buttonRow()
            }
        }
        .navigationTitle("My taste")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            taste = session.user?.profile ?? Profile()
            choices = try? await session.api.get("/api/v1/filters")
        }
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            try await session.saveTaste(taste)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
