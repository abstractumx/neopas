import Combine
import SwiftUI

/// A live entry code, shown full screen at the door: either one reservation's code, or the
/// account's personal pass QR (staff scan it to find the pass and that night's reservation).
///
/// It is built so that a copy is worthless rather than relying on blocking copies alone:
///  - the code comes from the server, works for under a minute and is replaced every 30 seconds;
///  - the server issues it only on the day of the event and accepts it once;
///  - it is drawn inside a view that iOS leaves out of screenshots and screen recordings,
///    hidden while the screen is being recorded or mirrored, and removed when the app is not in front.
struct EntryCodeView: View {
    enum Source { case reservation(eventSlug: String), holder }
    let source: Source
    let title: String

    /// One reservation's code (Tickets tab).
    init(eventSlug: String, title: String) { source = .reservation(eventSlug: eventSlug); self.title = title }
    /// The account's personal pass QR (Account and Passes tabs).
    init(holderTitle title: String = "My pass QR") { source = .holder; self.title = title }

    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var image: UIImage?
    @State private var error: String?
    @State private var captured = UIScreen.main.isCaptured
    @State private var secondsLeft = 0
    @State private var passLine: String?

    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Spacer()
                if captured {
                    ContentUnavailableView("Entry code hidden", systemImage: "eye.slash",
                                           description: Text("The code is hidden while the screen is being recorded or mirrored. Stop the recording to show it."))
                } else if let error {
                    ContentUnavailableView {
                        Label("No entry code", systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(error)
                    } actions: {
                        Button("Try again") { Task { await load() } }
                    }
                } else if let image, phase == .active {
                    ScreenshotShield {
                        Image(uiImage: image).interpolation(.none).resizable().scaledToFit().padding(16).background(Color.white)
                    }
                    .aspectRatio(1, contentMode: .fit)
                    .frame(maxWidth: 320)
                    if let passLine { Label(passLine, systemImage: "wallet.pass").font(.subheadline.weight(.semibold)) }
                    Label("New code in \(secondsLeft) s", systemImage: "timer").font(.footnote.monospacedDigit()).foregroundStyle(.secondary)
                } else {
                    ProgressView()
                }
                Spacer()
                Text(footer)
                    .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            .padding(24)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } }
            }
        }
        .task { await load() }
        .onReceive(tick) { _ in
            guard phase == .active, !captured, error == nil else { return }
            secondsLeft -= 1
            if secondsLeft <= 0 { Task { await load() } }
        }
        .onChange(of: phase) { _, now in
            if now == .active { Task { await load() } } else { image = nil }   // nothing left for the app switcher
        }
        .onReceive(NotificationCenter.default.publisher(for: UIScreen.capturedDidChangeNotification)) { _ in
            captured = UIScreen.main.isCaptured
            if captured { image = nil } else { Task { await load() } }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.userDidTakeScreenshotNotification)) { _ in
            Task { await load() }   // move on to the next code straight away
        }
        .onAppear { UIScreen.main.brightness = max(UIScreen.main.brightness, 0.9) }
    }

    private var footer: String {
        switch source {
        case .reservation:
            "Show this screen at the door. The code changes every 30 seconds and works once: a screenshot or a photo of it will not be accepted."
        case .holder:
            "Show this at the door: staff scan it to find your pass and your reservation for the night. It changes every 30 seconds: a screenshot or a photo of it will not be accepted. Bring photo ID."
        }
    }

    private func load() async {
        guard !captured else { return }
        do {
            let code: String, seconds: Int
            switch source {
            case .reservation(let slug):
                let fresh: PassEntryCode = try await session.api.post("/api/v1/events/\(slug)/pass-entry-code")
                (code, seconds) = (fresh.code, fresh.validSeconds)
            case .holder:
                let fresh: PassCode = try await session.api.get("/api/v1/me/pass-code")
                (code, seconds) = (fresh.code, fresh.validSeconds)
                passLine = fresh.pass.map { $0.lifetime ? "\($0.name) · valid for life" : "\($0.name) · until \(Format.day(String($0.validUntil.prefix(10))))" }
                    ?? "No active pass yet"
            }
            image = Format.qr(code)
            secondsLeft = min(30, max(5, seconds - 15))
            error = nil
        } catch {
            image = nil
            self.error = error.localizedDescription
        }
    }
}

/// Draws its content inside the layer iOS uses for password fields, which the system leaves out
/// of screenshots, screen recordings and AirPlay. If a future iOS changes that private layout the
/// content is still shown, just without this extra protection.
struct ScreenshotShield<Content: View>: UIViewRepresentable {
    @ViewBuilder var content: () -> Content

    func makeCoordinator() -> UIHostingController<Content> {
        let host = UIHostingController(rootView: content())
        host.view.backgroundColor = .clear
        return host
    }

    func makeUIView(context: Context) -> UIView {
        let field = UITextField()
        field.isSecureTextEntry = true
        let host = context.coordinator.view!
        guard let canvas = field.subviews.first(where: { String(describing: type(of: $0)).contains("CanvasView") }) else { return host }
        canvas.subviews.forEach { $0.removeFromSuperview() }
        canvas.isUserInteractionEnabled = true
        host.translatesAutoresizingMaskIntoConstraints = false
        canvas.addSubview(host)
        NSLayoutConstraint.activate([
            host.topAnchor.constraint(equalTo: canvas.topAnchor), host.bottomAnchor.constraint(equalTo: canvas.bottomAnchor),
            host.leadingAnchor.constraint(equalTo: canvas.leadingAnchor), host.trailingAnchor.constraint(equalTo: canvas.trailingAnchor),
        ])
        return canvas
    }

    func updateUIView(_ view: UIView, context: Context) {
        context.coordinator.rootView = content()
    }
}
