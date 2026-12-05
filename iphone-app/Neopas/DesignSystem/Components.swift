import SwiftUI

extension View {
    /// A row that holds full-width buttons: no cell background, so the buttons look like buttons.
    func buttonRow() -> some View {
        listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
    }
}

/// A full-width button in the system's own styles: filled when it is the main action, tinted otherwise.
struct ActionButton: View {
    let title: String
    var systemImage: String?
    var prominent = true
    var busy = false
    let action: () -> Void

    var body: some View {
        if prominent {
            button.buttonStyle(.borderedProminent)
        } else {
            button.buttonStyle(.bordered)
        }
    }

    private var button: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if busy { ProgressView() } else if let systemImage { Image(systemName: systemImage).accessibilityHidden(true) }
                Text(title).fontWeight(.semibold)
            }
            .frame(maxWidth: .infinity)
        }
        .controlSize(.large)
        .disabled(busy)
    }
}

/// A short message with the system's information or warning symbol.
struct Notice: View {
    let text: String
    var error = false

    var body: some View {
        Label(text, systemImage: error ? "exclamationmark.triangle.fill" : "info.circle")
            .font(.subheadline)
            .foregroundStyle(error ? Color.red : Color.secondary)
    }
}

/// The bookmark on an event's page: keeps the event under Saved on this phone, or removes it.
struct SaveButton: View {
    let isSaved: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            Label(isSaved ? "Remove from saved" : "Save", systemImage: isSaved ? "bookmark.fill" : "bookmark")
        }
        .sensoryFeedback(.selection, trigger: isSaved)
        .accessibilityIdentifier("save-event")
    }
}
