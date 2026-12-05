import AuthenticationServices
import SwiftUI

@main
struct NeopasApp: App {
    @State private var session = AppSession()
    @State private var saved = SavedStore()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(session)
                .environment(saved)
                .task { await session.refresh() }
                #if DEBUG
                .task { if UserDefaults.standard.bool(forKey: "storeSelfTest") { print(LocalStore.shared.selfTest()) } }
                .task {
                    let defaults = UserDefaults.standard
                    if defaults.bool(forKey: "uiTestSignIn") { try? await session.signInForTests(name: defaults.string(forKey: "uiTestName")) }
                }
                #endif
                // Apple ID access stopped for this app while it was open: sign out straight away.
                .onReceive(NotificationCenter.default.publisher(for: ASAuthorizationAppleIDProvider.credentialRevokedNotification)) { _ in
                    Task { await session.checkAppleCredential() }
                }
                .onChange(of: phase) { _, now in
                    // Back from Safari (the payment page): the account may have changed.
                    if now == .active { Task { await session.refresh(); session.woke() } }
                }
        }
    }
}

struct RootView: View {
    // Normally the first tab. A test run can open another one: launch argument `-initialTab 2`.
    @State private var tab = UserDefaults.standard.integer(forKey: "initialTab")

    var body: some View {
        TabView(selection: $tab) {
            EventsView().tabItem { Label("Events", systemImage: "calendar") }.tag(0)
            MapScreen().tabItem { Label("Map", systemImage: "map") }.tag(1)
            PassesView().tabItem { Label("Passes", systemImage: "wallet.pass") }.tag(2)
            TicketsView().tabItem { Label("Tickets", systemImage: "ticket") }.tag(3)
            AccountView().tabItem { Label("Account", systemImage: "person.crop.circle") }.tag(4)
        }
    }
}
